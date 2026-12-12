const test = require('node:test');
const assert = require('node:assert/strict');
const { exportSettings, parseBackup, BACKUP_FORMAT } = require('../src/lib/backup');

test('exportSettings round-trips through parseBackup', () => {
    const backup = exportSettings({
        blurEnabled: true,
        blurIntensity: 30,
        customDomains: ['Extra.Example'],
        excludedSites: ['skip.example'],
        lastBlocklistUpdate: 123
    }, '2.1.0');
    assert.equal(backup.format, BACKUP_FORMAT);
    assert.equal(backup.version, '2.1.0');
    assert.equal(backup.settings.lastBlocklistUpdate, undefined);

    const restored = parseBackup(JSON.stringify(backup));
    assert.equal(restored.blurEnabled, true);
    assert.equal(restored.blurIntensity, 30);
    assert.deepEqual(restored.customDomains, ['extra.example']);
    assert.deepEqual(restored.excludedSites, ['skip.example']);
});

test('parseBackup only returns keys present in the file, normalized', () => {
    const restored = parseBackup({ format: BACKUP_FORMAT, settings: { nsfwThreshold: 2, evil: true } });
    assert.deepEqual(restored, { nsfwThreshold: 0.95 });
});

test('parseBackup rejects foreign files', () => {
    assert.throws(() => parseBackup('not json'), /valid JSON/);
    assert.throws(() => parseBackup({ settings: {} }), /Not a Fadeshade backup/);
});

test('backup carries 2.2 settings', () => {
    const backup = exportSettings({ blurDisabledSites: ['kick.com'], disguiseTabs: true, siteDataOnClose: 'cache' }, '2.2.0');
    const restored = parseBackup(backup);
    assert.deepEqual(restored.blurDisabledSites, ['kick.com']);
    assert.equal(restored.disguiseTabs, true);
    assert.equal(restored.siteDataOnClose, 'cache');
});

test('backups made by NSFW Safe History still import', () => {
    assert.equal(BACKUP_FORMAT, 'fadeshade-settings');
    const restored = parseBackup({ format: 'nsfw-safe-history-settings', settings: { nsfwThreshold: 0.8 } });
    assert.equal(restored.nsfwThreshold, 0.8);
});
