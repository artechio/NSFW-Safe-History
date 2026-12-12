// Makes dist-firefox/ from dist/ (run `npm run build` first): the same code, with a manifest
// Firefox accepts. Firefox has no offscreen documents, so the model runs in its background
// page instead (see src/lib/classifier.js), and the offscreen page isn't shipped.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const out = path.join(root, 'dist-firefox');

// The add-on's id on addons.mozilla.org. It must never change once the add-on is listed.
const GECKO_ID = 'fadeshade@artechio';

// The Chromium manifest, changed for Firefox.
function firefoxManifest(source) {
    const manifest = JSON.parse(JSON.stringify(source));
    delete manifest.minimum_chrome_version;
    manifest.permissions = manifest.permissions.filter(permission => permission !== 'offscreen');
    manifest.background = { scripts: ['background.js'] };
    manifest.options_ui = { page: manifest.options_page, open_in_tab: true };
    delete manifest.options_page;
    manifest.browser_specific_settings = {
        gecko: {
            id: GECKO_ID,
            strict_min_version: '128.0',
            // Nothing is collected or sent: the only downloads are the public domain lists.
            data_collection_permissions: { required: ['none'] }
        },
        // Firefox for Android: blur, tab disguise and Panic work; it has no history API.
        gecko_android: { strict_min_version: '128.0' }
    };
    return manifest;
}

function build() {
    if (!fs.existsSync(path.join(dist, 'manifest.json'))) {
        console.error('dist/ is missing: run npm run build first');
        process.exit(1);
    }
    fs.rmSync(out, { recursive: true, force: true });
    fs.cpSync(dist, out, { recursive: true });
    for (const file of ['offscreen.html', 'offscreen.js']) fs.rmSync(path.join(out, file), { force: true });
    const manifest = firefoxManifest(JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8')));
    fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 4)}\n`);
    console.log(`Wrote dist-firefox/ for ${manifest.version}`);
}

if (require.main === module) build();

module.exports = { firefoxManifest, GECKO_ID };
