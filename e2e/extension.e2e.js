// End-to-end checks against the test build of the extension (`npm run test:e2e` builds it).
// Pages are served from memory for made-up hosts, so no real site is contacted.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const sharp = require('sharp');

const DIST = path.resolve(__dirname, '..', 'dist-e2e');
const RELEASE = path.resolve(__dirname, '..', 'dist');
const FILTERED = 'filtered.example.com';
const PLAIN = 'plain.example.com';

let context;
let worker;
let extensionId;
let userDataDir;
const assets = {};

function page(body, title = 'Fixture') {
    return `<!doctype html><html><head><title>${title}</title><link rel="icon" href="/favicon.png"></head><body>${body}</body></html>`;
}

const PAGES = {
    '/gallery.html': page(`
        <a id="link" href="#opened"><img id="big" src="/img/big.png" width="300" height="300"></a>
        <img id="tiny" src="/img/tiny.png" width="24" height="24">
        <iframe id="captcha" src="https://www.google.com/recaptcha/api2/anchor" width="320" height="320"></iframe>
        <div id="host"></div>
        <div style="position:relative;width:300px;height:300px">
            <img id="behind" src="/img/big.png?behind" width="300" height="300">
            <button id="enter" style="position:absolute;left:100px;top:130px">Enter</button>
        </div>
        <script>
            window.clicks = 0;
            window.entered = 0;
            document.getElementById('enter').addEventListener('click', () => { window.entered += 1; });
            document.getElementById('link').addEventListener('click', () => { window.clicks += 1; });
            // Attached a moment after the host is inserted, as many web components do.
            setTimeout(() => {
                const shadow = document.getElementById('host').attachShadow({ mode: 'open' });
                shadow.innerHTML = '<img id="shadowed" src="/img/big.png?shadow" width="200" height="200">';
            }, 150);
        </script>`, 'Secret gallery'),
    // Cross-origin images, so the URL (with its test marker) is what gets classified.
    '/flagged.html': page(`
        <img id="flagA" src="https://cdn.example.com/img/e2e-nsfw-a.png" width="300" height="300">
        <img id="flagB" src="https://cdn.example.com/img/e2e-nsfw-b.png" width="300" height="300">
        <img id="clean" src="https://cdn.example.com/img/clean.png" width="300" height="300">`),
    // Same-origin clean image (read in the page) plus a flagged cross-origin one.
    '/strict.html': page(`
        <img id="calm" src="/img/big.png?strict" width="300" height="300">
        <img id="flagC" src="https://cdn.example.com/img/e2e-nsfw-c.png" width="300" height="300">
        <img id="icon" src="/img/tiny.png?strict" width="24" height="24">`),
    '/backgrounds.html': page(`
        <div id="hero" style="width:300px;height:300px;background-image:url(/img/big.png?bg)"></div>
        <div id="badge" style="width:40px;height:40px;background-image:url(/img/tiny.png?bg)"></div>`),
    '/cards.html': page(`
        <div id="wrapper" style="width:600px;height:400px;background-image:url(/img/big.png?wrap)">
            <p>This whole section has a textured background, and plenty of ordinary text that must stay readable on the page.</p>
        </div>
        <div id="card" style="width:300px;height:300px;background-image:url(/img/big.png?card)">
            <button id="cardButton">Play</button>
        </div>
        <div id="lazy" style="width:300px;height:300px"></div>
        <script>
            window.cardClicks = 0;
            document.getElementById('cardButton').addEventListener('click', () => { window.cardClicks += 1; });
            // Lazy loaders set the background later, through style.
            setTimeout(() => { document.getElementById('lazy').style.backgroundImage = 'url(/img/big.png?lazy)'; }, 2500);
        </script>`),
    // Images that can never be checked (test builds fail them on purpose), one in a shadow root.
    '/stuck.html': page(`
        <img id="stuck" src="https://cdn.example.com/img/e2e-error-a.png" width="300" height="300">
        <div id="host"></div>
        <script>
            const shadow = document.getElementById('host').attachShadow({ mode: 'open' });
            shadow.innerHTML = '<img id="shadowStuck" src="https://cdn.example.com/img/e2e-error-b.png" width="200" height="200">';
        </script>`),
    // A picture-like box that turns into a section with text and controls a moment later.
    '/late.html': page(`
        <div id="late" style="width:300px;height:300px;background-image:url(/img/big.png?late)"></div>
        <script>
            setTimeout(() => {
                document.getElementById('late').insertAdjacentHTML('beforeend',
                    '<p>Plenty of ordinary text arrives here a little later, as the page finishes loading its content.</p><button>Play</button>');
            }, 1500);
        </script>`),
    '/plain.html': page(`
        <img id="photo" src="/img/big.png" width="300" height="300">
        <img id="icon" src="/img/tiny.png" width="24" height="24">`)
};

async function makeAssets() {
    const gradient = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">
        <defs><linearGradient id="g"><stop offset="0" stop-color="#0ea5e9"/><stop offset="1" stop-color="#22c55e"/></linearGradient></defs>
        <rect width="300" height="300" fill="url(#g)"/><circle cx="150" cy="150" r="60" fill="#f59e0b"/></svg>`);
    assets['/img/big.png'] = await sharp(gradient).png().toBuffer();
    assets['/img/tiny.png'] = await sharp(gradient).resize(24, 24).png().toBuffer();
    assets['/favicon.png'] = assets['/img/tiny.png'];
}

async function serve(route) {
    const url = new URL(route.request().url());
    if (url.hostname === 'www.google.com') {
        return route.fulfill({ contentType: 'text/html', body: page('<img id="challenge" src="https://www.google.com/recaptcha/img.png" width="300" height="300">') });
    }
    if (url.pathname === '/img/tiny.png') {
        // Arrives after the first scan, as icons often do on real pages.
        await new Promise(resolve => setTimeout(resolve, 400));
    }
    if (url.pathname === '/good-list.txt') {
        return route.fulfill({ contentType: 'text/plain', body: '# test list\n0.0.0.0 extralisted.example.com\n' });
    }
    if (url.pathname === '/good-list-2.txt') {
        return route.fulfill({ contentType: 'text/plain', body: 'secondlisted.example.com\n' });
    }
    if (url.pathname === '/slow-list.txt') {
        await new Promise(resolve => setTimeout(resolve, 2000));
        return route.fulfill({ contentType: 'text/plain', body: 'slowlisted.example.com\n' });
    }
    if (url.pathname === '/list-page.html') {
        return route.fulfill({ contentType: 'text/html', body: page('<p>Domains: github.com example.org</p>') });
    }
    if (url.pathname.endsWith('.png')) {
        return route.fulfill({ contentType: 'image/png', body: assets[url.pathname] || assets['/img/big.png'] });
    }
    const body = PAGES[url.pathname];
    if (!body) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ contentType: 'text/html', body });
}

async function launch() {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-e2e-'));
    const options = {
        channel: 'chromium',
        headless: true,
        args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`]
    };
    if (process.env.PW_CHROMIUM_PATH) options.executablePath = process.env.PW_CHROMIUM_PATH;
    context = await chromium.launchPersistentContext(userDataDir, options);
    await context.route(/^https?:\/\/([a-z.]+\.example\.(com|net)|www\.google\.com)\//, serve);
    // The main list download gets the bundled copy, so tests never depend on the network.
    const bundled = fs.readFileSync(path.resolve(__dirname, '..', 'assets', 'blocklist.txt'), 'utf8');
    await context.route(/^https:\/\/raw\.githubusercontent\.com\//, route => route.fulfill({ contentType: 'text/plain', body: bundled }));
    worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    extensionId = new URL(worker.url()).host;
}

// Runs a message from an extension page, the way the popup does.
async function extensionPage() {
    const ext = await context.newPage();
    await ext.goto(`chrome-extension://${extensionId}/options.html`);
    return ext;
}

function send(ext, message) {
    return ext.evaluate(msg => new Promise(resolve => chrome.runtime.sendMessage(msg, resolve)), message);
}

async function filterValue(target, selector) {
    return target.locator(selector).evaluate(element => getComputedStyle(element).filter);
}

before(async () => {
    assert.ok(fs.existsSync(path.join(DIST, 'manifest.json')), 'Run npm run build && npm run build:e2e first');
    await makeAssets();
    await launch();
});

after(async () => {
    if (context) await context.close();
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
});

test('pages get no extension code until blur or disguise is turned on, then open tabs get it at once', async () => {
    const registered = () => worker.evaluate(() => chrome.scripting.getRegisteredContentScripts().then(list => list.length));
    assert.equal(await registered(), 0);
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: [FILTERED] } });
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForTimeout(500);
    assert.equal(await filterValue(tab, '#big'), 'none');

    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurEnabled: true } });
    // Already open, never reloaded: the script is injected into it.
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-site'));
    assert.equal(await registered(), 1);
    await tab.close();
    await ext.close();
});

