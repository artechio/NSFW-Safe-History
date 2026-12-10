const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHosts, parseDomainList, acceptBlocklist, hostMatches, isExcluded, normalizeDomain } = require('../src/lib/domains');

test('parseHosts keeps domains and drops comments and addresses', () => {
    const domains = parseHosts(`
# comment
0.0.0.0 adult.example
127.0.0.1 localhost
||not-a-host
ads.example.com # trailing
`);
    assert.deepEqual(domains.sort(), ['ads.example.com', 'adult.example']);
});

test('hostMatches checks the hostname and its parents only', () => {
    const domains = new Set(['porn.example', 'cdn.images.test']);
    assert.equal(hostMatches('a.b.porn.example', domains), true);
    assert.equal(hostMatches('porn.example', domains), true);
    assert.equal(hostMatches('notporn.example', domains), false);
    assert.equal(hostMatches('example', domains), false);
    assert.equal(hostMatches('cdn.images.test', domains), true);
});

test('normalizeDomain rejects bare labels and addresses', () => {
    assert.equal(normalizeDomain('com'), '');
    assert.equal(normalizeDomain('0.0.0.0'), '');
    assert.equal(normalizeDomain('*.Adult.Example.'), 'adult.example');
});

test('isExcluded matches the hostname and its parents', () => {
    assert.equal(isExcluded('news.example', ['news.example']), true);
    assert.equal(isExcluded('www.news.example', ['news.example']), true);
    assert.equal(isExcluded('other.example', ['news.example']), false);
});

test('siteKey groups subdomains under their registrable domain', () => {
    const { siteKey } = require('../src/lib/domains');
    assert.equal(siteKey('a.example.com'), 'example.com');
    assert.equal(siteKey('b.c.example.com'), 'example.com');
    assert.equal(siteKey('example.com'), 'example.com');
    assert.equal(siteKey('shop.example.co.uk'), 'example.co.uk');
    assert.equal(siteKey(''), '');
});

test('parseDomainList takes plain lists and hosts files, and refuses web pages', () => {
    assert.deepEqual(parseDomainList('# list\nadult.example\n0.0.0.0 other.example # note\n').domains, ['adult.example', 'other.example']);
    assert.deepEqual(parseDomainList('127.0.0.1 a.example\n::1 b.example').domains, ['a.example', 'b.example']);
    const html = parseDomainList('<!doctype html><html><body>see github.com and example.org</body></html>');
    assert.deepEqual(html.domains, []);
    assert.match(html.error, /web page/);
    const prose = parseDomainList('This list blocks example.com and more\n||ads.example^');
    assert.deepEqual(prose.domains, [], 'prose and adblock rules give nothing');
    assert.match(prose.error, /No domains/);
});

test('acceptBlocklist ignores a list that shrank by more than half', () => {
    const big = Array.from({ length: 2000 }, (_, i) => `d${i}.example`);
    assert.equal(acceptBlocklist(big.slice(0, 900), 2000, false), false);
    assert.equal(acceptBlocklist(big.slice(0, 1200), 2000, false), true);
    assert.equal(acceptBlocklist(big.slice(0, 900), 2000, true), true, 'you changed the sources');
    assert.equal(acceptBlocklist(big.slice(0, 10), 500, false), true, 'tiny previous list');
    assert.equal(acceptBlocklist([], 0, true), false);
});

test('matchingEntry names the list entry that covers a host', () => {
    const { matchingEntry } = require('../src/lib/domains');
    const set = new Set(['adult.example', 'sub.other.example']);
    assert.equal(matchingEntry('www.adult.example', set), 'adult.example');
    assert.equal(matchingEntry('sub.other.example', set), 'sub.other.example');
    assert.equal(matchingEntry('other.example', set), '');
});
