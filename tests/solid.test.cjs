'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare, refine } = require('../studio/segment.js');
const { extract } = require('../studio/cutout.js');

function scene(draw) {
  const width = 320, height = width;
  const mask = new Float32Array(width * height);
  const data = new Uint8ClampedArray(mask.length * 4);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const [rgb, score] = draw(x, y);
      data.set(rgb, p * 4);
      data[p * 4 + 3] = 255;
      mask[p] = score;
    }
  }
  return { source: { width, height, data }, mask };
}

const alpha = (image, x, y) => image.data[4 * (y * image.width + x) + 3];

test('bright reflection stays intact on polished metal while warm cast shadows and white holes clear', () => {
  const { source } = scene((x, y) => {
    if (x >= 60 && x < 260 && y >= 70 && y < 230) {
      if (x >= 95 && x < 160 && y >= 116 && y < 133) {
        return [[255, 253, 244 + x % 11], 1];
      }
      if (x >= 176 && x < 235 && y >= 116 && y < 133) return [[255, 255, 255], 0];
      if (y >= 113 && y < 136) return [[251, 223, 181], 1];
      return [[239, 195, 61 + Math.round(x * .5)], 1];
    }
    const cast = x >= 60 && x < 260 && y >= 230 && y < 251;
    return [cast ? [204, 195, 179] : [255, 255, 255], 0];
  });
  const cut = extract(source);
  assert.equal(alpha(cut, 120, 125), 255, 'reflection');
  assert.equal(alpha(cut, 200, 125), 0, 'opening');
  assert.equal(alpha(cut, 140, 240), 0, 'shaded warm paper');
  assert.deepEqual(cut.data, extract(source, { mode: 'remove' }).data);
});

test('a high-confidence pearl on satin keeps its broad pearlescent lowlights', () => {
  const { source, mask } = scene((x, y) => {
    const r = Math.hypot(x - 160, y - 160);
    const band = r < 87 && r > 79;
    const v = 217 + 22 * Math.cos((r < 87 ? r : x) * .085);
    return [band ? [160, 110, 76] : [v+3, v, v-1], r < 87 ? 1 : 0];
  });
  const before = source.data.slice();
  const cut = refine(source, prepare(source), mask);
  for (let y = 120; y <= 200; y++) {
    for (let x = 120; x <= 200; x++) assert.equal(alpha(cut, x, y), 255);
  }
  assert.equal(alpha(cut, 60, 160), 0);
  assert.deepEqual(source.data, before);
});

test('a broad tinted facet survives while a narrow gap between the chains stays open', () => {
  const { source, mask } = scene((x, y) => {
    const stone = x >= 96 && x < 224 && y >= 121 && y < 250;
    const links = x >= 150 && x < 170 && y >= 34 && y < 121;
    const gap = links && x >= 155 && x < 165;
    const v = Math.round(19 * Math.sin(x*.1));
    const backing = [131+v, 157+v, 114+v];
    if (stone && x >= 133 && x < 187) return [backing, 1];
    if (stone && (x < 120 || x >= 200)) return [[220, 210, 201], 1];
    if (stone || (links && !gap)) return [[201, 151, 76], 1];
    return [backing, gap ? 1 : 0];
  });
  const cut = refine(source, prepare(source), mask);
  assert.equal(alpha(cut, 160, 185), 255, 'tinted facet');
  assert.equal(alpha(cut, 160, 67), 0, 'chain gap');
  assert.equal(alpha(cut, 153, 67), 255, 'chain link');
});

test('a broad flat white opening remains transparent despite strong model support', () => {
  const { source, mask } = scene((x, y) => {
    const outer = Math.abs(x - 160) < 100 && Math.abs(y - 160) < 90;
    const inner = Math.abs(x - 160) < 80 && Math.abs(y - 160) < 70;
    return [outer && !inner ? [186, 132, 82] : [255, 255, 255], outer ? 1 : 0];
  });
  const cut = refine(source, prepare(source), mask);
  assert.equal(alpha(cut, 160, 160), 0);
  assert.equal(alpha(cut, 65, 160), 255);
});