test('settings live in local storage, not the synced account', async () => {
    const ext = await extensionPage();
    const settings = await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: [FILTERED], blurEnabled: true } });
    assert.deepEqual(settings.customDomains, [FILTERED]);
    const stored = await ext.evaluate(async () => ({
        local: await chrome.storage.local.get('settings'),
        sync: await chrome.storage.sync.get(null)
    }));
    assert.deepEqual(stored.local.settings.customDomains, [FILTERED]);
    assert.deepEqual(stored.sync, {});
    await ext.close();
});

test('the release build has no test hook', () => {
    const offscreen = fs.readFileSync(path.join(RELEASE, 'offscreen.js'), 'utf8');
    assert.ok(!offscreen.includes('e2e-nsfw'));
    const background = fs.readFileSync(path.join(RELEASE, 'background.js'), 'utf8');
    assert.ok(!background.includes('E2E_FORGET_SETTINGS'));
    assert.ok(!background.includes('E2E_BREAK_SYNC'));
    assert.ok(fs.existsSync(path.join(RELEASE, 'safe.html')), 'the built-in safe page ships');
});

// Runs before any other model check, so it also covers the cold start: two images arrive at
// once while the offscreen document doesn't exist yet.
test('the model blurs flagged images on an ordinary site, from a cold start', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${PLAIN}/flagged.html`);
    await tab.waitForFunction(() =>
        document.getElementById('flagA').classList.contains('nsfw-blur')
        && document.getElementById('flagB').classList.contains('nsfw-blur'), null, { timeout: 30000 });
    await tab.waitForTimeout(1500);
    assert.equal(await tab.locator('#clean').evaluate(el => el.classList.contains('nsfw-blur')), false);
    assert.equal(await tab.evaluate(() => document.documentElement.classList.contains('nsfw-site')), false);

    // One click reveals; the tooltip the image had before is restored.
    await tab.click('#flagA');
    assert.equal(await filterValue(tab, '#flagA'), 'none');
    await tab.close();
});

test('a button over blurred media still works and reveals nothing', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-site'));
    await tab.click('#enter');
    assert.equal(await tab.evaluate(() => window.entered), 1);
    assert.match(await filterValue(tab, '#behind'), /blur/);
    await tab.close();
});

test('a filtered site is blurred, revealed with one click, then clicks go through', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-site'));
    assert.match(await filterValue(tab, '#big'), /blur/);

    await tab.click('#big');
    assert.equal(await filterValue(tab, '#big'), 'none');
    assert.equal(await tab.evaluate(() => window.clicks), 0, 'the reveal click is not passed to the page');

    await tab.click('#big');
    assert.equal(await tab.evaluate(() => window.clicks), 1, 'the next click reaches the page');
    await tab.close();
});

test('icons and captcha frames are left alone on a filtered site', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForFunction(() => document.getElementById('tiny').dataset.nsfwSkip === '1');
    assert.equal(await filterValue(tab, '#tiny'), 'none');
    assert.equal(await filterValue(tab, '#captcha'), 'none');
    const captcha = tab.frames().find(frame => frame.url().includes('/recaptcha/'));
    assert.ok(captcha, 'captcha frame loaded');
    await captcha.waitForSelector('#challenge');
    await tab.waitForTimeout(500);
    assert.equal(await filterValue(captcha, '#challenge'), 'none');
    await tab.close();
});

test('media inside open shadow roots is blurred too', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForFunction(() => {
        const img = document.getElementById('host').shadowRoot.getElementById('shadowed');
        return img && img.classList.contains('nsfw-blur');
    });
    await tab.close();
});

test('turning blur off also unblurs media inside shadow roots', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    const shadowBlurred = () => tab.evaluate(() => {
        const img = document.getElementById('host').shadowRoot?.getElementById('shadowed');
        return Boolean(img && img.classList.contains('nsfw-blur'));
    });
    await tab.waitForFunction(() => document.getElementById('host').shadowRoot?.getElementById('shadowed')?.classList.contains('nsfw-blur'));
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurEnabled: false } });
    await tab.waitForFunction(() => !document.getElementById('host').shadowRoot.getElementById('shadowed').classList.contains('nsfw-blur'));
    assert.equal(await shadowBlurred(), false);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurEnabled: true } });
    await tab.waitForFunction(() => document.getElementById('host').shadowRoot.getElementById('shadowed').classList.contains('nsfw-blur'));
    await ext.close();
    await tab.close();
});

test('press and hold peeks without revealing; Alt+click blurs a revealed image again', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-site'));
    const box = await tab.locator('#big').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await tab.mouse.move(x, y);
    await tab.mouse.down();
    await tab.waitForTimeout(700);
    assert.equal(await filterValue(tab, '#big'), 'none', 'visible while held');
    await tab.mouse.up();
    assert.match(await filterValue(tab, '#big'), /blur/, 'blurred again on release');
    assert.equal(await tab.evaluate(() => window.clicks), 0, 'the peek click is not passed on');

    await tab.click('#big');
    assert.equal(await filterValue(tab, '#big'), 'none');
    await tab.click('#big', { modifiers: ['Alt'] });
    assert.match(await filterValue(tab, '#big'), /blur/);
    await tab.close();
});

test('"Blur until checked" keeps media blurred until the model clears it', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurUntilChecked: true } });
    const tab = await context.newPage();
    await tab.goto(`https://${PLAIN}/strict.html`);
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-strict'));
    await tab.waitForFunction(() => document.getElementById('calm').dataset.nsfwChecked === '1', null, { timeout: 30000 });
    assert.equal(await filterValue(tab, '#calm'), 'none');
    assert.equal(await filterValue(tab, '#icon'), 'none');
    await tab.waitForFunction(() => document.getElementById('flagC').classList.contains('nsfw-blur'), null, { timeout: 30000 });
    assert.match(await filterValue(tab, '#flagC'), /blur/);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurUntilChecked: false } });
    await tab.close();
    await ext.close();
});

test('snooze turns everything off and resume turns it back on', async () => {
    const ext = await extensionPage();
    const paused = await send(ext, { action: 'SNOOZE', minutes: 15 });
    assert.equal(paused.enabled, false);
    assert.ok(paused.pausedUntil > Date.now() + 14 * 60000);
    const alarm = await worker.evaluate(() => chrome.alarms.get('resume'));
    assert.ok(alarm, 'resume alarm set');
    const resumed = await send(ext, { action: 'RESUME' });
    assert.equal(resumed.enabled, true);
    assert.equal(resumed.pausedUntil, 0);
    await ext.close();
});

test('tabs are disguised when the option is on', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { disguiseTabs: true } });
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForFunction(() => document.title === 'New Tab');
    await tab.evaluate(() => { document.title = 'Secret gallery again'; });
    await tab.waitForFunction(() => document.title === 'New Tab');
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { disguiseTitle: 'Inbox', disguiseIcon: 'document' } });
    await tab.waitForFunction(() => document.title === 'Inbox'
        && document.querySelector('link[data-nsfw-icon]').href.startsWith('data:image/svg+xml'));
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { disguiseTitle: '', disguiseIcon: 'blank' } });
    await tab.waitForFunction(() => document.title === 'New Tab');
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { disguiseTabs: false } });
    await tab.waitForFunction(() => document.title !== 'New Tab');
    await tab.close();
    await ext.close();
});

test('ordinary images on other sites are not blurred', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${PLAIN}/plain.html`);
    await tab.waitForTimeout(4000);
    assert.equal(await filterValue(tab, '#photo'), 'none');
    assert.equal(await filterValue(tab, '#icon'), 'none');
    assert.equal(await tab.evaluate(() => document.documentElement.classList.contains('nsfw-site')), false);
    await tab.close();
});

test('"Don\'t blur on this site" turns blur off for that site only', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: FILTERED, mode: 'never' });
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html`);
    await tab.waitForTimeout(800);
    assert.equal(await filterValue(tab, '#big'), 'none');
    await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: FILTERED, mode: 'auto' });
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-site'));
    await tab.close();
    await ext.close();
});

