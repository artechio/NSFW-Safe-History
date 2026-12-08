const { hostLooksLikeCaptcha, urlLooksLikeCaptcha, elementLooksLikeCaptcha } = require('./lib/captcha');
const { planMedia, needsSecondFrame, bigEnoughToCheck, videoRecheckDelayMs } = require('./lib/mediaPolicy');
const { SETTINGS_KEY, blurSettingsChanged } = require('./lib/settings');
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
const BLANK_ICON = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const SHADOW_CSS = 'img.nsfw-blur,video.nsfw-blur{filter:blur(var(--blur-intensity,20px))!important;cursor:pointer}';

const elementsByKey = new Map();
const queued = new Set();
const decided = new LruCache(1000);
const retries = new Map();
const shadowRoots = new WeakSet();
const pending = [];
let settings = null;
let siteListed = false;
let blurAllowed = false;
let captchaFrame = false;
let flushTimer = null;
let domWatcher = null;
let disguise = null;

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
    if (key.startsWith('blob:') || saveData()) return '';
    return key;
}

function shouldSkipBlur(element) {
    if (captchaFrame || !element) return true;
    if (element.dataset.nsfwSkip === '1') return true;
    if (elementLooksLikeCaptcha(element)) return true;
    if (urlLooksLikeCaptcha(element.src || element.currentSrc || '')) return true;
    return false;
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
    if (!element || !element.tagName || !MEDIA_TAG.test(element.tagName)) return false;
    if (element.classList.contains('nsfw-blur')) return true;
    return siteWideBlur() && element.dataset.nsfwRevealed !== '1' && element.dataset.nsfwSkip !== '1'
        && element.getRootNode() === document;
}

function reveal(element) {
    element.dataset.nsfwRevealed = '1';
    clearBlur(element);
}

// One listener for the whole page: the first click on blurred media reveals it, later clicks
// go through to the page as normal.
function blurredTarget(event) {
    for (const node of event.composedPath()) {
        if (isBlurred(node)) return node;
        if (node === document.body) break;
    }
    // Media under a link or overlay: look at what sits under the pointer.
    if (typeof event.clientX !== 'number') return null;
    return document.elementsFromPoint(event.clientX, event.clientY).slice(0, 6).find(isBlurred) || null;
}

function onClick(event) {
    if (!filteringActive() || event.button !== 0) return;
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
        if (nsfw) applyBlur(element);
        else clearBlur(element);
    });
}

