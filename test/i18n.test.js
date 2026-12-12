const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { check, LOCALES } = require('../scripts/i18n');

const root = path.join(__dirname, '..');
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

test('every interface text is translated, with the right plural forms and placeholders', () => {
    const { keys, problems } = check();
    assert.ok(keys.size > 100, `only ${keys.size} texts found`);
    assert.deepStrictEqual(problems, []);
});

test('the browser-level texts exist in every language', () => {
    const english = readJson('_locales/en/messages.json');
    const manifest = JSON.stringify(readJson('manifest.json'));
    for (const [, name] of manifest.matchAll(/__MSG_(\w+)__/g)) assert.ok(english[name], `en lacks ${name}`);
    assert.strictEqual(readJson('manifest.json').default_locale, 'en');
    for (const locale of LOCALES) {
        const messages = readJson(`_locales/${locale}/messages.json`);
        assert.deepStrictEqual(Object.keys(messages).sort(), Object.keys(english).sort(), locale);
        for (const [name, { message }] of Object.entries(messages)) {
            assert.ok(message && message.trim(), `${locale}: ${name} is empty`);
        }
        // The stores refuse names over 45 and descriptions over 132 characters.
        assert.ok(messages.extName.message.length <= 45, `${locale}: name too long`);
        assert.ok(messages.extName.message.startsWith('Fadeshade'), `${locale}: name must start with Fadeshade`);
        assert.ok(messages.extDescription.message.length <= 132, `${locale}: description too long`);
    }
    const background = fs.readFileSync(path.join(root, 'src/background.js'), 'utf8');
    for (const [, name] of background.matchAll(/message\('(\w+)'/g)) assert.ok(english[name], `en lacks ${name}`);
});
