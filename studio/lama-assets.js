// Resolve the model on the page. Some embedded browsers can run WASM in a
// worker even when that worker has no reliable access to IndexedDB.
(function (root) {
  'use strict';

  const script = root.document.currentScript.src;
  const wasm = 'ort-wasm-simd-threaded.wasm';
  const runtime = [14848852, '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d'];
  // The production build includes the exact manifest in this script. The
  // source checkout reads the same small file from its local static server.
  const embedded = null;
  let catalog, writeFailed = false;

  function assetURL(file, hash) {
    const dir = file === wasm ? 'segmentation' : 'lama';
    const url = new URL('assets/' + dir + '/' + file, script);
    if (file !== wasm) url.searchParams.set('v', hash.slice(0, 16));
    return url;
  }

  async function valid(bytes, [size, hash]) {
    if (!bytes || (size && bytes.byteLength !== size)) return false;
    const digest = new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, v => v.toString(16).padStart(2, '0')).join('') === hash;
  }

  async function download(file, spec, signal) {
    const url = assetURL(file, spec[1]);
    for (const cache of ['force-cache', 'reload']) {
      const response = await root.fetch(url, {
        signal, cache, mode: 'same-origin', redirect: 'error', credentials: 'same-origin'
      }).catch(() => null);
      if (!response?.ok) throw new Error('模型下载失败，请检查网络。');
      const bytes = await response.arrayBuffer();
      if (await valid(bytes, spec)) return bytes;
    }
    throw new Error('模型校验失败，请重试。');
  }

  async function files(version) {
    if (catalog?.version === version) return catalog.files;
    const bytes = embedded === null ? await download('manifest.json', [0, version]) :
      new TextEncoder().encode(embedded);
    if (embedded !== null && !await valid(bytes, [0, version])) throw new Error('模型版本已更新，请刷新网页。');
    const manifest = JSON.parse(new TextDecoder().decode(bytes));
    catalog = { version, files: { ...manifest.files, [wasm]: runtime } };
    return catalog.files;
  }

  function select(all, side) {
    const names = [wasm, 'encode.bin', 'decode.bin'];
    for (let i = 0; i < 6; i++) names.push('block-' + i + '.bin');
    for (const stage of ['encode', 'block', 'decode']) names.push(stage + '-' + side + '.onnx');
    return new Map(names.map(name => [name, all[name]]));
  }

  async function open() {
    try { return await root.TryLamaStore?.open() || null; }
    catch { return null; }
  }

  function inventory(required, rows) {
    const present = new Map((rows || []).map(row => [row.hash, row.size]));
    let total = 0, missing = 0, count = 0, stored = 0;
    for (const [size, hash] of required.values()) {
      total += size;
      if (present.get(hash) === size) count++;
      else missing += size;
    }
    for (const size of present.values()) if (Number.isSafeInteger(size) && size > 0) stored += size;
    return { available: !!rows, writable: !!rows && !writeFailed,
      total, missing, stored, count, needed: required.size };
  }

  async function storage(version, side) {
    const required = select(await files(version), side);
    const db = await open();
    try {
      return inventory(required, await db?.list());
    } catch {
      return inventory(required, null);
    } finally { db?.close(); }
  }

  async function clearStorage() {
    const db = await open();
    if (!db) throw new Error('暂时无法访问模型缓存。');
    try {
      await db.clear();
      writeFailed = false;
    } finally { db.close(); }
  }

  // Leave headroom for user-created items. Storage estimates are advisory,
  // so also handle rejected writes and WebViews without this API.
  async function capacity() {
    let timeout;
    try {
      if (!root.navigator.storage?.estimate) return Infinity;
      const result = await Promise.race([root.navigator.storage.estimate(),
        new Promise(resolve => { timeout = setTimeout(resolve, 500); })]);
      const free = result?.quota - result?.usage;
      return Number.isFinite(free) ? Math.max(0, free - 16 * 1024 * 1024) : Infinity;
    } catch { return Infinity; }
    finally { clearTimeout(timeout); }
  }

  async function connect(version, side, signal, notify) {
    const all = await files(version);
    const required = select(all, side);
    const db = await open();
    const close = () => db?.close();
    function check() {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    }
    if (signal.aborted) { close(); check(); }
    signal.addEventListener('abort', close, { once: true });
    let readable = !!db, writable = !!db, room = Infinity;
    let rows;
    if (db) {
      try {
        rows = await db.list();
        const keep = Object.values(all).map(spec => spec[1]);
        if (rows.some(row => !keep.includes(row.hash))) await db.prune(keep);
        if (inventory(required, rows).missing) room = await capacity();
      } catch { readable = writable = false; }
    }
    const present = new Map((rows || []).map(row => [row.hash, row.size]));
    // Storage pressure can ease between attempts. Keep failures visible for
    // the whole run even if a later, smaller file still fits.
    if (writable) writeFailed = false;
    let requested = 0;
    async function read(file) {
      check();
      const spec = required.get(file);
      if (!spec) throw new Error('模型文件无效，请刷新网页。');
      const [size, hash] = spec;
      notify('正在加载模型文件 ' + (++requested) + '/' + required.size + '…');
      if (readable && present.has(hash)) {
        let bytes;
        try { bytes = await db.get(hash); }
        catch { readable = writable = false; }
        check();
        if (await valid(bytes, spec)) return bytes;
        // Remove bad inventory before recovery so a failed download does
        // not keep claiming that the model is ready.
        if (writable) {
          try { await db.remove(hash); }
          catch { writable = false; }
        }
      }
      check();
      const bytes = await download(file, spec, signal);
      check();
      if (writable && size <= room) {
        room -= size;
        try {
          // Commit before transfer so earlier writes survive cancellation.
          await db.put(hash, bytes);
        } catch (error) {
          writable = false;
          if (error.name !== 'AbortError' && !signal.aborted) writeFailed = true;
        }
      } else if (writable) {
        writeFailed = true;
      }
      check();
      return bytes;
    }
    return { read };
  }

  root.TryLamaAssets = Object.freeze({ storage, clearStorage, connect });
})(globalThis);
