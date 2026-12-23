'use strict';

// Serve tests/lama-browser.html on a disposable localhost origin. Add ?dist
// for the bundled scripts. Each new frame gets a new JavaScript heap and
// worker, while all frames use the same two isolated test databases.
const result = document.getElementById('result');

function check(value, description) {
  if (!value) throw new Error(description);
  const entry = document.createElement('li');
  entry.textContent = description;
  document.querySelector('ol').append(entry);
}

function destroy(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = resolve;
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('A test database connection leaked'));
  });
}

function sample() {
  const width = 260, height = 260, data = new Uint8ClampedArray(width * height * 4);
  const mask = {x:110, y:124, width:20, height:36, data:new Uint8Array(20*36).fill(255)};
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const marked = x>=110 && x<130 && y>=124 && y<160;
    data.set(marked ? [245,245,240,255] : [140+(x>>2),110,75,255], 4*(y*width+x));
  }
  return {base:{width, height, data}, mask};
}

async function run() {
  if (!['localhost','127.0.0.1','[::1]'].includes(location.hostname)) {
    throw new Error('Run on a disposable localhost origin.');
  }
  const dist = new URLSearchParams(location.search).has('dist');
  const index = await fetch(dist ? '../dist/index.html' : '../index.html');
  if (!index.ok) throw new Error('Editor unavailable. Build the site before testing with ?dist.');
  const doc = new DOMParser().parseFromString(await index.text(), 'text/html');
  const scripts = [...doc.querySelectorAll('script[src]')].map(s => new URL(s.getAttribute('src'), index.url))
    .filter(url => url.origin === location.origin && /\/studio\/(lama[\w-]*|box-store|box-backup)\.js$/.test(url.pathname));

  const suffix = crypto.randomUUID();
  const aliases = new Map([['earring-box','test-pieces-'+suffix], ['eryu-lama-cache','test-lama-'+suffix]]);
  const {base, mask} = sample();
  let frame;
  async function reopen({interrupt=false, deny=false}={}) {
    frame?.remove();
    frame = document.createElement('iframe');
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.src = './lama-browser.html?context';
    frame.title = 'Isolated model test';
    document.body.append(frame);
    await loaded;
    const w = frame.contentWindow;
    // WebKit can recreate the indexedDB wrapper under memory pressure. Patch
    // only this frame's prototype before any module can open a database.
    for (const method of ['open','deleteDatabase']) {
      const original = w.IDBFactory.prototype[method];
      w.IDBFactory.prototype[method] = function(name, ...args) {
        if (!aliases.has(name)) throw new Error('Unexpected database');
        if (deny && name === 'eryu-lama-cache') throw new w.DOMException('Denied','SecurityError');
        return original.call(this, aliases.get(name), ...args);
      };
    }
    const calls = [];
    const controller = new w.AbortController();
    const original = w.fetch.bind(w);
    w.fetch = async (input, options) => {
      const url = new URL(input.url || input, w.location.href);
      if (/\.(bin|onnx|wasm)$/.test(url.pathname)) {
        const name = url.pathname.split('/').pop();
        if (interrupt && name === 'block-2.bin') {
          controller.abort();
          throw new w.DOMException('Cancelled', 'AbortError');
        }
        calls.push(name);
      }
      return original(input, options);
    };
    for (const url of scripts) {
      await new Promise((resolve, reject) => {
        const script = w.document.createElement('script');
        script.src = url.href;
        script.onload = resolve;
        script.onerror = () => reject(new Error('Cannot load ' + url.pathname));
        w.document.head.append(script);
      });
    }
    if (!w.TryLama?.available()) throw new Error('Model unavailable in this browser');
    return {
      w, calls, controller,
      status: () => w.TryLama.storage(base),
      infer: () => w.TryLama.run(base, mask, {signal:controller.signal})
    };
  }

  let handle;
  try {
    const first = await reopen({interrupt:true});
    const empty = await first.status();
    check(empty.available && empty.stored === 0 && empty.total > 0 &&
      empty.missing === empty.total && first.calls.length === 0,
      'Inventory reports the cold model size without fetching model data');
    await first.w.BoxStore.add('saved', {
      image:{width:1,height:1,data:new Uint8ClampedArray([81,72,31,255])},
      anchorX:0,anchorY:0,ratio:.12
    });
    const cancelled = await first.infer().then(() => false, error => error.name === 'AbortError');
    const partial = await first.status();
    check(cancelled && first.controller.signal.aborted && first.calls.includes('block-0.bin') &&
      partial.stored > 0 && partial.missing > 0 && partial.missing < partial.total,
      'Interruption keeps completed shards and identifies the remaining download');

    const resumed = await reopen();
    const stillPartial = await resumed.status();
    check(stillPartial.missing === partial.missing && stillPartial.stored === partial.stored,
      'Previously verified shards survive a page restart');
    const [tile] = await resumed.infer();
    const ready = await resumed.status();
    check(resumed.calls.includes('block-2.bin') && !resumed.calls.includes('block-0.bin') &&
      !resumed.calls.includes('encode.bin') && !resumed.calls.some(name => name.endsWith('.wasm')),
      'Resume skips committed weights and the runtime');
    check(ready.missing === 0 && ready.count === ready.needed && ready.stored === ready.total,
      'The ready inventory accounts for the entire active package');

    const warm = await reopen();
    const [next] = await warm.infer();
    check(warm.calls.length === 0 && next.data.length === tile.data.length &&
      next.data.every((value, i) => value === tile.data[i]),
      'A fresh worker reconstructs the same tile with no model fetches');

    handle = await warm.w.TryLamaStore.open();
    const files = (await handle.list()).sort((a,b) => a.size-b.size);
    const damaged = await handle.get(files[0].hash);
    new Uint8Array(damaged)[0] ^= 1;
    await handle.put(files[0].hash, damaged);
    const [repaired] = await warm.infer();
    check(warm.calls.length === 1 && repaired.data.every((value,i) => value === tile.data[i]),
      'Same-size corruption is detected and only the damaged file is requested');

    warm.calls.length = 0;
    const obsolete = 'e'.repeat(64);
    await handle.put(obsolete, damaged);
    await handle.remove(files[1].hash);
    check((await warm.status()).missing === files[1].size, 'An obsolete file cannot satisfy a new version');
    await warm.infer();
    check(warm.calls.length === 1 && !(await handle.get(obsolete)) && !(await warm.status()).missing,
      'A single changed file is replenished and obsolete data is retired');

    // Flip the CPU budget in this frame only. Both resolutions share all
    // weights and the runtime, so changing graphs costs a few kilobytes.
    const wasSmall = resumed.calls.includes('decode-160.onnx');
    const nav = warm.w.Navigator.prototype;
    Object.defineProperty(nav, 'hardwareConcurrency', {value:wasSmall ? 8 : 2, configurable:true});
    Object.defineProperty(nav, 'deviceMemory', {value:8});
    warm.calls.length = 0;
    const variant = await warm.status();
    await warm.infer();
    Object.defineProperty(nav, 'hardwareConcurrency', {value:wasSmall ? 2 : 8});
    check(variant.missing > 0 && variant.missing < 50000 && warm.calls.length === 3 &&
      warm.calls.every(name => name.endsWith('.onnx')) && !(await warm.status()).missing,
      'Switching crop size fetches only three small graphs and retains the other variant');

    await warm.w.TryLama.clearStorage();
    const staleRejected = await handle.put(files[0].hash, damaged).then(() => false, () => true);
    const cleared = await warm.status();
    check(staleRejected && cleared.stored === 0 && cleared.missing === cleared.total,
      'A stale download cannot repopulate a cleared cache');
    handle.close();
    handle = null;
    const keys = await warm.w.BoxStore.keys();
    check(keys.length === 1 && (await warm.w.BoxStore.get(keys[0])).image.data[0] === 81,
      'The independently saved jewelry survives cache clearing');

    const limited = await reopen();
    Object.defineProperty(limited.w.Navigator.prototype, 'storage', {value:{
      estimate: async () => ({usage:0, quota:16*1024*1024 + 50000})
    }});
    const [small] = await limited.infer();
    const sparse = await limited.status();
    check(sparse.count === 3 && sparse.stored < 50000 && !sparse.writable &&
      small.data.every((value,i) => value === tile.data[i]),
      'Low free space preserves headroom and allows temporary inference');
    await limited.w.TryLama.clearStorage();

    const full = await reopen();
    const store = full.w.IDBObjectStore.prototype;
    const put = store.put;
    store.put = function(...args) {
      if (this.name === 'parts') throw new full.w.DOMException('Full','QuotaExceededError');
      return put.apply(this, args);
    };
    const [temporary] = await full.infer();
    const failed = await full.status();
    check(failed.available && !failed.writable && !failed.stored && failed.missing === failed.total &&
      temporary.data.every((value,i) => value === tile.data[i]),
      'A rejected file write leaves no false inventory and keeps the same repair');

    const restricted = await reopen({deny:true});
    check(!(await restricted.status()).available && (await restricted.infer()).length === 1,
      'Blocked IndexedDB still permits local inference');
  } finally {
    handle?.close();
    frame?.remove();
    await Promise.all([...aliases.values()].map(destroy));
  }
}

if (window === parent) {
  run().then(() => {
    result.textContent = 'LaMa storage tests passed';
    result.dataset.status = 'pass';
  }).catch(error => {
    result.textContent = error.message;
    result.dataset.status = 'fail';
    console.error(error);
  });
}
