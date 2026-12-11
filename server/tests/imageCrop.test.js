const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeImageCrop } = require('../utils/imageCrop');

test('a crop rectangle is stored as fractions of the source image', () => {
  const parsed = normalizeImageCrop({ x: 0.25, y: 0, w: 0.5, h: 1 });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, { x: 0.25, y: 0, w: 0.5, h: 1 });
});

test('an empty crop clears the saved framing', () => {
  assert.deepEqual(normalizeImageCrop(null), { ok: true, value: null });
  assert.deepEqual(normalizeImageCrop(''), { ok: true, value: null });
});

test('a crop that leaves the image is rejected', () => {
  assert.equal(normalizeImageCrop({ x: 0.8, y: 0, w: 0.5, h: 1 }).ok, false);
  assert.equal(normalizeImageCrop({ x: 0, y: 0, w: 0, h: 1 }).ok, false);
  assert.equal(normalizeImageCrop('not-json').ok, false);
});

const { normalizeImagePosition, parseStoredImagePosition } = require('../utils/imageCrop');

test('a banner position is stored as a focal point in percent', () => {
  assert.deepEqual(normalizeImagePosition({ x: 50, y: 32.46 }), { ok: true, value: { x: 50, y: 32.5 } });
  assert.deepEqual(normalizeImagePosition('{"x":0,"y":100}'), { ok: true, value: { x: 0, y: 100 } });
});

test('an empty banner position falls back to the default centre', () => {
  assert.deepEqual(normalizeImagePosition(null), { ok: true, value: null });
  assert.deepEqual(normalizeImagePosition(''), { ok: true, value: null });
});

test('a banner position outside 0–100 or malformed is rejected', () => {
  assert.equal(normalizeImagePosition({ x: -1, y: 50 }).ok, false);
  assert.equal(normalizeImagePosition({ x: 50, y: 101 }).ok, false);
  assert.equal(normalizeImagePosition({ x: 50 }).ok, false);
  assert.equal(normalizeImagePosition([10, 20]).ok, false);
  assert.equal(normalizeImagePosition('nope').ok, false);
  assert.equal(parseStoredImagePosition('nope'), null);
});
