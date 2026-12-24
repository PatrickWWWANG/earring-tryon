'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { prepare, refine } = require('../studio/segment.js');

// The model sees a solid setting and a single wide drop. A reflection,
// a punched opening and the space between two chains all match the cloth.
// Repeat at two resolutions to exercise the wider support grid.
for (const scale of [1, 2]) {
  test('protect a reflected facet while clearing open metalwork at ' + scale + 'x', () => {
    const width = 320 * scale, height = width;
    const data = new Uint8ClampedArray(width * height * 4);
    const mask = new Float32Array(320 * 320);
    for (let y = 0, p = 0; y < height; y++) {
      for (let x = 0; x < width; x++, p++) {
        const u = Math.floor(x / scale), v = Math.floor(y / scale);
        const setting = u >= 92 && u <= 228 && v >= 35 && v <= 166;
        const drop = v > 166 && v < 272 && u > 149 && u < 171;
        const gap = drop && u > 154 && u < 166;
        const reflection = Math.abs(u - 180) <= 4 && Math.abs(v - 102) <= 3;
        const opening = (u - 133) ** 2 + (v - 103) ** 2 < 12 ** 2;
        const metal = (setting || drop) && !gap && !reflection && !opening;
        data.set(metal ? [228, 178, 74, 255] : [101, 110, 117, 255], p * 4);
        mask[v * 320 + u] = Number(setting || drop);
      }
    }
    const source = { width, height, data };
    const original = data.slice();
    const cut = refine(source, prepare(source), mask);
    assert.ok(cut);
    assert.deepEqual(source.data, original);
    const alpha = (x, y) => cut.data[4 * scale * (y * width + x) + 3];
    for (let y = 100; y <= 104; y++) {
      for (let x = 177; x <= 183; x++) assert.equal(alpha(x, y), 255, 'solid facet');
    }
    for (let y = 94; y <= 112; y++) {
      for (let x = 124; x <= 142; x++) {
        if (Math.hypot(x - 133, y - 103) < 9) assert.equal(alpha(x, y), 0, 'open center');
      }
    }
    for (let y = 176; y <= 262; y++) {
      assert.equal(alpha(153, y), 255, 'left chain');
      assert.equal(alpha(160, y), 0, 'gap');
      assert.equal(alpha(168, y), 255, 'right chain');
    }
  });
}

test('a post narrower than the prediction keeps its edge without a fabric fringe', () => {
  const width = 960, height = width;
  const data = new Uint8ClampedArray(width * height * 4);
  const mask = new Float32Array(320 * 320);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const post = x >= 450 && x < 735 && Math.abs(y - 480) <= 1;
      const stud = Math.hypot(x - 375, y - 480) < 120;
      data.set(stud || post ? [210, 143, 36, 255] : [40, 63, 140, 255], p * 4);
    }
  }
  for (let y = 0, p = 0; y < 320; y++) {
    for (let x = 0; x < 320; x++, p++) {
      const post = x >= 150 && x < 245 && Math.abs(y - 160) <= 1;
      mask[p] = Math.hypot(x - 125, y - 160) < 40 ? 1 : post ? .85 : 0;
    }
  }
  const source = { width, height, data };
  const cut = refine(source, prepare(source), mask);
  assert.ok(cut);
  for (let x = 525; x < 705; x++) {
    for (let y = 476; y <= 484; y++) {
      const i = 4 * (y * width + x);
      assert.equal(cut.data[i + 3], Math.abs(y - 480) <= 1 ? 255 : 0);
      assert.deepEqual(cut.data.subarray(i, i + 3), data.subarray(i, i + 3));
    }
  }
});
