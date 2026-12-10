const { siteKey } = require('./domains');

// Search engines whose result pages can hold a query that led to a filtered site.
const ENGINES = [
    { host: /(^|\.)google\.[a-z.]+$/, path: /^\/(search|webhp|images)/, params: ['q'] },
    { host: /(^|\.)bing\.com$/, path: /^\/(search|images|videos|copilotsearch)/, params: ['q'] },
    { host: /(^|\.)duckduckgo\.com$/, path: /^\//, params: ['q'] },
    { host: /(^|\.)search\.yahoo\.com$/, path: /^\/search/, params: ['p'] },
    { host: /(^|\.)yandex\.[a-z.]+$/, path: /^\/(search|images|video)/, params: ['text'] },
    { host: /(^|\.)ya\.ru$/, path: /^\/(search|images|video)/, params: ['text'] },
    { host: /(^|\.)qwant\.com$/, path: /^\//, params: ['q'] },
    { host: /(^|\.)kagi\.com$/, path: /^\/(search|images|videos)/, params: ['q'] },
    { host: /(^|\.)search\.naver\.com$/, path: /^\//, params: ['query'] },
    // Searches inside big sites can name a filtered site too.
    { host: /(^|\.)youtube\.com$/, path: /^\/results/, params: ['search_query'] },
    { host: /(^|\.)reddit\.com$/, path: /^\/(search|r\/[^/]+\/search)/, params: ['q'] },
    { host: /(^|\.)ecosia\.org$/, path: /^\/(search|images|videos)/, params: ['q'] },
    { host: /(^|\.)search\.brave\.com$/, path: /^\/(search|images|videos)/, params: ['q'] },
    { host: /(^|\.)startpage\.com$/, path: /^\//, params: ['query', 'q'] },
    { host: /(^|\.)baidu\.com$/, path: /^\/s/, params: ['wd', 'word'] }
];

// Site names shorter than this are too likely to be ordinary words ("cam", "tube"), unless
// the name itself plainly reads as adult ("xnxx").
const MIN_LABEL_LENGTH = 6;
const MIN_ADULT_LABEL_LENGTH = 4;
// A name that plainly reads as adult counts even if the list has it under one ending only.
const ADULT_MARKER = /porn|sex|xxx|fuck|nude|naked|milf|hentai|xvid|xnxx|xham|pussy|slut|whore|nsfw|erotic|fetish|bdsm|jizz|incest|bokep|fap/;
// Any other name must be listed under this many endings (pornhub.com, .net, .xxx ...). That
// skips one-off squats such as reddit.rest or facebook.bi and ordinary words like camera.com.
const MIN_ENDINGS = 3;
// Ordinary words and big platforms that still slip through the rules above.
const NOT_SITE_NAMES = new Set([
    'reddit', 'facebook', 'tiktok', 'twitter', 'instagram', 'youtube', 'google', 'github',
    'wordpress', 'blogspot', 'tumblr', 'netlify', 'weebly', 'amazonaws', 'cloudfront',
    'adults', 'amateur', 'granny', 'leaked', 'superchat', 'virgins', 'strangeland', 'mobiblog',
    'motherless', 'semyana', 'kashtanka', 'videos', 'online', 'camera', 'private', 'german',
    'passion', 'mature', 'sexy', 'essex', 'sussex', 'middlesex', 'nudeln', 'sextant', 'sexton'
]);

function searchQuery(url) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch (error) {
        return '';
    }
    if (!/^https?:$/.test(parsed.protocol)) return '';
    const host = parsed.hostname.toLowerCase();
    const engine = ENGINES.find(item => item.host.test(host) && item.path.test(parsed.pathname));
    if (!engine) return '';
    for (const name of engine.params) {
        const value = parsed.searchParams.get(name);
        if (value) return value.trim().toLowerCase();
    }
    return '';
}

// "pornhub.com" -> "pornhub": the name people type when they search for a site. Only a
// registrable domain counts: "nsfw.reddit.com" must not turn "reddit" into a site name.
function siteLabel(domain) {
    const host = String(domain || '').toLowerCase().replace(/^www\./, '');
    const key = siteKey(host);
    if (key !== host) return '';
    const label = key.split('.')[0] || '';
    if (NOT_SITE_NAMES.has(label)) return '';
    const adult = ADULT_MARKER.test(label);
    return label.length >= (adult ? MIN_ADULT_LABEL_LENGTH : MIN_LABEL_LENGTH) ? label : '';
}

function buildLabelSet(domains) {
    const endings = new Map();
    for (const domain of domains || []) {
        const label = siteLabel(domain);
        if (!label) continue;
        if (ADULT_MARKER.test(label)) {
            endings.set(label, MIN_ENDINGS);
            continue;
        }
        const key = siteKey(String(domain).toLowerCase().replace(/^www\./, ''));
        const seen = endings.get(label);
        if (seen === MIN_ENDINGS) continue;
        const set = seen instanceof Set ? seen : new Set();
        set.add(key.slice(label.length + 1));
        endings.set(label, set.size >= MIN_ENDINGS ? MIN_ENDINGS : set);
    }
    const labels = new Set();
    for (const [label, value] of endings) if (value === MIN_ENDINGS) labels.add(label);
    return labels;
}

// Builds the labels once for a user's own short list, where every entry is meant: no
// endings rule, just the registrable-name and stop-word checks.
function buildCustomLabelSet(domains) {
    const labels = new Set();
    for (const domain of domains || []) {
        const label = siteLabel(domain);
        if (label) labels.add(label);
    }
    return labels;
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole words only: "sex" must not match "Essex", nor "ass" match "password".
function keywordMatcher(keywords) {
    const words = (keywords || []).filter(Boolean);
    if (!words.length) return null;
    return new RegExp(`(^|[^\\p{L}\\p{N}])(${words.map(escapeRegExp).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'u');
}

function normalizeKeywords(values) {
    const seen = new Set();
    const out = [];
    for (const value of values || []) {
        const word = String(value || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60);
        if (word.length < 3 || seen.has(word)) continue;
        seen.add(word);
        out.push(word);
    }
    return out.slice(0, 200);
}

// True when the query names a filtered site (as a domain or its name) or holds one of the
// user's own keywords.
function queryLooksFiltered(query, { domains, labels, keywords } = {}) {
    const text = String(query || '').toLowerCase();
    if (!text) return false;
    const tokens = text.split(/[^a-z0-9.-]+/).filter(Boolean);
    for (const token of tokens) {
        const bare = token.replace(/^www\./, '').replace(/\.$/, '');
        if (bare.includes('.') && domains && (domains.has(bare) || domains.has(siteKey(bare)))) return true;
        // "pornhub-downloader" names the site too.
        const names = new Set([bare.split('.')[0], ...bare.split(/[.-]/)]);
        for (const name of names) {
            if (labels && name.length >= MIN_ADULT_LABEL_LENGTH && labels.has(name)) return true;
        }
    }
    const matcher = keywords instanceof RegExp ? keywords : keywordMatcher(keywords);
    return Boolean(matcher && matcher.test(text));
}

module.exports = { searchQuery, siteLabel, buildLabelSet, buildCustomLabelSet, keywordMatcher, normalizeKeywords, queryLooksFiltered, MIN_LABEL_LENGTH };
