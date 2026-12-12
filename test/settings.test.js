const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeSettings, historyStartTime, DEFAULT_SETTINGS } = require('../src/lib/settings');

test('normalizeSettings fills defaults and clamps numbers', () => {
    const settings = normalizeSettings({
        blurIntensity: 100,
        nsfwThreshold: 0.1,
        lastCleanRange: 'nope',
        customDomains: ['OK.Example', 'ok.example', 'nope'],
        excludedSites: ['Safe.Example']
    });

    assert.equal(settings.blurIntensity, 40);
    assert.equal(settings.nsfwThreshold, 0.5);
    assert.equal(settings.lastCleanRange, DEFAULT_SETTINGS.lastCleanRange);
    assert.deepEqual(settings.customDomains, ['ok.example']);
    assert.deepEqual(settings.excludedSites, ['safe.example']);
    assert.equal(settings.enabled, true);
    assert.equal(settings.autoDeleteHistory, true);
    assert.equal(settings.blurEnabled, false);
    assert.equal(DEFAULT_SETTINGS.blurEnabled, false);
});

test('normalizeSettings preserves explicit off switches and clean ranges', () => {
    const settings = normalizeSettings({
        enabled: false,
        autoDeleteHistory: false,
        blurEnabled: false,
        lastCleanRange: 'all'
    });
    assert.equal(settings.enabled, false);
    assert.equal(settings.autoDeleteHistory, false);
    assert.equal(settings.blurEnabled, false);
    assert.equal(settings.lastCleanRange, 'all');
});

test('normalizeSettings turns blur on only when explicitly true', () => {
    assert.equal(normalizeSettings({}).blurEnabled, false);
    assert.equal(normalizeSettings({ blurEnabled: true }).blurEnabled, true);
    assert.equal(normalizeSettings({ blurEnabled: false }).blurEnabled, false);
});

test('historyStartTime maps today week month and all', () => {
    assert.equal(historyStartTime('all'), 0);
    const todayStart = historyStartTime('today');
    const expectedToday = new Date();
    expectedToday.setHours(0, 0, 0, 0);
    assert.equal(todayStart, expectedToday.getTime());

    const week = historyStartTime('week');
    assert.ok(Date.now() - week >= 6.9 * 24 * 60 * 60 * 1000);
    assert.ok(Date.now() - week <= 7.1 * 24 * 60 * 60 * 1000);

    const month = historyStartTime('month');
    assert.ok(Date.now() - month >= 29 * 24 * 60 * 60 * 1000);
});

test('normalizeSettings handles 2.2 fields', () => {
    const defaults = normalizeSettings({});
    assert.deepEqual(defaults.blurDisabledSites, []);
    assert.equal(defaults.disguiseTabs, false);
    assert.equal(defaults.showBadge, true);
    assert.equal(defaults.showStats, true);
    assert.equal(defaults.siteDataOnClose, 'off');
    assert.equal(defaults.cleanDownloads, false);

    const custom = normalizeSettings({ blurDisabledSites: ['Kick.com', 'kick.com'], siteDataOnClose: 'nuke', showBadge: false });
    assert.deepEqual(custom.blurDisabledSites, ['kick.com']);
    assert.equal(custom.siteDataOnClose, 'off');
    assert.equal(custom.showBadge, false);
});

test('historyScanStart never reaches back further than the lookback window', () => {
    const { historyScanStart, ALL_TIME_LOOKBACK_MS } = require('../src/lib/settings');
    const now = Date.now();
    assert.equal(historyScanStart('all', now), now - ALL_TIME_LOOKBACK_MS);
    assert.ok(historyScanStart('week', now) > now - 8 * 864e5);
});

test('blurSettingsChanged ignores bookkeeping keys', () => {
    const { blurSettingsChanged } = require('../src/lib/settings');
    const base = normalizeSettings({});
    assert.equal(blurSettingsChanged(base, { ...base, lastCleanRange: 'all', lastBlocklistUpdate: 5 }), false);
    assert.equal(blurSettingsChanged(base, { ...base, blurDisabledSites: ['kick.com'] }), true);
    assert.equal(blurSettingsChanged(null, base), true);
});

test('2.3 settings normalise safely', () => {
    const { normalizeSettings, needsContentScript } = require('../src/lib/settings');
    const s = normalizeSettings({ disguiseTitle: '  Inbox\n'.padEnd(100, 'x'), disguiseIcon: 'evil', pausedUntil: 'x', blurUntilChecked: 'yes' });
    assert.equal(s.disguiseTitle.length <= 60, true);
    assert.equal(s.disguiseTitle.includes('\n'), false);
    assert.equal(s.disguiseIcon, 'blank');
    assert.equal(s.pausedUntil, 0);
    assert.equal(s.blurUntilChecked, false);
    assert.equal(needsContentScript(normalizeSettings({})), false);
    assert.equal(needsContentScript(normalizeSettings({ blurEnabled: true })), true);
    assert.equal(needsContentScript(normalizeSettings({ disguiseTabs: true, enabled: false })), false);
});

test('2.4 settings keep only safe URLs and clean lists', () => {
    const { normalizeSettings } = require('../src/lib/settings');
    const s = normalizeSettings({
        panicSafeUrl: 'javascript:alert(1)',
        extraBlocklists: ['http://insecure.example.com/list', 'https://a.example.com/hosts', 'https://a.example.com/hosts', 'nope'],
        searchKeywords: ['  Foo ', 'x'],
        alwaysBlurSites: ['Reddit.com', 'bad value']
    });
    assert.equal(s.panicSafeUrl, '');
    assert.deepEqual(s.extraBlocklists, ['https://a.example.com/hosts']);
    assert.deepEqual(s.searchKeywords, ['foo']);
    assert.deepEqual(s.alwaysBlurSites, ['reddit.com']);
    assert.equal(normalizeSettings({ panicSafeUrl: 'https://news.example.com/' }).panicSafeUrl, 'https://news.example.com/');
});

test('lock time accepts the offered choices only; panic safe-page switch is off by default', () => {
    assert.equal(normalizeSettings({}).lockMinutes, 10);
    assert.equal(normalizeSettings({ lockMinutes: 30 }).lockMinutes, 30);
    assert.equal(normalizeSettings({ lockMinutes: 7 }).lockMinutes, 10);
    assert.equal(normalizeSettings({}).panicShowSafe, false);
    assert.equal(normalizeSettings({ panicShowSafe: true }).panicShowSafe, true);
});

test('the built-in safe page and the pause until restart are off unless chosen', () => {
    assert.equal(normalizeSettings({}).panicSafeBuiltin, false);
    assert.equal(normalizeSettings({ panicSafeBuiltin: 'yes' }).panicSafeBuiltin, false);
    assert.equal(normalizeSettings({ panicSafeBuiltin: true }).panicSafeBuiltin, true);
    assert.equal(normalizeSettings({}).pauseEndsOnRestart, false);
    assert.equal(normalizeSettings({ pauseEndsOnRestart: true }).pauseEndsOnRestart, true);
});