test('visits to filtered sites are removed from history', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html?visit`);
    await tab.goto(`https://${PLAIN}/plain.html?visit`);
    await tab.waitForTimeout(1500);
    const ext = await extensionPage();
    const items = await ext.evaluate(() => chrome.history.search({ text: '', startTime: 0, maxResults: 100 }));
    const urls = items.map(item => item.url);
    assert.ok(urls.some(url => url.includes(PLAIN)), 'plain visit kept');
    assert.ok(!urls.some(url => url.includes(FILTERED)), 'filtered visit removed');
    await tab.close();
    await ext.close();
});

test('panic closes filtered tabs and keeps the others', async () => {
    const filtered = await context.newPage();
    await filtered.goto(`https://${FILTERED}/gallery.html`);
    const plain = await context.newPage();
    await plain.goto(`https://${PLAIN}/plain.html`);
    const ext = await extensionPage();
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    assert.ok(result.closed >= 1);
    assert.equal(filtered.isClosed(), true);
    assert.equal(plain.isClosed(), false);
    await plain.close();
    await ext.close();
});

test('"All media" blurs every image on an ordinary site until set back to "Detected"', async () => {
    const ext = await extensionPage();
    let status = await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: PLAIN, mode: 'always' });
    assert.equal(status.alwaysBlur, true);
    const tab = await context.newPage();
    await tab.goto(`https://${PLAIN}/plain.html?always`);
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-site'));
    assert.match(await filterValue(tab, '#photo'), /blur/);
    status = await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: PLAIN, mode: 'auto' });
    assert.equal(Boolean(status.alwaysBlur), false);
    await tab.waitForFunction(() => !document.documentElement.classList.contains('nsfw-site'));
    assert.equal(await filterValue(tab, '#photo'), 'none');
    await tab.close();
    await ext.close();
});

test('large CSS background images are blurred on a filtered site; small ones are not', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/backgrounds.html`);
    await tab.waitForSelector('#hero[data-nsfw-bg]', { timeout: 5000 });
    assert.match(await filterValue(tab, '#hero'), /blur/);
    assert.equal(await tab.locator('#badge').getAttribute('data-nsfw-bg'), null);
    await tab.close();
});

test('a passcode locks settings until it is entered', async () => {
    const ext = await extensionPage();
    let state = await send(ext, { action: 'SET_PASSCODE', passcode: 'abcd' });
    assert.equal(state.enabled, true);
    assert.equal(state.locked, false);
    state = await send(ext, { action: 'LOCK' });
    assert.equal(state.locked, true);
    const refused = await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurEnabled: false } });
    assert.equal(refused.locked, true);
    const settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.equal(settings.blurEnabled, true, 'locked change did not apply');
    const wrong = await send(ext, { action: 'UNLOCK', passcode: 'nope' });
    assert.ok(wrong.error);
    state = await send(ext, { action: 'UNLOCK', passcode: 'abcd' });
    assert.equal(state.locked, false);
    const saved = await send(ext, { action: 'UPDATE_SETTINGS', settings: { showStats: true } });
    assert.ok(!saved.error);
    state = await send(ext, { action: 'SET_PASSCODE', passcode: '' });
    assert.equal(state.enabled, false);
    await ext.close();
});

test('searches for filtered sites or chosen words are removed from history', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { cleanSearches: true, searchKeywords: ['zebrafish'] } });
    const tab = await context.newPage();
    await tab.goto(`https://www.google.com/search?q=${FILTERED}`);
    await tab.goto('https://www.google.com/search?q=zebrafish+tank');
    await tab.goto('https://www.google.com/search?q=weather+today');
    await tab.waitForTimeout(1500);
    const items = await ext.evaluate(() => chrome.history.search({ text: '', startTime: 0, maxResults: 200 }));
    const urls = items.map(item => item.url);
    assert.ok(urls.some(url => url.includes('weather')), 'ordinary search kept');
    assert.ok(!urls.some(url => url.includes('zebrafish')), 'keyword search removed');
    assert.ok(!urls.some(url => url.includes('q=filtered.example.com')), 'site search removed');
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { cleanSearches: false, searchKeywords: [] } });
    await tab.close();
    await ext.close();
});

test('panic can also close tabs where something was blurred', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicCloseFlagged: true } });
    const flagged = await context.newPage();
    await flagged.goto(`https://${PLAIN}/flagged.html?panic`);
    await flagged.waitForFunction(() => document.getElementById('flagA').classList.contains('nsfw-blur'), null, { timeout: 15000 });
    const plain = await context.newPage();
    await plain.goto(`https://${PLAIN}/plain.html?panic`);
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    assert.equal(flagged.isClosed(), true);
    assert.equal(plain.isClosed(), false);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicCloseFlagged: false } });
    await plain.close();
    await ext.close();
});

test('background blur skips page sections and boxes with controls, and catches late backgrounds', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/cards.html`);
    await tab.waitForSelector('#lazy[data-nsfw-bg]', { timeout: 8000 });
    assert.match(await filterValue(tab, '#lazy'), /blur/);
    assert.equal(await tab.locator('#wrapper').getAttribute('data-nsfw-bg'), null, 'a section with text stays readable');
    assert.equal(await tab.locator('#card').getAttribute('data-nsfw-bg'), null, 'a box with a button is left alone');
    await tab.click('#cardButton');
    assert.equal(await tab.evaluate(() => window.cardClicks), 1, 'the first click reaches the button');
    await tab.close();
});

test('panic still works while paused', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'SNOOZE', minutes: 15 });
    const filtered = await context.newPage();
    await filtered.goto(`https://${FILTERED}/gallery.html?paused`);
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    assert.equal(filtered.isClosed(), true);
    await send(ext, { action: 'RESUME' });
    await ext.close();
});

test('extra list sources: a good list filters its sites, a web page is refused with a reason', async () => {
    const ext = await extensionPage();
    const good = 'https://lists.example.com/good-list.txt';
    const bad = 'https://lists.example.com/list-page.html';
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [good, bad] } });
    const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
    assert.equal(result.ok, true);
    assert.ok(!result.status.main.error, result.status.main.error);
    assert.equal(result.status.extras[good].count, 1);
    assert.match(result.status.extras[bad].error, /web page/);
    assert.ok(result.count > 1000, 'the main list is kept');
    const tab = await context.newPage();
    await tab.goto('https://extralisted.example.com/plain.html');
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-site'));
    const stored = await send(ext, { action: 'GET_BLOCKLIST_STATUS' });
    assert.match(stored.status.extras[bad].error, /web page/);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [] } });
    await tab.close();
    await ext.close();
});

// Opens the popup as a tab, made to think the active tab is `url`.
async function popupFor(url) {
    const popup = await context.newPage();
    await popup.addInitScript(target => {
        const query = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = (info, callback) => {
            if (!info || !info.active) return query(info, callback);
            const tabs = [{ id: 1, url: target }];
            if (callback) return callback(tabs);
            return Promise.resolve(tabs);
        };
    }, url);
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    return popup;
}

test('the popup explains why a site is filtered and blurred', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurEnabled: true } });
    const popup = await popupFor(`https://${FILTERED}/gallery.html`);
    await popup.getByRole('button', { name: 'Why?' }).click();
    await popup.getByText(`You added ${FILTERED} to the sites to filter.`).waitFor();
    await popup.getByText('Every image and video is blurred because the site is filtered.').waitFor();
    const plain = await send(ext, { action: 'EXPLAIN_SITE', hostname: PLAIN });
    assert.equal(plain.filtered, false);
    assert.equal(plain.blur, 'detected');
    await popup.close();
    await ext.close();
});

test('search cleanup preview lists what would go, and removes nothing', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { cleanSearches: false } });
    const tab = await context.newPage();
    await tab.goto('https://www.google.com/search?q=quokka+facts');
    await tab.waitForTimeout(800);
    const preview = await send(ext, { action: 'PREVIEW_SEARCH_CLEANUP', keywords: ['quokka'] });
    assert.ok(preview.count >= 1);
    assert.ok(preview.queries.includes('quokka facts'));
    const items = await ext.evaluate(() => chrome.history.search({ text: 'quokka', startTime: 0, maxResults: 50 }));
    assert.ok(items.length >= 1, 'the preview removed nothing');
    await tab.close();
    await ext.close();
});

