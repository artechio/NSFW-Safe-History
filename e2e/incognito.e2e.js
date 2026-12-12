// Panic in a private window, with the extension allowed there. Runs in its own browser, since
// allowing private windows reloads the extension.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const DIST = path.resolve(__dirname, '..', 'dist-e2e');
const FILTERED = 'private.example.com';
let context;
let userDataDir;
let extensionId;

before(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsh-incognito-'));
    const options = { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`] };
    if (process.env.PW_CHROMIUM_PATH) options.executablePath = process.env.PW_CHROMIUM_PATH;
    context = await chromium.launchPersistentContext(userDataDir, options);
    await context.route(/^https?:\/\/[a-z.]+\.example\.com\//, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Private</title><p>page</p>' }));
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    extensionId = new URL(worker.url()).host;
    // What "Allow in InPrivate" does on the extensions page.
    const page = await context.newPage();
    await page.goto('chrome://extensions/');
    await page.evaluate(() => new Promise(resolve => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, resolve)));
    await page.evaluate(id => new Promise(resolve => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, incognitoAccess: true }, resolve)), extensionId);
    await page.close();
});

after(async () => {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
});

async function extensionPage() {
    const ext = await context.newPage();
    // The extension reloads after private access is allowed; wait until its page answers.
    for (let attempt = 0; attempt < 30; attempt += 1) {
        try {
            await ext.goto(`chrome-extension://${extensionId}/options.html`);
            if (await ext.evaluate(() => chrome.extension.isAllowedIncognitoAccess())) return ext;
        } catch (error) {
            // Still reloading.
        }
        await ext.waitForTimeout(500);
    }
    throw new Error('The extension did not come back with private access');
}

function send(ext, message) {
    return ext.evaluate(msg => new Promise(resolve => chrome.runtime.sendMessage(msg, resolve)), message);
}

test('panic gives a private window a blank tab, not the built-in page in a normal window', async () => {
    const ext = await extensionPage();
    await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: [FILTERED], panicSafeBuiltin: true } });
    const windowId = await ext.evaluate(url => chrome.windows.create({ incognito: true, url }).then(win => win.id), `https://${FILTERED}/secret`);
    await ext.waitForFunction(async id => {
        const tabs = await chrome.tabs.query({ windowId: id });
        return tabs.length === 1 && /secret/.test(tabs[0].pendingUrl || tabs[0].url);
    }, windowId, { timeout: 10000 });
    // The service worker may still be catching up after the reload: wait until panic would see
    // the private tab.
    let preview;
    const end = Date.now() + 20000;
    do {
        await send(ext, { action: 'UPDATE_SETTINGS', settings: { customDomains: [FILTERED], panicSafeBuiltin: true } });
        preview = await send(ext, { action: 'PANIC_PREVIEW' });
        if (preview && preview.tabs === 1) break;
        await ext.waitForTimeout(500);
    } while (Date.now() < end);
    const seen = await ext.evaluate(async () => (await chrome.tabs.query({})).map(tab => `${tab.incognito ? 'private ' : ''}${tab.pendingUrl || tab.url}`));
    assert.equal(preview && preview.tabs, 1, `panic should see the private tab; preview ${JSON.stringify(preview)}, tabs ${JSON.stringify(seen)}`);
    const result = await send(ext, { action: 'PANIC' });
    assert.equal(result.ok, true);
    assert.equal(result.closed, 1);
    await ext.waitForTimeout(800);
    const windows = await ext.evaluate(() => chrome.windows.getAll({ populate: true }));
    const privateWindow = windows.find(win => win.id === windowId);
    assert.ok(privateWindow, 'the private window stays open');
    assert.equal(privateWindow.tabs.length, 1);
    assert.ok(!/safe\.html/.test(privateWindow.tabs[0].pendingUrl || privateWindow.tabs[0].url));
    const normalTabs = windows.filter(win => !win.incognito).flatMap(win => win.tabs);
    assert.ok(!normalTabs.some(tab => /safe\.html/.test(tab.pendingUrl || tab.url)), 'no quiet page opened in a normal window');
    await ext.evaluate(id => chrome.windows.remove(id), windowId);
    await ext.close();
});
