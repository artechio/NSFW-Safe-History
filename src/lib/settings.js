const { normalizeDomain } = require('./domains');

const SETTINGS_KEY = 'settings';

const SITE_DATA_MODES = ['off', 'cache', 'all'];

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
    lastBlocklistUpdate: 0,
    lastCleanRange: 'week'
};

const CLEAN_RANGES = {
    today: 1,
    week: 7,
    month: 30,
    all: 0
};

// Chromium keeps about 90 days of history; scanning further back only wastes thousands of queries.
const ALL_TIME_LOOKBACK_MS = 400 * 24 * 60 * 60 * 1000;

// Changes to these keys alter what content scripts blur, so only they trigger a rescan.
const BLUR_KEYS = ['enabled', 'blurEnabled', 'nsfwThreshold', 'customDomains', 'excludedSites', 'blurDisabledSites', 'disguiseTabs'];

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

function blurSettingsChanged(previous, next) {
    if (!previous || !next) return true;
    return BLUR_KEYS.some(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key]));
}

module.exports = {
    SETTINGS_KEY,
    SITE_DATA_MODES,
    DEFAULT_SETTINGS,
    CLEAN_RANGES,
    ALL_TIME_LOOKBACK_MS,
    normalizeSettings,
    normalizeCleanRange,
    historyStartTime,
    historyScanStart,
    blurSettingsChanged
};
