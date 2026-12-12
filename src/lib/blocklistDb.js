const DB_NAME = 'fadeshade';
// The name up to 2.x (NSFW Safe History). Its contents move here once, then it is deleted.
const OLD_DB_NAME = 'nsfw-safe-history';
const STORE = 'blocklist';
const DOMAINS_KEY = 'domains';

function openNamed(name, onCreate) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = event => {
            if (!request.result.objectStoreNames.contains(STORE)) {
                request.result.createObjectStore(STORE);
            }
            if (event.oldVersion === 0 && onCreate) onCreate();
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function runTx(db, mode, run) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        let result;
        Promise.resolve(run(tx.objectStore(STORE), value => { result = value; })).catch(reject);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

// When the database is new, copies what 2.x kept under the old name (the list from 2.1 and
// any saved sources), then deletes the old database. A failure only costs the cached list:
// the bundled copy is used and a fresh one downloaded.
async function moveOldDatabase(db) {
    try {
        const old = await openNamed(OLD_DB_NAME);
        let entries = [];
        try {
            entries = await runTx(old, 'readonly', (store, done) => {
                const keys = store.getAllKeys();
                const values = store.getAll();
                values.onsuccess = () => done((keys.result || []).map((key, i) => [key, values.result[i]]));
            });
        } finally {
            old.close();
        }
        if (entries.length) {
            await runTx(db, 'readwrite', store => {
                for (const [key, value] of entries) store.put(value, key);
            });
        }
    } catch (error) {
        console.warn('Could not move the old list database', error);
    }
    await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(OLD_DB_NAME);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
}

let ready = null;

// Test builds only: open the database as if for the first time again.
function reopenForTests() {
    ready = null;
}

async function openDb() {
    if (!ready) {
        ready = (async () => {
            let created = false;
            const db = await openNamed(DB_NAME, () => { created = true; });
            try {
                if (created) await moveOldDatabase(db);
            } finally {
                db.close();
            }
        })().catch(error => {
            ready = null;
            throw error;
        });
    }
    await ready;
    return openNamed(DB_NAME);
}

// Runs one transaction and closes the connection afterwards, so a service worker that
// stays awake doesn't pile up open connections.
async function withStore(mode, run) {
    const db = await openDb();
    try {
        return await runTx(db, mode, run);
    } finally {
        db.close();
    }
}

function readDomains(key = DOMAINS_KEY) {
    return withStore('readonly', (store, done) => {
        const request = store.get(key);
        request.onsuccess = () => done(Array.isArray(request.result) ? request.result : []);
    });
}

function writeDomains(domains, key = DOMAINS_KEY) {
    return withStore('readwrite', store => {
        store.put(domains, key);
    });
}

function listKeys() {
    return withStore('readonly', (store, done) => {
        const request = store.getAllKeys();
        request.onsuccess = () => done(request.result || []);
    });
}

function deleteKeys(keys) {
    if (!keys.length) return Promise.resolve();
    return withStore('readwrite', store => {
        for (const key of keys) store.delete(key);
    });
}

module.exports = {
    reopenForTests,
    DB_NAME,
    OLD_DB_NAME,
    readDomains,
    writeDomains,
    listKeys,
    deleteKeys
};
