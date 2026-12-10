const BLOCKLIST_URL = 'https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts';
// The same file through jsDelivr, used when GitHub can't be reached.
const BLOCKLIST_MIRROR_URL = 'https://cdn.jsdelivr.net/gh/StevenBlack/hosts@master/alternates/porn-only/hosts';
const BLOCKLIST_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function parseHosts(text) {
    const domains = new Set();
    const lines = String(text || '').split('\n');

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;

        const withoutComment = line.split('#')[0].trim();
        const parts = withoutComment.split(/\s+/).filter(Boolean);

        for (const part of parts) {
            const domain = normalizeDomain(part);
            if (domain) domains.add(domain);
        }
    }

    return [...domains];
}

const LIST_IPS = new Set(['0.0.0.0', '127.0.0.1', '::', '::1', '::0']);

// Stricter reader for lists you add yourself: each line is "domain" or "0.0.0.0 domain".
// Anything else (HTML, adblock rules, prose) is skipped, so a wrong link can't turn random
// words into filtered sites. Returns { domains, error }.
function parseDomainList(text) {
    const body = String(text || '');
    if (/^\s*</.test(body) || /<html[\s>]/i.test(body.slice(0, 2000))) {
        return { domains: [], error: 'This is a web page, not a domain list. Use the raw file link.' };
    }
    const domains = new Set();
    for (const rawLine of body.split('\n')) {
        const line = rawLine.split('#')[0].trim();
        if (!line) continue;
        const parts = line.split(/\s+/);
        let candidate = '';
        if (parts.length === 1) candidate = parts[0];
        else if (parts.length === 2 && LIST_IPS.has(parts[0])) candidate = parts[1];
        else continue;
        const domain = normalizeDomain(candidate);
        if (domain && domain.includes('.')) domains.add(domain);
    }
    if (!domains.size) return { domains: [], error: 'No domains found. Use a plain list or hosts file.' };
    return { domains: [...domains], error: '' };
}

// A list that suddenly lost more than half its entries is more likely a broken upstream file
// than a real change, so it's ignored unless you changed the sources yourself.
// Guards the main list against a broken download: a copy less than half the size of the
// last good one is ignored. Extra lists aren't checked, since you add and remove those.
function acceptBlocklist(next, previousCount) {
    if (!next || !next.length) return false;
    if (!previousCount || previousCount < 1000) return true;
    return next.length >= previousCount * 0.5;
}

function normalizeDomain(value) {
    if (!value) return '';
    let domain = String(value).trim().toLowerCase();
    domain = domain.replace(/^\*\./, '').replace(/\.$/, '');
    if (!domain || domain === 'localhost' || IPV4.test(domain)) return '';
    if (domain.includes(':') || domain.includes('/')) return '';
    if (!domain.includes('.')) return '';
    if (!/^[a-z0-9.-]+$/.test(domain)) return '';
    if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return '';
    return domain;
}

// The list entry that covers this host (the host itself or a parent domain), or ''.
function matchingEntry(hostname, domainSet) {
    let host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
    if (!host || host.includes(':')) return '';
    while (host.includes('.')) {
        if (domainSet.has(host)) return host;
        host = host.slice(host.indexOf('.') + 1);
    }
    return '';
}

function hostMatches(hostname, domainSet) {
    let host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
    if (!host || host.includes(':')) return false;

    while (host.includes('.')) {
        if (domainSet.has(host)) return true;
        host = host.slice(host.indexOf('.') + 1);
    }

    return false;
}

function isExcluded(hostname, excludedSites) {
    if (!excludedSites || !excludedSites.length) return false;
    const excludedSet = excludedSites instanceof Set
        ? excludedSites
        : new Set(excludedSites);
    return hostMatches(hostname, excludedSet);
}

// Common two-part public suffixes. Not a full Public Suffix List, but enough to avoid treating
// every *.co.uk site as one site. Cookies are cleared per registrable domain, so this is the
// unit used to decide whether a site is still open in another tab.
const TWO_PART_SUFFIXES = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'co.jp', 'ne.jp', 'or.jp', 'com.au', 'net.au', 'org.au',
    'co.nz', 'co.za', 'com.br', 'com.mx', 'com.ar', 'com.tr', 'com.cn', 'com.hk', 'com.tw', 'com.sg',
    'co.in', 'co.kr', 'co.il', 'co.id', 'com.my', 'com.ph', 'com.vn', 'com.ua', 'com.pl', 'co.ir', 'ac.ir'
]);

function siteKey(hostname) {
    const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
    const parts = host.split('.').filter(Boolean);
    if (parts.length <= 2) return parts.join('.');
    const lastTwo = parts.slice(-2).join('.');
    return TWO_PART_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

module.exports = {
    siteKey,
    BLOCKLIST_URL,
    BLOCKLIST_MIRROR_URL,
    BLOCKLIST_INTERVAL_MS,
    parseHosts,
    parseDomainList,
    acceptBlocklist,
    normalizeDomain,
    hostMatches,
    matchingEntry,
    isExcluded
};
