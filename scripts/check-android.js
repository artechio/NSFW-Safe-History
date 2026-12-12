#!/usr/bin/env node
// Loads the Firefox build's background script with only the APIs Firefox for Android has
// (no history, menus, commands, windows, downloads or offscreen) and checks it starts and
// answers. Run after `npm run build:firefox`.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dist = path.join(__dirname, '..', 'dist-firefox');
const MISSING = ['history', 'contextMenus', 'menus', 'commands', 'windows', 'downloads', 'offscreen'];

const errors = [];
const listeners = {};

function event(name) {
    return {
        addListener(fn) {
            (listeners[name] = listeners[name] || []).push(fn);
        },
        removeListener() {},
        hasListener: () => false
    };
}

// Every call on an API returns a promise for an empty answer; every on* property is an event.
function api(name, overrides = {}) {
    return new Proxy(overrides, {
        get(target, key) {
            if (key in target) return target[key];
            if (typeof key !== 'string') return undefined;
            if (key.startsWith('on')) return (target[key] = event(`${name}.${key}`));
            return (target[key] = async () => undefined);
        }
    });
}

function storageArea() {
    const data = {};
    return {
        async get(keys) {
            if (keys == null) return { ...data };
            if (typeof keys === 'string') keys = [keys];
            if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
            return Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, k in data ? data[k] : v]));
        },
        async set(items) {
            Object.assign(data, JSON.parse(JSON.stringify(items)));
        },
        async remove(keys) {
            for (const k of [].concat(keys)) delete data[k];
        },
        async clear() {
            for (const k of Object.keys(data)) delete data[k];
        },
        onChanged: event('storage.area.onChanged')
    };
}

const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
const runtime = api('runtime', {
    id: 'fadeshade@artechio',
    getURL: (p) => `moz-extension://test/${String(p).replace(/^\//, '')}`,
    getManifest: () => manifest,
    lastError: undefined
});

const chrome = {
    runtime,
    storage: { local: storageArea(), sync: storageArea(), session: storageArea(), onChanged: event('storage.onChanged') },
    tabs: api('tabs', { query: async () => [] }),
    alarms: api('alarms', { get: async () => undefined, getAll: async () => [] }),
    action: api('action'),
    scripting: api('scripting', { getRegisteredContentScripts: async () => [] }),
    permissions: api('permissions', { contains: async () => true }),
    browsingData: api('browsingData'),
    extension: api('extension', { isAllowedIncognitoAccess: async () => true }),
    i18n: api('i18n', { getMessage: () => '', getUILanguage: () => 'en' }),
    webNavigation: api('webNavigation')
};
for (const name of MISSING) assert(!(name in chrome), `${name} should be missing`);

async function fetchStub(url) {
    const file = String(url).replace(/^moz-extension:\/\/test\//, '');
    const full = path.join(dist, file);
    if (!String(url).startsWith('moz-extension://') || !fs.existsSync(full)) {
        return { ok: false, status: 404, json: async () => ({}), text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
    }
    const body = fs.readFileSync(full);
    return {
        ok: true,
        status: 200,
        json: async () => JSON.parse(body.toString('utf8')),
        text: async () => body.toString('utf8'),
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)
    };
}

function assert(ok, message) {
    if (!ok) throw new Error(message);
}

const context = {
    chrome,
    browser: chrome,
    fetch: fetchStub,
    console: {
        ...console,
        // Node has no IndexedDB; the list then stays in memory, as the background already handles.
        warn: (...args) => {
            if (!args.some((a) => /indexedDB/i.test(String(a && a.stack || a)))) console.warn(...args);
        },
        error: (...args) => {
            errors.push(args.map(String).join(' '));
        }
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    structuredClone,
    crypto: globalThis.crypto,
    atob,
    btoa,
    navigator: { userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0', language: 'en' },
    location: { href: 'moz-extension://test/background.html', protocol: 'moz-extension:' }
};
context.self = context;
context.globalThis = context;
context.window = context;

process.on('unhandledRejection', (error) => errors.push(`unhandled rejection: ${error && error.stack || error}`));

function send(message) {
    return new Promise((resolve, reject) => {
        const handlers = listeners['runtime.onMessage'] || [];
        assert(handlers.length, 'no runtime.onMessage listener');
        const timer = setTimeout(() => reject(new Error(`${message.action}: no answer`)), 5000);
        const done = (value) => {
            clearTimeout(timer);
            resolve(value);
        };
        for (const handler of handlers) {
            const result = handler(message, { id: runtime.id, url: 'moz-extension://test/popup.html' }, done);
            if (result && typeof result.then === 'function') result.then((value) => value !== undefined && done(value), reject);
        }
    });
}

async function main() {
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(dist, 'background.js'), 'utf8'), context, { filename: 'background.js' });
    for (const fn of listeners['runtime.onInstalled'] || []) await fn({ reason: 'install' });
    for (const fn of listeners['runtime.onStartup'] || []) await fn();
    await new Promise((r) => setTimeout(r, 500));

    const caps = await send({ action: 'GET_CAPABILITIES' });
    assert(caps && caps.history === false, `GET_CAPABILITIES should report history: false, got ${JSON.stringify(caps)}`);
    assert(caps.contextMenus === false && caps.shortcuts === false && caps.downloadsApi === false, 'menus, shortcuts and downloads should be reported missing');

    const preview = await send({ action: 'PANIC_PREVIEW' });
    assert(preview && preview.history === false, `PANIC_PREVIEW should report history: false, got ${JSON.stringify(preview)}`);

    const panic = await send({ action: 'PANIC' });
    assert(panic && !panic.error, `PANIC failed: ${JSON.stringify(panic)}`);

    const settings = await send({ action: 'GET_SETTINGS' });
    assert(settings && !settings.error, `GET_SETTINGS failed: ${JSON.stringify(settings)}`);

    const real = errors.filter((e) => !/indexedDB/i.test(e));
    if (real.length) throw new Error(`errors while running:\n${real.join('\n')}`);
    console.log('Firefox for Android check passed: background starts without history, menus, commands, windows, downloads or offscreen.');
}

main().then(
    () => process.exit(0),
    (error) => {
        console.error(error.message);
        process.exit(1);
    }
);
