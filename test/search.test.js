const test = require('node:test');
const assert = require('node:assert/strict');
const { searchQuery, buildLabelSet, normalizeKeywords, queryLooksFiltered } = require('../src/lib/search');

test('searchQuery reads the query from known engines only', () => {
    assert.equal(searchQuery('https://www.google.com/search?q=Hello+World'), 'hello world');
    assert.equal(searchQuery('https://www.google.co.uk/search?q=x'), 'x');
    assert.equal(searchQuery('https://www.bing.com/search?q=abc'), 'abc');
    assert.equal(searchQuery('https://duckduckgo.com/?q=abc'), 'abc');
    assert.equal(searchQuery('https://search.yahoo.com/search?p=abc'), 'abc');
    assert.equal(searchQuery('https://yandex.ru/search/?text=abc'), 'abc');
    assert.equal(searchQuery('https://www.google.com/maps?q=abc'), '');
    assert.equal(searchQuery('https://example.com/search?q=abc'), '');
    assert.equal(searchQuery('not a url'), '');
});

test('queryLooksFiltered matches domains, site names and keywords', () => {
    const domains = new Set(['adultsite.com', 'cam.com']);
    const labels = buildLabelSet(domains);
    assert.ok(labels.has('adultsite'));
    assert.ok(!labels.has('cam'), 'short names are ignored');
    const ctx = { domains, labels, keywords: normalizeKeywords(['secret thing']) };
    assert.equal(queryLooksFiltered('adultsite videos', ctx), true);
    assert.equal(queryLooksFiltered('www.adultsite.com', ctx), true);
    assert.equal(queryLooksFiltered('sub.adultsite.com login', ctx), true);
    assert.equal(queryLooksFiltered('cam.com', ctx), true, 'a full domain still counts');
    assert.equal(queryLooksFiltered('best cam for vlogging', ctx), false);
    assert.equal(queryLooksFiltered('my secret thing here', ctx), true);
    assert.equal(queryLooksFiltered('weather tomorrow', ctx), false);
    assert.equal(queryLooksFiltered('', ctx), false);
});

test('normalizeKeywords trims, dedupes and drops tiny words', () => {
    assert.deepEqual(normalizeKeywords([' Foo ', 'foo', 'ab', 'Bar  Baz']), ['foo', 'bar baz']);
});
