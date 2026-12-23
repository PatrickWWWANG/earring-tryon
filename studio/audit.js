/* Build a local, verifier-compatible ZIP only on explicit request. Canvas PNG
   encoders can emit RGBA for opaque images and do not support grayscale masks. */
(function (root) {
  'use strict';

  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
    table[i] = c;
  }
  function crc(state, bytes) {
    for (let i = 0; i < bytes.length; i++) state = (state >>> 8) ^ table[(state ^ bytes[i]) & 255];
    return state;
  }
  function number32(value) {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value);
    return bytes;
  }
  const utf8 = text => new TextEncoder().encode(text);
  const yieldUI = () => new Promise(resolve => setTimeout(resolve, 0));

  // A zlib stream with uncompressed DEFLATE blocks for older webviews.
  async function* stored(rows) {
    let a = 1, b = 0;
    yield Uint8Array.of(0x78, 0x01);
    for (const bytes of rows) {
      for (let start = 0; start < bytes.length; start += 65535) {
        const part = bytes.subarray(start, start + 65535);
        const n = part.length;
        yield Uint8Array.of(0, n, n >>> 8, ~n, ~n >>> 8);
        yield part;
        for (let i = 0; i < n; i++) {
          a = (a + part[i]) % 65521;
          b = (b + a) % 65521;
        }
      }
      await yieldUI();
    }
    yield Uint8Array.of(1, 0, 0, 255, 255);
    yield number32((b << 16) | a);
  }

  async function* deflate(rows) {
    if (typeof CompressionStream === 'undefined' || typeof ReadableStream === 'undefined') {
      yield* stored(rows);
      return;
    }
    const source = new ReadableStream({
      pull(controller) {
        const next = rows.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      }
    });
    const reader = source.pipeThrough(new CompressionStream('deflate')).getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.length) yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }

  // Stream strips through the PNG filter instead of making five full-frame copies.
  function* rows(width, height, channels, populate, check) {
    const stride = 1 + width * channels;
    const count = Math.max(1, Math.floor(262144 / stride));
    for (let y = 0; y < height; y += count) {
      check();
      const size = Math.min(count, height - y);
      const bytes = new Uint8Array(size * stride);
      for (let j = 0; j < size; j++) {
        const offset = j * stride;
        const row = bytes.subarray(offset + 1, offset + stride);
        populate(row, y + j);
        if (channels === 3) {
          bytes[offset] = 1; // Sub predictor on each RGB channel.
          for (let i = row.length - 1; i >= 3; i--) row[i] -= row[i - 3];
        }
      }
      yield bytes;
    }
  }

  async function png(name, width, height, channels, populate, check) {
    const parts = [];
    let checksum = -1;
    function append(bytes) {
      parts.push(bytes);
      checksum = crc(checksum, bytes);
    }
    function chunk(type, bytes) {
      const tag = utf8(type);
      append(number32(bytes.length));
      append(tag);
      append(bytes);
      append(number32(~crc(crc(-1, tag), bytes)));
    }
    append(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
    const header = new Uint8Array(13);
    header.set(number32(width));
    header.set(number32(height), 4);
    header[8] = 8;
    header[9] = channels === 3 ? 2 : 0;
    chunk('IHDR', header);
    if (channels === 3) chunk('sRGB', Uint8Array.of(0));
    for await (const part of deflate(rows(width, height, channels, populate, check))) {
      chunk('IDAT', part);
    }
    chunk('IEND', new Uint8Array());
    return { name, blob: new Blob(parts), checksum: ~checksum };
  }

  // ZIP store mode avoids recompressing PNG files or copying entire images.
  function zip(files) {
    const parts = [], directory = [];
    let offset = 0, directorySize = 0;
    for (const file of files) {
      const name = utf8(file.name);
      const header = new Uint8Array(30);
      const local = new DataView(header.buffer);
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(12, 33, true); // 1980-01-01, no personal timestamp.
      local.setUint32(14, file.checksum, true);
      local.setUint32(18, file.blob.size, true);
      local.setUint32(22, file.blob.size, true);
      local.setUint16(26, name.length, true);
      const entry = new Uint8Array(46);
      const cd = new DataView(entry.buffer);
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      entry.set(header.subarray(4), 6);
      cd.setUint32(42, offset, true);
      directory.push(entry, name);
      parts.push(header, name, file.blob);
      directorySize += entry.length + name.length;
      offset += header.length + name.length + file.blob.size;
    }
    if (offset + directorySize > 0xffffffff) throw new Error('校验包过大，请换用较小的人像。');
    const end = new Uint8Array(22);
    const record = new DataView(end.buffer);
    record.setUint32(0, 0x06054b50, true);
    record.setUint16(8, files.length, true);
    record.setUint16(10, files.length, true);
    record.setUint32(12, directorySize, true);
    record.setUint32(16, offset, true);
    return new Blob([...parts, ...directory, end], { type: 'application/zip' });
  }

  function writeMask(row, y, mask, combineAlpha = false) {
    if (!mask || y < mask.y || y >= mask.y + mask.height) return;
    const offset = (y - mask.y) * mask.width - mask.x;
    const end = Math.min(row.length, mask.x + mask.width);
    for (let x = Math.max(0, mask.x); x < end; x++) {
      const a = mask.data[x + offset];
      if (a) row[x] = combineAlpha ? a + Math.round(row[x] * (255 - a) / 255) : 255;
    }
  }

  function writeAlpha(row, y, masks) {
    for (const layer of masks.footprints) writeMask(row, y, layer, true);
  }

  function writeZone(row, y, masks) {
    if (masks.zone) return writeMask(row, y, masks.zone);
    for (const box of masks.boxes) {
      if (y >= box.top && y <= box.bottom) row.fill(255, box.left, box.right + 1);
    }
  }

  function instructions(masks) {
    const details = [
      '像素校验包',
      '校验包含人像，请妥善保管。所有文件均在本机生成。',
      'base.png 是浏览器校正方向并解码后的原图。result.png 保留已核验下载图片的全部像素。',
      '这两张图统一编码为 8 位 sRGB 真彩 PNG，文件字节与输入文件或下载文件可能不同。',
      'alpha.png 是经过遮挡和边缘处理的新耳饰透明度，多层重叠时合并。非零像素允许修改。',
      masks.zone ? 'zone.png 是手动指定的允许区域，非零笔迹按白色保存。' :
        'zone.png 为自动计算的外框。每只可见耳饰与整组修补笔迹分别取紧贴像素的矩形，再合并。自动外框未经过独立人工确认。',
      '允许区域用于限制修改范围。耳饰镂空间隙仍受保护，除非另有修补笔迹。'
    ];
    let command = 'python verify_pixels.py --base base.png --result result.png --alpha alpha.png --zone zone.png';
    if (masks.old) {
      details.push('old.png 的白色像素为旧耳饰修补笔迹，包含半透明笔触涉及的像素。');
      command += ' --old old.png';
    }
    if (masks.protect) {
      details.push('protect.png 的白色像素为保护区，不得与修补笔迹或可见耳饰重叠。');
      command += ' --protect protect.png';
    }
    details.push('仅校验指定范围外的像素一致性，不能判断佩戴效果或蒙版是否合理。',
      '', '解压后将仓库中的 verify_pixels.py 放入同一目录，在终端运行以下命令。',
      'python -m pip install Pillow numpy', command, '');
    return utf8(details.join('\r\n'));
  }

  async function build(base, masks, expected, progress = () => {}, active = () => true) {
    const { width, height, data } = base;
    const files = [];
    const edits = new Uint8Array(expected.buffer, expected.byteOffset, expected.byteLength);
    const coverage = new Uint8Array(width);
    let next = 0;
    function check() {
      if (!active()) throw new Error('已取消生成校验包。');
    }
    // The PNG was decoded and matched against expected colors before this
    // bundle was offered. Reconstruct that exact RGB grid without a new render.
    function rgb(row, y, result = false) {
      if (result) {
        coverage.fill(0);
        writeAlpha(coverage, y, masks);
        writeMask(coverage, y, masks.old);
      }
      for (let x = 0; x < width; x++) {
        const changedArea = result && coverage[x] !== 0;
        const source = changedArea ? edits : data;
        const i = changedArea ? next : (y * width + x) * 4;
        row[x * 3] = source[i];
        row[x * 3 + 1] = source[i + 1];
        row[x * 3 + 2] = source[i + 2];
        if (changedArea) next += 4;
      }
    }
    const entries = [
      ['base.png', 3, rgb],
      ['result.png', 3, (row, y) => rgb(row, y, true)],
      ['alpha.png', 1, (row, y) => writeAlpha(row, y, masks)],
      ['zone.png', 1, (row, y) => writeZone(row, y, masks)]
    ];
    if (masks.old) entries.push(['old.png', 1, (row, y) => writeMask(row, y, masks.old)]);
    if (masks.protect) entries.push(['protect.png', 1, (row, y) => writeMask(row, y, masks.protect)]);
    for (const [name, channels, populate] of entries) {
      check();
      progress(files.length + 1, entries.length);
      await yieldUI();
      files.push(await png(name, width, height, channels, populate, check));
    }
    check();
    if (next !== edits.length) throw new Error('校验蒙版与导出内容不一致，请重新导出。');
    const info = instructions(masks);
    files.push({ name: 'README.txt', checksum: ~crc(-1, info), blob: new Blob([info]) });
    return zip(files);
  }

  const api = Object.freeze({ build });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TryAudit = api;
})(globalThis);
