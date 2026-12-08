const { parseHosts, hostMatches, isExcluded, BLOCKLIST_URL, BLOCKLIST_INTERVAL_MS } = require('./lib/domains');
const { SETTINGS_KEY, normalizeSettings, historyScanStart, normalizeCleanRange } = require('./lib/settings');
const { isNsfwPrediction } = require('./lib/scores');
const { readDomains, writeDomains } = require('./lib/blocklistDb');
const { hostLooksLikeCaptcha, urlLooksLikeCaptcha } = require('./lib/captcha');
const { LruCache } = require('./lib/lru');
const { exportSettings, parseBackup } = require('./lib/backup');
const { STATS_KEY, normalizeStats, addRemoved } = require('./lib/stats');

const MAX_CONCURRENT = 2;
const CLASSIFY_TIMEOUT_MS = 25000;
const OFFSCREEN_IDLE_MINUTES = 5;
const HISTORY_CHUNK_MS = 7 * 24 * 60 * 60 * 1000;
const IMAGE_CACHE_LIMIT = 600;
const SWEEP_DELAY_MS = 1500;
const SWEEP_KEY = 'sweepByTab';
const BADGE_COLOR = '#16a34a';
const BADGE_OFF_COLOR = '#6b7280';
const HISTORY_SEARCH_QUERIES = ['', 'porn', 'xxx', 'pornhub', 'xvideos', 'xnxx', 'onlyfans', 'hentai', 'nsfw'];
const ISSUE_URL = 'https://github.com/artechio/NSFW-Safe-History/issues/new';

// Messages content scripts may send. Everything else must come from the extension's own pages.
const CONTENT_ACTIONS = new Set(['GET_SITE_STATUS', 'CLASSIFY_URLS']);

let settingsCache = null;
let settingsLoad = null;
let domainSet = new Set();
let customSet = new Set();
let blurOffSet = new Set();
let blocklistReady = null;
let blocklistLoaded = false;
const pendingVisits = [];

let offscreenCreating = null;
let running = 0;
const waiters = [];
const imageCache = new LruCache(IMAGE_CACHE_LIMIT);
let statsWrite = Promise.resolve();
let sweepWrite = Promise.resolve();
let downloadsWatched = false;

// Settings live in local storage only. Up to 2.1 they were in sync storage, which sent the
// user's own site lists to their browser account; the first read moves them over.
function loadStoredSettings() {
    if (!settingsLoad) {
        settingsLoad = (async () => {
            const local = await chrome.storage.local.get(SETTINGS_KEY);
            if (local[SETTINGS_KEY]) return normalizeSettings(local[SETTINGS_KEY]);
            const synced = await chrome.storage.sync.get(null).catch(() => ({}));
            const migrated = normalizeSettings(synced);
            await chrome.storage.local.set({ [SETTINGS_KEY]: migrated });
            if (Object.keys(synced || {}).length) await chrome.storage.sync.clear().catch(() => {});
            return migrated;
        })().finally(() => {
            settingsLoad = null;
        });
    }
    return settingsLoad;
}

function getSettings() {
    if (settingsCache) return Promise.resolve(settingsCache);
    return loadStoredSettings().then(settings => {
        applySettings(settings);
        return settings;
    });
}

function saveSettings(partial) {
    return getSettings().then(current => {
        const next = normalizeSettings({ ...current, ...partial });
        return chrome.storage.local.set({ [SETTINGS_KEY]: next }).then(() => {
            applySettings(next);
            return next;
        });
    });
}

function applySettings(settings) {
    settingsCache = settings;
    customSet = new Set(settings.customDomains);
    blurOffSet = new Set(settings.blurDisabledSites);
}

function hostnameOf(url) {
    try {
        return new URL(url).hostname;
    } catch (error) {
        return '';
    }
}

function originOf(url) {
    try {
        const parsed = new URL(url);
        return /^https?:$/.test(parsed.protocol) ? parsed.origin : '';
    } catch (error) {
        return '';
    }
}

