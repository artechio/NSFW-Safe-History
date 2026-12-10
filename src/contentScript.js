const { hostLooksLikeCaptcha, urlLooksLikeCaptcha, elementLooksLikeCaptcha } = require('./lib/captcha');
const { planMedia, needsSecondFrame, bigEnoughToCheck, videoRecheckDelayMs } = require('./lib/mediaPolicy');
const { centerSquare } = require('./lib/crop');
const { LruCache } = require('./lib/lru');

const MIN_IMAGE_SIZE = 64;
const SECOND_FRAME_DELAY_MS = 1500;
const MAX_VIDEO_RECHECKS = 6;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 3000;
const BATCH_SIZE = 12;
const FRAME_SIZE = 224;
// Frames aren't blurred as boxes: every frame runs its own copy of this script, which handles the
// media inside it, so a reveal click lands on the right element.
const MEDIA_SELECTOR = 'img, video';
const MEDIA_TAG = /^(IMG|VIDEO)$/;
const BLUR_TITLE = 'Potentially NSFW media. Click to reveal.';
// Matches the browser's own blank-tab title, so the disguise doesn't stand out (Edge: "New tab").
const DISGUISE_TITLE = /\bEdg\//.test(navigator.userAgent) ? 'New tab' : 'New Tab';
const INTERACTIVE = 'button, input, select, textarea, label, summary, [role="button"], [role="dialog"], dialog, [contenteditable="true"]';
const PEEK_DELAY_MS = 450;
const PEEK_MOVE_PX = 10;
// Generic, unbranded icons for the tab disguise.
const DISGUISE_ICONS = {
    blank: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
    document: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M3 1h7l3 3v11H3z" fill="#fff" stroke="#5f6368"/><path d="M5 7h6M5 9.5h6M5 12h4" stroke="#5f6368"/></svg>')}`,
    search: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="6.5" cy="6.5" r="4.5" fill="none" stroke="#5f6368" stroke-width="2"/><path d="M10 10l4.5 4.5" stroke="#5f6368" stroke-width="2"/></svg>')}`
};
const SHADOW_CSS = 'img.nsfw-blur:not([data-nsfw-peek]),video.nsfw-blur:not([data-nsfw-peek]){filter:blur(var(--blur-intensity,20px))!important;cursor:pointer}'
    // "Blur until checked" reaches into web components too.
    + ':host-context(html.nsfw-strict) img:not([data-nsfw-checked]):not([data-nsfw-revealed]):not([data-nsfw-skip]):not([data-nsfw-peek]),'
    + ':host-context(html.nsfw-strict) video:not([data-nsfw-checked]):not([data-nsfw-revealed]):not([data-nsfw-skip]):not([data-nsfw-peek]){filter:blur(var(--blur-intensity,20px))!important;cursor:pointer}';

const elementsByKey = new Map();
const queued = new Set();
const decided = new LruCache(1000);
const retries = new Map();
const shadowRoots = new Set();
const pending = [];
let settings = null;
let siteListed = false;
let blurAllowed = false;
let captchaFrame = false;
let flushTimer = null;
let domWatcher = null;
let disguise = null;
let peek = null;
let suppressClickUntil = 0;
let contextTarget = null;
const captchaCache = new WeakMap();

function sendMessage(message) {
    return new Promise((resolve, reject) => {
        try {
            chrome.runtime.sendMessage(message, response => {
                const err = chrome.runtime.lastError;
                if (err) reject(new Error(err.message));
                else resolve(response);
            });
        } catch (error) {
            // The extension was reloaded or updated; this copy of the script is orphaned.
            reject(error);
        }
    });
}

function saveData() {
    return Boolean(navigator.connection && navigator.connection.saveData);
}

function sameOriginOrBlob(url) {
    if (url.startsWith('blob:')) return true;
    try {
        return new URL(url, location.href).origin === location.origin;
    } catch (error) {
        return false;
    }
}

// Draws a centred square of the media into a small JPEG. Fails (returns '') for cross-origin
// media without CORS, because the canvas is then tainted.
function captureFrame(source, width, height) {
    const { sx, sy, size } = centerSquare(width, height);
    if (size < MIN_IMAGE_SIZE) return '';
    try {
        const canvas = document.createElement('canvas');
        canvas.width = FRAME_SIZE;
        canvas.height = FRAME_SIZE;
        canvas.getContext('2d').drawImage(source, sx, sy, size, size, 0, 0, FRAME_SIZE, FRAME_SIZE);
        return canvas.toDataURL('image/jpeg', 0.7);
    } catch (error) {
        return '';
    }
}

