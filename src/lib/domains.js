const BLOCKLIST_URL = 'https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts';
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
    BLOCKLIST_INTERVAL_MS,
    parseHosts,
    normalizeDomain,
    hostMatches,
    isExcluded
};
