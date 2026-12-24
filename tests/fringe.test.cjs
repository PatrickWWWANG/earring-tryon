'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { restore } = require('../studio/fringe.js');

function sample(metal, backdrop, coverage = 128) {
  const width = 9, height = 7;
  const src = new Uint8ClampedArray(4 * width * height);
  const mask = new Uint8ClampedArray(src.length);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const alpha = x < 4 ? 255 : x === 4 ? coverage : 0;
      for (let c = 0; c < 3; c++) {
        src[i+c] = mask[i+c] = backdrop[c] + (metal[c]-backdrop[c])*alpha/255;
      }
      src[i+3] = 255;
      mask[i+3] = alpha;
    }
  }
  return { source: { width, height, data: src }, mask };
}

test('unmix antialiased gold from blue velvet and silver from white without moving edges', () => {
  for (const [metal, backdrop] of [
    [[226, 172, 41], [18, 38, 133]],
    [[99, 108, 111], [249, 247, 246]]
  ]) {
    for (const alpha of [76, 128, 196]) {
      const { source, mask } = sample(metal, backdrop, alpha);
      const before = mask.slice(), original = source.data.slice();
      restore(source, mask);
      for (let i = 0; i < mask.length; i += 4) {
        assert.equal(mask[i+3], before[i+3]);
        if (mask[i+3] !== alpha) {
          assert.deepEqual(mask.subarray(i, i+4), before.subarray(i, i+4));
          continue;
        }
        for (let c = 0; c < 3; c++) {
          assert.ok(Math.abs(mask[i+c] - metal[c]) < 10, 'fringe should approach metal color');
        }
      }
      assert.deepEqual(source.data, original);
      const once = mask.slice();
      restore(source, mask);
      assert.deepEqual(mask, once, 'undo and replay must not accumulate color shifts');
    }
  }
});

test('preserve bright reflections, unrelated stones and original transparency', () => {
  const { source, mask } = sample([210, 132, 57], [40, 55, 81]);
  const edge = 4 * 4, step = 4 * source.width;
  const details = [[254, 251, 247, 255], [28, 212, 140, 255], [125, 94, 69, 140]];
  details.forEach((rgba, row) => {
    source.data.set(rgba, edge + row * step);
    mask.set(rgba.slice(0, 3), edge + row * step);
  });
  const before = mask.slice();
  restore(source, mask);
  for (let row = 0; row < details.length; row++) {
    const i = edge + row * step;
    assert.deepEqual(mask.subarray(i, i+4), before.subarray(i, i+4));
  }
});

test('leave ambiguous colors and incomplete neighborhoods alone', () => {
  const { source, mask } = sample([125, 123, 124], [121, 120, 121]);
  const before = mask.slice();
  restore(source, mask);
  assert.deepEqual(mask, before);
  for (const missing of [0, 255]) {
    const { source, mask } = sample([210, 161, 94], [33, 51, 60]);
    for (let i = 3; i < mask.length; i += 4) {
      if (mask[i] === missing) mask[i] = 120;
    }
    const original = mask.slice();
    restore(source, mask);
    assert.deepEqual(mask, original);
  }
});

test('a diffuse large matte skips the whole correction instead of processing a partial frame', () => {
  const width = 500, height = 400;
  const data = new Uint8ClampedArray(4 * width * height).fill(255);
  const mask = new Uint8ClampedArray(data.length).fill(128);
  for (const i of [0, data.length - 12]) {
    data.set([230, 210, 110, 255, 120, 110, 60, 255, 10, 10, 10, 255], i);
    mask.set([230, 210, 110, 255, 120, 110, 60, 128, 10, 10, 10, 0], i);
  }
  const before = mask.slice();
  restore({ width, height, data }, mask);
  assert.deepEqual(mask, before);
});