function captureVideoFrame(video) {
    if (!video || video.readyState < 2) return '';
    return captureFrame(video, video.videoWidth, video.videoHeight);
}

// Identifies the media for caching; cheap, so it runs before any frame is captured.
function mediaKey(element) {
    if (element.tagName === 'IMG') return element.currentSrc || element.src || '';
    if (element.tagName === 'VIDEO') return element.poster || '';
    return '';
}

// What the model checks for that media. Same-origin and blob: images are read in the page, so
// nothing is fetched twice and images the background can't reach (blob:, login-only) still work.
function mediaPayload(element, key) {
    if (key.startsWith('data:')) return key;
    if (element.tagName === 'IMG' && sameOriginOrBlob(key)) {
        const frame = captureFrame(element, element.naturalWidth, element.naturalHeight);
        if (frame) return frame;
    }
    if (key.startsWith('blob:')) return '';
    // Data Saver skips the second download, except in "blur until checked" mode, where an
    // unchecked image would otherwise stay blurred for good.
    if (saveData() && !strictMode()) return '';
    return key;
}

function shouldSkipBlur(element) {
    if (captchaFrame || !element) return true;
    if (element.dataset.nsfwSkip === '1') return true;
    if (looksLikeCaptcha(element)) return true;
    if (urlLooksLikeCaptcha(element.src || element.currentSrc || '')) return true;
    return false;
}

// elementLooksLikeCaptcha walks up the tree; remember the answer per element (reset on src change).
function looksLikeCaptcha(element) {
    if (!captchaCache.has(element)) captchaCache.set(element, elementLooksLikeCaptcha(element));
    return captchaCache.get(element);
}

// "Blur until checked" mode: a clean result (or a skip) lifts the pending blur.
function markChecked(element) {
    element.dataset.nsfwChecked = '1';
}

// Keeps the site-wide CSS rule on listed sites from blurring captchas and icons.
function markSkip(element) {
    element.dataset.nsfwSkip = '1';
    clearBlur(element);
}

function applyBlur(element) {
    if (!element || shouldSkipBlur(element)) return;
    if (element.dataset.nsfwRevealed === '1' || element.classList.contains('nsfw-blur')) return;
    if (element.hasAttribute('title') && element.dataset.nsfwTitle === undefined) {
        element.dataset.nsfwTitle = element.getAttribute('title');
    }
    element.classList.add('nsfw-blur');
    element.setAttribute('title', BLUR_TITLE);
}

function clearBlur(element) {
    if (!element.classList.contains('nsfw-blur')) return;
    element.classList.remove('nsfw-blur');
    if (element.dataset.nsfwTitle !== undefined) {
        element.setAttribute('title', element.dataset.nsfwTitle);
        delete element.dataset.nsfwTitle;
    } else if (element.getAttribute('title') === BLUR_TITLE) {
        element.removeAttribute('title');
    }
}

function isBlurred(element) {
    if (!element || !element.tagName || !element.dataset) return false;
    if (element.dataset.nsfwBg === '1') {
        return siteWideBlur() && element.dataset.nsfwRevealed !== '1' && element.getRootNode() === document;
    }
    if (!MEDIA_TAG.test(element.tagName)) return false;
    if (element.classList.contains('nsfw-blur')) return true;
    if (element.dataset.nsfwRevealed === '1' || element.dataset.nsfwSkip === '1') return false;
    // In web components the site-wide rule doesn't reach (flagged media has the class), but
    // the "blur until checked" rule does.
    if (element.getRootNode() !== document) return strictMode() && element.dataset.nsfwChecked !== '1';
    if (siteWideBlur()) return true;
    return strictMode() && element.dataset.nsfwChecked !== '1';
}

// Media blurred by hand ("Blur this") on a site set to Off stays blurred while blur is on.
function keptByHand(element) {
    return element.dataset.nsfwManual === '1' && blurSwitchOn();
}

function clearUnlessKept(element) {
    if (!keptByHand(element)) clearBlur(element);
}

function reveal(element) {
    delete element.dataset.nsfwManual;
    element.dataset.nsfwRevealed = '1';
    clearBlur(element);
}

// Undo a reveal: Alt+click on revealed media, or "Blur this again" in the right-click menu.
function reblur(element) {
    if (!element || !(MEDIA_TAG.test(element.tagName || '') || (element.dataset && element.dataset.nsfwBg === '1'))) return;
    delete element.dataset.nsfwRevealed;
    delete element.dataset.nsfwChecked;
    delete element.dataset.nsfwSkip;
    // An explicit "Blur this" works even where blur is set to Off for the site.
    if (blurSwitchOn() && !(siteWideBlur() && element.getRootNode() === document)) {
        element.classList.remove('nsfw-blur');
        applyBlur(element);
        // Blurred by hand where blur is otherwise off: kept through settings changes.
        if (!filteringActive()) element.dataset.nsfwManual = '1';
    }
}