// A failed batch (service worker restart, timeout) is tried again a couple of times.
function retry(key) {
    const elements = elementsByKey.get(key);
    elementsByKey.delete(key);
    const count = (retries.get(key) || 0) + 1;
    retries.set(key, count);
    if (!elements || count > MAX_RETRIES) return;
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
        const keyByPayload = new Map(batch.map(item => [item.payload, item.key]));
        sendMessage({ action: 'CLASSIFY_URLS', urls: batch.map(item => item.payload) })
            .then(response => {
                if (!response || response.error || !Array.isArray(response.results)) throw new Error('No result');
                const seen = new Set();
                response.results.forEach(result => {
                    const key = keyByPayload.get(result.url);
                    if (key === undefined) return;
                    seen.add(key);
                    queued.delete(key);
                    paint(key, Boolean(result.nsfw));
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

function renderedSizeOk(element) {
    const rect = element.getBoundingClientRect();
    return bigEnoughToCheck(rect.width, rect.height);
}

function enqueue(element) {
    if (!filteringActive() || shouldSkipBlur(element)) return;

    if (siteListed) {
        // Covered by the site-wide CSS rule in the main document; shadow DOM needs the class.
        if (element.getRootNode() !== document) applyBlur(element);
        return;
    }
    if (!renderedSizeOk(element)) return;

    if (needsSecondFrame(element.tagName, Boolean(element.poster))) {
        watchVideo(element);
        return;
    }

    const key = mediaKey(element);
    if (!key) return;
    if (decided.has(key)) {
        if (decided.get(key)) applyBlur(element);
        return;
    }
    if (queued.has(key)) {
        remember(key, element);
        return;
    }
    const payload = mediaPayload(element, key);
    if (planMedia({ tag: element.tagName, siteListed, url: payload }) !== 'classify') return;
    if (urlLooksLikeCaptcha(key)) return;

    remember(key, element);
    queued.add(key);
    pending.push({ key, payload });
    scheduleFlush();
}

function classifyOne(payload) {
    return sendMessage({ action: 'CLASSIFY_URLS', urls: [payload] })
        .then(response => Boolean(response && response.results && response.results[0] && response.results[0].nsfw))
        .catch(() => false);
}

// Blur a video only when two frames taken a moment apart are both flagged.
async function checkVideoFrames(video) {
    const first = captureVideoFrame(video);
    if (!first || !(await classifyOne(first))) return false;
    await new Promise(resolve => setTimeout(resolve, SECOND_FRAME_DELAY_MS));
    const second = captureVideoFrame(video);
    if (!second || !filteringActive()) return false;
    return classifyOne(second);
}

// Live video changes, so a playing video that looked fine is checked again now and then.
async function watchVideo(video) {
    if (video.dataset.nsfwVideoCheck === '1') return;
    video.dataset.nsfwVideoCheck = '1';
    try {
        for (let attempt = 0; attempt <= MAX_VIDEO_RECHECKS; attempt += 1) {
            if (!video.isConnected || !filteringActive() || video.dataset.nsfwRevealed === '1') return;
            if (await checkVideoFrames(video)) {
                applyBlur(video);
                return;
            }
            if (video.paused || video.ended) return;
            await new Promise(resolve => setTimeout(resolve, videoRecheckDelayMs(attempt)));
        }
    } finally {
        delete video.dataset.nsfwVideoCheck;
    }
}

function onVideoPlay(event) {
    const video = event.target;
    if (video && video.tagName === 'VIDEO' && !siteListed && filteringActive() && !video.poster) {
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
        if (siteListed && elementLooksLikeCaptcha(element)) markSkip(element);
        return;
    }
    if (!readyToScan(element)) return;
    element.dataset.nsfwWatch = '1';
    observer.observe(element);
}

const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
        if (entry.isIntersecting) enqueue(entry.target);
    });
}, { rootMargin: '240px' });

function attachShadow(root) {
    if (shadowRoots.has(root)) return;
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

function siteWideBlur() {
    return filteringActive() && siteListed;
}

function syncAppearance() {
    if (!settings) return;
    const root = document.documentElement;
    root.style.setProperty('--blur-intensity', `${settings.blurIntensity}px`);
    root.classList.toggle('nsfw-site', siteWideBlur());
    if (!filteringActive()) {
        document.querySelectorAll('.nsfw-blur').forEach(clearBlur);
    }
    syncDisguise();
}

// Captcha widgets often live on a big host's path (google.com/recaptcha), so check the full URL.
function isCaptchaPage() {
    return hostLooksLikeCaptcha(location.hostname) || (window !== window.top && urlLooksLikeCaptcha(location.href));
}

function filteringActive() {
    if (captchaFrame || isCaptchaPage()) return false;
    return Boolean(settings && settings.enabled && settings.blurEnabled && blurAllowed);
}

function forEachMedia(callback) {
    document.querySelectorAll(MEDIA_SELECTOR).forEach(callback);
}

function rescan() {
    forEachMedia(element => {
        observer.unobserve(element);
        delete element.dataset.nsfwWatch;
        clearBlur(element);
    });
    decided.clear();
    queued.clear();
    retries.clear();
    elementsByKey.clear();
    pending.length = 0;
    if (filteringActive()) scan(document);
}

function onMutations(mutations) {
    if (!filteringActive()) return;
    mutations.forEach(mutation => {
        mutation.addedNodes.forEach(node => {
            if (node.nodeType === 1) scan(node);
        });
        const target = mutation.target;
        if (mutation.type === 'attributes' && target && MEDIA_TAG.test(target.tagName)) {
            // New media in the same element: an earlier reveal or verdict doesn't carry over.
            delete target.dataset.nsfwRevealed;
            delete target.dataset.nsfwSkip;
            delete target.dataset.nsfwWatch;
            observer.unobserve(target);
            clearBlur(target);
            consider(target);
        }
    });
}

function watchDom() {
    if (domWatcher) return;
    domWatcher = new MutationObserver(onMutations);
    domWatcher.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'poster', 'srcset']
    });
    document.addEventListener('click', onClick, true);
    document.addEventListener('playing', onVideoPlay, true);
    // A shadow root attached after an element is inserted produces no mutation we can see, so
    // look for new ones again once the page has parsed, loaded, and settled.
    const lookForShadowRoots = () => {
        if (filteringActive()) findShadowRoots(document);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lookForShadowRoots, { once: true });
    window.addEventListener('load', () => {
        lookForShadowRoots();
        setTimeout(lookForShadowRoots, 2000);
    }, { once: true });
}

