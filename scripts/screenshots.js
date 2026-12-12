// Takes the README screenshots and the 1280×800 store screenshots from the built extension.
// Run `npm run build` first, then `npm run screenshots`. Needs Playwright's Chromium.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const README_DIR = path.join(ROOT, 'docs/screenshots');
const STORE_DIR = path.join(ROOT, 'docs/store/screenshots');
const HOST = 'demo-gallery.example.com';
const SCALE = 2;

// Six calm landscapes: sky, sun and a hill line in different colours.
const SCENES = [
    ['#7cc0ee', '#cfe8fa', '#6b3a3f', '#f6f0c8'],
    ['#eba27a', '#f7d9b8', '#336366', '#fbe3c0'],
    ['#a77ae8', '#d7c2f5', '#6b6545', '#efe2f7'],
    ['#79e3a0', '#c7f2d6', '#5a3566', '#d9f7e2'],
    ['#ef86b5', '#f7c4da', '#55744e', '#fbe2ee'],
    ['#ead27a', '#f6ebbf', '#2f5966', '#fbf3d6']
];

function sceneSvg([sky, haze, hill, sun], index) {
    const hillPath = index % 2
        ? 'M0 300 C 160 220 300 200 420 250 S 560 300 600 280 L600 400 L0 400 Z'
        : 'M0 290 C 120 260 260 250 380 270 S 540 300 600 270 L600 400 L0 400 Z';
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400">
  <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky}"/><stop offset="1" stop-color="${haze}"/></linearGradient></defs>
  <rect width="600" height="400" fill="url(#s)"/>
  <circle cx="${index % 2 ? 450 : 140}" cy="120" r="44" fill="${sun}" opacity=".9"/>
  <path d="${hillPath}" fill="${hill}"/>
</svg>`);
}

const galleryHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Demo gallery</title>
<style>
  body { margin: 0; font: 16px/1.4 Inter, system-ui, sans-serif; background: #f4f5f7; color: #1f2328; }
  header { background: #fff; border-bottom: 1px solid #e3e5e8; padding: 18px 28px; font-size: 22px; font-weight: 600; }
  main { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; padding: 24px 28px; }
  figure { margin: 0; background: #fff; border-radius: 14px; overflow: hidden; box-shadow: 0 1px 2px rgba(0,0,0,.06); }
  img { display: block; width: 100%; aspect-ratio: 3 / 2; object-fit: cover; }
  figcaption { padding: 10px 12px; color: #57606a; }
</style></head><body><header>Demo gallery</header><main>
${SCENES.map((_, i) => `<figure><img src="/img/${i + 1}.png" alt=""><figcaption>Photo ${i + 1}</figcaption></figure>`).join('\n')}
</main></body></html>`;

