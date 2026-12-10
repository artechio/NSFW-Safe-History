const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
    searchQuery, buildLabelSet, buildCustomLabelSet, keywordMatcher, normalizeKeywords, rejectedKeywords,
    normalizeText, queryLooksFiltered
} = require('../src/lib/search');
const SITE_NAMES = require('../src/lib/siteNames');

const domains = new Set(fs.readFileSync(path.join(__dirname, '..', 'assets', 'blocklist.txt'), 'utf8').split(/\s+/).filter(Boolean));
const realContext = { domains, labels: buildLabelSet(), keywords: [] };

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

test('the built-in site names are distinct, lower-case and not common words', () => {
    assert.equal(new Set(SITE_NAMES).size, SITE_NAMES.length);
    for (const name of SITE_NAMES) assert.match(name, /^[a-z0-9]{4,}$/, name);
    for (const word of ['naked', 'porn', 'sexto', 'camera', 'blacked', 'playboy', 'motherless', 'nudes', 'xxxl']) {
        assert.ok(!SITE_NAMES.includes(word), word);
    }
});

test('your own sites count by name, unless the name is short or a big platform', () => {
    const labels = buildCustomLabelSet(['mysite.com', 'abc.com', 'nsfw.reddit.com', 'reddit.com']);
    assert.ok(labels.has('mysite'));
    assert.ok(!labels.has('abc'));
    assert.ok(!labels.has('reddit'));
    assert.equal(queryLooksFiltered('mysite login', { labels }), true);
});

test('full domains on the list count; hyphenated site names count', () => {
    assert.equal(queryLooksFiltered('www.pornhub.com', realContext), true);
    assert.equal(queryLooksFiltered('pornhub-downloader', realContext), true);
    assert.equal(queryLooksFiltered('weather.com', realContext), false);
});

// A few hundred everyday searches, including words that are also parts of listed domains.
const ORDINARY = `طرز تهیه کسکس|분야동향 보고서|e621 side effects|huggingface modelhub|iafd conference|xcafe menu|درمان سکسکه|wordpress themes|github actions|camera reviews|german lessons|tumblr dark mode|facebook login
tiktok trends|private browsing|online shopping|angela merkel|granny square crochet|area51 news|brunette hair
boyfriend gift|hamster cage|essex weather|password reset|big boss|amateur radio|videos of cats|leaked trailer
mature trees|teen vogue|gay pride parade|strip steak|weather today|naked mole rat|the naked gun
pussy riot documentary|nudes renaissance painting|erotic novels booker prize|incest laws by state
how to block porn on router|porn addiction help|what does nsfw mean|sexo masculino feminino formulario
sexto grado primaria|xxxl shirt|squirt gun amazon|ford tranny fluid change|frutas maduras|bukkake udon recipe
yellowstone livecams|playboy interview jimmy carter|blacked out drunk|tushy squatty potty|kemono friends anime
motherless brooklyn movie|coomer meme|luscious hair tips|hitomi tanaka singer|the vixen movie|kink in hose
rule of thirds photography|cam timing belt|webcam not working|chat gpt|live stream football|tube amplifier
hub motor bike|fan club tickets|only fans of the band|red gifts for christmas|clips for hair|jasmine rice
bongo drums|strip club ordinance zoning|stripe payments api|sexual health clinic near me|breast cancer screening
breastfeeding tips|anal fissure treatment|cocktail recipes|dick van dyke|moby dick summary|cumulus clouds
scunthorpe united|middlesex hospital|sussex university|sextant navigation|therapist near me|analyst jobs
assassin's creed|classic cars|bass guitar|grass seed|passport renewal|hot dog recipe|hot wheels
xbox game pass|xxx movie vin diesel|triple x syndrome|nude color lipstick|bare minimum meaning|adult education classes
adult dog food|mature content rating|hentai meaning in japanese|doujinshi convention|manga reader app
javascript tutorial|java download|jav throw|dino tube toy|pornography law history|sex education curriculum
gender reveal|escort ford car|call girl song|naked juice|naked wines|nakedcat breed|free ones solitaire
data analysis python|metal art|met art museum|spank bank meaning|red tube light|you porn meaning|x videos editor
onlyfans tax uk|onlyfans news|best laptops 2026|how to tie a tie|python list comprehension|nearest pharmacy
flights to tehran|persian new year|tahdig recipe|iran football team|learn farsi|dubai visa|train times
bbc news|amazon prime video|netflix new releases|spotify wrapped|apple watch bands|samsung galaxy s26
microsoft edge extensions|chrome flags|linux mint download|vpn comparison|password manager|two factor auth
mortgage calculator|tax return deadline|pension forecast|electric car grants|heat pump cost|solar panels
marathon training plan|yoga for beginners|keto diet|protein powder|running shoes|cycling routes
museum opening hours|theatre tickets|concert dates|book club picks|crossword answers|wordle today
toddler sleep regression|baby names|school holidays|university rankings|scholarship deadlines|student loans
used cars|car insurance|mot check|tyre pressure|engine oil types|windscreen repair`;