function mediaAt(event) {
    const path = event.composedPath();
    const isMedia = node => node && node.tagName && (MEDIA_TAG.test(node.tagName) || (node.dataset && node.dataset.nsfwBg === '1'));
    const direct = path.find(isMedia);
    if (direct) return direct;
    if (typeof event.clientX !== 'number') return null;
    return document.elementsFromPoint(event.clientX, event.clientY).slice(0, 6).find(isMedia) || null;
}

// ---- Peek: press and hold blurred media to see it while held (handy on touch screens) ----

function endPeek() {
    if (!peek) return;
    clearTimeout(peek.timer);
    if (peek.element) delete peek.element.dataset.nsfwPeek;
    const shown = peek.shown;
    peek = null;
    // The click that follows a peek must not reveal the media for good (or follow a link).
    if (shown) suppressClickUntil = Date.now() + 400;
}

function onPointerDown(event) {
    if (!blurSwitchOn() || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const target = blurredTarget(event);
    if (!target) return;
    endPeek();
    peek = {
        element: target,
        x: event.clientX,
        y: event.clientY,
        shown: false,
        timer: setTimeout(() => {
            if (!peek) return;
            peek.shown = true;
            target.dataset.nsfwPeek = '1';
        }, PEEK_DELAY_MS)
    };
}

function onPointerMove(event) {
    if (!peek || peek.shown) return;
    if (Math.abs(event.clientX - peek.x) > PEEK_MOVE_PX || Math.abs(event.clientY - peek.y) > PEEK_MOVE_PX) endPeek();
}

function onContextMenu(event) {
    // A long press on touch screens opens the menu; keep it closed while peeking.
    if (peek && peek.shown) {
        event.preventDefault();
        return;
    }
    contextTarget = mediaAt(event);
}

// One listener for the whole page: the first click on blurred media reveals it, later clicks
// go through to the page as normal.
function blurredTarget(event) {
    const path = event.composedPath();
    const first = path[0];
    const onControl = Boolean(first && first.closest && first.closest(INTERACTIVE));
    for (const node of path) {
        // A blurred background box can hold buttons and fields; those keep working.
        if (isBlurred(node) && !(onControl && node.dataset.nsfwBg === '1')) return node;
        if (node === document.body) break;
    }
    // Keyboard clicks have no pointer position; buttons, dialogs and form fields over media
    // must keep working, so they never count as clicks on what's underneath.
    if ((event.type === 'click' && event.detail === 0) || typeof event.clientX !== 'number') return null;
    const clicked = event.composedPath()[0];
    if (!clicked || !clicked.closest || clicked.closest(INTERACTIVE)) return null;
    return document.elementsFromPoint(event.clientX, event.clientY).slice(0, 6).find(media =>
        isBlurred(media) && coversMedia(clicked, media)) || null;
}

// Media under a link or a transparent overlay: the clicked element wraps the media, or sits
// on top of it at about the same size (a card's link layer, a play-button overlay).
function coversMedia(clicked, media) {
    if (clicked.contains(media)) return true;
    const a = clicked.getBoundingClientRect();
    const b = media.getBoundingClientRect();
    const overlapW = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const overlapH = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    const overlap = overlapW * overlapH;
    const mediaArea = b.width * b.height;
    const clickedArea = a.width * a.height;
    return mediaArea > 0 && overlap >= mediaArea * 0.6 && clickedArea <= mediaArea * 1.6;
}

function onClick(event) {
    if (Date.now() < suppressClickUntil) {
        suppressClickUntil = 0;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
    }
    if (!blurSwitchOn() || event.button !== 0) return;
    if (event.altKey) {
        const media = mediaAt(event);
        if (media && media.dataset.nsfwRevealed === '1') {
            event.preventDefault();
            event.stopImmediatePropagation();
            reblur(media);
            return;
        }
    }
    const target = blurredTarget(event);
    if (!target) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    reveal(target);
}

function remember(key, element) {
    if (!elementsByKey.has(key)) elementsByKey.set(key, new Set());
    elementsByKey.get(key).add(element);
}

function paint(key, nsfw) {
    decided.set(key, nsfw);
    retries.delete(key);
    const elements = elementsByKey.get(key);
    elementsByKey.delete(key);
    if (!elements) return;
    elements.forEach(element => {
        // The model's verdict replaces a blur made by hand.
        delete element.dataset.nsfwManual;
        if (nsfw) {
            applyBlur(element);
        } else {
            clearBlur(element);
            markChecked(element);
        }
    });
}

// A failed batch (service worker restart, timeout) is tried again a couple of times.
function retry(key) {
    const elements = elementsByKey.get(key);
    elementsByKey.delete(key);
    const count = (retries.get(key) || 0) + 1;
    retries.set(key, count);
    if (!elements) return;
    if (count > MAX_RETRIES) {
        // Couldn't be checked: "blur until checked" mustn't hold it back for good.
        elements.forEach(markChecked);
        return;
    }
    setTimeout(() => {
        elements.forEach(element => {
            if (!element.isConnected) return;
            observer.unobserve(element);
            delete element.dataset.nsfwWatch;
            consider(element);
        });
    }, RETRY_DELAY_MS * count);
}

function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        const batch = pending.splice(0, BATCH_SIZE);
        if (!batch.length) return;
        // Two keys can share a payload (the same file under two URLs), so map to a list.
        const keysByPayload = new Map();
        batch.forEach(item => {
            if (!keysByPayload.has(item.payload)) keysByPayload.set(item.payload, []);
            keysByPayload.get(item.payload).push(item.key);
        });
        sendMessage({ action: 'CLASSIFY_URLS', urls: batch.map(item => item.payload) })
            .then(response => {
                if (!response || response.error || !Array.isArray(response.results)) throw new Error('No result');
                const seen = new Set();
                response.results.forEach(result => {
                    (keysByPayload.get(result.url) || []).forEach(key => {
                        seen.add(key);
                        queued.delete(key);
                        // A failed check is tried again later, never recorded as "safe".
                        if (result.error) retry(key);
                        else paint(key, Boolean(result.nsfw));
                    });
                });
                batch.forEach(item => {
                    if (seen.has(item.key)) return;
                    queued.delete(item.key);
                    paint(item.key, false);
                });
            })
            .catch(() => {
                batch.forEach(item => {
                    queued.delete(item.key);
                    retry(item.key);
                });
            });
        if (pending.length) scheduleFlush();
    }, 250);
}

