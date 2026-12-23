'use strict';
// A lossless photo carrier for the same .eryubox archive. The album can strip
// metadata or rename a file. Only opaque RGB pixels carry the archive.
window.BoxPhoto = (() => {
  const WIDTH = 2048, TITLE = 320, CHUNK = 5 * 1024 ** 2;
  const MAX_BYTES = 12 + 100 * (512 + 1800 * 1800 * 4);
  const MAGIC = new TextEncoder().encode('ERYUPNG1');
  const HEADER = 36, HASH = 32;
  const rows = bytes => Math.ceil((HEADER + bytes + HASH) / (WIDTH * 1.5));
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  const digest = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const failure = name => new DOMException(name, name);
  function check(ok) {
    if (!ok) throw failure('BadPhoto');
  }

  function title(ctx, count, index, pages, id) {
    ctx.fillStyle = '#faf6ed';
    ctx.fillRect(0, 0, WIDTH, TITLE);
    ctx.fillStyle = '#825421';
    ctx.font = 'bold 80px sans-serif';
    ctx.fillText('耳语  /  首饰盒备份', 64, 104);
    ctx.textAlign = 'right';
    ctx.fillText((index + 1) + ' / ' + pages, WIDTH - 64, 104);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#302925';
    ctx.font = '64px sans-serif';
    ctx.fillText(count + ' 款耳饰' + (pages > 1 ? '   ·   编号 ' + hex(id.slice(0, 4)).toUpperCase() : ''), 64, 196);
    ctx.fillText('请保存整组原图，导入时可分次选择。请勿截图或压缩', 64, 276);
  }

  async function prepare(blob, count) {
    if (!blob.size || blob.size > MAX_BYTES || !Number.isInteger(count) || count < 1 || count > 100) {
      throw failure('PhotoFailed');
    }
    const id = crypto.getRandomValues(new Uint8Array(16));
    const pages = Math.ceil(blob.size / CHUNK);
    async function render(index) {
      const canvas = document.createElement('canvas');
      try {
        if (!Number.isInteger(index) || index < 0 || index >= pages) throw failure('PhotoFailed');
        const part = blob.slice(index * CHUNK, (index + 1) * CHUNK);
        const bytes = new Uint8Array(HEADER + part.size + HASH);
        const view = new DataView(bytes.buffer);
        bytes.set(MAGIC);
        bytes.set(id, 8);
        view.setUint32(24, blob.size);
        view.setUint16(28, index);
        view.setUint16(30, pages);
        view.setUint32(32, count);
        bytes.set(new Uint8Array(await part.arrayBuffer()), HEADER);
        bytes.set(await digest(bytes.subarray(0, -HASH)), bytes.length - HASH);

        canvas.width = WIDTH;
        canvas.height = TITLE + rows(part.size);
        const ctx = canvas.getContext('2d');
        title(ctx, count, index, pages, id);
        const pixels = ctx.createImageData(WIDTH, rows(part.size));
        // WebKit can round individual colors during a PNG round trip. Store
        // one nibble per channel at the midpoint of its 16-value interval.
        const data = pixels.data;
        for (let i = 0, p = 0; p < data.length; p += 8, i += 3) {
          data[p] = (bytes[i] & 240) | 8;
          data[p + 1] = ((bytes[i] & 15) << 4) | 8;
          data[p + 2] = (bytes[i + 1] & 240) | 8;
          data[p + 3] = 255;
          data[p + 4] = ((bytes[i + 1] & 15) << 4) | 8;
          data[p + 5] = (bytes[i + 2] & 240) | 8;
          data[p + 6] = ((bytes[i + 2] & 15) << 4) | 8;
          data[p + 7] = 255;
        }
        ctx.putImageData(pixels, 0, TITLE);
        const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!png || png.type !== 'image/png') throw failure('PhotoFailed');
        return png;
      } catch { throw failure('PhotoFailed'); }
      finally { canvas.width = canvas.height = 0; }
    }
    return {pages, render};
  }

  async function read(file) {
    // Bound the native decode before ever assigning untrusted bytes to an image.
    check(file.size >= 45 && file.size <= 18 * 1024 ** 2);
    const png = new DataView(await file.slice(0, 29).arrayBuffer());
    check(png.getUint32(0) === 0x89504e47 && png.getUint32(4) === 0x0d0a1a0a);
    check(png.getUint32(8) === 13 && png.getUint32(12) === 0x49484452);
    const height = png.getUint32(20);
    check(png.getUint32(16) === WIDTH && height > TITLE && height <= TITLE + rows(CHUNK));
    check(png.getUint8(24) === 8 && [2, 6].includes(png.getUint8(25)));
    check(!png.getUint8(26) && !png.getUint8(27) && !png.getUint8(28));
    const end = new DataView(await file.slice(-12).arrayBuffer());
    check(!end.getUint32(0) && end.getUint32(4) === 0x49454e44 && end.getUint32(8) === 0xae426082);

    const image = new Image();
    const url = URL.createObjectURL(file.slice(0, file.size, 'image/png'));
    const canvas = document.createElement('canvas');
    const bytes = new Uint8Array((height - TITLE) * WIDTH * 1.5);
    try {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = url;
      });
      check(image.naturalWidth === WIDTH && image.naturalHeight === height);
      canvas.width = WIDTH;
      canvas.height = height - TITLE;
      const ctx = canvas.getContext('2d', {willReadFrequently:true});
      ctx.drawImage(image, 0, -TITLE);
      const data = ctx.getImageData(0, 0, WIDTH, canvas.height).data;
      for (let i = 0, p = 0; p < data.length; p += 8, i += 3) {
        check(data[p + 3] === 255 && data[p + 7] === 255);
        bytes[i] = (data[p] & 240) | (data[p + 1] >> 4);
        bytes[i + 1] = (data[p + 2] & 240) | (data[p + 4] >> 4);
        bytes[i + 2] = (data[p + 5] & 240) | (data[p + 6] >> 4);
      }
    } finally {
      URL.revokeObjectURL(url);
      canvas.width = canvas.height = 0;
    }

    const view = new DataView(bytes.buffer);
    check(MAGIC.every((value, i) => bytes[i] === value));
    const total = view.getUint32(24), index = view.getUint16(28), pages = view.getUint16(30);
    const count = view.getUint32(32);
    check(total > 0 && total <= MAX_BYTES && pages === Math.ceil(total / CHUNK) && index < pages);
    check(count > 0 && count <= 100);
    const length = Math.min(CHUNK, total - index * CHUNK);
    check(height === TITLE + rows(length));
    const hash = await digest(bytes.subarray(0, HEADER + length));
    check(hash.every((value, i) => bytes[HEADER + length + i] === value));
    return {id:hex(bytes.subarray(8, 24)), total, index, pages, count,
      part:new Blob([bytes.subarray(HEADER, HEADER + length)])};
  }

  // Some pickers only return one image per tap. Keep verified parts in this
  // dialog only. Retrying with the entire set must work after a partial pick.
  function reader() {
    const parts = [];
    let first, received = 0;
    return async (files, progress) => {
      if (files.length > Math.ceil(MAX_BYTES / CHUNK)) throw failure('MixedPhotos');
      const batch = new Set();
      for (let i = 0; i < files.length; i++) {
        progress(i + 1, files.length);
        let page;
        try { page = await read(files[i]); }
        catch { throw failure('BadPhoto'); }
        if (!first) first = page;
        if (page.id !== first.id || page.total !== first.total || page.count !== first.count) throw failure('MixedPhotos');
        if (batch.has(page.index)) throw failure('DuplicatePhoto');
        batch.add(page.index);
        if (!parts[page.index]) received++;
        parts[page.index] = page.part;
      }
      const {pages} = first;
      if (received === pages) return {blob:new Blob(parts, {type:'application/octet-stream'})};
      const missing = Array.from({length:pages}, (_,i)=>i+1).filter(n=>!parts[n-1]);
      return {received, pages, missing:missing.slice(0,5).join('、')+(missing.length>5 ? '…' : '')};
    };
  }
  return Object.freeze({prepare, reader});
})();
