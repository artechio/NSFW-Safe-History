const DB_NAME = 'nsfw-safe-history';
const STORE = 'blocklist';
const DOMAINS_KEY = 'domains';

function openDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(STORE)) {
                request.result.createObjectStore(STORE);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

// Runs one transaction and closes the connection afterwards, so a service worker that
// stays awake doesn't pile up open connections.
async function withStore(mode, run) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            let result;
            Promise.resolve(run(tx.objectStore(STORE), value => { result = value; })).catch(reject);
            tx.oncomplete = () => resolve(result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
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
    readDomains,
    writeDomains,
    listKeys,
    deleteKeys
};