function renderedSizeOk(element, rect) {
    const box = rect || element.getBoundingClientRect();
    return bigEnoughToCheck(box.width, box.height);
}

// Needs the on-device model: without it nothing could ever be cleared.
function strictMode() {
    return filteringActive() && !siteListed && Boolean(settings && settings.blurUntilChecked && settings.aiBlur !== false);
}

function enqueue(element, rect) {
    if (!filteringActive() || shouldSkipBlur(element)) return;

    if (siteListed) {
        // Covered by the site-wide CSS rule in the main document; shadow DOM needs the class.
        if (element.getRootNode() !== document) applyBlur(element);
        return;
    }
    if (!renderedSizeOk(element, rect)) {
        // Too small to matter: no pending blur on icons and avatars.
        markChecked(element);
        return;
    }

    if (needsSecondFrame(element.tagName, Boolean(element.poster))) {
        watchVideo(element);
        return;
    }

    const key = mediaKey(element);
    if (!key) return;
    if (decided.has(key)) {
        if (decided.get(key)) applyBlur(element);
        else markChecked(element);
        return;
    }
    if (queued.has(key)) {
        remember(key, element);
        return;
    }
    const payload = mediaPayload(element, key);
    if (planMedia({ tag: element.tagName, siteListed, url: payload }) !== 'classify' || urlLooksLikeCaptcha(key)) {
        // Can't be checked, so "blur until checked" mustn't hold it back forever.
        markChecked(element);
        return;
    }

    remember(key, element);
    queued.add(key);
    pending.push({ key, payload });
    scheduleFlush();
}

// true (flagged), false (clean) or null (the check failed: never counted as clean).
function classifyOne(payload) {
    return sendMessage({ action: 'CLASSIFY_URLS', urls: [payload] })
        .then(response => {
            const result = response && response.results && response.results[0];
            if (!result || result.error) return null;
            return Boolean(result.nsfw);
        })
        .catch(() => null);
}

// Blur a video only when two frames taken a moment apart are both flagged.
// Returns true (flagged), false (looked clean) or null (frames can't be read).
async function checkVideoFrames(video) {
    const first = captureVideoFrame(video);
    if (!first) return null;
    const firstVerdict = await classifyOne(first);
    if (firstVerdict !== true) return firstVerdict;
    await new Promise(resolve => setTimeout(resolve, SECOND_FRAME_DELAY_MS));
    const second = captureVideoFrame(video);
    if (!second || !filteringActive()) return null;
    return classifyOne(second);
}

