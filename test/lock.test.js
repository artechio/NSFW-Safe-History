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