function isWebUrl(url) {
    return /^https?:/i.test(url || '');
}

function isInBlocklist(hostname) {
    return hostMatches(hostname, domainSet);
}

function isIncluded(hostname) {
    return hostMatches(hostname, customSet);
}

function isListed(hostname) {
    return isInBlocklist(hostname) || isIncluded(hostname);
}

function isBlurDisabled(hostname) {
    return hostMatches(hostname, blurOffSet);
}

function siteIsProtected(hostname, settings) {
    if (!hostname) return false;
    if (isExcluded(hostname, settings.excludedSites)) return false;
    return isListed(hostname);
}

function urlIsProtected(url, settings) {
    return isWebUrl(url) && siteIsProtected(hostnameOf(url), settings);
}

function shouldCleanHistoryItem(item, settings) {
    return Boolean(item && item.url) && urlIsProtected(item.url, settings);
}

async function hasPermission(permission) {
    try {
        return await chrome.permissions.contains({ permissions: [permission] });
    } catch (error) {
        return false;
    }
}

async function getCapabilities() {
    const [downloads, browsingData] = await Promise.all([hasPermission('downloads'), hasPermission('browsingData')]);
    return {
        aiBlur: Boolean(chrome.offscreen),
        shortcuts: Boolean(chrome.commands),
        contextMenus: Boolean(chrome.contextMenus),
        permissions: { downloads, browsingData }
    };
}

async function pruneExcludedSites() {
    const settings = await getSettings();
    if (!settings.excludedSites.length || !domainSet.size) return settings;
    const pruned = settings.excludedSites.filter(site => isInBlocklist(site));
    if (pruned.length === settings.excludedSites.length) return settings;
    return saveSettings({ excludedSites: pruned });
}

async function bumpDeleted(count, options = {}) {
    const amount = Number(count) || 0;
    if (options.isClear) {
        await chrome.storage.session.set({ lastClearDeleted: amount, lastClearAt: Date.now() });
    }
    if (amount > 0) await recordRemoved(amount);
}

function recordRemoved(amount) {
    statsWrite = statsWrite.then(async () => {
        const stored = await chrome.storage.local.get([STATS_KEY]);
        await chrome.storage.local.set({ [STATS_KEY]: addRemoved(stored[STATS_KEY], amount, Date.now()) });
    }).catch(error => console.warn('Stats update failed', error));
    return statsWrite;
}

async function getStats() {
    const stored = await chrome.storage.local.get([STATS_KEY]);
    return normalizeStats(stored[STATS_KEY], Date.now());
}

async function deleteHistoryUrl(url) {
    await chrome.history.deleteUrl({ url });
    return true;
}

async function handleVisit(item) {
    if (!item || !item.url || !blocklistLoaded) return;
    const settings = await getSettings();
    if (!settings.enabled || !settings.autoDeleteHistory) return;
    if (shouldCleanHistoryItem(item, settings)) {
        await deleteHistoryUrl(item.url);
        await bumpDeleted(1);
    }
}

function loadBundledBlocklist() {
    return fetch(chrome.runtime.getURL('assets/blocklist.txt'))
        .then(response => response.text())
        .then(parseHosts);
}

async function refreshBlocklist(force) {
    const settings = await getSettings();
    let domains = await readDomains();

    if (!domains.length) {
        domains = await loadBundledBlocklist();
        if (domains.length) await writeDomains(domains);
    }

    const stale = Date.now() - settings.lastBlocklistUpdate > BLOCKLIST_INTERVAL_MS;
    if (force || stale || !settings.lastBlocklistUpdate) {
        try {
            const response = await fetch(BLOCKLIST_URL);
            if (response.ok) {
                const parsed = parseHosts(await response.text());
                if (parsed.length) {
                    domains = parsed;
                    await writeDomains(domains);
                    await saveSettings({ lastBlocklistUpdate: Date.now() });
                }
            }
        } catch (error) {
            console.warn('Blocklist update failed', error);
        }
    }

    domainSet = new Set(domains);
    await pruneExcludedSites();
    return domainSet.size;
}

