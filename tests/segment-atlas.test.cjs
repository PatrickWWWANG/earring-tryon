'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { prepare, refine } = require('../studio/segment.js');
const assets = path.resolve(__dirname, '../studio/assets');

// The atlas has alpha ground truth. Pillow only decodes the bundled WebP.
// All test inputs and scores are generated in memory, without user photos.
const cases = [
  ['pearl', 161, 6, 214, 499, [134, 61, 72]],
  ['hoop', 603, 42, 316, 414, [64, 81, 115]],
  ['emerald', 1136, 31, 255, 456, [143, 127, 104]],
  ['diamond pair', 131, 628, 275, 267, [62, 94, 84]],
  ['chains', 688, 504, 158, 510, [62, 77, 111]],
  ['flower', 1063, 554, 403, 381, [114, 109, 105]],
  ['silver chains', 688, 504, 158, 510, [122, 72, 62]],
  ['silver hoop', 603, 42, 316, 414, [34, 60, 73]],
  ['silver pair', 688, 504, 158, 510, [48, 90, 110]]
];

function scene(pixels, [name, left, top, w, h, bg]) {
  const pair = name.includes('pair'), silver = name.includes('silver');
  const width = (pair ? w * 2 + 48 : w) + 352;
  const height = h + 218;
  const data = new Uint8ClampedArray(width * height * 4);
  const truth = new Uint8Array(width * height);
  for (let p = 0, y = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const u = x - 176 - (pair && x >= width / 2 ? w + 48 : 0), v = y - 109;
      const i = ((top + v) * 1536 + left + u) * 4;
      const a = u >= 0 && v >= 0 && u < w && v < h ? pixels[i + 3] : 0;
      truth[p] = a;
      const grain = 26 * Math.sin(x * 0.034 + Math.sin(y * 0.06)) +
        14 * Math.cos(y * 0.09) + 6 * Math.sin(x * 1.6 + y * 0.8);
      for (let c = 0; c < 3; c++) {
        const backdrop = bg[c] + grain + 13 * Math.sin(x * 0.023 + y * 0.04 + c);
        const metal = a ? pixels[i + (silver ? 1 : c)] : 0;
        data[4*p + c] = backdrop + (metal - backdrop) * a / 255;
      }
      data[4*p + 3] = 255;
    }
  }
  return {source: {width, height, data}, truth};
}

test('real U²-NetP on jewelry photographs over patterned surfaces', async t => {
  const decoded = spawnSync('python', ['-c', 'import sys; from PIL import Image; sys.stdout.buffer.write(Image.open(sys.argv[1]).tobytes())',
    path.join(assets, 'collection.webp')], { maxBuffer: 8 * 1024 * 1024 });
  if (decoded.error?.code === 'ENOENT' || decoded.stderr?.toString().includes('No module named')) {
    return t.skip('Install Python and Pillow to decode the collection atlas');
  }
  assert.equal(decoded.status, 0, decoded.stderr?.toString());
  assert.equal(decoded.stdout.length, 1536 * 1024 * 4);
  const { infer } = await import('../studio/assets/segmentation/worker.js');
  const load = name => new Uint8Array(fs.readFileSync(path.join(assets, 'segmentation', name)));
  for (const item of cases) {
    const {source, truth} = scene(decoded.stdout, item);
    const rgb = prepare(source);
    const mask = await infer(rgb, load);
    const cutout = refine(source, rgb, mask);
    assert.ok(cutout, item[0]);
    const cut=require('../studio/cutout.js').isolate(cutout);
    assert.ok(cut, item[0] + ' must pass automatic placement checks');
    assert.equal(!!cut.splitX, item[0].includes('pair'), item[0]);
    let hit = 0, extra = 0, lost = 0, intersection = 0, union = 0;
    for (let p = 0; p < truth.length; p++) {
      const a = cutout.data[p * 4 + 3];
      if (a >= 128 && truth[p] >= 128) hit++;
      if (a >= 128 && truth[p] < 128) extra++;
      if (a < 128 && truth[p] >= 128) lost++;
      intersection += Math.min(a, truth[p]);
      union += Math.max(a, truth[p]);
    }
    const iou = hit / (hit + extra + lost);
    const soft = intersection / union;
    t.diagnostic(item[0] + ' IoU ' + iou.toFixed(4) + ', alpha IoU ' + soft.toFixed(4));
    assert.ok(iou > 0.95, item[0] + ' must keep links and openings');
    assert.ok(soft > 0.89, item[0] + ' has too much edge haze');
  }
});
