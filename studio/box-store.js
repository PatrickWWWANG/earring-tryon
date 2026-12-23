'use strict';
// Keep the original DB and auto-incrementing keys. Records are immutable:
// the only mutations are add and delete, so keys also identify a snapshot.
window.BoxStore = (() => {
  let connection;
  function open() {
    if (!connection) connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('earring-box', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('pieces', {keyPath:'id', autoIncrement:true});
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = db.onclose = () => {
          db.close();
          connection = null;
        };
        resolve(db);
      };
    }).catch(error => { connection = null; throw error; });
    return connection;
  }

  async function query(action, write = false) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pieces', write ? 'readwrite' : 'readonly');
      const request = action(tx.objectStore('pieces'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  const keys = () => query(store => store.getAllKeys());
  const remove = id => query(store => store.delete(id), true);
  const changed = () => new DOMException('The collection changed.', 'BoxChanged');
  const same = (a,b) => a.length === b.length && a.every((key,i) => key === b[i]);

  async function get(id) {
    const piece = await query(store => store.get(id));
    if (!piece) throw changed();
    // Legacy records have typed arrays. Imported images can also be immutable
    // Blobs, so we never need a heap-sized array of the entire collection.
    if (piece.image.data instanceof Blob) {
      piece.image.data = new Uint8ClampedArray(await piece.image.data.arrayBuffer());
    }
    return piece;
  }

  // Check capacity and the preview in the same transaction as the inserts.
  // Any failure, including a quota error during commit, rolls back the batch.
  async function insert(rows, expected) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pieces', 'readwrite');
      const store = tx.objectStore('pieces');
      const request = store.getAllKeys();
      let failure;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure || tx.error);
      request.onsuccess = () => {
        try {
          const current = request.result;
          if (expected && !same(current, expected)) throw changed();
          if (current.length + rows.length > BoxBackup.LIMIT) throw new DOMException('Full', 'BoxFull');
          for (const row of rows) store.add(row);
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  }

  function add(name, {image, ratio, anchorX, anchorY, lengthMm}) {
    const {width, height, data} = image;
    return insert([{name, image:{width, height, data}, ratio, anchorX, anchorY, lengthMm}]);
  }

  async function backup(progress) {
    const ids = await keys();
    async function* pieces() {
      for (let i = 0; i < ids.length; i++) {
        progress(i + 1, ids.length);
        yield await get(ids[i]);
      }
    }
    const blob = await BoxBackup.encode(pieces());
    if (!same(ids, await keys())) throw changed();
    return {blob, count:ids.length};
  }

  async function preview(file, progress) {
    let archive;
    try { archive = await BoxBackup.open(file); }
    catch { throw new DOMException('Invalid archive', 'BadBackup'); }
    const ids = await keys();
    const seen = new Set();
    const rows = [];
    const total = ids.length + archive.count;
    for (let i = 0; i < ids.length; i++) {
      progress(i + 1, total);
      seen.add(await BoxBackup.fingerprint(await get(ids[i])));
    }
    const available = BoxBackup.LIMIT - ids.length;
    let bytes = 0, added = 0;
    for (let i = 0; i < archive.count; i++) {
      progress(ids.length + i + 1, total);
      let piece;
      try { piece = await archive.read(i); }
      catch { throw new DOMException('Invalid entry', 'BadBackup'); }
      const fingerprint = archive.fingerprints[i];
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      // Validate all entries for an accurate count. Drop staged images as
      // soon as we know the collection cannot fit.
      if (++added > available) {
        rows.length = 0;
        continue;
      }
      // Freeze verified bytes independently of the original file on disk.
      bytes += piece.image.data.byteLength;
      piece.image.data = new Blob([piece.image.data]);
      rows.push(piece);
    }
    if (!same(ids, await keys())) throw changed();
    if (added > available) return {added, available};
    return {count:archive.count, added, bytes, commit:() => insert(rows, ids)};
  }
  return {keys, get, add, remove, backup, preview};
})();
