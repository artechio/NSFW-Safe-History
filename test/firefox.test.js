const test = require('node:test');
const assert = require('node:assert/strict');
const { firefoxManifest, GECKO_ID } = require('../scripts/build-firefox');
const manifest = require('../manifest.json');

test('the Firefox manifest uses a background page, drops offscreen and has a fixed add-on id', () => {
    const firefox = firefoxManifest(manifest);
    assert.deepEqual(firefox.background, { scripts: ['background.js'] });
    assert.ok(!firefox.permissions.includes('offscreen'));
    assert.equal(firefox.minimum_chrome_version, undefined);
    assert.equal(firefox.browser_specific_settings.gecko.id, GECKO_ID);
    assert.deepEqual(firefox.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] });
    assert.equal(firefox.browser_specific_settings.gecko_android.strict_min_version, '128.0');
    assert.equal(firefox.options_ui.page, manifest.options_page);
    assert.equal(firefox.version, manifest.version);
    // The Chromium manifest itself is left alone.
    assert.ok(manifest.permissions.includes('offscreen'));
});
