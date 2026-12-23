'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { weights, lobes, estimate, suggest } = require('../studio/placement.js');

const assets = path.join(__dirname, '..', 'studio', 'assets');
const file = fs.readFileSync(path.join(assets, 'vision', 'blaze_face_short_range.tflite'));
const model = weights(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const frame = data => ({ data, x:0, y:0, s:1, width:128, height:128 });
const uniform = frame(new Uint8ClampedArray(128 * 128 * 4).fill(180));

test('The local BlazeFace model matches the published file', () => {
  assert.equal(createHash('sha256').update(file).digest('hex'),
    'b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f');
  assert.throws(() => weights(new ArrayBuffer(10)));
});

test('No placement on empty input or a blank photo', async () => {
  assert.deepEqual(await suggest(null), []);
  assert.deepEqual(estimate(model, uniform), []);
});

test('Frontal landmarks give two estimates below the ears, excluding clipped or hidden ears', () => {
  const face = { width:64, points:[[53,43],[75,43],[64,56],[64,67],[34,52],[94,52]]
    .map(([x,y]) => ({x,y})) };
  const points = lobes(face, uniform);
  assert.equal(points.length, 2);
  assert.ok(points.every(p => p.y > 52/128 && p.y < 70/128));
  assert.equal(lobes(face, { ...uniform, x:-40, width:48 }).length, 0);
  face.points[4].x = 51;
  const side = lobes(face, uniform);
  assert.equal(side.length, 1);
  assert.ok(side[0].x > 0.7);
});

test('The bundled sample gives one visible lobe and follows horizontal reflection', t => {
  // Pillow is optional. Use it solely to decode the existing WebP fixture.
  const decode = 'from PIL import Image; import sys; ' +
    'sys.stdout.buffer.write(Image.open(sys.argv[1]).convert("RGBA").resize((128,128)).tobytes())';
  const result = spawnSync('python', ['-c', decode, path.join(assets, 'portrait.webp')]);
  if (result.error?.code === 'ENOENT' || /No module named .PIL/.test(result.stderr)) {
    return t.skip('Install Python and Pillow to test the WebP portrait');
  }
  assert.equal(result.status, 0, String(result.stderr));
  const data = new Uint8ClampedArray(result.stdout);
  const points = estimate(model, frame(data));
  assert.equal(points.length, 1);
  assert.ok(Math.abs(points[0].x - 0.72) < 0.04 && Math.abs(points[0].y - 0.45) < 0.04);
  const pixels = new Uint32Array(data.buffer);
  for (let i = 0; i < pixels.length; i += 128) pixels.subarray(i, i + 128).reverse();
  const mirrored = estimate(model, frame(data));
  assert.equal(mirrored.length, 1);
  assert.ok(Math.abs(mirrored[0].x + points[0].x - 1) < 0.01);
  assert.ok(Math.abs(mirrored[0].y - points[0].y) < 0.01);
});