function bootBlocklist() {
    if (!blocklistReady) {
        blocklistReady = refreshBlocklist(false).catch(error => {
            console.error('Blocklist load failed', error);
            domainSet = new Set();
        }).then(async () => {
            blocklistLoaded = true;
            const queued = pendingVisits.splice(0);
            for (const item of queued) {
                await handleVisit(item);
            }
        });
    }
    return blocklistReady;
}

// The offscreen document is reused across service-worker restarts so the model stays loaded;
// an alarm closes it after a few idle minutes.
async function ensureOffscreen() {
    if (offscreenCreating) return offscreenCreating;
    if (await chrome.offscreen.hasDocument()) return undefined;
    offscreenCreating = chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS', 'DOM_SCRAPING'],
        justification: 'Classify images with an on-device NSFW model'
    }).finally(() => {
        offscreenCreating = null;
    });
    return offscreenCreating;
}

function touchOffscreen() {
    chrome.alarms.create('closeOffscreen', { delayInMinutes: OFFSCREEN_IDLE_MINUTES });
}

async function closeOffscreen() {
    if (chrome.offscreen && await chrome.offscreen.hasDocument()) {
        await chrome.offscreen.closeDocument();
    }
}

function schedule(task) {
    return new Promise((resolve, reject) => {
        const run = () => {
            running += 1;
            task().then(resolve, reject).finally(() => {
                running -= 1;
                if (waiters.length) waiters.shift()();
            });
        };
        if (running < MAX_CONCURRENT) run();
        else waiters.push(run);
    });
}

function sendToOffscreen(url) {
    return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ target: 'offscreen', type: 'classify', url }, response => {
            const err = chrome.runtime.lastError;
            if (err) reject(new Error(err.message));
            else if (!response) reject(new Error('No response from classifier'));
            else if (response.error) reject(new Error(response.error));
            else resolve(response.predictions || []);
        });
    });
}

async function requestClassify(url) {
    await ensureOffscreen();
    touchOffscreen();
    let lastError = null;
    // A freshly created document may not be listening yet.
    for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
            return await Promise.race([
                sendToOffscreen(url),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Classification timed out')), CLASSIFY_TIMEOUT_MS))
            ]);
        } catch (error) {
            lastError = error;
            if (!/Receiving end does not exist|No response/i.test(error.message)) break;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
    }
    throw lastError || new Error('Classification failed');
}

async function classifyCached(url, threshold) {
    // Captured frames are unique data URLs; caching them would only push real entries out.
    const cacheable = !url.startsWith('data:');
    const key = `${threshold}|${url}`;
    if (cacheable && imageCache.has(key)) return imageCache.get(key);
    try {
        const predictions = await schedule(() => requestClassify(url));
        const nsfw = isNsfwPrediction(predictions, threshold);
        if (cacheable) imageCache.set(key, nsfw);
        return nsfw;
    } catch (error) {
        // Transient failures (timeouts, offscreen restarts) are not cached so the image can be retried.
        console.warn('Image classification failed', error);
        return false;
    }
}

async function classifyForTab(urls, sender) {
    await bootBlocklist();
    const settings = await getSettings();
    const pageUrl = sender && sender.tab && sender.tab.url;
    const hostname = hostnameOf(pageUrl);
    const list = [...new Set((urls || []).filter(url => typeof url === 'string' && (isWebUrl(url) || url.startsWith('data:image/'))))].slice(0, 12);
    const skip = () => ({ results: list.map(url => ({ url, nsfw: false })), skipped: true });

    if (!settings.enabled || !settings.blurEnabled || isExcluded(hostname, settings.excludedSites) || isBlurDisabled(hostname)) {
        return skip();
    }

    if (siteIsProtected(hostname, settings)) {
        return {
            results: list.map(url => ({ url, nsfw: !urlLooksLikeCaptcha(url) })),
            listed: true
        };
    }

    if (!chrome.offscreen) return skip();

    const results = await Promise.all(list.map(async url => {
        if (urlLooksLikeCaptcha(url)) return { url, nsfw: false };
        return { url, nsfw: await classifyCached(url, settings.nsfwThreshold) };
    }));
    return { results };
}

