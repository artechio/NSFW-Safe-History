const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { searchQuery, buildLabelSet, buildCustomLabelSet, keywordMatcher, normalizeKeywords, queryLooksFiltered } = require('../src/lib/search');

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
    const domains = new Set(['adultsite.com', 'adultsite.net', 'adultsite.xxx', 'cam.com']);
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

test('site names come only from registrable domains seen under several endings', () => {
    const labels = buildLabelSet(['nsfw.reddit.com', 'reddit.rest', 'kurozenzen.github.io', 'camera.com',
        'oneshot.com', 'xnxx.com', 'bigsite.com', 'bigsite.net', 'bigsite.org']);
    assert.ok(!labels.has('reddit'), 'a subdomain or one-off squat does not name the platform');
    assert.ok(!labels.has('github'));
    assert.ok(!labels.has('camera'), 'ordinary word with one ending');
    assert.ok(!labels.has('oneshot'));
    assert.ok(labels.has('xnxx'), 'plainly adult names count even when short');
    assert.ok(labels.has('bigsite'));
    assert.ok(buildCustomLabelSet(['mysite.com']).has('mysite'), 'your own list needs no endings rule');
});

test('hyphenated site names match', () => {
    const labels = buildLabelSet(['pornhub.com']);
    assert.equal(queryLooksFiltered('pornhub-downloader', { labels }), true);
});

test('keywords match whole words only', () => {
    const matcher = keywordMatcher(normalizeKeywords(['sex', 'ass']));
    assert.equal(matcher.test('essex weather'), false);
    assert.equal(matcher.test('password reset'), false);
    assert.equal(matcher.test('sex tips'), true);
    assert.equal(queryLooksFiltered('middlesex hospital', { keywords: ['sex'] }), false);
    assert.equal(queryLooksFiltered('a+b (c)', { keywords: ['(c)'] }), true, 'special characters are escaped');
});

test('more engines and in-site searches are read', () => {
    assert.equal(searchQuery('https://ya.ru/search/?text=abc'), 'abc');
    assert.equal(searchQuery('https://www.bing.com/copilotsearch?q=abc'), 'abc');
    assert.equal(searchQuery('https://www.qwant.com/?q=abc'), 'abc');
    assert.equal(searchQuery('https://kagi.com/search?q=abc'), 'abc');
    assert.equal(searchQuery('https://search.naver.com/search.naver?query=abc'), 'abc');
    assert.equal(searchQuery('https://www.youtube.com/results?search_query=abc'), 'abc');
    assert.equal(searchQuery('https://www.reddit.com/search/?q=abc'), 'abc');
    assert.equal(searchQuery('https://www.youtube.com/watch?v=abc'), '');
});

test('ordinary searches survive the real bundled list', () => {
    const domains = fs.readFileSync(path.join(__dirname, '..', 'assets', 'blocklist.txt'), 'utf8').split(/\s+/).filter(Boolean);
    const ctx = { domains: new Set(domains), labels: buildLabelSet(domains), keywords: [] };
    const ordinary = ['wordpress themes', 'github actions', 'camera reviews', 'german lessons', 'tumblr dark mode',
        'facebook login', 'tiktok trends', 'private browsing', 'online shopping', 'angela merkel',
        'granny square crochet', 'area51 news', 'brunette hair', 'boyfriend gift', 'hamster cage', 'essex weather',
        'password reset', 'big boss', 'amateur radio', 'videos of cats', 'leaked trailer', 'mature trees',
        'teen vogue', 'gay pride parade', 'strip steak', 'weather today'];
    assert.deepEqual(ordinary.filter(query => queryLooksFiltered(query, ctx)), []);
    const adult = ['pornhub', 'xnxx', 'xvideos app', 'spankbang alternative', 'chaturbate login', 'brazzers',
        'xhamster.com', 'redtube premium'];
    assert.deepEqual(adult.filter(query => !queryLooksFiltered(query, ctx)), []);
});
