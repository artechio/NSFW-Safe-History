const test = require('node:test');
const assert = require('node:assert/strict');
const { centerSquare } = require('../src/lib/crop');

test('centerSquare crops the middle of landscape and portrait frames', () => {
    assert.deepEqual(centerSquare(1920, 1080), { sx: 420, sy: 0, size: 1080 });
    assert.deepEqual(centerSquare(600, 900), { sx: 0, sy: 150, size: 600 });
    assert.deepEqual(centerSquare(0, 0), { sx: 0, sy: 0, size: 0 });
});