async function collectHistoryItems(startTime) {
    const seen = new Set();
    const collected = [];

    function take(items) {
        for (const item of items || []) {
            if (!item.url || seen.has(item.url)) continue;
            seen.add(item.url);
            collected.push(item);
        }
    }

    for (const text of HISTORY_SEARCH_QUERIES) {
        if (!text) continue;
        take(await chrome.history.search({ text, startTime, maxResults: 1000 }));
    }

    let endTime = Date.now();
    while (endTime > startTime) {
        const chunkStart = Math.max(startTime, endTime - HISTORY_CHUNK_MS);
        let pageEnd = endTime;

        for (let page = 0; page < 40; page += 1) {
            const items = await chrome.history.search({
                text: '',
                startTime: chunkStart,
                endTime: pageEnd,
                maxResults: 1000
            });
            if (!items || !items.length) break;

            let oldest = pageEnd;
            for (const item of items) {
                if (item.lastVisitTime && item.lastVisitTime < oldest) oldest = item.lastVisitTime;
            }
            take(items);

            if (items.length < 1000) break;
            pageEnd = oldest - 1;
            if (pageEnd < chunkStart) break;
        }

        endTime = chunkStart - 1;
    }

    return collected;
}

async function deleteAll(urls) {
    let deleted = 0;
    const batchSize = 25;
    for (let index = 0; index < urls.length; index += batchSize) {
        const results = await Promise.allSettled(urls.slice(index, index + batchSize).map(deleteHistoryUrl));
        deleted += results.filter(result => result.status === 'fulfilled').length;
    }
    return deleted;
}

async function clearMatchingHistory(range) {
    await bootBlocklist();
    const settings = await getSettings();
    const cleanRange = normalizeCleanRange(range || settings.lastCleanRange);
    const items = await collectHistoryItems(historyScanStart(cleanRange));
    const deleted = await deleteAll(items.filter(item => shouldCleanHistoryItem(item, settings)).map(item => item.url));

    await bumpDeleted(deleted, { isClear: true });
    await cleanDownloadList().catch(error => console.warn('Download cleanup failed', error));
    if (cleanRange !== settings.lastCleanRange) {
        await saveSettings({ lastCleanRange: cleanRange });
    }

    return deleted;
}

async function cleanSiteHistory(hostname) {
    const host = String(hostname || '').toLowerCase();
    if (!host) return 0;
    const hostSet = new Set([host]);
    const settings = await getSettings();
    const items = await chrome.history.search({ text: host, startTime: 0, maxResults: 10000 });
    const targets = (items || []).filter(item =>
        shouldCleanHistoryItem(item, settings) && hostMatches(hostnameOf(item.url), hostSet)
    );
    const deleted = await deleteAll(targets.map(item => item.url));
    if (deleted) await bumpDeleted(deleted);
    return deleted;
}

async function setSiteFilter(hostname, enabled) {
    await bootBlocklist();
    const host = String(hostname || '').toLowerCase();
    if (!host) throw new Error('No site to filter');
    const settings = await getSettings();
    const included = new Set(settings.customDomains);
    const excluded = new Set(settings.excludedSites);
    const inBlocklist = isInBlocklist(host);

    if (enabled) {
        excluded.delete(host);
        if (!inBlocklist) included.add(host);
    } else {
        included.delete(host);
        if (inBlocklist) excluded.add(host);
    }

    await saveSettings({ customDomains: [...included], excludedSites: [...excluded] });
    let deleted = 0;
    if (enabled && settings.enabled && settings.autoDeleteHistory) {
        deleted = await cleanSiteHistory(host).catch(error => {
            console.warn('Site history cleanup failed', error);
            return 0;
        });
    }
    const status = await getSiteStatus(host, host);
    return { ...status, deleted };
}

