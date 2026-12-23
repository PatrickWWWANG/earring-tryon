'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../studio/lama-store.js'), 'utf8');

// Simulate WebView stalls without waiting several seconds for each deadline.
function load(indexedDB) {
  const timers = new Set();
  const scope = {
    indexedDB,
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  };
  vm.runInNewContext(script, scope);
  return {
    open: scope.TryLamaStore.open,
    expire() {
      assert.equal(timers.size, 1);
      [...timers][0]();
      assert.equal(timers.size, 0);
    }
  };
}

test('Missing, denied and upgrade-blocked storage allow uncached operation', async () => {
  assert.equal(await load(undefined).open(), null);
  assert.equal(await load({open() { throw new Error('Access denied'); }}).open(), null);
  const request = {};
  const pending = load({open: () => request}).open();
  request.onblocked();
  assert.equal(await pending, null);
});

test('A late open cannot create stores or retain a connection after timeout', async () => {
  let aborted = 0, closed = 0;
  const request = {
    transaction: {abort() { aborted++; }},
    result: {close() { closed++; }}
  };
  const store = load({open: () => request});
  const pending = store.open();
  store.expire();
  assert.equal(await pending, null);
  request.onupgradeneeded();
  request.onsuccess();
  assert.equal(aborted, 1);
  assert.equal(closed, 1);
});

test('A stalled write aborts and a late generation read cannot enqueue file writes', async () => {
  let tx, read, closed = 0, aborted = 0, writes = 0;
  const db = {
    close() { closed++; },
    transaction() {
      const store = {get() { read = {}; return read; }, put() { writes++; }};
      tx = {objectStore: () => store, abort() { aborted++; }};
      return tx;
    }
  };
  const request = {result: db};
  const store = load({open: () => request});
  const opening = store.open();
  request.onsuccess();
  await Promise.resolve();
  read.onsuccess();
  tx.oncomplete();
  const handle = await opening;
  const pending = handle.put('a'.repeat(64), new ArrayBuffer(128));
  store.expire();
  await assert.rejects(pending, /timed out/);
  read.onsuccess();
  assert.equal(aborted, 1);
  assert.equal(closed, 1);
  assert.equal(writes, 0);
});
