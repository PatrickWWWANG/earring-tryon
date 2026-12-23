'use strict';

// This database contains only replaceable model files. Keep the inventory
// separate so opening the editor never reads a full set of weights into RAM.
globalThis.TryLamaStore = (() => {
  function connect() {
    return new Promise((resolve, reject) => {
      // Looking up indexedDB itself can throw in a restricted WebView.
      const request = globalThis.indexedDB.open('eryu-lama-cache', 1);
      let finished = false;
      const timeout = setTimeout(fail, 3000);
      function fail() {
        finished = true;
        clearTimeout(timeout);
        reject(new Error('Model storage unavailable'));
      }
      request.onblocked = request.onerror = fail;
      request.onupgradeneeded = () => {
        if (finished) return request.transaction.abort();
        const db = request.result;
        db.createObjectStore('parts');
        db.createObjectStore('sizes', {keyPath: 'hash'});
        db.createObjectStore('state');
      };
      request.onsuccess = () => {
        const db = request.result;
        if (finished) return db.close();
        clearTimeout(timeout);
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }

  // Issue all dependent requests synchronously inside IDB success callbacks.
  // Awaiting hashes or fetches here would let WebKit commit the transaction.
  function transaction(db, mode, start) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['parts', 'sizes', 'state'], mode);
      let result, finished = false;
      const timeout = setTimeout(() => {
        abort(new Error('Model storage timed out'));
        db.close();
      }, mode === 'readonly' ? 3000 : 8000);
      function finish(error) {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve(result);
      }
      function abort(error) {
        try { tx.abort(); } catch { /* Already closed. */ }
        finish(error);
      }
      function read(request, callback) {
        request.onsuccess = () => {
          if (finished) return;
          try { callback(request.result); } catch (error) { abort(error); }
        };
      }
      tx.onabort = () => finish(tx.error || new Error('Model transaction aborted'));
      tx.oncomplete = () => finish();
      try {
        start({
          parts: tx.objectStore('parts'), sizes: tx.objectStore('sizes'),
          state: tx.objectStore('state'), read, answer(value) { result = value; }
        });
      } catch (error) { abort(error); }
    });
  }

  async function open() {
    let db, generation;
    try {
      db = await connect();
      generation = await transaction(db, 'readonly', ({state, read, answer}) => {
        read(state.get('generation'), n => answer(n || 0));
      });
    } catch {
      db?.close();
      return null;
    }

    // A download begun in another tab must not refill a cleared cache. Check
    // the generation in the same transaction as every file mutation.
    function write(action) {
      const expected = generation;
      return transaction(db, 'readwrite', stores => {
        stores.read(stores.state.get('generation'), n => {
          if ((n || 0) !== expected) throw new DOMException('Model cache cleared', 'AbortError');
          action(stores);
        });
      });
    }

    function list() {
      return transaction(db, 'readonly', ({parts, sizes, read, answer}) => {
        const keys = parts.getAllKeys();
        read(sizes.getAll(), rows => {
          const present = new Set(keys.result);
          answer(rows.filter(row => present.has(row.hash)));
        });
      });
    }

    function get(hash) {
      return transaction(db, 'readonly', ({parts, read, answer}) => {
        read(parts.get(hash), bytes => answer(bytes instanceof ArrayBuffer ? bytes : null));
      });
    }

    function put(hash, bytes) {
      return write(({parts, sizes}) => {
        if (!/^[a-f0-9]{64}$/.test(hash) || !bytes?.byteLength ||
            Object.prototype.toString.call(bytes) !== '[object ArrayBuffer]') {
          throw new TypeError('Invalid model file');
        }
        parts.put(bytes, hash);
        sizes.put({hash, size: bytes.byteLength});
      });
    }

    function remove(hash) {
      return write(({parts, sizes}) => {
        parts.delete(hash);
        sizes.delete(hash);
      });
    }

    function prune(hashes) {
      const keep = new Set(hashes);
      return write(({parts, sizes, read}) => {
        for (const store of [parts, sizes]) {
          read(store.getAllKeys(), keys => {
            for (const hash of keys) if (!keep.has(hash)) store.delete(hash);
          });
        }
      });
    }

    async function clear() {
      generation = await transaction(db, 'readwrite', ({parts, sizes, state, read, answer}) => {
        read(state.get('generation'), n => {
          const next = (n || 0) + 1;
          parts.clear();
          sizes.clear();
          state.put(next, 'generation');
          answer(next);
        });
      });
    }

    return {list, get, put, remove, prune, clear, close: () => db.close()};
  }

  return Object.freeze({open});
})();