async function setSiteBlur(hostname, enabled) {
    const host = String(hostname || '').toLowerCase();
    if (!host) throw new Error('No site');
    const settings = await getSettings();
    // Drop the host and any parent entry that covers it, so turning blur back on always works.
    const disabled = settings.blurDisabledSites.filter(site => !hostMatches(host, new Set([site])));
    if (!enabled) disabled.push(host);
    await saveSettings({ blurDisabledSites: disabled });
    return getSiteStatus(host, host);
}

// ---- Sweep on leave: delete a filtered tab's URLs again once it closes or moves on ----

function updateSweep(mutate) {
    sweepWrite = sweepWrite.then(async () => {
        const stored = await chrome.storage.session.get(SWEEP_KEY);
        const map = stored[SWEEP_KEY] || {};
        const result = mutate(map);
        await chrome.storage.session.set({ [SWEEP_KEY]: map });
        return result;
    }).catch(error => {
        console.warn('Sweep state update failed', error);
        return [];
    });
    return sweepWrite;
}

function rememberForSweep(tabId, url) {
    return updateSweep(map => {
        const list = map[tabId] || [];
        if (!list.includes(url)) list.push(url);
        map[tabId] = list.slice(-50);
    });
}

function takeSweep(tabId) {
    return updateSweep(map => {
        const list = map[tabId] || [];
        delete map[tabId];
        return list;
    });
}

async function sweepUrls(urls) {
    if (!urls || !urls.length) return;
    const settings = await getSettings();
    if (!settings.enabled) return;
    await new Promise(resolve => setTimeout(resolve, SWEEP_DELAY_MS));
    if (settings.autoDeleteHistory) await deleteAll(urls);
    await cleanSiteData(urls, settings.siteDataOnClose);
}

async function cleanSiteData(urls, mode) {
    if (mode === 'off' || !chrome.browsingData || !(await hasPermission('browsingData'))) return;
    const origins = [...new Set(urls.map(originOf).filter(Boolean))];
    if (!origins.length) return;
    // Keep cookies and storage for origins still open in another tab, so the user isn't logged out mid-session.
    const openOrigins = new Set((await chrome.tabs.query({})).map(tab => originOf(tab.url)));
    const closed = origins.filter(origin => !openOrigins.has(origin));
    if (!closed.length) return;
    const types = mode === 'all'
        ? { cache: true, cacheStorage: true, cookies: true, indexedDB: true, localStorage: true, serviceWorkers: true, fileSystems: true }
        : { cache: true, cacheStorage: true };
    await chrome.browsingData.remove({ origins: closed }, types);
}

// ---- Download list cleanup (optional permission) ----

function downloadIsProtected(item, settings) {
    return [item.url, item.finalUrl, item.referrer].some(url => urlIsProtected(url, settings));
}

async function cleanDownloadList() {
    const settings = await getSettings();
    if (!settings.enabled || !settings.cleanDownloads || !chrome.downloads || !(await hasPermission('downloads'))) return 0;
    const items = await chrome.downloads.search({ state: 'complete' });
    const targets = items.filter(item => downloadIsProtected(item, settings));
    await Promise.allSettled(targets.map(item => chrome.downloads.erase({ id: item.id })));
    return targets.length;
}