test('ordinary searches survive the real bundled list', () => {
    const queries = ORDINARY.split(/[|\n]/).map(query => query.trim()).filter(Boolean);
    assert.ok(queries.length >= 170, String(queries.length));
    const removed = queries.filter(query => queryLooksFiltered(query, realContext));
    // A search that names a listed site is removed on purpose, even about the business side.
    assert.deepEqual(removed, ['onlyfans tax uk', 'onlyfans news']);
});

const ADULT = `pornhub|pornhub premium|xnxx|xvideos app|spankbang alternative|chaturbate login|brazzers|xhamster.com
redtube premium|onlyfans leaks|fansly free|redgifs|stripchat tokens|bongacams|livejasmin|manyvids
nhentai 177013|rule34 overwatch|hanime|missav|javlibrary|literotica stories|eporner|youjizz
myfreecams|camsoda|realitykings|naughtyamerica|bangbros|8muses comics|f95zone games|gelbooru|thothub
fapello|erome albums|beeg videos|tube8|porntrex|hqporner|txxx|adultfriendfinder|metart|imagefap`;

test('searches for well-known adult sites are caught', () => {
    const queries = ADULT.split(/[|\n]/).map(query => query.trim()).filter(Boolean);
    assert.deepEqual(queries.filter(query => !queryLooksFiltered(query, realContext)), []);
});

test('keywords: whole words in Latin, inside words for scripts without spaces', () => {
    const latin = keywordMatcher(normalizeKeywords(['sex', 'ass']));
    assert.equal(latin.test('essex weather'), false);
    assert.equal(latin.test('password reset'), false);
    assert.equal(latin.test('sex tips'), true);
    assert.equal(queryLooksFiltered('免费色情片', { keywords: normalizeKeywords(['色情']) }), true);
    assert.equal(queryLooksFiltered('ดูหนังโป๊ฟรี', { keywords: normalizeKeywords(['หนังโป๊']) }), true);
    assert.equal(queryLooksFiltered('エロ動画', { keywords: normalizeKeywords(['エロ']) }), true);
    assert.equal(queryLooksFiltered('a+b (c)', { keywords: ['(c)'] }), true, 'special characters are escaped');
    assert.equal(queryLooksFiltered('야동을 보다', { keywords: normalizeKeywords(['야동']) }), true, 'Korean 2-syllable word with a particle');
    assert.equal(queryLooksFiltered('pornstar list', { keywords: normalizeKeywords(['porn*']) }), true, 'trailing * matches any ending');
    assert.equal(queryLooksFiltered('pornstar list', { keywords: normalizeKeywords(['porn']) }), false);
    assert.equal(queryLooksFiltered('무료야동', { keywords: normalizeKeywords(['야동']) }), true, 'Korean compounds');
    assert.equal(queryLooksFiltered('야동사이트', { keywords: normalizeKeywords(['야동']) }), true, 'Korean: at the start of a word');
    assert.equal(queryLooksFiltered('분야동향 보고서', { keywords: normalizeKeywords(['야동']) }), false, 'Korean: not inside an unrelated word');
    assert.equal(queryLooksFiltered('सेक्सी वीडियो', { keywords: normalizeKeywords(['सेक्स']) }), true, 'Hindi: a vowel sign may follow');
    assert.equal(queryLooksFiltered('कामुक', { keywords: normalizeKeywords(['काम']) }), false, 'combining marks belong to the word');
    assert.equal(queryLooksFiltered('طرز تهیه کسکس', { keywords: normalizeKeywords(['سکس']) }), false, 'couscous is not a match');
    assert.deepEqual(normalizeKeywords(['porn*', 'porn**', '*', `${'x'.repeat(70)}*`]), ['porn*', `${'x'.repeat(60)}*`]);
    assert.equal(keywordMatcher(['*']), null, 'a lone * matches nothing');
});