// Live video changes, so a playing video that looked fine is checked again now and then.
async function watchVideo(video) {
    if (video.dataset.nsfwVideoCheck === '1') return;
    video.dataset.nsfwVideoCheck = '1';
    try {
        let unreadable = 0;
        for (let attempt = 0; attempt <= MAX_VIDEO_RECHECKS; attempt += 1) {
            if (!video.isConnected || !filteringActive() || video.dataset.nsfwRevealed === '1') return;
            const verdict = await checkVideoFrames(video);
            if (verdict === true) {
                applyBlur(video);
                return;
            }
            if (verdict === null) {
                // Frames that can't be read (another site's video, a failed check): tried twice
                // more, then let go like an image, so "blur until checked" doesn't hold it for good.
                unreadable += 1;
                if (unreadable > MAX_RETRIES) {
                    markChecked(video);
                    return;
                }
                attempt -= 1;
                await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * unreadable));
                continue;
            }
            markChecked(video);
            if (video.paused || video.ended) return;
            await new Promise(resolve => setTimeout(resolve, videoRecheckDelayMs(attempt)));
        }
    } finally {
        delete video.dataset.nsfwVideoCheck;
    }
}

function onVideoPlay(event) {
    const video = event.target;
    // Videos with a poster are first judged by the poster; once playing, their frames are checked too.
    if (video && video.tagName === 'VIDEO' && !siteListed && filteringActive()) {
        if (!shouldSkipBlur(video) && renderedSizeOk(video)) watchVideo(video);
    }
}

function readyToScan(element) {
    const tag = element.tagName;
    if (tag === 'IMG') {
        if (!element.complete) {
            // On filtered sites it's watched (and blurred by CSS) right away; once loaded it's
            // looked at again so icons can still be let through.
            element.addEventListener('load', () => {
                observer.unobserve(element);
                delete element.dataset.nsfwWatch;
                consider(element);
            }, { once: true });
            return siteListed;
        }
        if (element.naturalWidth && (element.naturalWidth < MIN_IMAGE_SIZE || element.naturalHeight < MIN_IMAGE_SIZE)) {
            markSkip(element);
            return false;
        }
        return element.naturalWidth > 0 || siteListed;
    }
    if (tag === 'VIDEO') {
        if (siteListed || element.poster) return true;
        if (element.readyState >= 2 && element.videoWidth >= MIN_IMAGE_SIZE) return true;
        element.addEventListener('loadeddata', () => consider(element), { once: true });
        return false;
    }
    return false;
}

function consider(element) {
    if (!element || !element.dataset || element.dataset.nsfwWatch === '1') return;
    if (shouldSkipBlur(element)) {
        if ((siteListed || strictMode()) && looksLikeCaptcha(element)) markSkip(element);
        return;
    }
    if (!readyToScan(element)) return;
    element.dataset.nsfwWatch = '1';
    observer.observe(element);
}

const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
        if (entry.isIntersecting) enqueue(entry.target, entry.boundingClientRect);
    });
}, { rootMargin: '240px' });

function attachShadow(root) {
    // Already set up: just look at it again (a rescan after settings changed).
    if (shadowRoots.has(root)) {
        scan(root);
        return;
    }
    shadowRoots.add(root);
    const style = document.createElement('style');
    style.textContent = SHADOW_CSS;
    root.appendChild(style);
    domWatcher.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'poster', 'srcset'] });
    scan(root);
}

// Open shadow roots (web components) are scanned too; closed ones can't be reached.
function findShadowRoots(root) {
    const start = root.nodeType === 1 ? root : root.firstElementChild;
    if (!start) return;
    if (start.shadowRoot) attachShadow(start.shadowRoot);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode();
    while (node) {
        if (node.shadowRoot) attachShadow(node.shadowRoot);
        node = walker.nextNode();
    }
}

function scan(root) {
    const scope = root && root.querySelectorAll ? root : document;
    if (scope.tagName && MEDIA_TAG.test(scope.tagName)) consider(scope);
    scope.querySelectorAll(MEDIA_SELECTOR).forEach(consider);
    if (domWatcher) findShadowRoots(scope);
}

// ---- CSS background images (thumbnails drawn as backgrounds), on filtered sites only ----

// Elements looked at per slice; the walk continues in the next slice, so long pages are
// covered without one long freeze.
const BG_SLICE = 400;
const BG_TEXT_LIMIT = 80;
let bgQueue = new Set();
let bgTimer = null;
let bgJobs = [];
let bgRunning = false;

