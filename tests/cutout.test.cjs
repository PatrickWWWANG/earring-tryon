const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { extract, analyze, selectRegion, applyRegion } = require('../studio/cutout.js');

const white = [255, 255, 255, 255];
const clear = [10, 100, 90, 0];
const gold = [235, 175, 65, 255];

function fixture(width, height, background = white) {
  const data = new Uint8ClampedArray(width * height * 4);
  function rect(x, y, w, h, color) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) data.set(color, (row * width + col) * 4);
    }
    return image;
  }
  const image = { width, height, data, rect };
  return rect(0, 0, width, height, background);
}

function at(image, x, y) {
  const start = (y * image.width + x) * 4;
  return Array.from(image.data.subarray(start, start + 4));
}

test('classic script defines the same public API in a browser global', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../studio/cutout.js'), 'utf8'), sandbox);
  assert.deepEqual(Object.keys(sandbox.TryCutout).sort(), ['analyze', 'applyRegion', 'extract', 'selectRegion']);
});

test('white holes survive inside the jewelry and thin gold chains stay intact', () => {
  const source = fixture(40, 55).rect(10, 5, 21, 11, gold)
    .rect(12, 7, 17, 7, white).rect(10, 16, 1, 31, gold)
    .rect(20, 16, 1, 33, gold).rect(30, 16, 1, 31, gold);
  const cut = extract(source);
  assert.equal(cut.removed, true);
  assert.deepEqual(cut.background, [255, 255, 255]);
  assert.deepEqual(cut.bounds, { x: 10, y: 5, width: 21, height: 44 });
  assert.equal(cut.splitX, null);
  assert.equal(at(cut, 0, 0)[3], 0);
  assert.equal(at(cut, 20, 8)[3], 0);
  assert.equal(at(cut, 19, 30)[3], 0);
  assert.deepEqual(at(cut, 20, 30), gold);
  assert.deepEqual(at(source, 20, 8), white);
  assert.deepEqual(at(cut, Math.floor(cut.anchorX), Math.floor(cut.anchorY)), gold);
});

test('source alpha is preserved in Auto, including colored pixels under zero alpha', () => {
  const source = fixture(28, 20, clear).rect(4, 5, 9, 9, white).rect(4, 4, 1, 1, [25, 92, 3, 62]);
  const cut = extract(source);
  assert.equal(cut.removed, false);
  assert.deepEqual(cut.data, source.data);
  assert.notEqual(cut.data, source.data);
  assert.deepEqual(cut.bounds, { x: 4, y: 4, width: 9, height: 10 });
});

test('a colored background can be removed automatically or from an explicit sample', () => {
  const teal = [28, 106, 120, 255];
  const source = fixture(60, 60, teal).rect(21, 11, 15, 30, gold);
  const auto = extract(source);
  assert.equal(auto.removed, true);
  assert.equal(at(auto, 2, 2)[3], 0);
  assert.deepEqual(at(auto, 26, 15), gold);
  source.rect(0, 0, 30, 60, white);
  const cluttered = extract(source);
  assert.equal(cluttered.removed, false);
  assert.deepEqual(cluttered.data, source.data);
  const picked = extract(source, { mode: 'remove', sample: teal.slice(0, 3) });
  assert.equal(at(picked, 55, 44)[3], 0);
  assert.deepEqual(at(picked, 0, 0), white);
  assert.deepEqual(at(picked, 33, 20), gold);
  assert.deepEqual(extract(source, { mode: 'keep' }).data, source.data);
});

test('feathered gold edges have no white halo when placed on dark surfaces', () => {
  const source = fixture(30, 40).rect(12, 10, 6, 20, gold).rect(11, 10, 1, 20, [245, 215, 160, 255]);
  const cut = extract(source);
  const [r, g, b, a] = at(cut, 11, 16);
  assert.ok(Math.abs(a - 127.5) <= 1);
  assert.ok(Math.abs(r - gold[0]) <= 1 && Math.abs(g - gold[1]) <= 1 && Math.abs(b - gold[2]) <= 1);
});

test('small tinted metal highlights remain while exact white gaps are transparent', () => {
  const source = fixture(20, 20).rect(3, 3, 14, 14, gold)
    .rect(7, 7, 1, 1, [254, 251, 249, 255]).rect(12, 12, 1, 1, white);
  const cut = extract(source);
  assert.deepEqual(at(cut, 7, 7), [254, 251, 249, 255]);
  assert.equal(at(cut, 12, 12)[3], 0);
});

test('paired earrings split at their empty column gap and each hook can be reanalyzed', () => {
  const source = fixture(58, 55).rect(5, 4, 7, 7, gold).rect(8, 11, 1, 38, gold)
    .rect(39, 5, 7, 7, gold).rect(42, 12, 1, 38, gold);
  const cut = extract(source);
  assert.ok(cut.splitX >= 24 && cut.splitX <= 26);
  source.rect(30, 0, 28, 55, white);
  const left = analyze(extract(source));
  assert.equal(left.splitX, null);
  assert.equal(left.anchorX, 8.5);
  assert.ok(left.anchorY >= 6 && left.anchorY < 9);
});

test('a stray pixel does not move the mount away from the stud', () => {
  const source = fixture(160, 160, clear).rect(18, 35, 15, 15, gold)
    .rect(25, 50, 1, 100, gold).rect(155, 1, 1, 1, gold);
  const result = analyze(source);
  assert.equal(result.splitX, null);
  assert.equal(result.anchorX, 25.5);
  assert.equal(result.anchorY, 42.5);
  assert.equal(result.bounds.y, 1);
});