test('a list link can be tested without saving it', async () => {
    const ext = await extensionPage();
    const good = await send(ext, { action: 'TEST_BLOCKLIST_URL', url: 'https://lists.example.com/good-list.txt' });
    assert.equal(good.ok, true);
    assert.equal(good.count, 1);
    const page = await send(ext, { action: 'TEST_BLOCKLIST_URL', url: 'https://lists.example.com/list-page.html' });
    assert.equal(page.ok, false);
    assert.match(page.error, /web page/);
    const http = await send(ext, { action: 'TEST_BLOCKLIST_URL', url: 'http://lists.example.com/good-list.txt' });
    assert.equal(http.ok, false);
    await ext.close();
});

test('a forgotten passcode can be removed with the recovery code, from the lock screen', async () => {
    const ext = await extensionPage();
    const set = await send(ext, { action: 'SET_PASSCODE', passcode: 'abcd' });
    assert.match(set.recoveryCode, /^\w{4}-\w{4}-\w{4}$/);
    await send(ext, { action: 'LOCK' });
    const wrong = await send(ext, { action: 'UNLOCK', passcode: 'AAAA-BBBB-CCCC', recovery: true });
    assert.ok(wrong.error);
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await options.getByText('Settings are locked').waitFor();
    await options.getByRole('button', { name: /Forgot the passcode/ }).click();
    await options.getByLabel('Recovery code').fill(set.recoveryCode.toLowerCase().replace(/-/g, ' '));
    await options.getByRole('button', { name: 'Unlock' }).click();
    await options.getByText('General', { exact: true }).waitFor();
    const state = await send(ext, { action: 'GET_LOCK_STATE' });
    assert.equal(state.enabled, false);
    await options.close();
    await ext.close();
});

test('panic can always switch to the safe page', async () => {
    const ext = await extensionPage();
    const safeUrl = `https://${PLAIN}/plain.html?safe`;
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicSafeUrl: safeUrl, panicShowSafe: true } });
    const filtered = await context.newPage();
    await filtered.goto(`https://${FILTERED}/gallery.html?boss`);
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    assert.equal(filtered.isClosed(), true);
    // Other tabs stay open here, so only the "always switch" option opens the safe page.
    await ext.waitForFunction(async url => (await chrome.tabs.query({})).some(tab => (tab.pendingUrl || tab.url) === url), safeUrl, { timeout: 10000 });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicSafeUrl: '', panicShowSafe: false } });
    await ext.evaluate(async url => {
        const tabs = await chrome.tabs.query({});
        await chrome.tabs.remove(tabs.filter(tab => (tab.pendingUrl || tab.url) === url).map(tab => tab.id));
    }, safeUrl);
    await ext.close();
});

// ---- 2.5.1 ----

const GITHUB = /^https:\/\/raw\.githubusercontent\.com\//;
const MIRROR = /^https:\/\/cdn\.jsdelivr\.net\//;
const BUNDLED = () => fs.readFileSync(path.resolve(__dirname, '..', 'assets', 'blocklist.txt'), 'utf8');

async function idbKeys(ext) {
    return ext.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('fadeshade', 1);
        request.onsuccess = () => {
            const db = request.result;
            const keys = db.transaction('blocklist').objectStore('blocklist').getAllKeys();
            keys.onsuccess = () => { db.close(); resolve(keys.result); };
            keys.onerror = () => reject(keys.error);
        };
        request.onerror = () => reject(request.error);
    }));
}

test('the jsDelivr mirror is used when GitHub is down', async () => {
    const down = route => route.fulfill({ status: 503, body: 'down' });
    const mirror = route => route.fulfill({ contentType: 'text/plain', body: BUNDLED() });
    await context.route(GITHUB, down);
    await context.route(MIRROR, mirror);
    try {
        const ext = await extensionPage();
        const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
        assert.equal(result.ok, true);
        assert.ok(!result.status.main.error, result.status.main.error);
        assert.ok(result.count > 1000);
        await ext.close();
    } finally {
        await context.unroute(GITHUB, down);
        await context.unroute(MIRROR, mirror);
    }
});

test('with the main list unreachable, extra lists still apply on top of its last good copy', async () => {
    const down = route => route.fulfill({ status: 503, body: 'down' });
    await context.route(GITHUB, down);
    await context.route(MIRROR, down);
    const ext = await extensionPage();
    const good = 'https://lists.example.com/good-list-2.txt';
    try {
        await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [good] } });
        const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
        assert.equal(result.ok, true);
        assert.match(result.status.main.error, /503/);
        assert.ok(result.status.main.kept > 1000, 'the last good main list is kept');
        assert.equal(result.status.extras[good].count, 1);
        const explained = await send(ext, { action: 'EXPLAIN_SITE', hostname: 'secondlisted.example.com' });
        assert.equal(explained.filtered, true, 'the extra list applies');
    } finally {
        await context.unroute(GITHUB, down);
        await context.unroute(MIRROR, down);
    }
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [] } });
    await send(ext, { action: 'UPDATE_BLOCKLIST' });
    await ext.close();
});

test('a list source added while a download runs is downloaded too, and removed ones are forgotten', async () => {
    const ext = await extensionPage();
    const slow = 'https://lists.example.com/slow-list.txt';
    const second = 'https://lists.example.com/good-list-2.txt';
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [slow] } });
    const first = send(ext, { action: 'UPDATE_BLOCKLIST' });
    await ext.waitForTimeout(300);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [slow, second] } });
    await first;
    const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
    assert.equal(result.status.extras[second]?.count, 1, 'the source added mid-download was fetched');
    let keys = await idbKeys(ext);
    assert.ok(keys.includes(`source:${slow}`) && keys.includes(`source:${second}`), keys.join());
    assert.ok(keys.includes('main'), 'the main list has its own last good copy');

    await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [] } });
    await send(ext, { action: 'UPDATE_BLOCKLIST' });
    keys = await idbKeys(ext);
    assert.ok(!keys.some(key => String(key).startsWith('source:')), `saved copies of removed sources are deleted: ${keys.join()}`);
    const explained = await send(ext, { action: 'EXPLAIN_SITE', hostname: 'slowlisted.example.com' });
    assert.equal(explained.filtered, false);
    await ext.close();
});

test('panic removes every page a flagged tab showed on that site', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicCloseFlagged: true } });
    const tab = await context.newPage();
    await tab.goto(`https://${PLAIN}/flagged.html?trail`);
    await tab.waitForFunction(() => document.getElementById('flagA').classList.contains('nsfw-blur'), null, { timeout: 15000 });
    // Further pages on the same site, which have nothing blurred themselves.
    await tab.goto(`https://${PLAIN}/plain.html?trail-1`);
    await tab.goto(`https://${PLAIN}/plain.html?trail-2`);
    await tab.waitForTimeout(500);
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    assert.equal(tab.isClosed(), true);
    const items = await ext.evaluate(() => chrome.history.search({ text: 'trail', startTime: 0, maxResults: 50 }));
    assert.deepEqual(items.map(item => item.url), [], 'all of the tab\'s pages left history');
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicCloseFlagged: false } });
    await ext.close();
});

test('five wrong passcodes make you wait, even for the right one', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'SET_PASSCODE', passcode: 'abcd' });
    await send(ext, { action: 'LOCK' });
    const tries = await Promise.all(Array.from({ length: 6 }, () => send(ext, { action: 'UNLOCK', passcode: 'nope' })));
    assert.ok(tries.every(response => response.error));
    assert.ok(tries.some(response => /Too many tries/.test(response.error)), 'parallel tries are counted one by one');
    const right = await send(ext, { action: 'UNLOCK', passcode: 'abcd' });
    assert.match(right.error, /Too many tries/);
    // Clean up without waiting out the 30 seconds.
    await worker.evaluate(async () => {
        await chrome.storage.local.remove('lock');
        await chrome.storage.session.remove(['unlock', 'unlockFailures']);
    });
    await ext.close();
});

test('a shorter "Lock again after" applies to an unlock already running', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { lockMinutes: 30 } });
    let state = await send(ext, { action: 'SET_PASSCODE', passcode: 'abcd' });
    assert.ok(state.until > Date.now() + 25 * 60000);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { lockMinutes: 1 } });
    state = await send(ext, { action: 'GET_LOCK_STATE' });
    assert.equal(state.locked, false);
    assert.ok(state.until <= Date.now() + 61000, 'the running unlock got shorter');
    await send(ext, { action: 'SET_PASSCODE', passcode: '' });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { lockMinutes: 10 } });
    await ext.close();
});

