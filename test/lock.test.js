const test = require('node:test');
const assert = require('node:assert/strict');
const { createLock, checkPasscode, attemptAllowed, MAX_ATTEMPTS, COOLDOWN_MS } = require('../src/lib/lock');

test('a passcode lock accepts the right passcode only', async () => {
    const lock = await createLock('1234');
    assert.notEqual(lock.hash, '1234');
    assert.equal(await checkPasscode(lock, '1234'), true);
    assert.equal(await checkPasscode(lock, '1235'), false);
    assert.equal(await checkPasscode(null, '1234'), false);
    const other = await createLock('1234');
    assert.notEqual(other.salt, lock.salt, 'salted');
});

test('short passcodes are refused', async () => {
    await assert.rejects(createLock('12'));
});

test('too many wrong tries need a cooldown', () => {
    const now = 1_000_000;
    assert.equal(attemptAllowed({ failures: MAX_ATTEMPTS - 1, lastFailure: now }, now), true);
    assert.equal(attemptAllowed({ failures: MAX_ATTEMPTS, lastFailure: now }, now + 1000), false);
    assert.equal(attemptAllowed({ failures: MAX_ATTEMPTS, lastFailure: now }, now + COOLDOWN_MS), true);
});

test('recovery codes are readable, accepted in any typing, and only the right one works', async () => {
    const { createRecoveryCode, normalizeRecoveryCode, createRecovery, checkRecoveryCode } = require('../src/lib/lock');
    const code = createRecoveryCode();
    assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(normalizeRecoveryCode(code.toLowerCase().replace(/-/g, ' ')), code);
    assert.equal(normalizeRecoveryCode('short'), '');
    const lock = { recovery: await createRecovery(code) };
    assert.equal(await checkRecoveryCode(lock, code.replace(/-/g, '')), true);
    assert.equal(await checkRecoveryCode(lock, createRecoveryCode()), false);
    assert.equal(await checkRecoveryCode({}, code), false, 'older locks have no code');
});