function watchDownloads() {
    if (downloadsWatched || !chrome.downloads) return;
    downloadsWatched = true;
    chrome.downloads.onChanged.addListener(delta => {
        if (!delta.state || delta.state.current !== 'complete') return;
        (async () => {
            const settings = await getSettings();
            if (!settings.enabled || !settings.cleanDownloads) return;
            const [item] = await chrome.downloads.search({ id: delta.id });
            // Erasing removes the entry from the download list only; the file stays on disk.
            if (item && downloadIsProtected(item, settings)) await chrome.downloads.erase({ id: item.id });
        })().catch(error => console.warn('Download cleanup failed', error));
    });
}

// ---- Panic ----

async function panic() {
    await bootBlocklist();
    const settings = await getSettings();
    const tabs = await chrome.tabs.query({});
    const targets = tabs.filter(tab => urlIsProtected(tab.url, settings));
    const byWindow = new Map();
    for (const tab of tabs) byWindow.set(tab.windowId, (byWindow.get(tab.windowId) || 0) + 1);
    const closingByWindow = new Map();
    for (const tab of targets) closingByWindow.set(tab.windowId, (closingByWindow.get(tab.windowId) || 0) + 1);
    // Leave a blank tab in any window that would otherwise close, so the browser stays open.
    for (const [windowId, closing] of closingByWindow) {
        if (closing >= byWindow.get(windowId)) await chrome.tabs.create({ windowId, active: true }).catch(() => {});
    }
    for (const tab of targets) await rememberForSweep(tab.id, tab.url);
    if (targets.length) await chrome.tabs.remove(targets.map(tab => tab.id));
    const deleted = await clearMatchingHistory('today');
    return { closed: targets.length, deleted };
}

// ---- Badge ----

async function updateBadge(tabId, url) {
    if (tabId === undefined || tabId < 0) return;
    const settings = await getSettings();
    let text = '';
    let color = BADGE_COLOR;
    if (!settings.enabled) {
        text = 'OFF';
        color = BADGE_OFF_COLOR;
    } else if (settings.showBadge && blocklistLoaded && urlIsProtected(url, settings)) {
        // A discreet dot: shows the tab is filtered without spelling out why.
        text = '•';
    }
    try {
        await chrome.action.setBadgeBackgroundColor({ tabId, color });
        await chrome.action.setBadgeText({ tabId, text });
    } catch (error) {
        // The tab may have closed before the badge was set.
    }
}

async function refreshAllBadges() {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map(tab => updateBadge(tab.id, tab.url)));
}

async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab;
}

async function toggleSiteFilter(url) {
    if (!isWebUrl(url)) return;
    const hostname = hostnameOf(url);
    const status = await getSiteStatus(hostname, hostname);
    if (!status.enabled) return;
    await setSiteFilter(hostname, !status.filterActive);
}

async function toggleSiteBlur(url) {
    if (!isWebUrl(url)) return;
    const hostname = hostnameOf(url);
    await setSiteBlur(hostname, isBlurDisabled(hostname));
}

async function runCommand(command, tab) {
    if (command === 'toggle-blur') {
        const settings = await getSettings();
        await saveSettings({ blurEnabled: !settings.blurEnabled });
        return;
    }
    if (command === 'toggle-site-filter') {
        const target = tab || await getActiveTab();
        if (target) await toggleSiteFilter(target.url);
        return;
    }
    if (command === 'toggle-site-blur') {
        const target = tab || await getActiveTab();
        if (target) await toggleSiteBlur(target.url);
        return;
    }
    if (command === 'clean-today') {
        const settings = await getSettings();
        if (settings.enabled) await clearMatchingHistory('today');
        return;
    }
    if (command === 'panic') {
        await panic();
    }
}

