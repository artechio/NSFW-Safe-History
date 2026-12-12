const { normalizeDomain } = require('./domains');
const { normalizeKeywords } = require('./search');

const SETTINGS_KEY = 'settings';

const SITE_DATA_MODES = ['off', 'cache', 'all'];
const DISGUISE_ICONS = ['blank', 'document', 'search'];
const SNOOZE_MS = 15 * 60 * 1000;
// "Until I restart the browser" still ends after a day, in case the browser stays open. Phones
// restart the browser often on their own, so the popup doesn't offer it there.
const RESTART_SNOOZE_MS = 24 * 60 * 60 * 1000;

const DEFAULT_SETTINGS = {
    enabled: true,
    autoDeleteHistory: true,
    blurEnabled: false,
    blurIntensity: 20,
    nsfwThreshold: 0.7,
    excludedSites: [],
    customDomains: [],
    blurDisabledSites: [],
    disguiseTabs: false,
    showBadge: true,
    showStats: true,
    siteDataOnClose: 'off',
    cleanDownloads: false,
    showContextMenu: true,
    blurUntilChecked: false,
    disguiseTitle: '',
    disguiseIcon: 'blank',
    pausedUntil: 0,
    pauseEndsOnRestart: false,
    alwaysBlurSites: [],
    panicSafeUrl: '',
    panicSafeBuiltin: false,
    panicCloseFlagged: false,
    panicMute: false,
    panicShowSafe: false,
    lockMinutes: 10,
    cleanSearches: false,
    searchKeywords: [],
    extraBlocklists: [],
    lastBlocklistUpdate: 0,
    lastCleanRange: 'week'
};

// How long settings stay unlocked after the passcode is entered.
const LOCK_MINUTES = [1, 5, 10, 30];

const CLEAN_RANGES = {
    today: 1,
    week: 7,
    month: 30,
    all: 0
};

// Chromium keeps about 90 days of history; scanning further back only wastes thousands of queries.
const ALL_TIME_LOOKBACK_MS = 400 * 24 * 60 * 60 * 1000;

// Changes to these keys alter what content scripts blur, so only they trigger a rescan.
const BLUR_KEYS = ['enabled', 'blurEnabled', 'nsfwThreshold', 'customDomains', 'excludedSites', 'blurDisabledSites', 'disguiseTabs', 'blurUntilChecked', 'disguiseTitle', 'disguiseIcon', 'alwaysBlurSites'];

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function uniqueDomains(values) {
    const domains = [];
    const seen = new Set();

    for (const value of values || []) {
        const domain = normalizeDomain(value);
        if (!domain || seen.has(domain)) continue;
        seen.add(domain);
        domains.push(domain);
    }

    return domains;
}

const MAX_EXTRA_BLOCKLISTS = 5;

// Only plain http(s) addresses; anything else (javascript:, data:, typos) becomes ''.
function normalizeWebUrl(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
        const url = new URL(text);
        return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url.href : '';
    } catch (error) {
        return '';
    }
}

function normalizeCleanRange(value) {
    if (CLEAN_RANGES[value] !== undefined) return value;
    return DEFAULT_SETTINGS.lastCleanRange;
}

function normalizeSettings(raw) {
    const source = raw || {};
    const blurIntensity = Number(source.blurIntensity);
    const nsfwThreshold = Number(source.nsfwThreshold);

    return {
        enabled: source.enabled !== false,
        autoDeleteHistory: source.autoDeleteHistory !== false,
        blurEnabled: source.blurEnabled === true,
        blurIntensity: clamp(Number.isFinite(blurIntensity) ? blurIntensity : DEFAULT_SETTINGS.blurIntensity, 5, 40),
        nsfwThreshold: clamp(Number.isFinite(nsfwThreshold) ? nsfwThreshold : DEFAULT_SETTINGS.nsfwThreshold, 0.5, 0.95),
        excludedSites: uniqueDomains(source.excludedSites),
        customDomains: uniqueDomains(source.customDomains),
        blurDisabledSites: uniqueDomains(source.blurDisabledSites),
        disguiseTabs: source.disguiseTabs === true,
        showBadge: source.showBadge !== false,
        showStats: source.showStats !== false,
        siteDataOnClose: SITE_DATA_MODES.includes(source.siteDataOnClose) ? source.siteDataOnClose : DEFAULT_SETTINGS.siteDataOnClose,
        cleanDownloads: source.cleanDownloads === true,
        showContextMenu: source.showContextMenu !== false,
        blurUntilChecked: source.blurUntilChecked === true,
        disguiseTitle: String(source.disguiseTitle || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60),
        disguiseIcon: DISGUISE_ICONS.includes(source.disguiseIcon) ? source.disguiseIcon : DEFAULT_SETTINGS.disguiseIcon,
        pausedUntil: Math.max(0, Number(source.pausedUntil) || 0),
        pauseEndsOnRestart: source.pauseEndsOnRestart === true,
        alwaysBlurSites: uniqueDomains(source.alwaysBlurSites),
        panicSafeUrl: normalizeWebUrl(source.panicSafeUrl),
        panicSafeBuiltin: source.panicSafeBuiltin === true,
        panicCloseFlagged: source.panicCloseFlagged === true,
        panicMute: source.panicMute === true,
        panicShowSafe: source.panicShowSafe === true,
        lockMinutes: LOCK_MINUTES.includes(Number(source.lockMinutes)) ? Number(source.lockMinutes) : DEFAULT_SETTINGS.lockMinutes,
        cleanSearches: source.cleanSearches === true,
        searchKeywords: normalizeKeywords(source.searchKeywords),
        extraBlocklists: [...new Set((source.extraBlocklists || []).map(normalizeWebUrl).filter(url => url.startsWith('https:')))].slice(0, MAX_EXTRA_BLOCKLISTS),
        lastBlocklistUpdate: Number(source.lastBlocklistUpdate) || 0,
        lastCleanRange: normalizeCleanRange(source.lastCleanRange)
    };
}

function historyStartTime(range) {
    const key = normalizeCleanRange(range);
    const days = CLEAN_RANGES[key];
    if (!days) return 0;
    if (key === 'today') {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        return start.getTime();
    }
    return Date.now() - days * 24 * 60 * 60 * 1000;
}

function historyScanStart(range, now = Date.now()) {
    return Math.max(historyStartTime(range), now - ALL_TIME_LOOKBACK_MS);
}

// Pages only need the content script for blur or tab disguise; otherwise it isn't loaded at all.
function needsContentScript(settings) {
    return Boolean(settings && settings.enabled && (settings.blurEnabled || settings.disguiseTabs));
}

function blurSettingsChanged(previous, next) {
    if (!previous || !next) return true;
    return BLUR_KEYS.some(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key]));
}

module.exports = {
    SETTINGS_KEY,
    SITE_DATA_MODES,
    DISGUISE_ICONS,
    SNOOZE_MS,
    RESTART_SNOOZE_MS,
    DEFAULT_SETTINGS,
    CLEAN_RANGES,
    ALL_TIME_LOOKBACK_MS,
    normalizeSettings,
    normalizeCleanRange,
    historyStartTime,
    historyScanStart,
    blurSettingsChanged,
    needsContentScript,
    normalizeWebUrl,
    MAX_EXTRA_BLOCKLISTS,
    LOCK_MINUTES
};