test('keywords: Persian and Arabic letters, prefixes and endings', () => {
    const words = normalizeKeywords(['سکس']);
    assert.equal(queryLooksFiltered('فیلم سكس', { keywords: words }), true, 'Arabic kaf matches Persian kaf');
    assert.equal(queryLooksFiltered('السكس العربي', { keywords: words }), true, 'with ال');
    assert.equal(queryLooksFiltered('عکس سکسی', { keywords: words }), true, 'with an ending');
    assert.equal(queryLooksFiltered('سکس‌ها', { keywords: words }), true, 'after a half-space');
    assert.equal(queryLooksFiltered('ﺳﻜﺲ', { keywords: words }), true, 'presentation forms');
    assert.equal(queryLooksFiltered('دانشگاه تهران', { keywords: words }), false);
    assert.equal(queryLooksFiltered('ميهن', { keywords: normalizeKeywords(['میهن']) }), true, 'Arabic yeh');
    assert.equal(queryLooksFiltered('порнофильмы онлайн', { keywords: normalizeKeywords(['порно']) }), false, 'long endings need *');
    assert.equal(queryLooksFiltered('порнофильмы онлайн', { keywords: normalizeKeywords(['порно*']) }), true);
    assert.equal(queryLooksFiltered('секса', { keywords: normalizeKeywords(['секс']) }), true, 'a short Russian ending');
    assert.equal(queryLooksFiltered('секстант', { keywords: normalizeKeywords(['секс']) }), false);
    assert.equal(queryLooksFiltered('который час', { keywords: normalizeKeywords(['кот']) }), false);
    assert.equal(queryLooksFiltered('درمان سکسکه', { keywords: words }), false, 'hiccup is not a match');
    assert.equal(queryLooksFiltered('سكسونيا', { keywords: normalizeKeywords(['سكس']) }), false, 'Saxony is not a match');
    for (const query of ['والسكس', 'بالسكس', 'للسكس', 'فالسکس'])
        assert.equal(queryLooksFiltered(query, { keywords: words }), true, `Arabic prefix: ${query}`);
    assert.equal(queryLooksFiltered('café  au lait', { keywords: normalizeKeywords(['café au lait']) }), true, 'NFC and spaces');
});

test('normalizeKeywords keeps 2-character words only where they make sense, and reports the rest', () => {
    assert.deepEqual(normalizeKeywords([' Foo ', 'foo', 'ab', 'Bar  Baz', '色情']), ['foo', 'bar baz', '色情']);
    assert.deepEqual(rejectedKeywords(['ab', 'ok word', '色', '', 'ab*', '야동']), ['ab', '色', 'ab*']);
    assert.equal(normalizeText('ﻙ ي ى ة'), 'ک ی ی ه');
});