function setupContextMenus() {
    if (!chrome.contextMenus) return;
    chrome.contextMenus.removeAll(() => {
        const contexts = ['page', 'image', 'video', 'frame', 'link'];
        const documentUrlPatterns = ['http://*/*', 'https://*/*'];
        chrome.contextMenus.create({ id: 'nsh-root', title: 'NSFW Safe History', contexts, documentUrlPatterns });
        chrome.contextMenus.create({ id: 'toggle-site-filter', parentId: 'nsh-root', title: 'Filter or stop filtering this site', contexts, documentUrlPatterns });
        chrome.contextMenus.create({ id: 'toggle-site-blur', parentId: 'nsh-root', title: 'Turn blur on or off for this site', contexts, documentUrlPatterns });
        chrome.contextMenus.create({ id: 'panic', parentId: 'nsh-root', title: 'Panic: close filtered tabs', contexts, documentUrlPatterns });
    });
}

async function getSiteStatus(frameHostname, tabHostname) {
    await bootBlocklist();
    const settings = await getSettings();
    const frameHost = String(frameHostname || '').toLowerCase();
    const tabHost = String(tabHostname || frameHost || '').toLowerCase();
    const captchaFrame = hostLooksLikeCaptcha(frameHost);
    const inBlocklist = isInBlocklist(tabHost) || isInBlocklist(frameHost);
    const inIncluded = isIncluded(tabHost) || isIncluded(frameHost);
    const inExcluded = isExcluded(tabHost, settings.excludedSites)
        || isExcluded(frameHost, settings.excludedSites);
    const filterActive = (inBlocklist || inIncluded) && !inExcluded;
    const listed = !captchaFrame && filterActive;
    return {
        ...settings,
        listed,
        filterActive,
        inBlocklist,
        inIncluded,
        inExcluded,
        blurDisabled: isBlurDisabled(tabHost),
        aiBlur: Boolean(chrome.offscreen),
        captchaFrame,
        hostname: frameHost || tabHost,
        tabHostname: tabHost
    };
}

function fromExtensionPage(sender) {
    return Boolean(sender && sender.id === chrome.runtime.id && typeof sender.url === 'string'
        && sender.url.startsWith(chrome.runtime.getURL('')));
}

function respond(promise, sendResponse, fallback = {}) {
    promise.then(sendResponse).catch(error => sendResponse({ ...fallback, error: error.message }));
    return true;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.action) return undefined;
    // Content scripts run inside web pages; they only get read-only status and classification.
    // The extension's own pages (popup, or settings opened in a tab) are recognised by their origin.
    if (!fromExtensionPage(sender) && !CONTENT_ACTIONS.has(message.action)) {
        sendResponse({ error: 'Not allowed from a page' });
        return undefined;
    }

    switch (message.action) {
        case 'GET_SETTINGS':
            return respond(getSettings(), sendResponse);
        case 'GET_CAPABILITIES':
            return respond(getCapabilities(), sendResponse);
        case 'GET_SITE_STATUS': {
            const tabHostname = (sender.tab && hostnameOf(sender.tab.url)) || message.hostname || '';
            const frameHostname = message.hostname || tabHostname;
            return respond(getSiteStatus(frameHostname, tabHostname), sendResponse);
        }
        case 'UPDATE_SETTINGS':
            return respond(saveSettings(message.settings || {}).then(async settings => {
                if (settings.cleanDownloads) watchDownloads();
                return settings;
            }), sendResponse);
        case 'CLASSIFY_URLS':
            return respond(classifyForTab(message.urls, sender), sendResponse, { results: [] });
        case 'CLEAR_HISTORY':
            return respond(clearMatchingHistory(message.range).then(deleted => ({ ok: true, deleted })), sendResponse, { ok: false });
        case 'SET_SITE_FILTER':
            return respond(setSiteFilter(message.hostname, Boolean(message.enabled)), sendResponse);
        case 'SET_SITE_BLUR':
            return respond(setSiteBlur(message.hostname, Boolean(message.enabled)), sendResponse);
        case 'PANIC':
            return respond(panic().then(result => ({ ok: true, ...result })), sendResponse, { ok: false });
        case 'EXPORT_SETTINGS':
            return respond(getSettings().then(settings => ({ ok: true, backup: exportSettings(settings, chrome.runtime.getManifest().version) })), sendResponse, { ok: false });
        case 'IMPORT_SETTINGS':
            return respond(Promise.resolve().then(() => saveSettings(parseBackup(message.backup))).then(settings => ({ ok: true, settings })), sendResponse, { ok: false });
        case 'GET_STATS':
            return respond(getStats(), sendResponse);
        case 'REPORT_URL':
            return respond(Promise.resolve({ url: reportUrl(message.hostname) }), sendResponse);
        case 'UPDATE_BLOCKLIST':
            return respond(refreshBlocklist(true).then(count => ({ ok: true, count })), sendResponse, { ok: false });
        default:
            return undefined;
    }
});

