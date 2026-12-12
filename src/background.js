const { parseHosts, parseDomainList, acceptBlocklist, hostMatches, matchingEntry, isExcluded, siteKey, BLOCKLIST_URL, BLOCKLIST_MIRROR_URL, BLOCKLIST_INTERVAL_MS } = require('./lib/domains');
const { SETTINGS_KEY, SNOOZE_MS, RESTART_SNOOZE_MS, normalizeWebUrl, normalizeSettings, historyScanStart, normalizeCleanRange, blurSettingsChanged, needsContentScript } = require('./lib/settings');
const { isNsfwPrediction } = require('./lib/scores');
const { readDomains, writeDomains, listKeys, deleteKeys, reopenForTests } = require('./lib/blocklistDb');
const { hostLooksLikeCaptcha, urlLooksLikeCaptcha } = require('./lib/captcha');
const { LruCache } = require('./lib/lru');
const { createClassifier, scriptLoader } = require('./lib/classifier');
const { exportSettings, parseBackup } = require('./lib/backup');
const { STATS_KEY, normalizeStats, addRemoved } = require('./lib/stats');
const { searchQuery, buildLabelSet, buildCustomLabelSet, keywordMatcher, normalizeKeywords, queryLooksFiltered } = require('./lib/search');
const { createLock, checkPasscode, attemptAllowed, createRecoveryCode, createRecovery, checkRecoveryCode } = require('./lib/lock');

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
const ISSUE_URL = 'https://github.com/artechio/fadeshade/issues/new';

// Messages content scripts may send. Everything else must come from the extension's own pages.
const CONTENT_ACTIONS = new Set(['GET_SITE_STATUS', 'CLASSIFY_URLS']);
// With a passcode set, these need the extension to be unlocked first. Cleaning history and
// panic always work; they only ever add protection.
const LOCKED_ACTIONS = new Set(['UPDATE_SETTINGS', 'IMPORT_SETTINGS', 'EXPORT_SETTINGS', 'SET_SITE_FILTER', 'SET_SITE_BLUR_MODE', 'SNOOZE']);

// Firefox for Android has no history API. A stand-in that finds nothing keeps everything
// else (blur, tab disguise, Panic closing tabs) working there.
const HAS_HISTORY = Boolean(chrome.history && chrome.history.search);
const historyApi = HAS_HISTORY ? chrome.history : {
    search: async () => [],
    getVisits: async () => [],
    deleteUrl: async () => {},
    onVisited: { addListener() {} }
};

// storage.session holds short-lived state (sweep lists, unlock window, flagged tabs). A
// browser without it gets an in-memory stand-in instead of a worker that fails to start.
function memoryArea() {
    const data = {};
    return {
        async get(keys) {
            const list = keys == null ? Object.keys(data) : [].concat(keys);
            const out = {};
            for (const key of list) if (key in data) out[key] = data[key];
            return out;
        },
        async set(items) {
            Object.assign(data, items);
        },
        async remove(keys) {
            for (const key of [].concat(keys)) delete data[key];
        }
    };
}
const sessionStore = (chrome.storage && chrome.storage.session) || memoryArea();
// Wrong-passcode tries must outlive a restarted worker, or the in-memory stand-in would reset
// the 30-second wait. Without storage.session they go to local storage, cleared at start-up.
const failureStore = (chrome.storage && chrome.storage.session) || chrome.storage.local;
const FAILURE_KEY = 'unlockFailures';

let settingsCache = null;
let settingsLoad = null;
let domainSet = new Set();
let customSet = new Set();
let blurOffSet = new Set();
let alwaysBlurSet = new Set();
// Names of well-known adult sites, for search cleanup.
const blocklistLabels = buildLabelSet();
let customLabels = new Set();
let keywordRegex = null;
let blocklistDownload = null;
// Tab id -> the site it was flagged on.
const flaggedTabs = new Map();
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
let settingsWrite = Promise.resolve();
let scriptSync = Promise.resolve();
const CONTENT_SCRIPT_ID = 'nsh-page';

// Settings live in local storage only. Up to 2.1 they were in sync storage; the first read
// copies them over. The synced copy is removed two weeks later, so another device still on
// 2.1 keeps its settings meanwhile (or at once, from Settings → Self-check).
// True while the old synced settings couldn't be read: nothing is written to local storage
// then, so the copy is tried again instead of defaults replacing your 2.1 settings for good.
let syncUnread = false;
// Changes made while the old settings were unreadable, laid over them once they're copied.
// Kept in session storage too, so a service worker that sleeps meanwhile doesn't lose them.
let unsavedPatch = {};
let unsavedLoaded = false;
// The copy is given up only after failing on this many separate starts, spread over at least
// a day (a passing sync hiccup never costs your 2.1 settings), or at once on a new install,
// where there's nothing of 2.1's to lose.
const SYNC_READ_LIMIT = 3;
const SYNC_GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
const SYNC_CLEAR_DELAY_MS = 14 * 24 * 60 * 60 * 1000;
let syncGiveUp = false;
// One failure is counted per service-worker start, however many saves retry the read.
let syncFailureCounted = false;
// Test builds only: make the next reads of sync storage fail.
let e2eBreakSync = false;

// Removes the old synced copy (two weeks after the copy, or when you ask in Self-check).
async function clearOldSync() {
    if (!chrome.storage.sync) return { ok: true };
    await chrome.storage.sync.clear();
    await chrome.storage.local.remove('syncClearAfter');
    return { ok: true };
}

async function loadUnsavedPatch() {
    if (unsavedLoaded) return;
    unsavedLoaded = true;
    const stored = await sessionStore.get('unsavedSettings').catch(() => ({}));
    unsavedPatch = { ...(stored.unsavedSettings || {}), ...unsavedPatch };
}

