'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { repair, enhance, render, proof, verify } = require('../studio/engine.js');

function raster(width, height, rgba = [25, 50, 75, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

function pixel(image, x, y) {
  const i = 4 * (image.width * (y - (image.y ?? 0)) + x - (image.x ?? 0));
  return Array.from(image.data.subarray(i, i + 4));
}

function tile(x, y, width, height, weight = 255, color = [225, 130, 45, 0]) {
  return { x, y, ...raster(width, height, color), blend: new Uint8Array(width * height).fill(weight) };
}

function fixture() {
  const base = raster(10, 6);
  const mask = { x: 1, y: 2, width: 7, height: 2, pins: [{ x: 2, y: 2 }],
    data: Uint8Array.of(0, 255, 128, 0, 0, 0, 255,
                        0, 0, 0, 0, 0, 255, 255) };
  for (const x of [2, 3, 7]) base.data.set([175, 200, 125, 255], 4 * (2 * base.width + x));
  return { base, mask, patch: repair(base, mask) };
}

test('model context and holes cannot enlarge the edit, including in preview and export', () => {
  const { base, mask, patch } = fixture();
  const left = tile(0, 0, 6, 6);
  const originals = structuredClone([base, mask, patch, left]);
  const result = enhance(base, mask, patch, [left]);
  assert.deepEqual([base, mask, patch, left], originals);
  assert.notEqual(result.data, patch.data);
  assert.deepEqual([result.x, result.y, result.width, result.height, result.repairedPixels], [2, 2, 6, 2, 5]);
  assert.deepEqual(pixel(result, 2, 2), [225, 130, 45, 255]);
  assert.deepEqual(pixel(result, 3, 2), [200, 165, 85, 255]);
  assert.deepEqual(pixel(result, 7, 2), pixel(patch, 7, 2));
  assert.notDeepEqual(pixel(result, 7, 2), pixel(base, 7, 2));
  left.data.fill(0);
  const output = render(base, [], mask, null, result);
  for (let y = 0; y < base.height; y++) for (let x = 0; x < base.width; x++) {
    const inMask = y >= 2 && y <= 3 && x >= 1 && x <= 7 && !!mask.data[(y - 2) * 7 + x - 1];
    assert.equal(output.allowed[y * base.width + x], Number(inMask));
    if (!inMask) assert.deepEqual(pixel(output, x, y), pixel(base, x, y));
    if (x >= 2 && x <= 7 && y >= 2 && y <= 3) {
      assert.deepEqual(pixel(output, x, y), pixel(result, x, y));
    }
  }
  assert.equal(verify(base, output, output.allowed).changedOutside, 0);
  const layer = { image: raster(1, 1, [120, 55, 40, 128]), x: 2, y: 2, anchorX: 0, anchorY: 0, scale: 1 };
  const painted = render(base, [layer], mask, null, result);
  assert.deepEqual(pixel(proof(base, layer, result), 2, 2), pixel(painted, 2, 2));
  assert.throws(() => render(base, [], mask, null, result, mask));
  assert.throws(() => render(base, [], mask, null, result, null, { ...mask, x: 2 }));
});

test('the strongest overlapping tile blends once against the masked preview', () => {
  const { base, mask, patch } = fixture();
  const first = tile(2, 2, 2, 1, 80, [0, 0, 0, 255]);
  const second = tile(1, 1, 7, 3, 128);
  first.blend[0] = second.blend[8] = 0;
  const result = enhance(base, mask, patch, [first, second]);
  assert.deepEqual(result, enhance(base, mask, patch, [second, first]));
  assert.deepEqual(pixel(result, 2, 2), pixel(patch, 2, 2));
  const expected = [225, 130, 45].map((value, c) => {
    const original = pixel(base, 3, 2)[c], preview = pixel(patch, 3, 2)[c];
    return Math.round(preview + (original + (value - original) * 128 / 255 - preview) * 128 / 255);
  });
  assert.deepEqual(pixel(result, 3, 2), [...expected, 255]);
});

test('a clipped border mask preserves original alpha regardless of model alpha', () => {
  const base = raster(5, 5, [10, 30, 50, 79]);
  const mask = { x: -1, y: -1, width: 2, height: 2, data: new Uint8Array(4).fill(255) };
  const result = enhance(base, mask, repair(base, mask), [tile(0, 0, 1, 1)]);
  assert.deepEqual(pixel(result, 0, 0), [225, 130, 45, 79]);
});

test('late results fail closed after replacement, painting or pin changes', () => {
  const { base, mask, patch } = fixture();
  const tiles = [tile(2, 2, 2, 1)];
  const result = enhance(base, mask, patch, tiles);
  assert.throws(() => enhance(structuredClone(base), mask, patch, tiles));
  assert.throws(() => enhance(base, mask, { ...patch }, tiles));
  assert.throws(() => enhance(base, mask, null, tiles));
  assert.throws(() => enhance(base, null, patch, tiles));
  mask.pins[0].y++;
  assert.throws(() => enhance(base, mask, patch, tiles));
  assert.deepEqual(render(base, [], mask, null, result).data, render(base, [], mask).data);
  mask.pins[0].y--;
  mask.data[2]++;
  assert.throws(() => enhance(base, mask, patch, tiles));
  assert.deepEqual(render(base, [], mask, null, result).data, render(base, [], mask).data);
  mask.data[2]--;
  patch.x++;
  assert.throws(() => enhance(base, mask, patch, tiles));
  patch.x--;
  patch.data = patch.data.slice();
  assert.throws(() => enhance(base, mask, patch, tiles));
});

test('reject malformed, unsupported or empty results without invalidating fallback', () => {
  const { base, mask, patch } = fixture();
  const good = tile(2, 2, 2, 1);
  for (const tiles of [null, [], new Array(1), [good, good, good], [null], [tile(4, 2, 2, 1)],
    [tile(2, 2, 2, 1, 0)], [tile(-1, 0, 4, 5)], [tile(2, 2, 9, 1)], [tile(2, 2, 1, 5)],
    [good, { ...good, x: 2.5 }], [{ ...good, y: NaN }], [{ ...good, width: Infinity }],
    [{ ...good, data: new Uint8Array(7) }], [{ ...good, data: new Float32Array(8) }],
    [{ ...good, blend: [255, 255] }], [{ ...good, blend: new Uint8Array(3) }]]) {
    assert.throws(() => enhance(base, mask, patch, tiles));
  }
  assert.deepEqual(patch, repair(base, mask));
  assert.doesNotThrow(() => enhance(base, mask, patch, [good]));
});