function hasBackgroundImage(element) {
    const image = getComputedStyle(element).backgroundImage;
    return Boolean(image) && image !== 'none' && image.includes('url(');
}

// A picture, not a section of the page: no controls inside and hardly any text. Blurring a
// wrapper would blur everything in it.
function backgroundLooksLikePicture(node) {
    if (node.matches(INTERACTIVE) || node.querySelector(INTERACTIVE)) return false;
    if ((node.textContent || '').trim().length > BG_TEXT_LIMIT) return false;
    return !looksLikeCaptcha(node);
}

function considerBackground(node) {
    if (MEDIA_TAG.test(node.tagName) || node === document.documentElement || node === document.body) return;
    if (!node.dataset) return;
    if (node.dataset.nsfwBg === '1') {
        // Checked again: a box can fill with text and buttons after it was marked (a page still
        // streaming in), or lose its picture.
        if (!hasBackgroundImage(node) || !backgroundLooksLikePicture(node)) {
            delete node.dataset.nsfwBg;
            // Pictures inside it were skipped while it was marked.
            queueBackgroundScan(node);
        }
        return;
    }
    if (!hasBackgroundImage(node)) return;
    const rect = node.getBoundingClientRect();
    // Big enough to be a picture, and not inside one that's already blurred.
    if (!bigEnoughToCheck(rect.width, rect.height)) return;
    if (node.parentElement && node.parentElement.closest('[data-nsfw-bg]')) return;
    if (backgroundLooksLikePicture(node)) node.dataset.nsfwBg = '1';
}

function runBackgroundJobs() {
    if (bgRunning) return;
    bgRunning = true;
    const step = () => {
        if (!siteWideBlur()) {
            bgJobs = [];
            bgRunning = false;
            return;
        }
        let budget = BG_SLICE;
        while (budget > 0 && bgJobs.length) {
            const job = bgJobs[0];
            const node = job.next;
            if (!node) {
                bgJobs.shift();
                continue;
            }
            considerBackground(node);
            job.next = job.walker.nextNode();
            budget -= 1;
        }
        if (bgJobs.length) {
            (window.requestIdleCallback || setTimeout)(step, window.requestIdleCallback ? { timeout: 500 } : 16);
        } else {
            bgRunning = false;
        }
    };
    step();
}

