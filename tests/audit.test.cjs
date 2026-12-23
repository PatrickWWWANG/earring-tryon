'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const zlib = require('node:zlib');
const { build } = require('../studio/audit.js');
const { render } = require('../studio/engine.js');

async function unpack(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(blob.type, 'application/zip');
  const files = new Map();
  let cursor = 0;
  while (bytes.readUInt32LE(cursor) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(cursor + 8), 0);
    const size = bytes.readUInt32LE(cursor + 18);
    const start = cursor + 30 + bytes.readUInt16LE(cursor + 26);
    const name = bytes.subarray(cursor + 30, start).toString();
    const data = bytes.subarray(start, start + size);
    if (zlib.crc32) assert.equal(zlib.crc32(data), bytes.readUInt32LE(cursor + 14));
    files.set(name, data);
    cursor = start + size;
  }
  assert.equal(bytes.readUInt32LE(cursor), 0x02014b50);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), files.size);
  assert.equal(bytes.readUInt32LE(bytes.length - 6), cursor);
  return files;
}

function pixels(png, width, height, rgb = false) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), width);
  assert.equal(png.readUInt32BE(20), height);
  assert.equal(png[24], 8);
  assert.equal(png[25], rgb ? 2 : 0);
  const data = [];
  for (let i = 8; i < png.length;) {
    const size = png.readUInt32BE(i);
    const type = png.toString('ascii', i + 4, i + 8);
    const end = i + 8 + size;
    if (zlib.crc32) assert.equal(zlib.crc32(png.subarray(i + 4, end)), png.readUInt32BE(end));
    if (type === 'IDAT') data.push(png.subarray(i + 8, end));
    i = end + 4;
  }
  const decoded = zlib.inflateSync(Buffer.concat(data));
  const stride = width * (rgb ? 3 : 1);
  assert.equal(decoded.length, height * (stride + 1));
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = decoded[start];
    assert.equal(filter, rgb ? 1 : 0);
    for (let x = 0; x < stride; x++) {
      const p = y * stride + x;
      out[p] = decoded[start + 1 + x] + (filter && x >= 3 ? out[p - 3] : 0);
    }
  }
  return out;
}

const rgb = image => Uint8Array.from(image.data.filter((_, i) => i % 4 !== 3));
const edits = result => new Uint32Array(result.data.buffer).filter((_, i) => result.allowed[i]);
const mask = (x, y, bytes) => ({ x, y, width: bytes.length, height: 1, data: Uint8Array.from(bytes) });

function fixture() {
  const base = { width: 9, height: 4, data: new Uint8ClampedArray(9 * 4 * 4).fill(255) };
  const image = { width: 3, height: 1, data: Uint8ClampedArray.from([
    230, 40, 20, 128, 200, 10, 70, 0, 125, 35, 60, 255
  ]) };
  const first = { image, x: 1, y: 1, anchorX: 0, anchorY: 0, scale: 1 };
  return { base, first };
}

test('ZIP contains the verified RGB values, soft alpha, actual holes and separate bounds', async () => {
  const { base, first } = fixture();
  const result = render(base, [first, first, { ...first, x: 5 }], null, mask(7, 1, [255]));
  const files = await unpack(await build(base, result.masks, edits(result)));
  assert.deepEqual([...files.keys()], ['base.png', 'result.png', 'alpha.png', 'zone.png', 'README.txt']);
  assert.deepEqual(pixels(files.get('base.png'), 9, 4, true), rgb(base));
  assert.deepEqual(pixels(files.get('result.png'), 9, 4, true), rgb(result));
  const alpha = pixels(files.get('alpha.png'), 9, 4);
  const zone = pixels(files.get('zone.png'), 9, 4);
  assert.deepEqual([...alpha.slice(9, 18)], [0, 192, 0, 255, 0, 128, 0, 0, 0]);
  assert.deepEqual([...zone.slice(9, 18)], [0, 255, 255, 255, 0, 255, 0, 0, 0]);
  assert.match(files.get('README.txt').toString(), /自动计算/);
});

test('manual limits and cropped masks survive ZIP export with binary 8-bit values', async () => {
  const { base, first } = fixture();
  base.data[4 * 13] = 0;
  const old = mask(3, 1, [128, 255]);
  const protect = mask(-1, 1, [255, 27, 0, 255]);
  const zone = mask(1, 1, [32, 255, 255, 125]);
  const result = render(base, [first], old, null, null, protect, zone);
  protect.data.fill(0);
  zone.data.fill(0);
  old.data.fill(0);
  const files = await unpack(await build(base, result.masks, edits(result)));
  assert.deepEqual(pixels(files.get('result.png'), 9, 4, true), rgb(result));
  assert.deepEqual([...pixels(files.get('old.png'), 9, 4).slice(9, 15)], [0, 0, 0, 255, 255, 0]);
  assert.deepEqual([...pixels(files.get('protect.png'), 9, 4).slice(9, 13)], [255, 0, 255, 0]);
  assert.deepEqual([...pixels(files.get('zone.png'), 9, 4).slice(9, 15)], [0, 255, 255, 255, 255, 0]);
  const readme = files.get('README.txt').toString();
  assert.match(readme, /手动指定/);
  assert.match(readme, /--old old.png --protect protect.png/);
});

test('older webviews can encode multiple zlib blocks without CompressionStream', async () => {
  const native = globalThis.CompressionStream;
  try {
    globalThis.CompressionStream = undefined;
    const { first } = fixture();
    const width = 450, height = 290;
    const base = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
    const result = render(base, [{ ...first, y: 275 }]);
    const files = await unpack(await build(base, result.masks, edits(result)));
    assert.deepEqual(pixels(files.get('result.png'), width, height, true), rgb(result));
    assert.equal(pixels(files.get('alpha.png'), width, height)[275 * width + 1], 128);
  } finally {
    globalThis.CompressionStream = native;
  }
});

test('package generation stops when its dialog closes or stored edit data is inconsistent', async () => {
  const { base, first } = fixture();
  const result = render(base, [first]);
  await assert.rejects(build(base, result.masks, edits(result), undefined, () => false), /取消/);
  await assert.rejects(build(base, result.masks, new Uint32Array()), /不一致/);
});