test('Persian and Arabic spellings of a keyword both match, and old searches can be removed now', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { cleanSearches: true, searchKeywords: ['کلمه‌آزمون'] } });
    const tab = await context.newPage();
    // Arabic kaf and yeh, and no zero-width joiner.
    await tab.goto(`https://www.google.com/search?q=${encodeURIComponent('الكلمه آزمون جديد')}`);
    await tab.goto('https://www.google.com/search?q=wombat+facts');
    await tab.waitForTimeout(1500);
    let items = await ext.evaluate(() => chrome.history.search({ text: '', startTime: 0, maxResults: 300 }));
    assert.ok(!items.some(item => decodeURIComponent(item.url).includes('آزمون')), 'the Arabic spelling was removed');

    // Searches from before the word was added stay until you remove them.
    const preview = await send(ext, { action: 'PREVIEW_SEARCH_CLEANUP', keywords: ['wombat'] });
    assert.ok(preview.count >= 1);
    const removed = await send(ext, { action: 'CLEAN_SEARCHES_NOW', keywords: ['wombat'] });
    assert.ok(removed.deleted >= 1);
    items = await ext.evaluate(() => chrome.history.search({ text: 'wombat', startTime: 0, maxResults: 50 }));
    assert.equal(items.length, 0);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { cleanSearches: false, searchKeywords: [] } });
    await tab.close();
    await ext.close();
});

test('filtering a www. site from the popup covers the whole site', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'SET_SITE_FILTER', hostname: 'www.wwwsite.example.org', enabled: true });
    const settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.ok(settings.customDomains.includes('wwwsite.example.org'), settings.customDomains.join());
    const explained = await send(ext, { action: 'EXPLAIN_SITE', hostname: 'wwwsite.example.org' });
    assert.equal(explained.filtered, true);
    await send(ext, { action: 'SET_SITE_FILTER', hostname: 'wwwsite.example.org', enabled: false });
    const after = await send(ext, { action: 'GET_SETTINGS' });
    assert.ok(!after.customDomains.includes('wwwsite.example.org'));
    await ext.close();
});

test('"Blur until checked": a shadow-root image reveals with a click, and images that can\'t be checked are let go', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurUntilChecked: true } });
    const tab = await context.newPage();
    await tab.goto(`https://${PLAIN}/stuck.html`);
    await tab.waitForFunction(() => document.documentElement.classList.contains('nsfw-strict'));
    assert.match(await filterValue(tab, '#stuck'), /blur/);
    const shadowFilter = () => tab.evaluate(() => getComputedStyle(document.getElementById('host').shadowRoot.getElementById('shadowStuck')).filter);
    await tab.waitForFunction(() => getComputedStyle(document.getElementById('host').shadowRoot.getElementById('shadowStuck')).filter.includes('blur'));
    await tab.locator('#shadowStuck').click();
    assert.equal(await shadowFilter(), 'none', 'one click reveals it');
    // Two retries (3 s, then 6 s), then it's let go rather than held back for good.
    await tab.waitForFunction(() => document.getElementById('stuck').dataset.nsfwChecked === '1', null, { timeout: 25000 });
    assert.equal(await filterValue(tab, '#stuck'), 'none');
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurUntilChecked: false } });
    await tab.close();
    await ext.close();
});

test('a blurred background box that later gets text and controls is unblurred', async () => {
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/late.html`);
    await tab.waitForSelector('#late[data-nsfw-bg]', { timeout: 8000 });
    await tab.waitForFunction(() => !document.getElementById('late').hasAttribute('data-nsfw-bg'), null, { timeout: 8000 });
    assert.equal(await filterValue(tab, '#late'), 'none');
    await tab.close();
});

// ---- 2.5.2 ----

test('the popup filter toggle handles www. entries saved by older versions and on the list', async () => {
    const ext = await extensionPage();
    // A custom entry with www., as 2.5.0 saved it: turning the filter off removes it.
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: ['www.oldsite.example.org'], excludedSites: [] } });
    let status = await send(ext, { action: 'SET_SITE_FILTER', hostname: 'www.oldsite.example.org', enabled: false });
    assert.equal(status.filterActive, false);
    let settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.ok(!settings.customDomains.some(site => site.includes('oldsite')), settings.customDomains.join());

    // An exception with www.: turning the filter on removes it, so the site really is filtered.
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { excludedSites: ['www.oldsite.example.org'] } });
    status = await send(ext, { action: 'SET_SITE_FILTER', hostname: 'www.oldsite.example.org', enabled: true });
    assert.equal(status.filterActive, true);
    settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.deepEqual(settings.excludedSites, []);
    await send(ext, { action: 'SET_SITE_FILTER', hostname: 'www.oldsite.example.org', enabled: false });

    // A site the adult list has only with www.: turning it off adds an exception that works.
    const listed = await worker.evaluate(async () => {
        const text = await (await fetch(chrome.runtime.getURL('assets/blocklist.txt'))).text();
        const rows = new Set(text.split('\n').map(row => row.trim()));
        return [...rows].find(row => /^www\.[a-z0-9-]+\.com$/.test(row) && !rows.has(row.slice(4)));
    });
    status = await send(ext, { action: 'SET_SITE_FILTER', hostname: listed, enabled: false });
    assert.equal(status.filterActive, false, `${listed} is no longer filtered`);
    status = await send(ext, { action: 'SET_SITE_FILTER', hostname: listed, enabled: true });
    assert.equal(status.filterActive, true);
    settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.deepEqual(settings.excludedSites, []);
    assert.deepEqual(settings.customDomains.filter(site => site.includes('oldsite')), []);
    await ext.close();
});

test('a block page instead of the list is ignored, even on the first download, and the mirror is tried', async () => {
    const blockPage = route => route.fulfill({ contentType: 'text/plain', body: 'Access denied by policy v1.5\nContact it.example.net' });
    const mirror = route => route.fulfill({ contentType: 'text/plain', body: BUNDLED() });
    await context.route(GITHUB, blockPage);
    await context.route(MIRROR, mirror);
    const ext = await extensionPage();
    try {
        // As on a fresh install or right after the upgrade: no count from an earlier download.
        await worker.evaluate(() => chrome.storage.local.remove('blocklistMainCount'));
        const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
        assert.ok(!result.status.main.error, result.status.main.error);
        assert.ok(result.count > 1000, 'the block page was not used');
    } finally {
        await context.unroute(GITHUB, blockPage);
        await context.unroute(MIRROR, mirror);
    }
    await ext.close();
});

test('when both downloads fail before the first one, the built-in list is used', async () => {
    const down = route => route.fulfill({ status: 503, body: 'down' });
    await context.route(GITHUB, down);
    await context.route(MIRROR, down);
    const ext = await extensionPage();
    try {
        // As on a new install or an update from 2.1: no main copy and no count yet.
        await ext.evaluate(() => new Promise((resolve, reject) => {
            const request = indexedDB.open('fadeshade', 1);
            request.onsuccess = () => {
                const db = request.result;
                const tx = db.transaction('blocklist', 'readwrite');
                tx.objectStore('blocklist').delete('main');
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => reject(tx.error);
            };
        }));
        await worker.evaluate(() => chrome.storage.local.remove('blocklistMainCount'));
        await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: [FILTERED] } });
        const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
        assert.match(result.status.main.error, /503/);
        assert.ok(result.status.main.kept > 1000);
    } finally {
        await context.unroute(GITHUB, down);
        await context.unroute(MIRROR, down);
    }
    const fresh = await send(ext, { action: 'UPDATE_BLOCKLIST' });
    assert.ok(!fresh.status.main.error);
    await ext.close();
});

test('"Blur this" on a site set to Off: one click reveals it, Alt+click blurs it again', async () => {
    const host = 'offblur.example.com';
    const ext = await extensionPage();
    await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: host, mode: 'never' });
    const tab = await context.newPage();
    await tab.goto(`https://${host}/plain.html?off`);
    await tab.waitForTimeout(800);
    assert.equal(await filterValue(tab, '#photo'), 'none');
    await tab.click('#photo', { button: 'right' });
    await worker.evaluate(async url => {
        const [target] = (await chrome.tabs.query({})).filter(item => item.url === url);
        await chrome.tabs.sendMessage(target.id, { action: 'REBLUR' }, { frameId: 0 });
    }, `https://${host}/plain.html?off`);
    await tab.waitForFunction(() => document.getElementById('photo').classList.contains('nsfw-blur'));
    await tab.click('#photo');
    assert.equal(await filterValue(tab, '#photo'), 'none', 'one click reveals it');
    await tab.click('#photo', { modifiers: ['Alt'] });
    assert.match(await filterValue(tab, '#photo'), /blur/, 'Alt+click blurs it again');
    // A settings change elsewhere doesn't undo it.
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurIntensity: 22 } });
    await tab.waitForTimeout(600);
    assert.match(await filterValue(tab, '#photo'), /blur/, 'still blurred after a settings change');
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurIntensity: 16 } });
    await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: host, mode: 'auto' });
    await tab.close();
    await ext.close();
});

