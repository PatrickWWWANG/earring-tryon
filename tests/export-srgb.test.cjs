'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { crc32, deflateSync } = require('node:zlib');
const { tagCanvasSrgb } = require('../studio/export.js');

function chunk(name, bytes) {
  const out = Buffer.alloc(bytes.length + 12);
  out.writeUInt32BE(bytes.length);
  out.write(name, 4);
  out.set(bytes, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const ihdr = chunk('IHDR', [0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const bits = chunk('sBIT', [8, 8, 8, 8]);
const profile = chunk('iCCP', [...Buffer.from('Skia'), 0, 0, ...deflateSync('profile fixture')]);
const srgb = chunk('sRGB', [0]);
// Both colors had a one-unit red shift after WebKit decoded its embedded ICC profile.
const pixels = chunk('IDAT', deflateSync(Buffer.from([0, 13, 238, 193, 255, 10, 242, 189, 255])));
const end = chunk('IEND', []);
const png = (...parts) => new Blob([signature, ihdr, ...parts, pixels, end], { type: 'image/png' });
const context = { getContextAttributes: () => ({ colorSpace: 'srgb' }) };

test('canvas export replaces only the ICC chunk, preserving every compressed pixel byte', async () => {
  const original = png(bits, profile);
  const expected = png(bits, srgb);
  for (const ctx of [context, { getContextAttributes: () => ({}) }, {}]) {
    const result = await tagCanvasSrgb(original, ctx);
    assert.equal(result.type, 'image/png');
    assert.deepEqual(await result.arrayBuffer(), await expected.arrayBuffer());
  }
  assert.deepEqual(await original.arrayBuffer(), await png(bits, profile).arrayBuffer());
});

test('skip other color spaces, unexpected chunks, unknown headers and unsupported Blob APIs', async () => {
  const original = png(profile);
  assert.equal(await tagCanvasSrgb(original, { getContextAttributes: () => ({ colorSpace: 'display-p3' }) }), original);
  for (const item of [png(), png(srgb), png(profile, srgb), png(profile, profile),
    png(chunk('cICP', [1, 13, 0, 1]), profile), original.slice(0, 40), new Blob(['not a PNG']),
    { slice() { throw Error('unsupported'); }, arrayBuffer() {} }, {}]) {
    assert.equal(await tagCanvasSrgb(item, context), item);
  }
});

test('read a bounded prefix even for a large canvas and leave oversized metadata untouched', async () => {
  const large = chunk('IDAT', Buffer.alloc(100000));
  const item = new Blob([signature, ihdr, profile, large, end], { type: 'image/png' });
  const slice = item.slice.bind(item);
  item.arrayBuffer = () => assert.fail('read the entire PNG');
  item.slice = (start, stop) => {
    assert.ok(start || stop <= 65536);
    return slice(start, stop);
  };
  const result = await tagCanvasSrgb(item, context);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), Buffer.concat([signature, ihdr, srgb, large, end]));
  const oversized = png(chunk('iCCP', Buffer.alloc(70000)));
  assert.equal(await tagCanvasSrgb(oversized, context), oversized);
});