function loadStoredSettings() {
    if (!settingsLoad) {
        settingsLoad = (async () => {
            const local = await chrome.storage.local.get([SETTINGS_KEY, 'syncClearAfter', 'syncReadFailures', 'syncFirstFailureAt']);
            if (local[SETTINGS_KEY]) {
                if (local.syncClearAfter && Date.now() >= local.syncClearAfter) {
                    clearOldSync().catch(error => console.warn('Clearing old synced settings failed', error));
                }
                return normalizeSettings(local[SETTINGS_KEY]);
            }
            await loadUnsavedPatch();
            let synced = {};
            let gaveUp = false;
            if (chrome.storage.sync) {
                try {
                    if (typeof __E2E__ !== 'undefined' && __E2E__ && e2eBreakSync) throw new Error('Test failure');
                    synced = await chrome.storage.sync.get(null);
                } catch (error) {
                    let failures = local.syncReadFailures || 0;
                    const firstAt = local.syncFirstFailureAt || Date.now();
                    if (!syncFailureCounted) {
                        syncFailureCounted = true;
                        failures += 1;
                        await chrome.storage.local.set({ syncReadFailures: failures, syncFirstFailureAt: firstAt }).catch(() => {});
                    }
                    const giveUp = syncGiveUp || (failures >= SYNC_READ_LIMIT && Date.now() - firstAt >= SYNC_GIVE_UP_AFTER_MS);
                    if (!giveUp) {
                        console.warn('Reading old synced settings failed', error);
                        syncUnread = true;
                        return normalizeSettings(unsavedPatch);
                    }
                    console.warn('Reading old synced settings keeps failing; starting from the defaults', error);
                    synced = {};
                    gaveUp = true;
                }
            }
            syncUnread = false;
            const copied = Object.keys(synced || {}).length > 0;
            const migrated = normalizeSettings({ ...synced, ...unsavedPatch });
            // An unreadable synced copy is left alone: it may still hold your 2.1 settings, and
            // Self-check can remove it.
            await chrome.storage.local.set({
                [SETTINGS_KEY]: migrated,
                syncMigratedAt: Date.now(),
                syncMigration: gaveUp ? 'unreadable' : (copied ? 'copied' : 'nothing'),
                ...(copied ? { syncClearAfter: Date.now() + SYNC_CLEAR_DELAY_MS } : {})
            });
            unsavedPatch = {};
            await sessionStore.remove('unsavedSettings').catch(() => {});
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

// Saves are queued so two quick changes (popup + shortcut, say) can't overwrite each other.
function saveSettings(partial) {
    const write = settingsWrite.then(async () => {
        // The old synced settings couldn't be read: try once more before writing anything.
        if (syncUnread) settingsCache = null;
        const current = await getSettings();
        const patch = { ...partial };
        // Turning the extension back on by hand ends a snooze.
        if (partial.enabled === true && !('pausedUntil' in partial)) patch.pausedUntil = 0;
        const next = normalizeSettings({ ...current, ...patch });
        if (syncUnread) {
            // Still unreadable: keep the change in memory, but don't store defaults over 2.1
            // settings. Nothing in storage changed, so react here instead of in onChanged.
            unsavedPatch = { ...unsavedPatch, ...patch };
            await sessionStore.set({ unsavedSettings: unsavedPatch }).catch(() => {});
            applySettings(next);
            reactToSettings(current, next).catch(error => console.warn('Settings reload failed', error));
            return next;
        }
        await chrome.storage.local.set({ [SETTINGS_KEY]: next });
        applySettings(next);
        return next;
    });
    settingsWrite = write.catch(() => {});
    return write;
}

function applySettings(settings) {
    settingsCache = settings;
    customSet = new Set(settings.customDomains);
    blurOffSet = new Set(settings.blurDisabledSites);
    alwaysBlurSet = new Set(settings.alwaysBlurSites);
    customLabels = buildCustomLabelSet(settings.customDomains);
    keywordRegex = keywordMatcher(settings.searchKeywords);
}

function getBlocklistLabels() {
    return blocklistLabels;
}

// A text from _locales in the browser's language, or English.
function message(name, fallback) {
    try {
        return (chrome.i18n && chrome.i18n.getMessage(name)) || fallback;
    } catch (error) {
        return fallback;
    }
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

function isAlwaysBlurred(hostname) {
    return hostMatches(hostname, alwaysBlurSet);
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

// A search results page whose query names a filtered site (or one of your keywords).
function isFilteredSearch(url, settings, keywords = keywordRegex) {
    if (!settings.cleanSearches) return false;
    const query = searchQuery(url);
    if (!query) return false;
    const domains = { has: domain => domainSet.has(domain) || customSet.has(domain) };
    const siteLabels = getBlocklistLabels();
    const labels = { has: label => siteLabels.has(label) || customLabels.has(label) };
    return queryLooksFiltered(query, { domains, labels, keywords });
}

function shouldCleanHistoryItem(item, settings) {
    if (!item || !item.url) return false;
    return urlIsProtected(item.url, settings) || isFilteredSearch(item.url, settings);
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
    let incognitoAllowed = null;
    try {
        incognitoAllowed = await chrome.extension.isAllowedIncognitoAccess();
    } catch (error) {
        // Not available on every browser.
    }
    return {
        aiBlur: canClassify,
        incognitoAllowed,
        shortcuts: Boolean(chrome.commands),
        contextMenus: Boolean(chrome.contextMenus),
        // Firefox for Android: no history API, so nothing to clean there.
        history: HAS_HISTORY,
        downloadsApi: Boolean(chrome.downloads),
        // Blur and tab disguise need this; without it they can't run in pages.
        pageScripts: Boolean(chrome.scripting && chrome.scripting.registerContentScripts),
        // Firefox can't clear one site's cache, only its cookies and stored data.
        siteDataCache: !IS_FIREFOX,
        hostAccess: await chrome.permissions.contains({ origins: ['<all_urls>'] }).catch(() => true),
        browser: IS_FIREFOX ? 'firefox' : 'chromium',
        permissions: { downloads, browsingData }
    };
}

async function pruneExcludedSites() {
    const settings = await getSettings();
    if (!settings.excludedSites.length || !domainSet.size) return settings;
    // An exception only means something under a listed domain (the blocklist or one you added).
    // The adult list has some sites only with www. (www.example.com); the popup saves the
    // exception without it, which still counts.
    const pruned = settings.excludedSites.filter(site => isListed(site) || isListed(`www.${site}`));
    if (pruned.length === settings.excludedSites.length) return settings;
    return saveSettings({ excludedSites: pruned });
}

async function bumpDeleted(count, options = {}) {
    const amount = Number(count) || 0;
    if (options.isClear) {
        await sessionStore.set({ lastClearDeleted: amount, lastClearAt: Date.now() });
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
    await historyApi.deleteUrl({ url });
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

const MAX_BLOCKLIST_DOMAINS = 600000;
const BLOCKLIST_FETCH_TIMEOUT_MS = 20000;
// After a failed or ignored download, wait this long before trying again on its own.
const BLOCKLIST_RETRY_MS = 6 * 60 * 60 * 1000;
const MAX_EXTRA_LIST_BYTES = 15 * 1024 * 1024;
const STATUS_KEY = 'blocklistStatus';

function useDomains(domains) {
    domainSet = new Set(domains);
}

// The list on this device (or the bundled copy on first run). Never touches the network, so
// filtering starts straight away after the browser or the service worker starts.
async function loadLocalBlocklist() {
    let domains = await readDomains();
    if (!domains.length) {
        domains = await loadBundledBlocklist();
        if (domains.length) await writeDomains(domains);
    }
    useDomains(domains);
    return domainSet.size;
}

function fetchWithTimeout(url, options = {}) {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(BLOCKLIST_FETCH_TIMEOUT_MS)
        : undefined;
    return fetch(url, { ...options, signal });
}

async function fetchExtraList(url) {
    const response = await fetchWithTimeout(url, { credentials: 'omit' });
    if (!response.ok) throw new Error(`The server answered ${response.status}`);
    const type = response.headers.get('content-type') || '';
    if (/text\/html/i.test(type)) throw new Error('This is a web page, not a domain list. Use the raw file link.');
    if (Number(response.headers.get('content-length')) > MAX_EXTRA_LIST_BYTES) throw new Error('The list is too large');
    const text = await response.text();
    if (text.length > MAX_EXTRA_LIST_BYTES) throw new Error('The list is too large');
    const { domains, error } = parseDomainList(text);
    if (error) throw new Error(error);
    return domains;
}

const MAIN_KEY = 'main';
const SOURCE_PREFIX = 'source:';

// The last good main list: its own saved copy, or the copy that came with the extension.
// Right after an update from 2.1 there is no separate copy yet, only 2.1's combined list,
// which is usually newer than the bundled one, so that is kept until a download works.
async function lastGoodMain() {
    const main = await readDomains(MAIN_KEY).catch(() => []);
    if (main.length) return main;
    const keys = await listKeys().catch(() => []);
    if (!keys.some(key => String(key).startsWith(SOURCE_PREFIX))) {
        const combined = await readDomains().catch(() => []);
        if (combined.length) return combined;
    }
    return loadBundledBlocklist();
}

// What a fresh main list is compared with: the last one downloaded, or before the first
// download (a new install, or an update from 2.1) the copy that came with the extension.
// Never the combined list, which can be far bigger when extra lists are large.
async function previousMainCount() {
    const { blocklistMainCount = 0 } = await chrome.storage.local.get('blocklistMainCount');
    if (blocklistMainCount) return blocklistMainCount;
    const saved = await readDomains(MAIN_KEY).catch(() => []);
    if (saved.length) return saved.length;
    return (await loadBundledBlocklist()).length;
}

// GitHub first, then the mirror. A copy less than half the size of the last good one is
// treated as a failure (a block page from a school or office filter, a cut-off download), so
// the mirror still gets its turn.
async function fetchMainList(previousCount) {
    let lastError;
    for (const url of [BLOCKLIST_URL, BLOCKLIST_MIRROR_URL]) {
        try {
            const response = await fetchWithTimeout(url);
            if (!response.ok) throw new Error(`The server answered ${response.status}`);
            const domains = parseHosts(await response.text());
            if (!domains.length) throw new Error('The list was empty');
            if (!acceptBlocklist(domains, previousCount)) throw new Error('Ignored: the new list was less than half the size of the last one');
            return domains;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError;
}

// The main list plus any extra lists you added. Each part keeps its last good copy when a
// download fails (the main list falls back to the copy that came with the extension), so a
// network hiccup never shrinks the list and the extra lists still apply when GitHub is down.
// Returns domains: null only when nothing at all could be read.
// refreshExtras: false to use the saved copies of extra lists fetched within the past week
// (automatic retries while the main list is failing shouldn't download them every few hours).
async function downloadBlocklists(extraUrls, { refreshExtras = true } = {}) {
    const status = { main: { at: Date.now() }, extras: {} };
    let main;
    try {
        main = await fetchMainList(await previousMainCount());
        await writeDomains(main, MAIN_KEY);
        await chrome.storage.local.set({ blocklistMainCount: main.length });
        status.main.fresh = true;
    } catch (error) {
        status.main.error = error.name === 'TimeoutError' ? 'Timed out' : (error.message || 'Download failed');
    }
    if (!main) {
        main = await lastGoodMain();
        if (!main.length) return { domains: null, status };
        status.main.kept = main.length;
    }
    status.main.count = main.length;
    const combined = new Set(main);
    for (const url of extraUrls || []) {
        const key = `${SOURCE_PREFIX}${url}`;
        let domains;
        const entry = { at: Date.now() };
        if (!refreshExtras) {
            domains = await readDomains(key).catch(() => []);
            if (domains.length) {
                entry.count = domains.length;
                entry.saved = true;
                status.extras[url] = entry;
                for (const domain of domains) {
                    if (combined.size >= MAX_BLOCKLIST_DOMAINS) break;
                    combined.add(domain);
                }
                continue;
            }
        }
        try {
            domains = await fetchExtraList(url);
            await writeDomains(domains, key);
        } catch (error) {
            entry.error = error.name === 'TimeoutError' ? 'Timed out' : (error.message || 'Download failed');
            domains = await readDomains(key).catch(() => []);
            entry.kept = domains.length;
        }
        entry.count = domains.length;
        status.extras[url] = entry;
        for (const domain of domains) {
            if (combined.size >= MAX_BLOCKLIST_DOMAINS) break;
            combined.add(domain);
        }
    }
    return { domains: [...combined], status };
}

// Drops saved copies of extra lists you've removed.
async function pruneSavedSources(extraUrls) {
    const keep = new Set((extraUrls || []).map(url => `${SOURCE_PREFIX}${url}`));
    const keys = await listKeys().catch(() => []);
    const stale = keys.filter(key => typeof key === 'string' && key.startsWith(SOURCE_PREFIX) && !keep.has(key));
    await deleteKeys(stale).catch(() => {});
}

const sameList = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);

// Downloads a fresh list. Only one download runs at a time; a second caller shares it.
// Without force, it runs only when the list is over a week old and the last try was more
// than a few hours ago, so an offline phone doesn't download again on every wake-up.
function updateBlocklist(force) {
    if (blocklistDownload) {
        // Extra lists saved while a download was running: run again once it's done, so the
        // new lists aren't left out until next week.
        return blocklistDownload.then(async result => {
            const settings = await getSettings();
            // "Update now" that joined an automatic check which decided to skip still downloads.
            if (force && result && (result.skipped || !result.refreshedExtras)) return updateBlocklist(true);
            return sameList(settings.extraBlocklists, result && result.sources) ? result : updateBlocklist(true);
        });
    }
    blocklistDownload = (async () => {
        let settings = await getSettings();
        if (!force) {
            const stale = !settings.lastBlocklistUpdate || Date.now() - settings.lastBlocklistUpdate > BLOCKLIST_INTERVAL_MS;
            if (!stale) return { count: domainSet.size, skipped: true, sources: settings.extraBlocklists };
            const { blocklistAttemptAt = 0 } = await chrome.storage.local.get('blocklistAttemptAt');
            if (Date.now() - blocklistAttemptAt < BLOCKLIST_RETRY_MS) return { count: domainSet.size, skipped: true, sources: settings.extraBlocklists };
        }
        await chrome.storage.local.set({ blocklistAttemptAt: Date.now() });
        let sources;
        let result;
        const { extrasFetchedAt = 0 } = await chrome.storage.local.get('extrasFetchedAt');
        const refreshExtras = force || Date.now() - extrasFetchedAt > BLOCKLIST_INTERVAL_MS;
        // A few rounds at most: the lists may change again while one downloads.
        for (let round = 0; round < 3; round += 1) {
            sources = settings.extraBlocklists || [];
            result = await downloadBlocklists(sources, { refreshExtras });
            settings = await getSettings();
            if (sameList(settings.extraBlocklists, sources)) break;
        }
        const { domains, status } = result;
        if (refreshExtras) await chrome.storage.local.set({ extrasFetchedAt: Date.now() });
        let accepted = false;
        if (domains) {
            await writeDomains(domains);
            useDomains(domains);
            // Only a fresh main list counts as up to date; otherwise it's tried again in a few hours.
            if (status.main.fresh) await saveSettings({ lastBlocklistUpdate: Date.now() });
            accepted = true;
        }
        await chrome.storage.local.set({ [STATUS_KEY]: status });
        await pruneSavedSources(sources);
        await pruneExcludedSites();
        return { count: domainSet.size, accepted, status, sources, refreshedExtras: refreshExtras };
    })().finally(() => {
        blocklistDownload = null;
    });
    return blocklistDownload;
}

async function getBlocklistStatus() {
    const stored = await chrome.storage.local.get(STATUS_KEY);
    return { count: domainSet.size, status: stored[STATUS_KEY] || null };
}

function bootBlocklist() {
    if (!blocklistReady) {
        blocklistReady = loadLocalBlocklist().catch(error => {
            console.error('Blocklist load failed', error);
            useDomains([]);
        }).then(async () => {
            blocklistLoaded = true;
            // Fresh downloads happen in the background; filtering doesn't wait for them.
            updateBlocklist(false).catch(error => console.warn('Blocklist update failed', error));
            await pruneExcludedSites().catch(() => {});
            const queued = pendingVisits.splice(0);
            for (const item of queued) {
                await handleVisit(item);
            }
        });
    }
    return blocklistReady;
}

// Where the model runs: Chromium's offscreen document, or, in Firefox (no offscreen documents,
// but a background page with a DOM), this background page itself.
const IS_FIREFOX = chrome.runtime.getURL('').startsWith('moz-extension:');
const pageModel = !chrome.offscreen && typeof document !== 'undefined' && typeof document.createElement === 'function'
    ? createClassifier({ loadLibrary: scriptLoader(chrome.runtime.getURL('assets/vendor/nsfwjs.min.js')), getURL: path => chrome.runtime.getURL(path) })
    : null;
const canClassify = Boolean(chrome.offscreen) || Boolean(pageModel);

// The offscreen document is reused across service-worker restarts so the model stays loaded;
// an alarm closes it after a few idle minutes.
// The promise is stored before the first await, so parallel callers share one creation
// instead of the second one failing with "only a single offscreen document may be created".
function ensureOffscreen() {
    if (!offscreenCreating) {
        offscreenCreating = (async () => {
            if (await chrome.offscreen.hasDocument()) return;
            try {
                await chrome.offscreen.createDocument({
                    url: 'offscreen.html',
                    reasons: ['BLOBS', 'DOM_SCRAPING'],
                    justification: 'Classify images with an on-device NSFW model'
                });
            } catch (error) {
                // Another context may have created it in the meantime.
                if (!(await chrome.offscreen.hasDocument())) throw error;
            }
        })().finally(() => {
            offscreenCreating = null;
        });
    }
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

function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function requestClassify(url) {
    if (pageModel) return withTimeout(pageModel.classifyUrl(url), CLASSIFY_TIMEOUT_MS, 'Classification timed out');
    touchOffscreen();
    let lastError = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
            // Recreated here too: the idle alarm may have closed the document between attempts.
            await ensureOffscreen();
            return await withTimeout(sendToOffscreen(url), CLASSIFY_TIMEOUT_MS, 'Classification timed out');
        } catch (error) {
            lastError = error;
            // A freshly created document may not be listening yet.
            if (!/Receiving end does not exist|No response|single offscreen/i.test(error.message)) break;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
    }
    throw lastError || new Error('Classification failed');
}

async function classifyCached(url, threshold) {
    // Captured frames are unique data URLs; caching them would only push real entries out.
    const cacheable = !url.startsWith('data:');
    const key = `${threshold}|${url}`;
    if (cacheable && imageCache.has(key)) return { nsfw: imageCache.get(key) };
    try {
        const predictions = await schedule(() => requestClassify(url));
        const nsfw = isNsfwPrediction(predictions, threshold);
        if (cacheable) imageCache.set(key, nsfw);
        return { nsfw };
    } catch (error) {
        // Failures are reported, not turned into "safe", so the page can try the image again.
        console.warn('Image classification failed', error);
        return { nsfw: false, error: true };
    }
}

async function classifyForTab(urls, sender) {
    await bootBlocklist();
    const settings = await getSettings();
    const pageUrl = sender && sender.tab && sender.tab.url;
    const hostname = hostnameOf(pageUrl);
    const list = [...new Set((urls || []).filter(url => typeof url === 'string' && (isWebUrl(url) || url.startsWith('data:image/'))))].slice(0, 12);
    const skip = () => ({ results: list.map(url => ({ url, nsfw: false })), skipped: true });

    // An exception to the adult-site list only stops filtering; the site is then checked like
    // any ordinary one.
    if (!settings.enabled || !settings.blurEnabled || isBlurDisabled(hostname)) {
        return skip();
    }

    if (siteIsProtected(hostname, settings) || isAlwaysBlurred(hostname)) {
        return {
            results: list.map(url => ({ url, nsfw: !urlLooksLikeCaptcha(url) })),
            listed: true
        };
    }

    if (!canClassify) return skip();

    const results = await Promise.all(list.map(async url => {
        if (urlLooksLikeCaptcha(url)) return { url, nsfw: false };
        return { url, ...(await classifyCached(url, settings.nsfwThreshold)) };
    }));
    // Remembered for panic's "also close tabs with flagged media" option.
    if (settings.panicCloseFlagged && sender && sender.tab && results.some(result => result.nsfw)) await flagTab(sender.tab.id, hostname, pageUrl);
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
        take(await historyApi.search({ text, startTime, maxResults: 1000 }));
    }

    let endTime = Date.now();
    while (endTime > startTime) {
        const chunkStart = Math.max(startTime, endTime - HISTORY_CHUNK_MS);
        let pageEnd = endTime;

        for (let page = 0; page < 40; page += 1) {
            const items = await historyApi.search({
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

// remember: false for panic and the shortcut, so they don't change the period picked in
// the popup.
// since: a start time that overrides the range (panic uses the last 24 hours, so a visit
// from just before midnight isn't missed).
async function clearMatchingHistory(range, { remember = true, since = 0 } = {}) {
    await bootBlocklist();
    const settings = await getSettings();
    const cleanRange = normalizeCleanRange(range || settings.lastCleanRange);
    const items = await collectHistoryItems(since || historyScanStart(cleanRange));
    const deleted = await deleteAll(items.filter(item => shouldCleanHistoryItem(item, settings)).map(item => item.url));

    await bumpDeleted(deleted, { isClear: true });
    await cleanDownloadList().catch(error => console.warn('Download cleanup failed', error));
    if (remember && cleanRange !== settings.lastCleanRange) {
        await saveSettings({ lastCleanRange: cleanRange });
    }

    return deleted;
}

async function cleanSiteHistory(hostname) {
    const host = String(hostname || '').toLowerCase();
    if (!host) return 0;
    const hostSet = new Set([host]);
    const settings = await getSettings();
    const items = await historyApi.search({ text: host, startTime: 0, maxResults: 10000 });
    const targets = (items || []).filter(item =>
        shouldCleanHistoryItem(item, settings) && hostMatches(hostnameOf(item.url), hostSet)
    );
    const deleted = await deleteAll(targets.map(item => item.url));
    if (deleted) await bumpDeleted(deleted);
    return deleted;
}

// The popup works on the site, so www.example.com and example.com are one choice. New entries
// are saved without www.; entries saved with it (by 2.1, or on the adult list)
// are still found and changed.
async function setSiteFilter(hostname, enabled) {
    await bootBlocklist();
    const real = String(hostname || '').toLowerCase().replace(/\.$/, '');
    const bare = real.replace(/^www\./, '');
    if (!bare) throw new Error('No site to filter');
    const forms = new Set([real, bare, `www.${bare}`]);
    const settings = await getSettings();
    const included = new Set(settings.customDomains);
    // An entry that covers this site (itself or a parent), or one for www. under it.
    const touches = site => hostMatches(real, new Set([site])) || site === `www.${bare}`;
    let excluded = new Set(settings.excludedSites);

    if (enabled) {
        excluded = new Set([...excluded].filter(site => !touches(site)));
        if (!isInBlocklist(real) && !hostMatches(real, included)) included.add(bare);
    } else {
        for (const form of forms) included.delete(form);
        if (isInBlocklist(real) || isInBlocklist(`www.${bare}`) || hostMatches(real, included)) excluded.add(bare);
    }

    await saveSettings({ customDomains: [...included], excludedSites: [...excluded] });
    let deleted = 0;
    if (enabled && settings.enabled && settings.autoDeleteHistory) {
        deleted = await cleanSiteHistory(bare).catch(error => {
            console.warn('Site history cleanup failed', error);
            return 0;
        });
    }
    const status = await getSiteStatus(real, real);
    return { ...status, deleted };
}

async function setSiteBlur(hostname, enabled) {
    return setSiteBlurMode(hostname, enabled ? 'auto' : 'never');
}

// Per-site blur: 'never', 'auto' (the normal rules) or 'always' (blur everything, like a
// filtered site, without touching history).
async function setSiteBlurMode(hostname, mode) {
    const requested = String(hostname || '').toLowerCase().replace(/^www\./, '');
    if (!requested) throw new Error('No site');
    if (!['never', 'auto', 'always'].includes(mode)) throw new Error('Unknown blur mode');
    const settings = await getSettings();
    // "www." is dropped, so a choice made on www.example.com covers example.com and its
    // subdomains, and doesn't touch other sites. Entries that cover this host or sit under it
    // are replaced, so the chosen mode is the one that applies here.
    const host = requested;
    const covers = (outer, inner) => hostMatches(inner, new Set([outer]));
    const notCovering = site => !covers(site, host) && !covers(host, site);
    const disabled = settings.blurDisabledSites.filter(notCovering);
    const always = settings.alwaysBlurSites.filter(notCovering);
    if (mode === 'never') disabled.push(host);
    if (mode === 'always') always.push(host);
    await saveSettings({ blurDisabledSites: disabled, alwaysBlurSites: always });
    return getSiteStatus(requested, requested);
}

// ---- Tabs where the model flagged something (for panic) ----

const MAX_FLAGGED_URLS = 50;

// Tab id -> { host, urls }: the site it was flagged on and the pages it showed there since.
const flaggedLoad = sessionStore.get('flaggedTabs')
    .then(stored => {
        for (const [tabId, entry] of stored.flaggedTabs || []) {
            flaggedTabs.set(tabId, { host: (entry && entry.host) || '', urls: (entry && entry.urls) || [] });
        }
    })
    .catch(() => {});

function saveFlagged() {
    return sessionStore.set({ flaggedTabs: [...flaggedTabs] }).catch(() => {});
}

// Waits for the stored set first, so a worker that just woke up neither loses earlier flags
// nor brings back one that was just cleared.
// The pages each tab showed on its current site, kept in memory only, so a tab flagged on its
// third page still has the first two removed by panic. Forgotten when the tab changes site.
// Kept in session storage too, so a service worker that sleeps between pages doesn't forget.
const recentPages = new Map();
const recentLoad = sessionStore.get('recentPages')
    .then(stored => {
        for (const [tabId, entry] of stored.recentPages || []) if (!recentPages.has(tabId)) recentPages.set(tabId, entry);
    })
    .catch(() => {});
let recentWrite = Promise.resolve();

function saveRecent() {
    recentWrite = recentWrite.then(() => sessionStore.set({ recentPages: [...recentPages.entries()] })).catch(() => {});
    return recentWrite;
}

const MAX_RECENT_PAGES = 20;
const MAX_RECENT_URL = 2048;

async function notePage(tabId, url) {
    if (!isWebUrl(url) || url.length > MAX_RECENT_URL) return;
    await recentLoad;
    const site = siteKey(hostnameOf(url));
    const entry = recentPages.get(tabId);
    if (!entry || entry.site !== site) recentPages.set(tabId, { site, urls: [url] });
    else if (entry.urls.includes(url)) return;
    else entry.urls = [...entry.urls, url].slice(-MAX_RECENT_PAGES);
    await saveRecent();
}

async function forgetRecent(tabId) {
    await recentLoad;
    if (recentPages.delete(tabId)) await saveRecent();
}

async function flagTab(tabId, hostname, pageUrl) {
    await flaggedLoad;
    const entry = flaggedTabs.get(tabId);
    // Same site, not the same host: www. and m. of one site share a trail.
    const sameSite = entry && siteKey(entry.host) === siteKey(hostname);
    if (sameSite && (!pageUrl || entry.urls.includes(pageUrl))) return;
    const next = sameSite ? entry : { host: hostname || '', urls: [] };
    await recentLoad;
    const recent = recentPages.get(tabId);
    if (!sameSite && recent && recent.site === siteKey(hostname)) next.urls = [...recent.urls];
    if (isWebUrl(pageUrl) && !next.urls.includes(pageUrl)) next.urls = [...next.urls, pageUrl].slice(-MAX_FLAGGED_URLS);
    flaggedTabs.set(tabId, next);
    await saveFlagged();
}

// newUrl: the tab's new address. A flag stays while the tab is on the same site (feeds
// change the address without loading a new page); it's cleared when it moves to another site.
// keepTrail: false while panic's "close tabs" option is off, so no new pages are remembered.
async function unflagTab(tabId, newUrl, keepTrail = true) {
    await flaggedLoad;
    if (!flaggedTabs.has(tabId)) return;
    const entry = flaggedTabs.get(tabId);
    if (newUrl && entry.host && siteKey(hostnameOf(newUrl)) === siteKey(entry.host)) {
        // Still on that site: remember this page too, so panic can remove it from history.
        if (keepTrail && isWebUrl(newUrl) && !entry.urls.includes(newUrl)) {
            entry.urls = [...entry.urls, newUrl].slice(-MAX_FLAGGED_URLS);
            await saveFlagged();
        }
        return;
    }
    flaggedTabs.delete(tabId);
    await saveFlagged();
}

// Drops the pages remembered for panic (when its option is switched off, or on request).
async function forgetPageTrail() {
    await flaggedLoad;
    await recentLoad;
    flaggedTabs.clear();
    recentPages.clear();
    await saveRecent();
    await sessionStore.remove(['flaggedTabs', 'recentPages']).catch(() => {});
}

// "Forget now" in Settings: the page addresses the extension holds for open tabs. Pages of
// filtered sites still waiting to be swept are removed from history first (when automatic
// removal is on). A filtered tab that's still open keeps only the page it shows, so its site
// data can still be cleared when it closes, as you chose.
async function forgetNow() {
    const settings = await getSettings();
    const open = new Map((await chrome.tabs.query({})).map(tab => [String(tab.id), tabUrl(tab)]));
    const pending = await updateSweep(map => {
        const urls = [];
        for (const key of Object.keys(map)) {
            urls.push(...(map[key] || []));
            const current = open.get(String(key));
            if (current && isWebUrl(current)) map[key] = [current];
            else delete map[key];
        }
        return urls;
    });
    const sweep = settings.enabled && settings.autoDeleteHistory && pending.length > 0;
    if (sweep) await deleteAll(pending).catch(error => console.warn('Sweep before forgetting failed', error));
    await forgetPageTrail();
    return { ok: true, swept: sweep ? pending.length : 0 };
}

// ---- Self-check (Settings only): what the extension holds and whether its parts work ----

// Names and sizes only, never the values: a list's length, an object's number of keys.
function describeStored(values) {
    return Object.entries(values || {}).map(([key, value]) => ({
        key,
        size: Array.isArray(value) ? value.length : value && typeof value === 'object' ? Object.keys(value).length : null
    })).sort((a, b) => a.key.localeCompare(b.key));
}

async function selfCheck({ model = false } = {}) {
    await bootBlocklist();
    const settings = await getSettings();
    const local = await chrome.storage.local.get(null);
    const session = await sessionStore.get(null).catch(() => ({}));
    let syncKeys = null;
    if (chrome.storage.sync) {
        try {
            syncKeys = Object.keys(await chrome.storage.sync.get(null)).length;
        } catch (error) {
            syncKeys = null;
        }
    }
    const { [SETTINGS_KEY]: storedSettings, ...otherLocal } = local;
    const lists = ['customDomains', 'excludedSites', 'blurDisabledSites', 'alwaysBlurSites', 'searchKeywords', 'extraBlocklists']
        .map(key => ({ key: `settings.${key}`, size: (settings[key] || []).length }));
    const saved = await listKeys().catch(() => []);
    let registered = null;
    if (chrome.scripting && chrome.scripting.getRegisteredContentScripts) {
        registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [CONTENT_SCRIPT_ID] }).catch(() => [])).length > 0;
    }
    const result = {
        version: chrome.runtime.getManifest().version,
        migration: {
            at: Number(local.syncMigratedAt) || 0,
            outcome: local.syncMigration || (local.syncMigratedAt ? 'copied' : ''),
            waiting: syncUnread,
            failures: Number(local.syncReadFailures) || 0,
            clearAfter: Number(local.syncClearAfter) || 0,
            syncKeys
        },
        stored: {
            local: [...describeStored(otherLocal), ...(storedSettings ? lists : [])],
            session: describeStored(session),
            lists: saved.map(String).map(key => key.startsWith(SOURCE_PREFIX) ? 'extra list' : key).sort()
        },
        list: { ...(await getBlocklistStatus()), lastUpdate: settings.lastBlocklistUpdate || 0 },
        pageScript: { needed: needsContentScript(settings), registered },
        capabilities: await getCapabilities()
    };
    if (model) result.model = await testModel();
    return result;
}

// Loads the model and checks the extension's own icon with it.
async function testModel() {
    if (!canClassify) return { ok: false, error: 'This browser can’t run the on-device model' };
    const started = Date.now();
    try {
        const predictions = await schedule(() => requestClassify(chrome.runtime.getURL('assets/icon128.png')));
        if (!predictions.length) throw new Error('The model gave no answer');
        return { ok: true, ms: Date.now() - started };
    } catch (error) {
        return { ok: false, error: error.message || 'The model failed to load' };
    }
}

// ---- Explanations and previews (Settings and popup only) ----

// Why the current site is (or isn't) filtered and blurred, rule by rule. Nothing here is
// stored; it's worked out when the popup asks.
async function explainSite(hostname) {
    await bootBlocklist();
    const settings = await getSettings();
    const host = String(hostname || '').toLowerCase();
    if (!host) return { host: '' };
    const listEntry = matchingEntry(host, domainSet);
    const customEntry = matchingEntry(host, customSet);
    const exceptionEntry = matchingEntry(host, new Set(settings.excludedSites));
    const neverEntry = matchingEntry(host, blurOffSet);
    const allEntry = matchingEntry(host, alwaysBlurSet);
    const filtered = Boolean(listEntry || customEntry) && !exceptionEntry;
    let blur = 'off';
    let blurReason = !settings.enabled ? 'extension' : !settings.blurEnabled ? 'switch' : '';
    if (!blurReason) {
        if (neverEntry) blurReason = 'never';
        else if (filtered) [blur, blurReason] = ['all', 'filtered'];
        else if (allEntry) [blur, blurReason] = ['all', 'allMedia'];
        else if (canClassify) [blur, blurReason] = ['detected', settings.blurUntilChecked ? 'untilChecked' : 'model'];
        else blurReason = 'noModel';
    }
    return {
        host,
        filtered,
        listEntry,
        customEntry,
        exceptionEntry,
        neverEntry,
        allEntry,
        history: filtered && settings.enabled && settings.autoDeleteHistory,
        // Why nothing happens: switched off, or paused until a time.
        enabled: settings.enabled,
        pausedUntil: !settings.enabled && settings.pausedUntil > Date.now() ? settings.pausedUntil : 0,
        blur,
        blurReason
    };
}

const PREVIEW_DAYS = 30;
const PREVIEW_SAMPLES = 8;

// What search cleanup would remove from the last 30 days, before you turn it on. Uses the
// keywords typed in Settings even if they aren't saved yet. remove: delete them now.
async function previewSearchCleanup(keywords, { remove = false } = {}) {
    await bootBlocklist();
    const settings = await getSettings();
    const trial = { ...settings, cleanSearches: true, searchKeywords: normalizeKeywords(keywords || settings.searchKeywords) };
    const trialRegex = keywordMatcher(trial.searchKeywords);
    const items = await historyApi.search({ text: '', startTime: Date.now() - PREVIEW_DAYS * 86400000, maxResults: 100000 });
    const queries = [];
    const seen = new Set();
    const urls = [];
    for (const item of items || []) {
        if (!item.url || urlIsProtected(item.url, settings) || !isFilteredSearch(item.url, trial, trialRegex)) continue;
        urls.push(item.url);
        const query = searchQuery(item.url);
        if (queries.length < PREVIEW_SAMPLES && !seen.has(query)) {
            seen.add(query);
            queries.push(query);
        }
    }
    if (remove) {
        const deleted = await deleteAll(urls);
        if (deleted) await bumpDeleted(deleted);
        return { count: urls.length, deleted, days: PREVIEW_DAYS };
    }
    return { count: urls.length, queries, days: PREVIEW_DAYS };
}

// Downloads a list source once to show what it holds, without saving or using it.
async function testBlocklistUrl(url) {
    const target = normalizeWebUrl(url);
    if (!target.startsWith('https:')) return { ok: false, error: 'Use an https link' };
    try {
        const domains = await fetchExtraList(target);
        return { ok: true, count: domains.length, sample: domains.slice(0, 5) };
    } catch (error) {
        return { ok: false, error: error.name === 'TimeoutError' ? 'Timed out' : (error.message || 'Download failed') };
    }
}

// ---- Passcode lock ----

async function readLock() {
    const stored = await chrome.storage.local.get('lock');
    return stored.lock || null;
}

async function unlockState() {
    const stored = await sessionStore.get('unlock');
    return stored.unlock || {};
}

// When the unlock ends. A shorter "Lock again after" applies to an unlock already running.
async function unlockedUntil() {
    const state = await unlockState();
    if (!(state.until > Date.now())) return 0;
    const until = state.at ? Math.min(state.until, state.at + await unlockWindowMs()) : state.until;
    return until > Date.now() ? until : 0;
}

async function isLocked() {
    const lock = await readLock();
    if (!lock) return false;
    return !(await unlockedUntil());
}

async function getLockState() {
    const lock = await readLock();
    const until = lock ? await unlockedUntil() : 0;
    const state = { until };
    const unlocked = Boolean(lock) && state.until > Date.now();
    return { enabled: Boolean(lock), locked: Boolean(lock) && !unlocked, until: unlocked ? state.until : 0 };
}

let unlockQueue = Promise.resolve();

// How long settings stay open after the passcode (Settings → Passcode → Lock again after).
async function unlockWindowMs() {
    const settings = await getSettings();
    return settings.lockMinutes * 60 * 1000;
}

// One attempt at a time, so parallel messages can't get round the wait after 5 wrong tries.
// recovery: true when the typed text is the recovery code instead of the passcode.
function unlock(passcode, { recovery = false } = {}) {
    const attempt = unlockQueue.then(() => tryUnlock(passcode, recovery));
    unlockQueue = attempt.catch(() => {});
    return attempt;
}

async function tryUnlock(passcode, recovery) {
    const lock = await readLock();
    if (!lock) return getLockState();
    const state = (await failureStore.get(FAILURE_KEY))[FAILURE_KEY] || {};
    if (!attemptAllowed(state)) throw new Error('Too many tries. Wait 30 seconds.');
    const ok = recovery ? await checkRecoveryCode(lock, passcode) : await checkPasscode(lock, passcode);
    if (!ok) {
        await failureStore.set({ [FAILURE_KEY]: { failures: (state.failures || 0) + 1, lastFailure: Date.now() } });
        throw new Error(recovery ? 'Wrong recovery code' : 'Wrong passcode');
    }
    await failureStore.remove(FAILURE_KEY);
    if (recovery) {
        // The code is for a forgotten passcode: it removes the lock; settings stay as they are.
        await chrome.storage.local.remove('lock');
        await sessionStore.remove('unlock');
        return { ...(await getLockState()), recovered: true };
    }
    await startUnlock();
    return getLockState();
}

async function startUnlock() {
    const at = Date.now();
    await sessionStore.set({ unlock: { at, until: at + await unlockWindowMs() } });
}

async function relock() {
    await sessionStore.remove('unlock');
    return getLockState();
}

async function setPasscode(passcode) {
    if (await isLocked()) throw new Error('Unlock first');
    if (!passcode) {
        await chrome.storage.local.remove('lock');
        await sessionStore.remove('unlock');
        return getLockState();
    }
    // A new recovery code each time; it's returned once, to be shown once, and only its hash
    // is kept.
    const recoveryCode = createRecoveryCode();
    await chrome.storage.local.set({ lock: { ...(await createLock(passcode)), recovery: await createRecovery(recoveryCode) } });
    await startUnlock();
    return { ...(await getLockState()), recoveryCode };
}

// ---- Sweep on leave: delete a filtered tab's URLs again once it closes or moves on ----

function updateSweep(mutate) {
    sweepWrite = sweepWrite.then(async () => {
        const stored = await sessionStore.get(SWEEP_KEY);
        const map = stored[SWEEP_KEY] || {};
        const result = mutate(map);
        await sessionStore.set({ [SWEEP_KEY]: map });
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

function peekSweep(tabId) {
    return updateSweep(map => [...(map[tabId] || [])]);
}

function takeSweep(tabId) {
    return updateSweep(map => {
        const list = map[tabId] || [];
        delete map[tabId];
        return list;
    });
}

// History is swept whenever the tab leaves the filtered site. Site data is cleared only when
// the tab closes: leaving can be a hop to a login, payment or age check that must keep cookies.
// force: panic, which cleans up even while the extension is off or paused.
async function sweepUrls(urls, { closed = false, force = false } = {}) {
    if (!urls || !urls.length) return;
    const settings = await getSettings();
    if (!settings.enabled && !force) return;
    await new Promise(resolve => setTimeout(resolve, SWEEP_DELAY_MS));
    if (settings.autoDeleteHistory || force) await deleteAll(urls);
    if (closed) await cleanSiteData(urls, settings.siteDataOnClose);
}

async function cleanSiteData(urls, mode) {
    if (mode === 'off' || !chrome.browsingData || !(await hasPermission('browsingData'))) return;
    const origins = [...new Set(urls.map(originOf).filter(Boolean))];
    if (!origins.length) return;
    // Cookies belong to the whole registrable domain, so keep data while any tab on the same
    // site (a.example.com and b.example.com alike) is still open.
    const openSites = new Set((await chrome.tabs.query({}))
        .map(tab => siteKey(hostnameOf(tab.pendingUrl || tab.url)))
        .filter(Boolean));
    const closed = origins.filter(origin => !openSites.has(siteKey(hostnameOf(origin))));
    if (!closed.length) return;
    if (IS_FIREFOX) {
        // Firefox removes data by hostname, and only for these types; its cache can't be
        // cleared for one site, so "cache only" isn't offered there.
        if (mode !== 'all') return;
        const hostnames = [...new Set(closed.map(hostnameOf).filter(Boolean))];
        await chrome.browsingData.remove({ hostnames }, { cookies: true, indexedDB: true, localStorage: true, serviceWorkers: true });
        return;
    }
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

const PANIC_LOOKBACK_MS = 24 * 60 * 60 * 1000;

// A tab still loading has its destination in pendingUrl.
const tabUrl = tab => tab.pendingUrl || tab.url;

// The tabs panic closes: filtered ones, and optionally those where the model blurred
// something on an ordinary site, or on a site set to "All media".
async function panicTargets(settings) {
    await flaggedLoad;
    const tabs = await chrome.tabs.query({});
    const filtered = tabs.filter(tab => urlIsProtected(tabUrl(tab), settings));
    const flagged = settings.panicCloseFlagged
        ? tabs.filter(tab => !filtered.includes(tab)
            && (flaggedTabs.has(tab.id) || isAlwaysBlurred(hostnameOf(tabUrl(tab)))))
        : [];
    return { tabs, filtered, flagged, targets: [...filtered, ...flagged] };
}

// Where panic sends you: the built-in quiet page, your own page, or a blank tab. A private
// window gets a blank tab instead of the built-in page, which can only open in a normal
// window and would pull it to the front.
function safePageOf(settings, incognito = false) {
    if (settings.panicSafeBuiltin) return incognito ? {} : { url: chrome.runtime.getURL('safe.html') };
    return settings.panicSafeUrl ? { url: settings.panicSafeUrl } : {};
}

// What panic would do right now, as counts only (no addresses leave the service worker).
// Counts only pages still in history. Hidden while settings are locked or the removal counts
// are switched off, like the other counts in the popup.
async function panicPreview() {
    await bootBlocklist();
    const settings = await getSettings();
    const safePage = settings.panicSafeBuiltin ? 'builtin' : settings.panicSafeUrl ? 'custom' : 'blank';
    if (!settings.showStats || (await getLockState()).locked) return { hidden: true, safePage, history: HAS_HISTORY };
    const { filtered, flagged, targets } = await panicTargets(settings);
    const inHistory = new Set();
    const items = await collectHistoryItems(Date.now() - PANIC_LOOKBACK_MS).catch(() => []);
    const recent = new Set(items.map(item => item.url));
    for (const item of items) if (shouldCleanHistoryItem(item, settings)) inHistory.add(item.url);
    const candidates = new Set();
    for (const tab of filtered) for (const url of [...await peekSweep(tab.id), tabUrl(tab)]) candidates.add(url);
    for (const tab of flagged) for (const url of [...((flaggedTabs.get(tab.id) || {}).urls || []), tabUrl(tab)]) if (isWebUrl(url)) candidates.add(url);
    for (const url of candidates) {
        if (inHistory.has(url)) continue;
        if (recent.has(url)) {
            inHistory.add(url);
            continue;
        }
        const visits = await historyApi.getVisits({ url }).catch(() => []);
        if (visits.length) inHistory.add(url);
    }
    return { tabs: targets.length, pages: inHistory.size, safePage, history: HAS_HISTORY };
}

async function panic() {
    await bootBlocklist();
    const settings = await getSettings();
    const { tabs, filtered, flagged, targets } = await panicTargets(settings);
    const urlOf = tabUrl;
    const byWindow = new Map();
    for (const tab of tabs) byWindow.set(tab.windowId, (byWindow.get(tab.windowId) || 0) + 1);
    const closingByWindow = new Map();
    for (const tab of targets) closingByWindow.set(tab.windowId, (closingByWindow.get(tab.windowId) || 0) + 1);

    // What to clean afterwards, read before the tabs go: each filtered tab's visits on the
    // site, and each flagged tab's pages.
    const filteredUrls = (await Promise.all(filtered.map(async tab => [...await peekSweep(tab.id), urlOf(tab)]))).flat();
    const flaggedUrls = flagged.flatMap(tab => [...((flaggedTabs.get(tab.id) || {}).urls || []), urlOf(tab)]).filter(isWebUrl);

    // Speed first: a tab stays in any window that would otherwise close (your safe page, or a
    // blank tab), then everything goes at once.
    const privateWindows = new Set(tabs.filter(tab => tab.incognito).map(tab => tab.windowId));
    const opened = new Set();
    await Promise.all([...closingByWindow].map(async ([windowId, closing]) => {
        if (closing < byWindow.get(windowId)) return;
        await chrome.tabs.create({ windowId, active: true, ...safePageOf(settings, privateWindows.has(windowId)) }).catch(() => {});
        opened.add(windowId);
    }));
    // A tab that closed in the meantime mustn't stop the rest.
    await Promise.all(targets.map(tab => chrome.tabs.remove(tab.id).catch(() => {})));
    // "Always switch to the safe page": the window in front shows it, even with tabs left.
    if (settings.panicShowSafe && chrome.windows) {
        const front = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
        if (front && !opened.has(front.id)) await chrome.tabs.create({ windowId: front.id, active: true, ...safePageOf(settings, front.incognito) }).catch(() => {});
    }
    if (settings.panicMute) {
        const audible = tabs.filter(tab => tab.audible && !targets.includes(tab));
        await Promise.all(audible.map(tab => chrome.tabs.update(tab.id, { muted: true }).catch(() => {})));
    }

    // Cleaning, which works even while the extension is off or paused. Filtered tabs get the
    // full sweep (history, and site data if you chose that); flagged tabs are on ordinary
    // sites, so only their pages leave history: cookies and sign-in stay.
    let deleted = 0;
    if (filteredUrls.length) await sweepUrls([...new Set(filteredUrls)], { closed: true, force: true }).catch(() => {});
    const uniqueFlagged = [...new Set(flaggedUrls)];
    for (const url of uniqueFlagged) {
        await historyApi.deleteUrl({ url }).then(() => { deleted += 1; }).catch(() => {});
    }
    for (const tab of flagged) flaggedTabs.delete(tab.id);
    if (flagged.length) await saveFlagged();
    if (deleted) await bumpDeleted(deleted);
    deleted += await clearMatchingHistory('today', { remember: false, since: Date.now() - PANIC_LOOKBACK_MS });
    return { closed: targets.length, deleted };
}

// ---- Content script: loaded only while blur or tab disguise is on ----

const PAGE_MATCHES = ['http://*/*', 'https://*/*'];

async function injectIntoOpenTabs() {
    const tabs = await chrome.tabs.query({ url: PAGE_MATCHES });
    await Promise.all(tabs.map(async tab => {
        const target = { tabId: tab.id, allFrames: true };
        try {
            // Removed first, so turning blur on and off again doesn't stack copies.
            if (chrome.scripting.removeCSS) await chrome.scripting.removeCSS({ target, files: ['content.css'] }).catch(() => {});
            await chrome.scripting.insertCSS({ target, files: ['content.css'] });
            await chrome.scripting.executeScript({ target, files: ['contentScript.js'] });
        } catch (error) {
            // Discarded tabs, the web store and error pages can't be scripted.
        }
    }));
}

async function registerPageScript() {
    const script = {
        id: CONTENT_SCRIPT_ID,
        matches: PAGE_MATCHES,
        js: ['contentScript.js'],
        css: ['content.css'],
        runAt: 'document_start',
        allFrames: true,
        persistAcrossSessions: true
    };
    try {
        // Also runs in about:blank / srcdoc frames of matching pages.
        await chrome.scripting.registerContentScripts([{ ...script, matchOriginAsFallback: true }]);
    } catch (error) {
        await chrome.scripting.registerContentScripts([script]);
    }
}

// With blur and disguise both off (the default), pages don't run any of this extension's code
// and never wake the service worker. Turning either on loads it into open tabs right away.
function syncContentScripts() {
    scriptSync = scriptSync.then(async () => {
        if (!chrome.scripting || !chrome.scripting.registerContentScripts) return;
        const settings = await getSettings();
        const want = needsContentScript(settings);
        const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [CONTENT_SCRIPT_ID] });
        if (want && !existing.length) {
            await registerPageScript();
            await injectIntoOpenTabs();
        } else if (!want && existing.length) {
            await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
        }
    }).catch(error => console.warn('Content script setup failed', error));
    return scriptSync;
}

// ---- Snooze: pause everything for a while, then turn back on by itself ----

// minutes: how long, or 'restart' for until the browser next starts (at most a day).
async function snooze(minutes) {
    const untilRestart = minutes === 'restart';
    const length = untilRestart ? RESTART_SNOOZE_MS : (Number(minutes) > 0 ? Number(minutes) * 60000 : SNOOZE_MS);
    const pausedUntil = Date.now() + length;
    chrome.alarms.create('resume', { when: pausedUntil });
    return saveSettings({ enabled: false, pausedUntil, pauseEndsOnRestart: untilRestart });
}

async function resume() {
    await chrome.alarms.clear('resume');
    return saveSettings({ enabled: true, pausedUntil: 0, pauseEndsOnRestart: false });
}

async function resumeIfDue({ startup = false } = {}) {
    const settings = await getSettings();
    if (!settings.pausedUntil) return;
    if (startup && settings.pauseEndsOnRestart) return resume();
    if (Date.now() >= settings.pausedUntil - 1000) await resume();
    else if (!(await chrome.alarms.get('resume'))) chrome.alarms.create('resume', { when: settings.pausedUntil });
}

async function reblur(tab, frameId) {
    if (!tab || tab.id === undefined) return;
    const options = typeof frameId === 'number' ? { frameId } : undefined;
    await chrome.tabs.sendMessage(tab.id, { action: 'REBLUR' }, options).catch(() => {});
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
    const settings = await getSettings();
    // Panic and cleaning only ever remove things, so they work even while the extension is
    // off or paused, which is exactly when a filtered tab may be open.
    if (command === 'clean-today') {
        await clearMatchingHistory('today', { remember: false });
        return;
    }
    if (command === 'panic') {
        await panic();
        return;
    }
    // Otherwise, with the extension off, shortcuts and menu entries do nothing.
    if (!settings.enabled) return;
    // A passcode also covers the shortcuts that lower protection.
    if (['toggle-blur', 'toggle-site-filter', 'toggle-site-blur'].includes(command) && await isLocked()) return;
    if (command === 'toggle-blur') {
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
}

async function setupContextMenus() {
    if (!chrome.contextMenus) return;
    const settings = await getSettings();
    chrome.contextMenus.removeAll(() => {
        void chrome.runtime.lastError;
        // Off switch in Settings: on a shared computer the menu entry itself can give things away.
        if (!settings.showContextMenu) return;
        const contexts = ['page', 'image', 'video', 'frame', 'link'];
        const documentUrlPatterns = ['http://*/*', 'https://*/*'];
        chrome.contextMenus.create({ id: 'nsh-root', title: 'Fadeshade', contexts, documentUrlPatterns });
        chrome.contextMenus.create({ id: 'toggle-site-filter', parentId: 'nsh-root', title: message('menuToggleSiteFilter', 'Filter or stop filtering this site'), contexts, documentUrlPatterns });
        chrome.contextMenus.create({ id: 'toggle-site-blur', parentId: 'nsh-root', title: message('menuToggleSiteBlur', 'Turn blur on or off for this site'), contexts, documentUrlPatterns });
        chrome.contextMenus.create({ id: 'panic', parentId: 'nsh-root', title: message('menuPanic', 'Panic: close filtered tabs'), contexts, documentUrlPatterns });
        // Only useful while blur is on: it blurs that image or video now, flagged or not.
        if (settings.enabled && settings.blurEnabled) {
            chrome.contextMenus.create({ id: 'reblur', title: message('menuBlurThis', 'Blur this'), contexts: ['image', 'video'], documentUrlPatterns });
        }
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
        alwaysBlur: !captchaFrame && isAlwaysBlurred(tabHost),
        aiBlur: canClassify,
        captchaFrame,
        hostname: frameHost || tabHost,
        tabHostname: tabHost
    };
}

// What a content script needs to know about its page, and nothing more (no site lists).
function pageStatus(status) {
    const fields = ['enabled', 'blurEnabled', 'blurIntensity', 'blurUntilChecked', 'disguiseTabs', 'disguiseTitle', 'disguiseIcon', 'listed', 'alwaysBlur', 'inExcluded', 'blurDisabled', 'captchaFrame', 'aiBlur'];
    return Object.fromEntries(fields.map(key => [key, status[key]]));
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
    if (LOCKED_ACTIONS.has(message.action)) {
        isLocked().then(locked => {
            if (locked) sendResponse({ ok: false, error: 'locked', locked: true });
            else handleMessage(message, sender, sendResponse);
        }).catch(error => sendResponse({ ok: false, error: error.message }));
        return true;
    }
    return handleMessage(message, sender, sendResponse);
});

function handleMessage(message, sender, sendResponse) {
    // Test builds only (see webpack.config.js): start over as if the service worker restarted,
    // so the update from 2.1 can be checked without reloading the extension.
    if (typeof __E2E__ !== 'undefined' && __E2E__ && message.action === 'E2E_FORGET_SETTINGS') {
        settingsCache = null;
        syncUnread = false;
        unsavedPatch = {};
        unsavedLoaded = false;
        syncGiveUp = false;
        syncFailureCounted = false;
        e2eBreakSync = Boolean(message.breakSync);
        sendResponse({ ok: true });
        return undefined;
    }
    // Test builds only: sync storage breaks or recovers without a restart.
    if (typeof __E2E__ !== 'undefined' && __E2E__ && message.action === 'E2E_BREAK_SYNC') {
        e2eBreakSync = Boolean(message.breakSync);
        sendResponse({ ok: true });
        return undefined;
    }

    // Test builds only: open the list database afresh (as after the update from 2.x) and
    // report what is in it.
    if (typeof __E2E__ !== 'undefined' && __E2E__ && message.action === 'E2E_REOPEN_DB') {
        reopenForTests();
        respond(listKeys().then(async keys => ({ keys, domains: await readDomains() })), sendResponse);
        return true;
    }

    switch (message.action) {
        case 'GET_SETTINGS':
            return respond(getSettings(), sendResponse);
        case 'GET_CAPABILITIES':
            return respond(getCapabilities(), sendResponse);
        case 'GET_SITE_STATUS': {
            const tabHostname = (sender.tab && hostnameOf(sender.tab.url)) || message.hostname || '';
            const frameHostname = message.hostname || tabHostname;
            const status = getSiteStatus(frameHostname, tabHostname);
            return respond(fromExtensionPage(sender) ? status : status.then(pageStatus), sendResponse);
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
        case 'SET_SITE_BLUR_MODE':
            return respond(setSiteBlurMode(message.hostname, message.mode), sendResponse);
        case 'GET_LOCK_STATE':
            return respond(getLockState(), sendResponse);
        case 'UNLOCK':
            return respond(unlock(String(message.passcode || ''), { recovery: message.recovery === true }), sendResponse);
        case 'EXPLAIN_SITE':
            return respond(explainSite(message.hostname), sendResponse);
        case 'PREVIEW_SEARCH_CLEANUP':
            return respond(previewSearchCleanup(message.keywords), sendResponse);
        case 'CLEAN_SEARCHES_NOW':
            // While locked, only the saved words can be used.
            return respond(isLocked().then(locked => previewSearchCleanup(locked ? null : message.keywords, { remove: true })), sendResponse);
        case 'TEST_BLOCKLIST_URL':
            return respond(testBlocklistUrl(message.url), sendResponse);
        case 'LOCK':
            return respond(relock(), sendResponse);
        case 'SET_PASSCODE':
            return respond(setPasscode(String(message.passcode || '')), sendResponse);
        case 'SNOOZE':
            return respond(snooze(message.minutes), sendResponse);
        case 'RESUME':
            return respond(resume(), sendResponse);
        case 'PANIC':
            return respond(panic().then(result => ({ ok: true, ...result })), sendResponse, { ok: false });
        case 'PANIC_PREVIEW':
            return respond(panicPreview().then(result => ({ ok: true, ...result })), sendResponse, { ok: false });
        case 'SELF_CHECK':
            return respond(selfCheck({ model: message.model === true }).then(result => ({ ok: true, ...result })), sendResponse, { ok: false });
        case 'FORGET_NOW':
            return respond(forgetNow(), sendResponse, { ok: false });
        case 'CLEAR_OLD_SYNC':
            return respond(clearOldSync(), sendResponse, { ok: false });
        case 'EXPORT_SETTINGS':
            return respond(getSettings().then(settings => ({ ok: true, backup: exportSettings(settings, chrome.runtime.getManifest().version) })), sendResponse, { ok: false });
        case 'IMPORT_SETTINGS':
            return respond(Promise.resolve()
                .then(() => saveSettings(parseBackup(message.backup)))
                .then(() => enforcePermissions())
                .then(settings => ({ ok: true, settings })), sendResponse, { ok: false });
        case 'GET_STATS':
            return respond(getStats(), sendResponse);
        case 'REPORT_URL':
            return respond(Promise.resolve({ url: reportUrl(message.hostname) }), sendResponse);
        case 'UPDATE_BLOCKLIST':
            return respond(bootBlocklist().then(() => updateBlocklist(true)).then(result => ({ ok: true, count: result.count, accepted: result.accepted, status: result.status })), sendResponse, { ok: false });
        case 'GET_BLOCKLIST_STATUS':
            return respond(bootBlocklist().then(getBlocklistStatus), sendResponse);
        default:
            return undefined;
    }
}

function reportUrl(hostname) {
    const host = String(hostname || '').replace(/[^a-z0-9.-]/gi, '');
    const params = new URLSearchParams({
        title: `Wrongly blurred on ${host || 'a site'}`,
        body: `**Site:** ${host || '(unknown)'}\n**Version:** ${chrome.runtime.getManifest().version}\n\nWhat was blurred that shouldn't be? (Please don't attach anything explicit.)\n`
    });
    return `${ISSUE_URL}?${params}`;
}

historyApi.onVisited.addListener(item => {
    if (!blocklistLoaded) {
        pendingVisits.push(item);
        return;
    }
    handleVisit(item).catch(error => console.warn('History visit handling failed', error));
});

// The service worker restarts often; recreating the alarm each time would keep pushing it back.
// A daily check; updateBlocklist itself decides whether the list is old enough to download.
// (Up to 2.1 this was a weekly 'updateBlocklist' alarm that always downloaded.)
chrome.alarms.clear('updateBlocklist').catch(() => {});
chrome.alarms.get('checkBlocklist').then(alarm => {
    if (!alarm) chrome.alarms.create('checkBlocklist', { periodInMinutes: 24 * 60 });
}).catch(error => console.warn('Alarm setup failed', error));
chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === 'checkBlocklist') {
        // Daily check; downloads only when the list is a week old, with the same retry rules as at start-up.
        bootBlocklist().then(() => updateBlocklist(false)).catch(error => console.warn('Scheduled blocklist update failed', error));
    }
    if (alarm.name === 'resume') {
        resumeIfDue().catch(error => console.warn('Resume failed', error));
    }
    if (alarm.name === 'closeOffscreen') {
        closeOffscreen().catch(error => console.warn('Closing offscreen document failed', error));
    }
});

// Pages can't read extension storage (see the access level below), so they are told about
// changes here and ask for their own status. Only blur-relevant changes make them rescan.
async function notifyTabs(rescan) {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map(tab => chrome.tabs.sendMessage(tab.id, { action: 'SETTINGS_CHANGED', rescan }).catch(() => {})));
}

// What follows a change of settings: badges, menus, the page script, open pages, lists.
async function reactToSettings(oldValue, newValue) {
    await refreshAllBadges();
    if (!oldValue || !newValue || ['showContextMenu', 'enabled', 'blurEnabled'].some(key => oldValue[key] !== newValue[key])) await setupContextMenus();
    if (needsContentScript(oldValue) !== needsContentScript(newValue)) await syncContentScripts();
    await notifyTabs(blurSettingsChanged(oldValue, newValue));
    // Panic's page trail is kept only while its option is on.
    if (oldValue && newValue && oldValue.panicCloseFlagged && !newValue.panicCloseFlagged) await forgetPageTrail();
    if (oldValue && newValue && JSON.stringify(oldValue.extraBlocklists) !== JSON.stringify(newValue.extraBlocklists)) {
        await bootBlocklist();
        await updateBlocklist(true);
    }
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    const { oldValue, newValue } = changes[SETTINGS_KEY];
    settingsCache = null;
    getSettings()
        .then(() => reactToSettings(oldValue, newValue))
        .catch(error => console.warn('Settings reload failed', error));
});

// Keep settings (including the user's site lists) away from content scripts running in pages.
if (chrome.storage.local.setAccessLevel) {
    chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
    chrome.tabs.get(tabId)
        .then(tab => updateBadge(tab.id, tab.url))
        .catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!changeInfo.url && changeInfo.status !== 'loading') return;
    updateBadge(tabId, tab.url).catch(() => {});
    if (!changeInfo.url) return;
    const url = changeInfo.url;
    (async () => {
        // Settings are loaded first: this event may be what woke the service worker.
        const settings = await getSettings();
        // Pages are remembered only for panic's "close tabs where something was blurred".
        if (settings.panicCloseFlagged) await notePage(tabId, url);
        await unflagTab(tabId, url, settings.panicCloseFlagged);
        if (!settings.panicCloseFlagged) return;
        // "All media" sites aren't checked by the model, so they're flagged here for panic.
        const host = hostnameOf(url);
        // The tab may have closed meanwhile; don't leave a flag for it behind.
        if (isWebUrl(url) && isAlwaysBlurred(host) && await chrome.tabs.get(tabId).catch(() => null)) await flagTab(tabId, host, url);
    })().catch(() => {});
    (async () => {
        await bootBlocklist();
        const settings = await getSettings();
        if (urlIsProtected(changeInfo.url, settings)) {
            await rememberForSweep(tabId, changeInfo.url);
        } else {
            // Left the filtered site in this tab: sweep its history now. The list is kept so
            // site data can still be cleared when the tab finally closes.
            await sweepUrls(await peekSweep(tabId));
        }
    })().catch(error => console.warn('Sweep tracking failed', error));
});

chrome.tabs.onRemoved.addListener(tabId => {
    forgetRecent(tabId).catch(() => {});
    unflagTab(tabId).catch(() => {});
    takeSweep(tabId)
        .then(urls => sweepUrls(urls, { closed: true }))
        .catch(error => console.warn('Sweep on close failed', error));
});

if (chrome.commands) {
    chrome.commands.onCommand.addListener((command, tab) => {
        runCommand(command, tab).catch(error => console.warn(`Command ${command} failed`, error));
    });
}

if (chrome.contextMenus) {
    chrome.contextMenus.onClicked.addListener((info, tab) => {
        if (info.menuItemId === 'reblur') {
            reblur(tab, info.frameId).catch(() => {});
            return;
        }
        runCommand(info.menuItemId, tab).catch(error => console.warn(`Menu ${info.menuItemId} failed`, error));
    });
}

// A feature whose optional permission is missing (revoked, or switched on by an imported
// backup) is turned off, so its switch never shows "on" while doing nothing.
async function enforcePermissions() {
    const settings = await getSettings();
    const patch = {};
    if (settings.cleanDownloads && !(await hasPermission('downloads'))) patch.cleanDownloads = false;
    if (settings.siteDataOnClose !== 'off' && !(await hasPermission('browsingData'))) patch.siteDataOnClose = 'off';
    return Object.keys(patch).length ? saveSettings(patch) : settings;
}

if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(added => {
    if ((added.permissions || []).includes('downloads')) watchDownloads();
});

if (chrome.permissions && chrome.permissions.onRemoved) chrome.permissions.onRemoved.addListener(() => {
    enforcePermissions().catch(error => console.warn('Permission check failed', error));
});

// Not every start-up fires another event, so the pause timer and page script are checked here.
chrome.runtime.onStartup.addListener(() => {
    if (failureStore === chrome.storage.local) chrome.storage.local.remove(FAILURE_KEY).catch(() => {});
    resumeIfDue({ startup: true }).catch(error => console.warn('Resume failed', error));
    syncContentScripts().catch(error => console.warn('Page script sync failed', error));
    bootBlocklist();
});

chrome.runtime.onInstalled.addListener(({ reason, previousVersion } = {}) => {
    // A new install has no 2.1 settings to wait for.
    if (reason === 'install') syncGiveUp = true;
    // A one-time card in the popup: a short tour after installing, what changed after an
    // update to a new feature version. Dismissed from the popup.
    const minor = version => String(version || '').split('.').slice(0, 2).join('.');
    if (reason === 'install' || (reason === 'update' && minor(previousVersion) !== minor(chrome.runtime.getManifest().version))) {
        chrome.storage.local.set({ welcome: { reason, from: previousVersion || '' } }).catch(() => {});
    }
    saveSettings({})
        .then(() => enforcePermissions())
        .catch(error => console.warn('Settings init failed', error));
    setupContextMenus().catch(error => console.warn('Menu setup failed', error));
    bootBlocklist();
});

watchDownloads();
syncContentScripts();
resumeIfDue().catch(error => console.warn('Resume check failed', error));
bootBlocklist().then(refreshAllBadges).catch(error => console.warn('Badge refresh failed', error));