test('panic removes the pages of an "All media" tab, and pages from before a tab was flagged', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicCloseFlagged: true } });
    await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: 'allmedia.example.net', mode: 'always' });
    const all = await context.newPage();
    await all.goto('https://allmedia.example.net/plain.html?media-1');
    await all.goto('https://allmedia.example.net/plain.html?media-2');
    // Flagged on its second page, on a different host of the same site than the first.
    const flagged = await context.newPage();
    await flagged.goto(`https://www.${PLAIN}/plain.html?before-flag`);
    await flagged.goto(`https://${PLAIN}/flagged.html?before-flag-2`);
    await flagged.waitForFunction(() => document.getElementById('flagA').classList.contains('nsfw-blur'), null, { timeout: 15000 });
    await flagged.waitForTimeout(500);
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    assert.equal(all.isClosed(), true);
    assert.equal(flagged.isClosed(), true);
    const items = await ext.evaluate(() => chrome.history.search({ text: '', startTime: 0, maxResults: 500 }));
    const left = items.map(item => item.url).filter(url => /media-|before-flag/.test(url));
    assert.deepEqual(left, []);
    await send(ext, { action: 'SET_SITE_BLUR_MODE', hostname: 'allmedia.example.net', mode: 'auto' });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicCloseFlagged: false } });
    await ext.close();
});

test('while locked, "Remove these now" uses only the saved words', async () => {
    const ext = await extensionPage();
    const tab = await context.newPage();
    await tab.goto('https://www.google.com/search?q=narwhal+facts');
    await tab.waitForTimeout(800);
    await send(ext, { action: 'SET_PASSCODE', passcode: 'abcd' });
    await send(ext, { action: 'LOCK' });
    const removed = await send(ext, { action: 'CLEAN_SEARCHES_NOW', keywords: ['narwhal'] });
    assert.equal(removed.deleted, 0);
    const items = await ext.evaluate(() => chrome.history.search({ text: 'narwhal', startTime: 0, maxResults: 50 }));
    assert.ok(items.length >= 1, 'nothing outside the saved words was removed');
    await send(ext, { action: 'UNLOCK', passcode: 'abcd' });
    await send(ext, { action: 'SET_PASSCODE', passcode: '' });
    await tab.close();
    await ext.close();
});

// ---- 2.5.3 ----

test('an exception for a www.-only list entry survives a restart, and other exceptions survive the toggle', async () => {
    const ext = await extensionPage();
    const listed = await worker.evaluate(async () => {
        const text = await (await fetch(chrome.runtime.getURL('assets/blocklist.txt'))).text();
        const rows = new Set(text.split('\n').map(row => row.trim()));
        return [...rows].filter(row => /^www\.[a-z0-9-]+\.com$/.test(row) && !rows.has(row.slice(4)))[1];
    });
    let status = await send(ext, { action: 'SET_SITE_FILTER', hostname: listed, enabled: false });
    assert.equal(status.filterActive, false);
    // Exceptions are tidied after every list update, as at start-up.
    await send(ext, { action: 'UPDATE_BLOCKLIST' });
    status = await send(ext, { action: 'GET_SITE_STATUS', hostname: listed });
    assert.equal(status.filterActive, false, 'the exception was kept');

    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: ['bigsite.example.org'], excludedSites: ['blog.bigsite.example.org', 'www.bigsite.example.org'] } });
    await send(ext, { action: 'SET_SITE_FILTER', hostname: 'bigsite.example.org', enabled: true });
    const settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.deepEqual(settings.excludedSites.filter(site => site.includes('bigsite')), ['blog.bigsite.example.org'], 'only the www. exception goes');
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: [], excludedSites: [] } });
    await ext.close();
});

// ---- 2.5.4 ----

test('with the main list never downloaded, removing a source keeps adult domains it shared with the main list', async () => {
    const down = route => route.fulfill({ status: 503, body: 'down' });
    await context.route(GITHUB, down);
    await context.route(MIRROR, down);
    const ext = await extensionPage();
    try {
        const shared = await ext.evaluate(async () => {
            const bundled = (await (await fetch(chrome.runtime.getURL('assets/blocklist.txt'))).text())
                .split('\n').map(row => row.trim()).filter(row => row && !row.startsWith('#'));
            const sharedDomain = bundled[100];
            const db = await new Promise((resolve, reject) => {
                const request = indexedDB.open('fadeshade', 1);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            await new Promise(resolve => {
                const tx = db.transaction('blocklist', 'readwrite');
                const store = tx.objectStore('blocklist');
                store.put([...bundled, 'sourceonly.example.biz'], 'domains');
                store.put([sharedDomain, 'sourceonly.example.biz'], 'source:https://gone.example.com/list.txt');
                store.delete('main');
                tx.oncomplete = resolve;
            });
            db.close();
            return sharedDomain;
        });
        await worker.evaluate(() => chrome.storage.local.remove('blocklistMainCount'));
        await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [] } });
        const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
        assert.match(result.status.main.error, /503/);
        assert.equal((await send(ext, { action: 'EXPLAIN_SITE', hostname: shared })).filtered, true, `${shared} is still filtered`);
        assert.equal((await send(ext, { action: 'EXPLAIN_SITE', hostname: 'sourceonly.example.biz' })).filtered, false);
    } finally {
        await context.unroute(GITHUB, down);
        await context.unroute(MIRROR, down);
    }
    const fresh = await send(ext, { action: 'UPDATE_BLOCKLIST' });
    assert.ok(!fresh.status.main.error);
    await ext.close();
});

// ---- 2.5.5 ----