function scanBackgrounds(root) {
    if (!siteWideBlur() || !root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    bgJobs.push({ walker, next: root.nodeType === 1 ? root : walker.nextNode() });
    runBackgroundJobs();
}

function queueBackgroundScan(root) {
    if (!siteWideBlur() || !root) return;
    bgQueue.add(root);
    if (bgTimer) return;
    bgTimer = setTimeout(() => {
        bgTimer = null;
        const roots = [...bgQueue];
        bgQueue = new Set();
        // A whole-document scan covers everything else queued.
        if (roots.includes(document)) {
            bgJobs = [];
            scanBackgrounds(document.documentElement);
            return;
        }
        roots.forEach(item => {
            if (item.isConnected) scanBackgrounds(item);
        });
    }, 200);
}

// Style and class changes are watched only on pages where backgrounds are blurred (filtered
// and "All media" sites), with their own observer, so other pages pay nothing for them.
let bgAttrWatcher = null;

function syncBackgroundWatcher() {
    const wanted = Boolean(domWatcher) && siteWideBlur();
    if (wanted && !bgAttrWatcher) {
        bgAttrWatcher = new MutationObserver(records => {
            records.forEach(record => {
                const target = record.target;
                // Our own class changes land on media or <html>, which are skipped here.
                if (target && target.nodeType === 1 && target !== document.documentElement && !MEDIA_TAG.test(target.tagName)) {
                    queueBackgroundElement(target);
                }
            });
        });
        bgAttrWatcher.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    } else if (!wanted && bgAttrWatcher) {
        bgAttrWatcher.disconnect();
        bgAttrWatcher = null;
    }
}

let bgElements = new Set();
let bgElementTimer = null;

// Style and class changes are frequent, so each changed element is checked once, batched.
function queueBackgroundElement(element) {
    bgElements.add(element);
    if (bgElementTimer) return;
    bgElementTimer = setTimeout(() => {
        bgElementTimer = null;
        const elements = [...bgElements];
        bgElements = new Set();
        if (!siteWideBlur()) return;
        elements.forEach(element => {
            if (element.isConnected) considerBackground(element);
        });
    }, 250);
}

function siteWideBlur() {
    return filteringActive() && siteListed;
}

function syncAppearance() {
    if (!settings) return;
    const root = document.documentElement;
    root.style.setProperty('--blur-intensity', `${settings.blurIntensity}px`);
    root.classList.toggle('nsfw-site', siteWideBlur());
    root.classList.toggle('nsfw-strict', strictMode());
    syncBackgroundWatcher();
    if (!filteringActive()) {
        forEachMedia(clearUnlessKept);
    }
    syncDisguise();
}

// Captcha widgets often live on a big host's path (google.com/recaptcha), so check the full URL.
// A frame's address doesn't change without a new document, so this is worked out once.
let captchaPage = null;
function isCaptchaPage() {
    if (captchaPage === null) {
        captchaPage = hostLooksLikeCaptcha(location.hostname) || (window !== window.top && urlLooksLikeCaptcha(location.href));
    }
    return captchaPage;
}

// Blur is switched on at all, even if this site is set to Off: media blurred by hand there
// ("Blur this") still reveals with a click, peeks, and Alt+click blurs it again.
function blurSwitchOn() {
    if (captchaFrame || isCaptchaPage()) return false;
    return Boolean(settings && settings.enabled && settings.blurEnabled);
}

function filteringActive() {
    if (captchaFrame || isCaptchaPage()) return false;
    return Boolean(settings && settings.enabled && settings.blurEnabled && blurAllowed);
}

function forEachMedia(callback) {
    document.querySelectorAll(MEDIA_SELECTOR).forEach(callback);
    shadowRoots.forEach(root => {
        if (!root.host || !root.host.isConnected) {
            shadowRoots.delete(root);
            return;
        }
        root.querySelectorAll(MEDIA_SELECTOR).forEach(callback);
    });
}

function rescan() {
    forEachMedia(element => {
        observer.unobserve(element);
        delete element.dataset.nsfwWatch;
        delete element.dataset.nsfwChecked;
        clearUnlessKept(element);
    });
    decided.clear();
    queued.clear();
    retries.clear();
    elementsByKey.clear();
    pending.length = 0;
    if (filteringActive()) scan(document);
    queueBackgroundScan(document);
}

function onMutations(mutations) {
    if (!filteringActive()) return;
    mutations.forEach(mutation => {
        mutation.addedNodes.forEach(node => {
            if (node.nodeType === 1) {
                scan(node);
                queueBackgroundScan(node);
            }
        });
        const target = mutation.target;
        // New content inside a marked background box: check the box is still just a picture.
        if (mutation.type === 'childList' && mutation.addedNodes.length && siteWideBlur() && target && target.closest) {
            const box = target.closest('[data-nsfw-bg]');
            if (box) queueBackgroundElement(box);
        }
        if (mutation.type === 'attributes' && target && MEDIA_TAG.test(target.tagName)) {
            // New media in the same element: an earlier reveal or verdict doesn't carry over.
            delete target.dataset.nsfwRevealed;
            delete target.dataset.nsfwSkip;
            delete target.dataset.nsfwWatch;
            delete target.dataset.nsfwChecked;
            delete target.dataset.nsfwManual;
            captchaCache.delete(target);
            observer.unobserve(target);
            clearBlur(target);
            consider(target);
        }
    });
}

function watchDom() {
    if (domWatcher) return;
    domWatcher = new MutationObserver(onMutations);
    // Runs after this function returns, once domWatcher is set.
    setTimeout(syncBackgroundWatcher, 0);
    domWatcher.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'poster', 'srcset']
    });
    document.addEventListener('click', onClick, true);
    document.addEventListener('playing', onVideoPlay, true);
    // Scrubbing a paused video (a hover preview, say) shows new frames too.
    document.addEventListener('seeked', onVideoPlay, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerup', endPeek, true);
    document.addEventListener('pointercancel', endPeek, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    // A shadow root attached after an element is inserted produces no mutation we can see, so
    // look for new ones again once the page has parsed, loaded, and settled.
    const lookForShadowRoots = () => {
        if (filteringActive()) findShadowRoots(document);
        // Stylesheets have loaded by now, so background images are known.
        queueBackgroundScan(document);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lookForShadowRoots, { once: true });
    window.addEventListener('load', () => {
        lookForShadowRoots();
        setTimeout(lookForShadowRoots, 2000);
    }, { once: true });
}

// ---- Tab disguise: a filtered site shows as a plain "New Tab" in the tab strip ----

function disguiseTitle() {
    return (settings && settings.disguiseTitle) || DISGUISE_TITLE;
}

function disguiseWanted() {
    return window === window.top && Boolean(settings && settings.enabled && settings.disguiseTabs && settings.listed);
}

function applyDisguise() {
    if (document.title !== disguiseTitle()) document.title = disguiseTitle();
    const head = document.head || document.documentElement;
    let icon = document.querySelector('link[data-nsfw-icon]');
    if (!icon) {
        icon = document.createElement('link');
        icon.rel = 'icon';
        icon.dataset.nsfwIcon = '1';
    }
    const href = DISGUISE_ICONS[settings.disguiseIcon] || DISGUISE_ICONS.blank;
    if (icon.getAttribute('href') !== href) icon.setAttribute('href', href);
    document.querySelectorAll('link[rel~="icon"]:not([data-nsfw-icon])').forEach(link => {
        link.dataset.nsfwOrigRel = link.rel;
        link.rel = 'nsfw-hidden-icon';
    });
    if (head.lastElementChild !== icon) head.appendChild(icon);
}

// Only <head> matters (title and icons). Until it exists, watch the root for it to appear.
function observeHead() {
    disguise.observer.disconnect();
    if (document.head) {
        disguise.observer.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['rel', 'href'] });
    }
    disguise.observer.observe(document.documentElement, { childList: true });
}

