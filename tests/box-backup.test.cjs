'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { encode, open, fingerprint, LIMIT } = require('../studio/box-backup.js');

function fixture(overrides = {}) {
  const data = Uint8ClampedArray.from([
    160, 30, 90, 255, 34, 65, 80, 0, 160, 200, 53, 1, 180, 66, 19, 144
  ]);
  return {
    name: 'Stud 💎', ratio: 0.145, anchorX: 0.7, anchorY: 0, lengthMm: 12.25,
    image: { width: 2, height: 2, data }, ...overrides
  };
}

function rewrite(bytes, mutate) {
  const header = Buffer.from(bytes.subarray(0, 12));
  const end = 12 + header.readUInt32BE(8);
  const entries = JSON.parse(bytes.subarray(12, end).toString());
  mutate(entries);
  const manifest = Buffer.from(JSON.stringify(entries));
  header.writeUInt32BE(manifest.length, 8);
  return new Blob([header, manifest, bytes.subarray(end)]);
}

// Keep a fixed v1 fixture so future changes to both reader and writer cannot
// silently invalidate backups users have already saved.
test('the v1 format remains readable independently of the current encoder', async () => {
  const manifest = JSON.stringify([{
    name: 'Mini', ratio: 0.2, anchorX: 0, anchorY: 0, lengthMm: null, width: 1, height: 1,
    digest: 'afd2da2b643e6c255ff78f80afa4b940e2dc1ad2918e59c4e6bed26fa5d3d543'
  }]);
  const data = Uint8ClampedArray.of(64, 32, 8, 255);
  const file = new Blob(['ERYUBOX', Uint8Array.of(1, 0, 0, 0, manifest.length), manifest, data]);
  const archive = await open(file);
  assert.deepEqual(await archive.read(0), {
    name: 'Mini', ratio: 0.2, anchorX: 0, anchorY: 0, lengthMm: null,
    image: { width: 1, height: 1, data }
  });
});

test('round trip preserves anchors, sizes, exact alpha and hidden color channels', async () => {
  const pieces = [fixture(), fixture({ name: 'Small', lengthMm: null, anchorY: 1.999 })];
  async function* rows() {
    for (const piece of pieces) yield piece;
  }
  const file = await encode(rows());
  assert.equal(file.type, 'application/octet-stream');
  const archive = await open(file);
  assert.equal(archive.count, 2);
  for (const index of [1, 0]) {
    const piece = await archive.read(index);
    assert.deepEqual(piece, pieces[index]);
    assert.equal(archive.fingerprints[index], await fingerprint(pieces[index]));
  }
  for (const index of [-1, 2, 1.1, '0']) await assert.rejects(archive.read(index));
});

test('a legacy row exports only its saved fields and exact cropped byte range', async () => {
  const original = fixture({ lengthMm: null });
  const extra = Buffer.from('private portrait bytes');
  const backing = Buffer.concat([extra, Buffer.from(original.image.data), extra]);
  const data = new Uint8ClampedArray(backing.buffer, backing.byteOffset + extra.length, 16);
  const legacy = {
    ...original, lengthMm: undefined, id: 33, image: { ...original.image, data, original: extra },
    source: extra, editState: { description: 'uncropped product' }, portrait: extra, looks: [extra]
  };
  const file = await encode([legacy]);
  assert.deepEqual(await (await open(file)).read(0), original);
  assert.equal(await fingerprint(legacy), await fingerprint(original));
  assert.deepEqual(await file.arrayBuffer(), await (await encode([original])).arrayBuffer());
  assert.ok(!Buffer.from(await file.arrayBuffer()).includes(extra));
});

test('content fingerprints distinguish same-name cutouts and calibration changes', async () => {
  const hash = await fingerprint(fixture());
  const changed = fixture();
  changed.image.data[7] = 1;
  for (const piece of [changed, fixture({ name: 'Drop' }), fixture({ ratio: 0.2 }),
    fixture({ anchorX: 1 }), fixture({ anchorY: 0.5 }), fixture({ lengthMm: 0.1 })]) {
    assert.notEqual(await fingerprint(piece), hash);
  }
});

test('backup bounds are enforced on both reads and writes', async () => {
  assert.equal(LIMIT, 100);
  const rows = Array.from({ length: LIMIT }, (_, i) => fixture({ name: 'Piece ' + i }));
  const file = await encode(rows);
  const archive = await open(file);
  assert.equal(archive.count, LIMIT);
  assert.deepEqual(await archive.read(99), rows[99]);
  await assert.rejects(encode([]));
  await assert.rejects(encode([...rows, fixture()]));
  const bytes = Buffer.from(await file.arrayBuffer());
  await assert.rejects(open(rewrite(bytes, list => list.push(list[0]))));
  await assert.rejects(open(rewrite(bytes, list => { list.length = 0; })));
  await assert.rejects(encode([fixture({ image: { width: 1, height: 2, data: new Uint8ClampedArray(9) } })]));
});

test('opening checks the magic, version, lengths, invalid metadata and trailing bytes', async () => {
  const file = await encode([fixture()]);
  const bytes = Buffer.from(await file.arrayBuffer());
  for (const offset of [0, 7, 8, 11, 12]) {
    const corrupt = Buffer.from(bytes);
    corrupt[offset] ^= 255;
    await assert.rejects(open(new Blob([corrupt])));
  }
  await assert.rejects(open(file.slice(0, 10)));
  await assert.rejects(open(file.slice(0, -1)));
  await assert.rejects(open(new Blob([file, 'x'])));
  for (const change of [
    { width: -1 }, { width: 1.25 }, { height: 1801 }, { name: ' ' }, { name: 'x'.repeat(19) },
    { name: [] }, { ratio: 0 }, { ratio: 1.1 }, { anchorX: '1' }, { anchorY: 2 },
    { lengthMm: 0 }, { lengthMm: 501 }, { digest: 123 }, { source: 'not allowed' }, { id: 77 }
  ]) {
    await assert.rejects(open(rewrite(bytes, entries => Object.assign(entries[0], change))));
  }
});

test('each read checks the integrity of metadata and pixels, including the last entry', async () => {
  const file = await encode([fixture(), fixture({ name: 'Second' })]);
  const bytes = Buffer.from(await file.arrayBuffer());
  const renamed = rewrite(bytes, entries => { entries[1].name = 'Changed'; });
  bytes[bytes.length - 1] ^= 1;
  for (const bad of [renamed, new Blob([bytes])]) {
    const archive = await open(bad);
    assert.deepEqual(await archive.read(0), fixture());
    await assert.rejects(archive.read(1));
  }
});
