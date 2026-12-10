const { siteKey } = require('./domains');

// Search engines whose result pages can hold a query that led to a filtered site.
const ENGINES = [
    { host: /(^|\.)google\.[a-z.]+$/, path: /^\/(search|webhp|images)/, params: ['q'] },
    { host: /(^|\.)bing\.com$/, path: /^\/(search|images|videos)/, params: ['q'] },
    { host: /(^|\.)duckduckgo\.com$/, path: /^\//, params: ['q'] },
    { host: /(^|\.)search\.yahoo\.com$/, path: /^\/search/, params: ['p'] },
    { host: /(^|\.)yandex\.[a-z.]+$/, path: /^\/(search|images|video)/, params: ['text'] },
    { host: /(^|\.)ecosia\.org$/, path: /^\/(search|images|videos)/, params: ['q'] },
    { host: /(^|\.)search\.brave\.com$/, path: /^\/(search|images|videos)/, params: ['q'] },
    { host: /(^|\.)startpage\.com$/, path: /^\//, params: ['query', 'q'] },
    { host: /(^|\.)baidu\.com$/, path: /^\/s/, params: ['wd', 'word'] }
];

// Site names shorter than this are too likely to be ordinary words ("cam", "tube").
const MIN_LABEL_LENGTH = 6;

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

// "pornhub.com" -> "pornhub": the name people type when they search for a site.
function siteLabel(domain) {
    const key = siteKey(domain);
    const label = key.split('.')[0] || '';
    return label.length >= MIN_LABEL_LENGTH ? label : '';
}

function buildLabelSet(domains) {
    const labels = new Set();
    for (const domain of domains || []) {
        const label = siteLabel(domain);
        if (label) labels.add(label);
    }
    return labels;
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
        const name = bare.split('.')[0];
        if (labels && name.length >= MIN_LABEL_LENGTH && labels.has(name)) return true;
    }
    return (keywords || []).some(word => text.includes(word));
}

module.exports = { searchQuery, siteLabel, buildLabelSet, normalizeKeywords, queryLooksFiltered, MIN_LABEL_LENGTH };