async function main() {
    if (!fs.existsSync(path.join(DIST, 'popup.html'))) throw new Error('Run npm run build first');
    fs.mkdirSync(README_DIR, { recursive: true });
    fs.mkdirSync(STORE_DIR, { recursive: true });
    const images = await Promise.all(SCENES.map((scene, i) => sharp(sceneSvg(scene, i)).png().toBuffer()));
    const bundled = fs.readFileSync(path.join(ROOT, 'assets/blocklist.txt'), 'utf8');

    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fadeshade-shots-'));
    const context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless: true,
        locale: 'en-US',
        deviceScaleFactor: SCALE,
        args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`]
    });
    try {
        await context.route(new RegExp(`^https://${HOST.replace(/\./g, '\\.')}/`), route => {
            const url = new URL(route.request().url());
            const image = /^\/img\/(\d)\.png$/.exec(url.pathname);
            if (image) return route.fulfill({ contentType: 'image/png', body: images[Number(image[1]) - 1] });
            return route.fulfill({ contentType: 'text/html', body: galleryHtml });
        });
        await context.route(/^https:\/\/raw\.githubusercontent\.com\//, route => route.fulfill({ contentType: 'text/plain', body: bundled }));
        const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
        const id = new URL(worker.url()).host;
        const base = `chrome-extension://${id}`;

        // Allow it in private windows, as most users do, so Settings shows no reminder card.
        const extensions = await context.newPage();
        await extensions.goto('chrome://extensions/');
        await extensions.evaluate(() => new Promise(resolve => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, resolve)));
        await extensions.evaluate(extId => new Promise(resolve => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: extId, incognitoAccess: true }, resolve)), id);
        await extensions.close();
        // The extension reloads after that; wait until its pages answer again.
        const ext = await context.newPage();
        for (let attempt = 0; ; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 500));
            try {
                await ext.goto(`${base}/options.html`);
                const ok = await ext.evaluate(() => new Promise(resolve => {
                    chrome.runtime.sendMessage({ action: 'GET_SETTINGS' }, response => resolve(Boolean(response && !chrome.runtime.lastError)));
                    setTimeout(() => resolve(false), 2000);
                }));
                if (ok) break;
            } catch (error) {
                if (attempt > 30) throw error;
            }
            if (attempt > 30) throw new Error('The extension did not come back after allowing private windows');
        }
        await ext.evaluate(async host => {
            await new Promise(resolve => chrome.runtime.sendMessage({ action: 'UPDATE_SETTINGS', settings: { blurEnabled: true, customDomains: [host] } }, resolve));
            const day = new Date();
            const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
            await chrome.storage.local.set({ stats: { removedTotal: 1284, removedToday: 7, day: key, since: Date.now() - 864e5 * 40 } });
            await chrome.storage.local.remove('welcome');
        }, HOST);

        // The gallery, as anyone sees it, and with Fadeshade on (a filtered site: every image blurred).
        const plain = await context.newPage();
        await plain.setViewportSize({ width: 1000, height: 600 });
        await plain.setContent(galleryHtml.replace(/src="\/img\/(\d)\.png"/g, (_, n) => `src="data:image/png;base64,${images[n - 1].toString('base64')}"`));
        await plain.screenshot({ path: path.join(README_DIR, 'blur-before.png') });
        await plain.close();
        const gallery = await context.newPage();
        await gallery.setViewportSize({ width: 1000, height: 600 });
        await gallery.goto(`https://${HOST}/`);
        await gallery.waitForFunction(() => [...document.images].every(img => getComputedStyle(img).filter.includes('blur')), null, { timeout: 15000 });
        await gallery.waitForTimeout(800);
        await gallery.screenshot({ path: path.join(README_DIR, 'blur-after.png') });

        // The popup, as if opened on the gallery tab.
        const popupPage = async (mobile, width) => {
            const page = await context.newPage();
            await page.addInitScript(([target, isMobile]) => {
                if (isMobile) Object.defineProperty(navigator, 'userAgentData', { get: () => ({ mobile: true }) });
                const query = chrome.tabs.query.bind(chrome.tabs);
                chrome.tabs.query = (info, callback) => {
                    if (!info || !info.active) return query(info, callback);
                    const tabs = [{ id: 1, url: target }];
                    if (callback) return callback(tabs);
                    return Promise.resolve(tabs);
                };
            }, [`https://${HOST}/`, mobile]);
            await page.setViewportSize({ width, height: 600 });
            await page.goto(`${base}/popup.html`);
            await page.getByText('Filter this site').waitFor();
            await page.waitForTimeout(1200);
            return page;
        };
        const popup = await popupPage(false, 360);
        await popup.screenshot({ path: path.join(README_DIR, 'popup.png'), fullPage: true });
        const mobile = await popupPage(true, 390);
        await mobile.screenshot({ path: path.join(README_DIR, 'popup-mobile.png'), fullPage: true });

        await ext.setViewportSize({ width: 900, height: 1400 });
        await ext.reload();
        await ext.getByText('Fadeshade').first().waitFor();
        await ext.waitForTimeout(1200);
        await ext.screenshot({ path: path.join(README_DIR, 'options.png') });

        // Store screenshots: a headline on the left, the extension on the right.
        const dataUrl = file => `data:image/png;base64,${fs.readFileSync(path.join(README_DIR, file)).toString('base64')}`;
        const icon = `data:image/png;base64,${fs.readFileSync(path.join(ROOT, 'assets/icon128.png')).toString('base64')}`;
        const slides = [
            ['1-history', 'Adult sites leave your history as you browse', 'Every visit is checked against an on-device list of about 75,000 adult domains, and matches are removed right away.', `<img class="popup" src="${dataUrl('popup.png')}">`],
            ['2-blur', 'NSFW images blurred on your device', 'A small model runs inside the browser. Pixels never leave your computer.', `<div class="pair"><img src="${dataUrl('blur-before.png')}"><img src="${dataUrl('blur-after.png')}"></div>`],
            ['3-panic', 'Panic: one click, nothing left on screen', 'Closes every filtered tab and cleans the last 24 hours of history. Alt+Shift+X works too.', `<img class="popup zoom" src="${dataUrl('popup.png')}">`],
            ['4-settings', 'Your sites, your rules', 'Filter sites in one click, keep exceptions, lock settings with a passcode, and check that everything works.', `<img class="wide" src="${dataUrl('options.png')}">`]
        ];
        const store = await context.newPage();
        await store.setViewportSize({ width: 1280, height: 800 });
        for (const [name, title, text, visual] of slides) {
            await store.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
              body { margin: 0; width: 1280px; height: 800px; overflow: hidden; display: flex; align-items: center; gap: 56px; padding: 0 72px; box-sizing: border-box;
                     background: radial-gradient(circle at 85% 20%, #26330f 0, #111 55%); color: #fff; font-family: Inter, system-ui, sans-serif; }
              .copy { flex: 0 0 420px; }
              .brand { display: flex; align-items: center; gap: 12px; font-size: 22px; font-weight: 600; margin-bottom: 40px; }
              .brand img { width: 44px; height: 44px; }
              h1 { font-size: 46px; line-height: 1.1; margin: 0 0 22px; letter-spacing: -0.02em; }
              h1 span { color: #98FA33; }
              p { font-size: 20px; line-height: 1.5; color: #c9cdd2; margin: 0; }
              .visual { flex: 1; display: flex; justify-content: center; align-items: center; height: 800px; }
              .popup { height: 700px; border-radius: 18px; box-shadow: 0 30px 80px rgba(0,0,0,.6); border: 1px solid #2a2d31; }
              .zoom { width: 560px; height: 440px; object-fit: cover; object-position: top; }
              .pair { display: grid; gap: 18px; width: 560px; }
              .pair img { width: 100%; border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
              .wide { width: 660px; height: 680px; object-fit: cover; object-position: top; border-radius: 16px; box-shadow: 0 30px 80px rgba(0,0,0,.6); }
            </style></head><body>
              <div class="copy"><div class="brand"><img src="${icon}">Fadeshade</div>
                <h1>${title.replace(/^(\S+)/, '<span>$1</span>')}</h1><p>${text}</p></div>
              <div class="visual">${visual}</div>
            </body></html>`);
            await store.waitForTimeout(300);
            const file = path.join(STORE_DIR, `${name}.png`);
            await store.screenshot({ path: file });
            // The stores want exactly 1280×800.
            await sharp(file).resize(1280, 800).toFile(`${file}.tmp`);
            fs.renameSync(`${file}.tmp`, file);
            console.log(path.relative(ROOT, file));
        }

        // Edge promotional tiles: the name and one line, plus the popup on the large one.
        const tiles = [
            ['tile-small', 440, 280, `<div class="t"><img class="i" src="${icon}" style="width:84px;height:84px"><div class="n" style="font-size:40px">Fadeshade</div>
              <div class="l" style="font-size:18px">History cleaner &amp; NSFW blur</div></div>`],
            ['tile-large', 1400, 560, `<div class="row"><div><div class="b"><img class="i" src="${icon}" style="width:96px;height:96px"><div class="n" style="font-size:64px">Fadeshade</div></div>
              <div class="l" style="font-size:30px;margin-top:22px">Adult sites leave your history.<br><span>NSFW images blur on your device.</span></div></div>
              <img class="p" src="${dataUrl('popup.png')}"></div>`],
            // GitHub's social preview (Settings → Social preview), 1280×640.
            ['social-preview', 1280, 640, `<div class="row"><div><div class="b"><img class="i" src="${icon}" style="width:96px;height:96px"><div class="n" style="font-size:64px">Fadeshade</div></div>
              <div class="l" style="font-size:30px;margin-top:22px">Adult sites leave your history.<br><span>NSFW images blur on your device.</span></div>
              <div class="l" style="font-size:20px;margin-top:34px;color:#8b9096">Edge · Chrome · Firefox &nbsp;·&nbsp; open source</div></div>
              <img class="p" src="${dataUrl('popup.png')}"></div>`]
        ];
        for (const [name, width, height, body] of tiles) {
            await store.setViewportSize({ width, height });
            await store.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
              body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; color: #fff; font-family: Inter, system-ui, sans-serif;
                     background: radial-gradient(circle at 85% 15%, #2c3d10 0, #111 60%); }
              .t { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
              .n { font-weight: 700; letter-spacing: -0.02em; }
              .l { color: #c9cdd2; } .l span { color: #98FA33; }
              .row { height: 100%; display: flex; align-items: center; justify-content: space-between; padding: 0 110px; box-sizing: border-box; }
              .b { display: flex; align-items: center; gap: 22px; }
              .p { width: 300px; align-self: flex-start; margin-top: 60px; border-radius: 18px; border: 1px solid #2a2d31; box-shadow: 0 30px 80px rgba(0,0,0,.6); }
            </style></head><body>${body}</body></html>`);
            await store.waitForTimeout(300);
            const file = path.join(STORE_DIR, `${name}.png`);
            await store.screenshot({ path: file });
            await sharp(file).resize(width, height).toFile(`${file}.tmp`);
            fs.renameSync(`${file}.tmp`, file);
            console.log(path.relative(ROOT, file));
        }
    } finally {
        await context.close();
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