test('unrelated objects at opposite heights do not trigger a pair suggestion', () => {
  const source = fixture(50, 40, clear).rect(6, 3, 9, 9, gold).rect(37, 28, 9, 9, gold);
  assert.equal(analyze(source).splitX, null);
});

test('strength increases removal monotonically for backgrounds near white', () => {
  const source = fixture(20, 20).rect(6, 4, 8, 8, gold).rect(3, 3, 1, 7, [228, 228, 228, 255]);
  const alpha = strength => at(extract(source, { strength }), 3, 4)[3];
  assert.ok(alpha(8) > alpha(32));
  assert.ok(alpha(32) > alpha(75));
  assert.equal(alpha(75), 0);
});

test('empty, tiny, and uniform inputs are safe, including full manual erasure', () => {
  const source = fixture(4, 4);
  assert.equal(extract(source).removed, false);
  assert.equal(extract(source, { mode: 'remove' }).bounds, null);
  assert.equal(analyze(fixture(1, 1, clear)).bounds, null);
  assert.deepEqual(analyze(fixture(1, 1)).bounds, { x: 0, y: 0, width: 1, height: 1 });
  assert.throws(() => extract({ width: 1, height: 1, data: [] }), TypeError);
});

test('local deletion removes only the tapped background, leaving enclosed holes untouched', () => {
  const source = fixture(21, 17).rect(4, 4, 13, 9, gold).rect(5, 5, 11, 7, white);
  const original = source.data.slice();
  const cut = extract(source, { mode: 'keep' });
  const outer = selectRegion(source, { x: 1.4, y: 2.8 });
  assert.equal(outer.count, 21 * 17 - 13 * 9);
  assert.equal(applyRegion(source, cut, outer, false), outer.count);
  assert.equal(at(cut, 0, 0)[3], 0);
  assert.deepEqual(at(cut, 4, 4), gold);
  assert.deepEqual(at(cut, 5, 5), white);
  const inner = selectRegion(source, { x: 5, y: 5 });
  assert.equal(applyRegion(source, cut, inner, false), 11 * 7);
  assert.equal(at(cut, 10, 7)[3], 0);
  assert.deepEqual(at(cut, 4, 4), gold);
  assert.deepEqual(source.data, original);
});

test('a single-pixel diagonal gap and truly transparent pixels stop local selection', () => {
  const source = fixture(6, 4, clear).rect(0, 0, 2, 2, white)
    .rect(2, 2, 2, 2, white).rect(5, 2, 1, 2, white);
  assert.equal(selectRegion(source, { x: 1, y: 1, tolerance: 100 }).count, 4);
  assert.equal(selectRegion(source, { x: 2, y: 2, tolerance: 100 }).count, 4);
  assert.equal(selectRegion(source, { x: 4, y: 2 }), null);
  assert.equal(selectRegion(source, { x: 6, y: 2 }), null);
});

test('a region is clipped to its active half and restores the exact original RGBA values', () => {
  const tint = [197, 160, 93, 116];
  const source = fixture(37, 9, tint);
  const target = fixture(37, 9, clear);
  const saved = selectRegion(source, { x: 8, y: 3, area: { x: 8, y: 3, width: 18, height: 4 } });
  assert.equal(saved.count, 18 * 4);
  assert.equal(applyRegion(source, target, saved, true), saved.count);
  assert.deepEqual(at(target, 7, 5), clear);
  assert.deepEqual(at(target, 8, 3), tint);
  assert.deepEqual(at(target, 25, 6), tint);
  assert.deepEqual(at(target, 26, 6), clear);
  assert.deepEqual(at(target, 24, 7), clear);
  assert.equal(applyRegion(source, target, saved, true), 0);
  assert.equal(applyRegion(source, target, saved, false), saved.count);
  assert.equal(applyRegion(source, target, saved, true), saved.count);
  assert.deepEqual(at(target, 10, 3), tint);
  assert.throws(() => applyRegion(source, source, saved, false), TypeError);
});

test('edge and seed thresholds independently bound selection across shading and texture', () => {
  const gradient = fixture(15, 1);
  for (let x = 0; x < 15; x++) {
    const value = 235 - x * 5;
    gradient.rect(x, 0, 1, 1, [value, value, value, 255]);
  }
  // Adjacent changes of five are small, but the total drift must be bounded.
  assert.equal(selectRegion(gradient, { x: 0, y: 0, tolerance: 0 }).count, 1);
  assert.equal(selectRegion(gradient, { x: 0, y: 0, tolerance: 20 }).count, 7);
  assert.equal(selectRegion(gradient, { x: 0, y: 0, tolerance: 70 }).count, 15);
  // A sudden neutral edge is inside the seed range but above the step threshold.
  const wall = fixture(15, 1).rect(5, 0, 10, 1, [227, 227, 227, 255]);
  assert.equal(selectRegion(wall, { x: 0, y: 0, tolerance: 20 }).count, 5);
  assert.equal(selectRegion(wall, { x: 0, y: 0, tolerance: 70 }).count, 15);
});

test('large flat selections do not depend on the call stack', () => {
  const source = fixture(768, 512);
  const region = selectRegion(source, { x: 260, y: 220 });
  assert.equal(region.count, 768 * 512);
  assert.equal(region.mask.length, 768 * 512 / 8);
});
