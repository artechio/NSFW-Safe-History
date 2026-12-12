// Checks the interface translations in ext-ui/src/locales/ against the texts the code uses
// (t("…"), tn(n, "…", "…") and marker("…") in ext-ui/src).
//   npm run i18n:check          list missing, unused and broken entries (exit 1 on missing/broken)
//   npm run i18n:check -- --keys   print every key as a JSON object, ready to translate
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const srcDir = path.join(root, 'ext-ui', 'src');
const localeDir = path.join(srcDir, 'locales');
const LOCALES = ['es', 'pl', 'tr', 'zh_CN'];
// The plural categories each language uses (Intl.PluralRules).
const PLURALS = { es: ['one', 'many', 'other'], pl: ['one', 'few', 'many', 'other'], tr: ['one', 'other'], zh_CN: ['other'] };

const STRING = String.raw`("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')`;
const T_CALL = new RegExp(String.raw`\b(?:t|marker)\(\s*${STRING}`, 'g');
const TN_CALL = new RegExp(String.raw`\btn\(\s*[^,]+?,\s*${STRING}\s*,\s*${STRING}`, 'g');

function unquote(literal) {
    // The literals are plain JS strings; JSON.parse handles the double-quoted ones.
    if (literal.startsWith('"')) return JSON.parse(literal);
    return JSON.parse(`"${literal.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);
}

function sourceFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'locales' ? [] : sourceFiles(full);
        return /\.tsx?$/.test(entry.name) ? [full] : [];
    });
}

function collectKeys() {
    const keys = new Map();
    for (const file of sourceFiles(srcDir)) {
        const text = fs.readFileSync(file, 'utf8');
        for (const match of text.matchAll(T_CALL)) keys.set(unquote(match[1]), { plural: false });
        for (const match of text.matchAll(TN_CALL)) keys.set(`${unquote(match[1])}|${unquote(match[2])}`, { plural: true });
    }
    return keys;
}

const placeholders = text => [...String(text).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',');

function check() {
    const keys = collectKeys();
    const problems = [];
    const notes = [];
    for (const locale of LOCALES) {
        const catalog = JSON.parse(fs.readFileSync(path.join(localeDir, `${locale}.json`), 'utf8'));
        for (const [key, { plural }] of keys) {
            const entry = catalog[key];
            if (entry === undefined || entry === '') {
                problems.push(`${locale}: missing ${JSON.stringify(key)}`);
                continue;
            }
            if (plural) {
                if (typeof entry !== 'object') {
                    problems.push(`${locale}: ${JSON.stringify(key)} needs plural forms`);
                    continue;
                }
                const [one, other] = key.split('|');
                for (const form of PLURALS[locale]) {
                    if (!entry[form]) problems.push(`${locale}: ${JSON.stringify(key)} lacks the "${form}" form`);
                    else if (placeholders(entry[form]) !== placeholders(form === 'one' ? one : other) && placeholders(entry[form]) !== placeholders(other)) {
                        problems.push(`${locale}: ${JSON.stringify(key)} "${form}" has placeholders {${placeholders(entry[form])}}`);
                    }
                }
            } else if (typeof entry !== 'string') {
                problems.push(`${locale}: ${JSON.stringify(key)} should be text`);
            } else if (placeholders(entry) !== placeholders(key)) {
                problems.push(`${locale}: ${JSON.stringify(key)} has placeholders {${placeholders(entry)}}, expected {${placeholders(key)}}`);
            }
        }
        for (const key of Object.keys(catalog)) if (!keys.has(key)) notes.push(`${locale}: unused ${JSON.stringify(key)}`);
    }
    return { keys, problems, notes };
}

if (require.main === module) {
    if (process.argv.includes('--keys')) {
        const out = {};
        for (const [key, { plural }] of collectKeys()) out[key] = plural ? { one: key.split('|')[0], other: key.split('|')[1] } : key;
        console.log(JSON.stringify(out, null, 2));
    } else {
        const { keys, problems, notes } = check();
        for (const note of notes) console.log(note);
        for (const problem of problems) console.error(problem);
        console.log(`${keys.size} texts, ${LOCALES.length} languages, ${problems.length} problems`);
        if (problems.length) process.exit(1);
    }
}

module.exports = { check, collectKeys, LOCALES, PLURALS };
