// Passcode lock for settings. This stops casual changes on a shared computer; it is not
// security against someone who can open developer tools or remove the extension.
const ITERATIONS = 150000;
const MIN_LENGTH = 4;
const MAX_ATTEMPTS = 5;
const COOLDOWN_MS = 30 * 1000;
const UNLOCK_MS = 10 * 60 * 1000;

function toBase64(bytes) {
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
}

function fromBase64(text) {
    return Uint8Array.from(atob(text), char => char.charCodeAt(0));
}

async function derive(passcode, salt) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(passcode)), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
    return new Uint8Array(bits);
}

async function createLock(passcode) {
    if (String(passcode || '').length < MIN_LENGTH) throw new Error(`Use at least ${MIN_LENGTH} characters`);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return { salt: toBase64(salt), hash: toBase64(await derive(passcode, salt)), iterations: ITERATIONS };
}

function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
    return diff === 0;
}

async function checkPasscode(lock, passcode) {
    if (!lock || !lock.hash || !lock.salt) return false;
    const hash = await derive(passcode, fromBase64(lock.salt));
    return sameBytes(hash, fromBase64(lock.hash));
}

// A one-time code shown when the passcode is set, for when it's forgotten: it removes the
// passcode (your settings stay). 12 characters from an alphabet without look-alikes.
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createRecoveryCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const chars = [...bytes].map(byte => RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length]).join('');
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

// Typed codes may have spaces, no dashes, or lower case.
function normalizeRecoveryCode(code) {
    const bare = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return bare.length === 12 ? `${bare.slice(0, 4)}-${bare.slice(4, 8)}-${bare.slice(8, 12)}` : '';
}

async function createRecovery(code) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return { salt: toBase64(salt), hash: toBase64(await derive(normalizeRecoveryCode(code), salt)) };
}

async function checkRecoveryCode(lock, code) {
    const normalized = normalizeRecoveryCode(code);
    if (!normalized || !lock || !lock.recovery) return false;
    const hash = await derive(normalized, fromBase64(lock.recovery.salt));
    return sameBytes(hash, fromBase64(lock.recovery.hash));
}

// After MAX_ATTEMPTS wrong tries, wait COOLDOWN_MS before the next one.
function attemptAllowed(state, now = Date.now()) {
    const failures = (state && state.failures) || 0;
    const lastFailure = (state && state.lastFailure) || 0;
    return failures < MAX_ATTEMPTS || now - lastFailure >= COOLDOWN_MS;
}

module.exports = { createLock, checkPasscode, attemptAllowed, createRecoveryCode, normalizeRecoveryCode, createRecovery, checkRecoveryCode, MIN_LENGTH, MAX_ATTEMPTS, COOLDOWN_MS, UNLOCK_MS };
