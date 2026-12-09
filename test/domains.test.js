const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHosts, hostMatches, isExcluded, normalizeDomain } = require('../src/lib/domains');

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
