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

const SITE_NAMES = new Set(require('./siteNames'));
// Your own added sites count by name too, if the name is this long ("mysite" for mysite.com).
const MIN_LABEL_LENGTH = 6;
// Kept for your own list: names that are ordinary words or big platforms.
const NOT_SITE_NAMES = new Set([
    'reddit', 'facebook', 'tiktok', 'twitter', 'instagram', 'youtube', 'google', 'github',
    'wordpress', 'blogspot', 'tumblr', 'netlify', 'weebly', 'amazonaws', 'cloudfront'
]);

// Scripts written without spaces between words: a keyword there is found anywhere in the text.
const NO_SPACE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
// Scripts where words take prefixes and endings ("السكس", "سکسی", "порнофильмы"): a keyword
// matches at the start of a word, after an optional Arabic "ال".
const AFFIX_SCRIPT = /[\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Hebrew}]/u;

// One form for text from any keyboard: NFKC, lower case, Arabic and Persian letters folded
// (ك→ک, ي/ى→ی, ة→ه, أ/إ/آ→ا), no tatweel or vowel marks, the Persian half-space as a space,
// and single spaces.
function normalizeText(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[ً-ٰٟـ]/g, '')
        .replace(/ك/g, 'ک')
        .replace(/[يى]/g, 'ی')
        .replace(/ة/g, 'ه')
        .replace(/[أإآ]/g, 'ا')
        .replace(/[‌‍‎‏]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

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
        if (value) return normalizeText(value);
    }
    return '';
}

// "mysite.com" -> "mysite": the name of a site you added yourself, if it isn't a common word.
function siteLabel(domain) {
    const host = String(domain || '').toLowerCase().replace(/^www\./, '');
    const key = siteKey(host);
    if (key !== host) return '';
    const label = key.split('.')[0] || '';
    if (NOT_SITE_NAMES.has(label) || label.length < MIN_LABEL_LENGTH) return '';
    return label;
}

// The built-in names of well-known adult sites. (Up to 2.5.0 names were taken from the whole
// domain list, which turned ordinary words into "sites".)
function buildLabelSet() {
    return new Set(SITE_NAMES);
}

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

const WORD_EDGE = '(?:^|[^\\p{L}\\p{N}])';
const WORD_END = '(?=$|[^\\p{L}\\p{N}])';

function keywordPattern(word) {
    const text = escapeRegExp(word);
    if (NO_SPACE_SCRIPT.test(word)) return text;
    if (AFFIX_SCRIPT.test(word)) return `${WORD_EDGE}(?:ال)?${text}`;
    // Latin and others: whole words only, so "sex" doesn't match "Essex" nor "ass" "password".
    return `${WORD_EDGE}${text}${WORD_END}`;
}

function keywordMatcher(keywords) {
    const words = (keywords || []).map(normalizeText).filter(Boolean);
    if (!words.length) return null;
    return new RegExp(words.map(keywordPattern).join('|'), 'u');
}

// Shortest keyword: 3 characters, or 2 in scripts where a word is often two characters (色情).
function keywordLongEnough(word) {
    return word.length >= (NO_SPACE_SCRIPT.test(word) ? 2 : 3);
}

function normalizeKeywords(values) {
    const seen = new Set();
    const out = [];
    for (const value of values || []) {
        const word = normalizeText(value).slice(0, 60);
        if (!keywordLongEnough(word) || seen.has(word)) continue;
        seen.add(word);
        out.push(word);
    }
    return out.slice(0, 200);
}

// The typed words that normalizeKeywords drops, so Settings can say which and why.
function rejectedKeywords(values) {
    return (values || []).map(value => String(value || '').trim())
        .filter(value => value && !keywordLongEnough(normalizeText(value)));
}

// True when the query names a filtered site (as a domain or its name) or holds one of the
// user's own keywords.
function queryLooksFiltered(query, { domains, labels, keywords } = {}) {
    const text = normalizeText(query);
    if (!text) return false;
    const tokens = text.split(/[^a-z0-9.-]+/).filter(Boolean);
    for (const token of tokens) {
        const bare = token.replace(/^www\./, '').replace(/\.$/, '');
        if (bare.includes('.') && domains && (domains.has(bare) || domains.has(siteKey(bare)))) return true;
        // "pornhub-downloader" names the site too.
        const names = new Set([bare.split('.')[0], ...bare.split(/[.-]/)]);
        for (const name of names) {
            if (labels && name.length >= 4 && labels.has(name)) return true;
        }
    }
    const matcher = keywords instanceof RegExp ? keywords : keywordMatcher(keywords);
    return Boolean(matcher && matcher.test(text));
}

module.exports = { searchQuery, siteLabel, buildLabelSet, buildCustomLabelSet, keywordMatcher, normalizeKeywords, rejectedKeywords, normalizeText, queryLooksFiltered, MIN_LABEL_LENGTH, SITE_NAMES };