function syncDisguise() {
    if (disguiseWanted()) {
        if (!disguise) {
            disguise = {
                title: document.title,
                queued: false,
                watchingHead: Boolean(document.head),
                observer: new MutationObserver(() => {
                    if (disguise.queued) return;
                    disguise.queued = true;
                    queueMicrotask(() => {
                        if (!disguise) return;
                        disguise.queued = false;
                        // Remember the page's own title so it comes back when disguise is turned off.
                        if (document.title !== disguiseTitle()) disguise.title = document.title;
                        if (document.head && !disguise.watchingHead) {
                            disguise.watchingHead = true;
                            observeHead();
                        }
                        applyDisguise();
                    });
                })
            };
            observeHead();
        }
        applyDisguise();
    } else if (disguise) {
        disguise.observer.disconnect();
        document.querySelectorAll('link[data-nsfw-icon]').forEach(link => link.remove());
        document.querySelectorAll('link[data-nsfw-orig-rel]').forEach(link => {
            link.rel = link.dataset.nsfwOrigRel;
            delete link.dataset.nsfwOrigRel;
        });
        if (disguise.title) document.title = disguise.title;
        disguise = null;
    }
}

function applySiteStatus(response, options = {}) {
    if (!response || response.error) return;
    settings = response;
    captchaFrame = Boolean(response.captchaFrame) || isCaptchaPage();
    // "Always blur" sites are blurred like filtered ones; only their history is left alone.
    siteListed = (Boolean(response.listed) || Boolean(response.alwaysBlur)) && !captchaFrame;
    blurAllowed = !response.blurDisabled;
    syncAppearance();
    if (captchaFrame) {
        forEachMedia(clearBlur);
        return;
    }
    if (options.rescan !== false) rescan();
}

function refreshStatus(options) {
    return sendMessage({ action: 'GET_SITE_STATUS', hostname: location.hostname })
        .then(response => applySiteStatus(response, options))
        .catch(() => {});
}

function start() {
    refreshStatus().then(() => {
        watchDom();
        // At document_start the body isn't parsed yet; pick up anything that arrived before the observer.
        if (filteringActive()) scan(document);
    });

    // The service worker says when settings change; extension storage isn't readable from pages.
    // Cosmetic changes (blur strength) update the page without scanning it again.
    chrome.runtime.onMessage.addListener((message, sender) => {
        if (!message || sender.id !== chrome.runtime.id) return;
        if (message.action === 'SETTINGS_CHANGED') refreshStatus({ rescan: Boolean(message.rescan) });
        if (message.action === 'REBLUR' && contextTarget) reblur(contextTarget);
    });
}

function frameCanRun() {
    if (location.protocol === 'http:' || location.protocol === 'https:') return true;
    // about:blank / about:srcdoc frames inherit their parent's origin and often hold ad media.
    return location.protocol === 'about:' && location.origin !== 'null';
}

// The script can be injected into a tab that already has it (blur turned on while the tab was
// open). Only a copy whose extension context is still alive counts; after an update the old
// copy is orphaned and the new one takes over.
function alreadyRunning() {
    const previous = window.__nsfwSafeHistory;
    try {
        return Boolean(previous && previous.alive());
    } catch (error) {
        return false;
    }
}

if (frameCanRun() && !alreadyRunning()) {
    window.__nsfwSafeHistory = {
        alive: () => {
            try {
                return Boolean(chrome.runtime && chrome.runtime.id);
            } catch (error) {
                return false;
            }
        }
    };
    start();
}
