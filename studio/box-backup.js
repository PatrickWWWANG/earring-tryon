// Version 1 stores a short JSON manifest followed by uncompressed RGBA blocks.
// Keeping each cutout in a separate Blob avoids a full-archive arrayBuffer()
// and preserves even the RGB bytes of partially or fully transparent pixels.
(function (root) {
  'use strict';

  const LIMIT = 100;
  const MAX_SIDE = 1800;
  const MAX_MANIFEST = LIMIT * 512;
  const MAGIC = [69, 82, 89, 85, 66, 79, 88, 1]; // ERYUBOX + version
  const HEADER = MAGIC.length + 4; // big-endian manifest byte count
  const utf8 = text => new TextEncoder().encode(text);
  const byteCount = item => item.width * item.height * 4;

  function check(valid) {
    if (!valid) throw new Error('Invalid jewelry box backup.');
  }

  // This allowlist applies to both legacy IndexedDB rows and untrusted files.
  // Local IDs, source photos, edit sessions and any extra fields stay out.
  function metadata(item, dimensions) {
    const { name, ratio, anchorX, anchorY, lengthMm = null } = item;
    const { width, height } = dimensions;
    check(typeof name === 'string' && name.trim() && name.length <= 18);
    check([width, height].every(n => Number.isInteger(n) && n > 0 && n <= MAX_SIDE));
    check(Number.isFinite(ratio) && ratio > 0 && ratio <= 1);
    check(Number.isFinite(anchorX) && anchorX >= 0 && anchorX < width);
    check(Number.isFinite(anchorY) && anchorY >= 0 && anchorY < height);
    check(lengthMm === null || (Number.isFinite(lengthMm) && lengthMm >= 0.1 && lengthMm <= 500));
    return { name, ratio, anchorX, anchorY, lengthMm, width, height };
  }

  async function checksum(fields, pixels) {
    check(ArrayBuffer.isView(pixels) && pixels.BYTES_PER_ELEMENT === 1 && pixels.length === byteCount(fields));
    const prefix = utf8(JSON.stringify(fields));
    const bytes = new Uint8Array(prefix.length + pixels.length);
    bytes.set(prefix);
    bytes.set(pixels, prefix.length);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function fingerprint(piece) {
    return checksum(metadata(piece, piece.image), piece.image.data);
  }

  async function encode(pieces) {
    const entries = [], blocks = [];
    for await (const piece of pieces) {
      check(entries.length < LIMIT);
      const fields = metadata(piece, piece.image);
      const pixels = piece.image.data;
      const pending = checksum(fields, pixels);
      blocks.push(new Blob([pixels]));
      entries.push({ ...fields, digest: await pending });
    }
    check(entries.length > 0);
    const manifest = utf8(JSON.stringify(entries));
    check(manifest.length <= MAX_MANIFEST);
    const header = new Uint8Array(HEADER);
    header.set(MAGIC);
    new DataView(header.buffer).setUint32(MAGIC.length, manifest.length);
    return new Blob([header, manifest, ...blocks], { type: 'application/octet-stream' });
  }

  async function open(file) {
    check(file.size >= HEADER && file.size <= HEADER + MAX_MANIFEST + LIMIT * MAX_SIDE * MAX_SIDE * 4);
    const header = new DataView(await file.slice(0, HEADER).arrayBuffer());
    check(MAGIC.every((byte, i) => header.getUint8(i) === byte));
    const length = header.getUint32(MAGIC.length);
    check(length > 0 && length <= MAX_MANIFEST && HEADER + length <= file.size);
    const bytes = await file.slice(HEADER, HEADER + length).arrayBuffer();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const entries = JSON.parse(text);
    check(Array.isArray(entries) && entries.length > 0 && entries.length <= LIMIT);
    let offset = HEADER + length;
    const blocks = entries.map(item => {
      const fields = metadata(item, item);
      const { digest } = item;
      check(typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest));
      const start = offset;
      offset += byteCount(fields);
      check(offset <= file.size);
      return { fields, digest, start, end: offset };
    });
    check(offset === file.size);
    // Reject extra fields, duplicate keys and noncanonical metadata.
    check(text === JSON.stringify(blocks.map(({ fields, digest }) => ({ ...fields, digest }))));

    async function read(index) {
      check(Number.isInteger(index) && index >= 0 && index < blocks.length);
      const { fields, digest, start, end } = blocks[index];
      const data = new Uint8ClampedArray(await file.slice(start, end).arrayBuffer());
      check(await checksum(fields, data) === digest);
      const { width, height, ...placement } = fields;
      return { ...placement, image: { width, height, data } };
    }
    // Only use a fingerprint for deduplication after read(i) has verified it.
    return { count: blocks.length, read, fingerprints: blocks.map(block => block.digest) };
  }

  const api = Object.freeze({ LIMIT, encode, open, fingerprint });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BoxBackup = api;
})(globalThis);