// ---- Tab disguise: a filtered site shows as a plain "New Tab" in the tab strip ----

function disguiseWanted() {
    return window === window.top && Boolean(settings && settings.enabled && settings.disguiseTabs && settings.listed);
}

function applyDisguise() {
    if (document.title !== 'New Tab') document.title = 'New Tab';
    const head = document.head || document.documentElement;
    let icon = document.querySelector('link[data-nsfw-icon]');
    if (!icon) {
        icon = document.createElement('link');
        icon.rel = 'icon';
        icon.href = BLANK_ICON;
        icon.dataset.nsfwIcon = '1';
    }
    document.querySelectorAll('link[rel~="icon"]:not([data-nsfw-icon])').forEach(link => {
        link.dataset.nsfwOrigRel = link.rel;
        link.rel = 'nsfw-hidden-icon';
    });
    if (head.lastElementChild !== icon) head.appendChild(icon);
}

function syncDisguise() {
    if (disguiseWanted()) {
        if (!disguise) {
            disguise = {
                title: document.title,
                queued: false,
                observer: new MutationObserver(() => {
                    if (disguise.queued) return;
                    disguise.queued = true;
                    queueMicrotask(() => {
                        if (!disguise) return;
                        disguise.queued = false;
                        // Remember the page's own title so it comes back when disguise is turned off.
                        if (document.title !== 'New Tab') disguise.title = document.title;
                        applyDisguise();
                    });
                })
            };
            disguise.observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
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

function applySiteStatus(response) {
    if (!response || response.error) return;
    settings = response;
    captchaFrame = Boolean(response.captchaFrame) || isCaptchaPage();
    siteListed = Boolean(response.listed) && !captchaFrame;
    blurAllowed = !response.inExcluded && !response.blurDisabled;
    syncAppearance();
    if (captchaFrame) {
        document.querySelectorAll('.nsfw-blur').forEach(clearBlur);
        return;
    }
    rescan();
}

function refreshStatus() {
    return sendMessage({ action: 'GET_SITE_STATUS', hostname: location.hostname })
        .then(applySiteStatus)
        .catch(() => {});
}

function start() {
    refreshStatus().then(() => {
        watchDom();
        // At document_start the body isn't parsed yet; pick up anything that arrived before the observer.
        if (filteringActive()) scan(document);
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes[SETTINGS_KEY]) return;
        const { oldValue, newValue } = changes[SETTINGS_KEY];
        if (blurSettingsChanged(oldValue, newValue)) {
            refreshStatus();
        } else if (settings && newValue) {
            // Intensity and other cosmetic changes don't need the page to be scanned again.
            settings = { ...settings, ...newValue };
            syncAppearance();
        }
    });
}

function frameCanRun() {
    if (location.protocol === 'http:' || location.protocol === 'https:') return true;
    // about:blank / about:srcdoc frames inherit their parent's origin and often hold ad media.
    return location.protocol === 'about:' && location.origin !== 'null';
}

if (frameCanRun()) {
    start();
}