function reportUrl(hostname) {
    const host = String(hostname || '').replace(/[^a-z0-9.-]/gi, '');
    const params = new URLSearchParams({
        title: `Wrongly blurred on ${host || 'a site'}`,
        body: `**Site:** ${host || '(unknown)'}\n**Version:** ${chrome.runtime.getManifest().version}\n\nWhat was blurred that shouldn't be? (Please don't attach anything explicit.)\n`
    });
    return `${ISSUE_URL}?${params}`;
}

chrome.history.onVisited.addListener(item => {
    if (!blocklistLoaded) {
        pendingVisits.push(item);
        return;
    }
    handleVisit(item).catch(error => console.warn('History visit handling failed', error));
});

// The service worker restarts often; recreating the alarm each time would keep pushing it back.
chrome.alarms.get('updateBlocklist').then(alarm => {
    if (!alarm) chrome.alarms.create('updateBlocklist', { periodInMinutes: 7 * 24 * 60 });
}).catch(error => console.warn('Alarm setup failed', error));
chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === 'updateBlocklist') {
        refreshBlocklist(true).catch(error => console.warn('Scheduled blocklist update failed', error));
    }
    if (alarm.name === 'closeOffscreen') {
        closeOffscreen().catch(error => console.warn('Closing offscreen document failed', error));
    }
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    settingsCache = null;
    getSettings()
        .then(() => refreshAllBadges())
        .catch(error => console.warn('Settings reload failed', error));
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
    chrome.tabs.get(tabId)
        .then(tab => updateBadge(tab.id, tab.url))
        .catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!changeInfo.url && changeInfo.status !== 'loading') return;
    updateBadge(tabId, tab.url).catch(() => {});
    if (!changeInfo.url) return;
    (async () => {
        await bootBlocklist();
        const settings = await getSettings();
        if (urlIsProtected(changeInfo.url, settings)) {
            await rememberForSweep(tabId, changeInfo.url);
        } else {
            // Left the filtered site in this tab: sweep what it visited there.
            await sweepUrls(await takeSweep(tabId));
        }
    })().catch(error => console.warn('Sweep tracking failed', error));
});

chrome.tabs.onRemoved.addListener(tabId => {
    takeSweep(tabId)
        .then(sweepUrls)
        .catch(error => console.warn('Sweep on close failed', error));
});

if (chrome.commands) {
    chrome.commands.onCommand.addListener((command, tab) => {
        runCommand(command, tab).catch(error => console.warn(`Command ${command} failed`, error));
    });
}

if (chrome.contextMenus) {
    chrome.contextMenus.onClicked.addListener((info, tab) => {
        runCommand(info.menuItemId, tab).catch(error => console.warn(`Menu ${info.menuItemId} failed`, error));
    });
}

chrome.permissions.onAdded.addListener(added => {
    if ((added.permissions || []).includes('downloads')) watchDownloads();
});

chrome.runtime.onInstalled.addListener(() => {
    saveSettings({}).catch(error => console.warn('Settings init failed', error));
    setupContextMenus();
    bootBlocklist();
});

watchDownloads();
bootBlocklist().then(refreshAllBadges).catch(error => console.warn('Badge refresh failed', error));