async function until(check, { timeout = 10000, message = 'condition' } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
        if (await check()) return;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${message}`);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

async function seedOldSyncedSettings(ext) {
    await ext.evaluate(async () => {
        // 2.1 kept each setting as its own key in sync storage. Set first: removing the stored
        // settings makes the worker read them again straight away.
        await chrome.storage.sync.set({ customDomains: ['legacy.example.org'], excludedSites: [], blurEnabled: true, blurIntensity: 33 });
        await chrome.storage.local.remove(['settings', 'syncMigratedAt', 'syncMigration', 'syncReadFailures', 'syncFirstFailureAt', 'syncClearAfter']);
        await chrome.storage.session.remove('unsavedSettings');
    });
}

test('an update from 2.1 copies the synced settings to this device and removes the synced copy two weeks later', async () => {
    const ext = await extensionPage();
    const before = await send(ext, { action: 'GET_SETTINGS' });
    await seedOldSyncedSettings(ext);
    await ext.waitForTimeout(300);
    await send(ext, { action: 'E2E_FORGET_SETTINGS' });
    const settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.deepEqual(settings.customDomains, ['legacy.example.org']);
    assert.equal(settings.blurIntensity, 33);
    const stored = await ext.evaluate(async () => ({
        local: await chrome.storage.local.get(['settings', 'syncMigratedAt', 'syncClearAfter']),
        sync: await chrome.storage.sync.get(null)
    }));
    assert.deepEqual(stored.local.settings.customDomains, ['legacy.example.org']);
    assert.ok(stored.local.syncMigratedAt);
    assert.ok(Math.abs(stored.local.syncClearAfter - Date.now() - 14 * 86400000) < 60000, 'removal is two weeks away');
    assert.deepEqual(stored.sync.customDomains, ['legacy.example.org'], 'another device on 2.1 keeps its settings for now');
    // Two weeks later, at the next start:
    await ext.evaluate(() => chrome.storage.local.set({ syncClearAfter: Date.now() - 1000 }));
    await send(ext, { action: 'E2E_FORGET_SETTINGS' });
    await send(ext, { action: 'GET_SETTINGS' });
    await until(async () => {
        const state = await ext.evaluate(async () => ({
            sync: Object.keys(await chrome.storage.sync.get(null)).length,
            after: (await chrome.storage.local.get('syncClearAfter')).syncClearAfter
        }));
        return state.sync === 0 && !state.after;
    }, { message: 'the synced copy to go' });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: before.customDomains, blurIntensity: before.blurIntensity } });
    await ext.close();
});

test('if the old synced settings can\'t be read, defaults never replace them', async () => {
    const ext = await extensionPage();
    const before = await send(ext, { action: 'GET_SETTINGS' });
    // Broken first: removing the stored settings below makes the worker read them again.
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await seedOldSyncedSettings(ext);
    await ext.waitForTimeout(300);
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { showStats: true } });
    let local = await ext.evaluate(() => chrome.storage.local.get('settings'));
    assert.equal(local.settings, undefined, 'nothing was stored over the unread settings');
    // Readable again (the next start-up): the copy happens then.
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: false });
    const settings = await send(ext, { action: 'GET_SETTINGS' });
    assert.deepEqual(settings.customDomains, ['legacy.example.org']);
    local = await ext.evaluate(() => chrome.storage.local.get('settings'));
    assert.deepEqual(local.settings.customDomains, ['legacy.example.org']);
    await send(ext, { action: 'CLEAR_OLD_SYNC' });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: before.customDomains, blurIntensity: before.blurIntensity } });
    await ext.close();
});

// ---- 2.6.0 ----

test('changes made while the old synced settings are unreadable are kept when the copy works', async () => {
    const ext = await extensionPage();
    const before = await send(ext, { action: 'GET_SETTINGS' });
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await seedOldSyncedSettings(ext);
    await ext.waitForTimeout(300);
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await ext.evaluate(() => chrome.storage.local.remove('syncReadFailures'));
    const changed = await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurIntensity: 21 } });
    assert.equal(changed.blurIntensity, 21);
    assert.equal((await send(ext, { action: 'GET_SETTINGS' })).blurIntensity, 21, 'the change holds in memory');
    assert.equal((await ext.evaluate(() => chrome.storage.local.get('settings'))).settings, undefined);
    // Readable again without a restart: the next save copies 2.1's settings with the change on top.
    await send(ext, { action: 'E2E_BREAK_SYNC', breakSync: false });
    const merged = await send(ext, { action: 'UPDATE_SETTINGS', settings: { showStats: true } });
    assert.deepEqual(merged.customDomains, ['legacy.example.org']);
    assert.equal(merged.blurIntensity, 21);
    const local = await ext.evaluate(() => chrome.storage.local.get(['settings', 'syncMigration']));
    assert.equal(local.settings.blurIntensity, 21);
    assert.equal(local.syncMigration, 'copied');
    await send(ext, { action: 'CLEAR_OLD_SYNC' });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: before.customDomains, blurIntensity: before.blurIntensity } });
    await ext.close();
});

test('the old synced settings are given up only after failing on three starts over a day, and are then kept', async () => {
    const ext = await extensionPage();
    const before = await send(ext, { action: 'GET_SETTINGS' });
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await seedOldSyncedSettings(ext);
    await ext.waitForTimeout(300);
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await ext.evaluate(() => chrome.storage.local.remove(['syncReadFailures', 'syncFirstFailureAt']));
    // Start 1: several saves count once.
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurIntensity: 22 } });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { showStats: true } });
    // Starts 2 and 3 (a restarted worker keeps the change made meanwhile).
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    assert.equal((await send(ext, { action: 'GET_SETTINGS' })).blurIntensity, 22, 'kept across a worker restart');
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { showBadge: true } });
    let local = await ext.evaluate(() => chrome.storage.local.get(['settings', 'syncReadFailures']));
    assert.equal(local.syncReadFailures, 3);
    assert.equal(local.settings, undefined, 'three failures within minutes aren\'t enough');
    // A day later, it gives up: your changes are stored and the old copy is left alone.
    await ext.evaluate(() => chrome.storage.local.set({ syncFirstFailureAt: Date.now() - 25 * 60 * 60 * 1000 }));
    await send(ext, { action: 'E2E_FORGET_SETTINGS', breakSync: true });
    await send(ext, { action: 'GET_SETTINGS' });
    local = await ext.evaluate(() => chrome.storage.local.get(['settings', 'syncMigration', 'syncClearAfter']));
    assert.equal(local.settings.blurIntensity, 22, 'changes made meanwhile are stored');
    assert.equal(local.syncMigration, 'unreadable');
    assert.equal(local.syncClearAfter, undefined);
    assert.deepEqual((await ext.evaluate(() => chrome.storage.sync.get(null))).customDomains, ['legacy.example.org'], 'the unread copy is kept');
    // Self-check can remove it.
    await send(ext, { action: 'E2E_FORGET_SETTINGS' });
    const check = await send(ext, { action: 'SELF_CHECK' });
    assert.ok(check.migration.syncKeys > 0);
    assert.equal((await send(ext, { action: 'CLEAR_OLD_SYNC' })).ok, true);
    assert.deepEqual(await ext.evaluate(() => chrome.storage.sync.get(null)), {});
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: before.customDomains, blurIntensity: before.blurIntensity } });
    await ext.close();
});

test('the adult-site list from 2.1 is kept when the first downloads after the update fail', async () => {
    const down = route => route.fulfill({ status: 503, body: 'down' });
    await context.route(GITHUB, down);
    await context.route(MIRROR, down);
    const ext = await extensionPage();
    try {
        await send(ext, { action: 'UPDATE_SETTINGS', settings: { extraBlocklists: [] } });
        await ext.waitForTimeout(300);
        const count = await ext.evaluate(async () => {
            const bundled = (await (await fetch(chrome.runtime.getURL('assets/blocklist.txt'))).text())
                .split('\n').map(row => row.trim()).filter(row => row && !row.startsWith('#'));
            const db = await new Promise((resolve, reject) => {
                const request = indexedDB.open('fadeshade', 1);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            const list = [...bundled, 'oldlist.example.biz'];
            await new Promise(resolve => {
                const tx = db.transaction('blocklist', 'readwrite');
                const store = tx.objectStore('blocklist');
                store.clear();
                // What 2.1 left: one combined list and nothing else.
                store.put(list, 'domains');
                tx.oncomplete = resolve;
            });
            db.close();
            return list.length;
        });
        await worker.evaluate(() => chrome.storage.local.remove('blocklistMainCount'));
        const result = await send(ext, { action: 'UPDATE_BLOCKLIST' });
        assert.match(result.status.main.error, /503/);
        assert.equal(result.status.main.kept, count, '2.1\'s list is kept, not the older bundled one');
        assert.equal((await send(ext, { action: 'EXPLAIN_SITE', hostname: 'oldlist.example.biz' })).filtered, true);
    } finally {
        await context.unroute(GITHUB, down);
        await context.unroute(MIRROR, down);
    }
    await send(ext, { action: 'UPDATE_BLOCKLIST' });
    assert.equal((await send(ext, { action: 'EXPLAIN_SITE', hostname: 'oldlist.example.biz' })).filtered, false);
    await ext.close();
});

async function sessionKeys() {
    return worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
}

test('turning off "close tabs with blurred media" forgets the pages remembered for it', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { blurEnabled: true, panicCloseFlagged: true } });
    const tab = await context.newPage();
    await tab.goto(`https://${PLAIN}/flagged.html?forget`);
    await until(async () => (await sessionKeys()).includes('flaggedTabs'), { message: 'the tab to be flagged' });
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicCloseFlagged: false } });
    await until(async () => {
        const keys = await sessionKeys();
        return !keys.includes('flaggedTabs') && !keys.includes('recentPages');
    }, { message: 'the page trail to be forgotten' });
    // Still on the site, with the option off: nothing new is remembered.
    await tab.goto(`https://${PLAIN}/plain.html?forget-2`);
    await ext.waitForTimeout(500);
    assert.ok(!(await sessionKeys()).includes('recentPages'));
    await tab.close();
    await ext.close();
});

// Earlier tests may have emptied the site lists.
async function filterTestSite(ext) {
    const settings = await send(ext, { action: 'GET_SETTINGS' });
    if (!settings.customDomains.includes(FILTERED)) {
        await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: [...settings.customDomains, FILTERED], excludedSites: settings.excludedSites.filter(site => site !== FILTERED) } });
    }
}

test('the panic preview gives counts only and changes nothing', async () => {
    const ext = await extensionPage();
    await filterTestSite(ext);
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html?preview`);
    const preview = await send(ext, { action: 'PANIC_PREVIEW' });
    assert.equal(preview.ok, true);
    assert.ok(preview.tabs >= 1);
    // The visit was removed as it happened, so there's nothing left to count.
    await until(async () => (await ext.evaluate(() => chrome.history.search({ text: 'gallery.html?preview', startTime: 0 }))).length === 0, { message: 'the visit to go' });
    assert.equal((await send(ext, { action: 'PANIC_PREVIEW' })).pages, 0, 'only pages still in history are counted');
    assert.equal(preview.safePage, 'blank');
    assert.ok(!JSON.stringify(preview).includes('example.com'), 'no addresses');
    assert.equal(tab.isClosed(), false);
    // Hidden like the other counts.
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { showStats: false } });
    const hidden = await send(ext, { action: 'PANIC_PREVIEW' });
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.tabs, undefined);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { showStats: true } });
    await tab.close();
    await ext.close();
});

test('panic can open the built-in quiet page', async () => {
    const ext = await extensionPage();
    await filterTestSite(ext);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicSafeBuiltin: true, panicShowSafe: true } });
    const filtered = await context.newPage();
    await filtered.goto(`https://${FILTERED}/gallery.html?quiet`);
    const opened = context.waitForEvent('page', page => page.url().endsWith('/safe.html'));
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    const safe = await opened;
    await safe.waitForLoadState();
    assert.equal(await safe.title(), 'New Tab');
    assert.ok((await safe.locator('#time').textContent()).length > 0);
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { panicSafeBuiltin: false, panicShowSafe: false } });
    await safe.close();
    await ext.close();
});

test('pausing until the browser restarts ends after a day at most', async () => {
    const ext = await extensionPage();
    const paused = await send(ext, { action: 'SNOOZE', minutes: 'restart' });
    assert.equal(paused.enabled, false);
    assert.equal(paused.pauseEndsOnRestart, true);
    const day = 24 * 60 * 60 * 1000;
    assert.ok(Math.abs(paused.pausedUntil - Date.now() - day) < 60000);
    const resumed = await send(ext, { action: 'RESUME' });
    assert.equal(resumed.enabled, true);
    assert.equal(resumed.pauseEndsOnRestart, false);
    assert.equal(resumed.pausedUntil, 0);
    await ext.close();
});

test('the self-check reports names and counts, and "Forget now" drops the page lists', async () => {
    const ext = await extensionPage();
    await filterTestSite(ext);
    const tab = await context.newPage();
    await tab.goto(`https://${FILTERED}/gallery.html?selfcheck`);
    await until(async () => (await sessionKeys()).includes('sweepByTab'), { message: 'the sweep list' });
    const check = await send(ext, { action: 'SELF_CHECK', model: true });
    assert.equal(check.ok, true);
    assert.ok(check.list.count > 1000);
    assert.equal(check.model.ok, true, check.model.error);
    assert.ok(check.stored.session.some(entry => entry.key === 'sweepByTab'));
    assert.ok(check.stored.local.some(entry => entry.key === 'settings.customDomains'));
    assert.equal(typeof check.migration.waiting, 'boolean');
    assert.ok(!JSON.stringify(check).includes(FILTERED), 'no addresses');
    const forgot = await send(ext, { action: 'FORGET_NOW' });
    assert.equal(forgot.ok, true);
    // The open tab keeps only its current page, for clean-up when it closes.
    const sweep = await worker.evaluate(async () => (await chrome.storage.session.get('sweepByTab')).sweepByTab || {});
    const lists = Object.values(sweep);
    assert.equal(lists.length, 1);
    assert.equal(lists[0].length, 1);
    assert.ok(lists[0][0].endsWith('?selfcheck'));
    // The Settings page runs it too.
    await ext.getByRole('button', { name: 'Run self-check' }).click();
    await ext.getByText('Adult-site list', { exact: true }).last().waitFor();
    await ext.getByText(/^Works \(loaded and checked an image/).waitFor({ timeout: 30000 });
    await tab.close();
    await ext.close();
});

test('the popup puts Panic first with a preview, offers pause choices and shows the update card once', async () => {
    const ext = await extensionPage();
    await ext.evaluate(() => chrome.storage.local.set({ welcome: { reason: 'update', from: '2.1.1' } }));
    const popup = await popupFor(`https://${PLAIN}/plain.html`);
    await popup.getByText('NSFW Safe History is now Fadeshade: same extension, same settings.').waitFor();
    await popup.getByText(/^(No tabs to close|Closes \d+ tabs?) · /).waitFor();
    const order = await popup.evaluate(() => {
        const panicButton = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Panic');
        const filterTitle = [...document.querySelectorAll('*')].find(element => element.textContent.trim() === 'Filter this site' && !element.children.length);
        return Boolean(panicButton && filterTitle && (panicButton.compareDocumentPosition(filterTitle) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.ok(order, 'Panic comes before the site controls');
    // With the real stylesheet, Panic is a comfortable target.
    const panicBox = await popup.getByRole('button', { name: 'Panic', exact: true }).boundingBox();
    assert.ok(panicBox.height >= 36, `Panic is ${panicBox.height} px tall`);
    await popup.getByRole('button', { name: 'Got it' }).click();
    await until(async () => !(await ext.evaluate(() => chrome.storage.local.get('welcome'))).welcome, { message: 'the card to be dismissed' });
    await popup.getByRole('button', { name: 'Pause…' }).click();
    await popup.getByRole('button', { name: 'Until restart' }).click();
    await popup.getByText('Paused until the browser restarts (at most a day).').waitFor();
    await popup.getByRole('button', { name: 'Resume now' }).click();
    await until(async () => (await send(ext, { action: 'GET_SETTINGS' })).enabled === true, { message: 'resume' });
    await popup.close();
    await ext.close();
});

test('on a phone the popup fits 320 px, has large targets and no pause until restart', async () => {
    const popup = await context.newPage();
    await popup.addInitScript(() => {
        Object.defineProperty(navigator, 'userAgentData', { get: () => ({ mobile: true }) });
    });
    await popup.setViewportSize({ width: 320, height: 700 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.getByRole('button', { name: 'Panic', exact: true }).waitFor();
    assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth <= 320), 'no sideways scroll at 320 px');
    const panicBox = await popup.getByRole('button', { name: 'Panic', exact: true }).boundingBox();
    assert.ok(panicBox.height >= 44, `Panic is ${panicBox.height} px tall`);
    await popup.getByRole('button', { name: 'Pause…' }).click();
    const choice = await popup.getByRole('button', { name: '1 hour' }).boundingBox();
    assert.ok(choice.height >= 44, `a pause choice is ${choice.height} px tall`);
    assert.equal(await popup.getByRole('button', { name: 'Until restart' }).count(), 0);
    await popup.close();
});

test('the list database moves from its 2.x name once, and the old one is deleted', async () => {
    const ext = await extensionPage();
    // Reads every entry of a database, or (with entries) writes them, creating it if needed.
    const idb = (name, entries) => ext.evaluate(([name, entries]) => new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('blocklist');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('blocklist', 'readwrite');
            const store = tx.objectStore('blocklist');
            let result = null;
            if (entries) for (const [key, value] of entries) store.put(value, key);
            else {
                const keys = store.getAllKeys();
                const values = store.getAll();
                values.onsuccess = () => { result = keys.result.map((key, i) => [key, values.result[i]]); };
            }
            tx.oncomplete = () => { db.close(); resolve(result); };
            tx.onerror = () => reject(tx.error);
        };
    }), [name, entries]);
    const remove = name => ext.evaluate(name => new Promise(resolve => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
    }), name);
    // Keep what the database holds now, to put it back afterwards.
    const saved = await idb('fadeshade', null);
    try {
        await remove('fadeshade');
        await idb('nsfw-safe-history', [
            ['domains', ['moved.example', 'kept.example']],
            ['source:https://lists.example.com/a.txt', ['extra.example']]
        ]);
        const reopened = await send(ext, { action: 'E2E_REOPEN_DB' });
        assert.deepEqual(reopened.domains, ['moved.example', 'kept.example']);
        assert.ok(reopened.keys.includes('source:https://lists.example.com/a.txt'));
        const names = await ext.evaluate(async () => (await indexedDB.databases()).map(db => db.name));
        assert.ok(!names.includes('nsfw-safe-history'), `old database still there: ${names}`);
    } finally {
        await remove('fadeshade');
        await idb('fadeshade', saved);
        await send(ext, { action: 'E2E_REOPEN_DB' });
        await ext.close();
    }
});
