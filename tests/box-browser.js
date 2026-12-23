'use strict';

// Run over localhost, optionally with ?dist to exercise the production build.
const frame = document.querySelector('iframe');
const result = document.getElementById('result');
const get = id => frame.contentDocument.getElementById(id);
const visible = id => get(id).getClientRects().length > 0;
const idle = () => get('closetBox').getAttribute('aria-busy') === 'false';
const paused = () => new Promise(resolve => setTimeout(resolve, 20));

function check(ok, description) {
  if (!ok) throw new Error(description + ' — ' + (get('boxMessage')?.textContent || ''));
  const li = document.createElement('li');
  li.textContent = description;
  document.querySelector('ol').append(li);
}

async function waitFor(test, step) {
  const deadline = performance.now() + 15000;
  while (!test()) {
    if (performance.now() > deadline) throw new Error('Timeout waiting for ' + step);
    await paused();
  }
}

function piece(n) {
  const data = new Uint8ClampedArray([n, 92, 18, 255, 64, 27, 9, 117, 2, 7, 6, 0, 80, 42, 65, 255]);
  return {name: 'item-' + n, image: {width: 2, height: 2, data},
    anchorX: 0.5, anchorY: 0.5, lengthMm: 21.5, ratio: 0.14};
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run() {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    throw new Error('Serve the test from localhost.');
  }
  const dbName = 'test-pieces-' + crypto.randomUUID();
  const dbRequest = indexedDB.open(dbName, 1);
  dbRequest.onupgradeneeded = () => {
    dbRequest.result.createObjectStore('pieces', {keyPath: 'id', autoIncrement: true}).add(piece(1));
  };
  const db = await request(dbRequest);
  const records = () => request(db.transaction('pieces').objectStore('pieces').getAll());
  try {
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.src = new URLSearchParams(location.search).has('dist') ? '../dist/index.html' : '../index.html';
    await loaded;
    const w = frame.contentWindow;
    // The editor opens its database on demand. Redirect the first and every
    // subsequent request for the box to an isolated copy of the original schema.
    const open = w.indexedDB.open.bind(w.indexedDB);
    let redirected = false;
    w.indexedDB.open = (name, ...args) => {
      if (name !== 'earring-box') return open(name, ...args);
      redirected = true;
      return open(dbName, ...args);
    };
    let protectedStorage = false, mayPersist = false, nearQuota = true;
    Object.defineProperty(w.navigator, 'storage', {value: {
      estimate: async () => ({usage: nearQuota ? 95 * 1024 ** 2 : 1024, quota: 100 * 1024 ** 2}),
      persisted: async () => protectedStorage,
      persist: async () => (protectedStorage = mayPersist)
    }});
    const urls = new Map();
    const createURL = w.URL.createObjectURL.bind(w.URL);
    w.URL.createObjectURL = blob => {
      const url = createURL(blob);
      urls.set(url, blob);
      return url;
    };
    let downloads = 0;
    w.document.addEventListener('click', event => {
      if (event.target.closest('a[download]')) {
        downloads++;
        event.preventDefault();
      }
    }, true);
    w.confirm = () => true;
    const design = {...piece(2), source: piece(200).image, editState: {private: 'discard'}};
    let chosen;
    async function show() {
      w.TryBox.closet(design, item => { chosen = item; });
      await waitFor(() => get('closetBox').open && idle(), 'opening the box');
    }
    const row = name => [...get('savedPieces').children].find(el => el.textContent.includes(name));
    const countIs = n => Number(get('boxCount').textContent.match(/\d+/)?.[0]) === n;
    const canMerge = () => visible('confirmImport') && !get('confirmImport').disabled;
    async function click(id) {
      get(id).click();
      await waitFor(idle, id);
    }
    async function upload(blob, photo = false, verify = false) {
      const input = get(verify ? 'verifyBoxFile' : photo ? 'backupPhotoFile' : 'importFile');
      const transfer = new w.DataTransfer();
      for (const part of [].concat(blob)) {
        transfer.items.add(new w.File([part], photo ? 'box.png' : 'box.eryubox',
          {type: photo ? 'image/png' : 'application/octet-stream'}));
      }
      input.files = transfer.files;
      input.dispatchEvent(new w.Event('change', {bubbles: true}));
      await waitFor(idle, 'reading the backup');
    }

    await show();
    check(redirected && row('item-1'), 'The existing version 1 collection opens intact');
    check(!protectedStorage, 'Opening the box does not request permissions');
    check(get('boxWarning').textContent.trim() && !get('exportBox').disabled,
      'A low quota warns without preventing backup');
    nearQuota = false;
    await click('requestPersistence');
    check(!protectedStorage && !get('savePiece').disabled && get('boxMessage').textContent.trim(),
      'A denied permission leaves local saving available');
    mayPersist = true;
    await click('requestPersistence');
    check(protectedStorage && !visible('requestPersistence'), 'An explicit action requests persistent storage');
    get('pieceName').value = design.name;
    await click('savePiece');
    const stored = await records();
    check(stored.length === 2 && row('item-2') && !stored[1].source && !stored[1].editState,
      'Saving keeps the cutout and excludes the original and editor state');
    check(!get('boxWarning').textContent.trim(), 'The warning clears when storage recovers');
    await click('exportBox');
    const link = get('downloadBox');
    const file = urls.get(link.href);
    check(visible('downloadBox') && file && link.download.endsWith('.eryubox'),
      'The collection can be saved as a local backup');
    const backup = await w.BoxBackup.open(file);
    check(backup.count === 2, 'The backup contains both legacy and new records');

    row('item-2').lastElementChild.click();
    await waitFor(() => idle() && !row('item-2'), 'removal');
    await upload(file);
    check(canMerge() && (await records()).length === 1, 'Import previews changes before writing');
    await click('cancelImport');
    check(!canMerge() && (await records()).length === 1, 'Cancelling the merge leaves the box untouched');
    await upload(file);
    await click('confirmImport');
    const restored = await records();
    check(restored.length === 2 && row('item-2'), 'Restoring adds just the missing piece');
    const pixels = restored.find(item => item.name === design.name).image.data;
    check(ArrayBuffer.isView(pixels) && pixels.BYTES_PER_ELEMENT === 1 && pixels.join() === design.image.data.join(),
      'Restored IndexedDB rows store typed pixel arrays without depending on Blob support');
    await upload(file);
    check(!canMerge() && (await records()).length === 2, 'Replaying a backup does not duplicate records');
    row('item-2').querySelector('button').click();
    await waitFor(() => chosen && !get('closetBox').open, 'applying the restored piece');
    check(chosen.name === design.name && chosen.lengthMm === design.lengthMm &&
      chosen.anchorX === design.anchorX && chosen.anchorY === design.anchorY && chosen.ratio === design.ratio &&
      chosen.image.data.join() === design.image.data.join(), 'Restored pixels, anchors, scale and length match');
    await waitFor(() => !get('savedPieces').children.length, 'dialog cleanup');

    // A mobile WebView can open an unusable tab on an automatic download.
    // Sharing must run in the original tap handler to preserve user activation.
    let shared;
    Object.defineProperties(w.navigator, {
      userAgent: {value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.50'},
      canShare: {value: () => true},
      share: {value: async payload => {
        shared = payload.files?.[0];
        throw new w.DOMException('Cancelled', 'AbortError');
      }}
    });
    await show();
    const before = downloads;
    await click('exportBox');
    check(downloads === before && !shared && visible('shareBox'),
      'Mobile export waits for the user to choose how to save');
    get('shareBox').click();
    check(shared instanceof w.File && shared.name.endsWith('.eryubox') && shared.size === file.size,
      'The share tap synchronously submits a backup File');
    const warning = () => get('boxMessage').hasAttribute('data-warning') && get('boxMessage').textContent.trim();
    await waitFor(() => idle() && warning(), 'share cancellation');
    check(['shareBox', 'showBackupPhoto'].every(id => visible(id) && !get(id).disabled),
      'A cancelled share warns and keeps both retry and photo backup available');
    await click('showBackupPhoto');
    const photo = get('backupPhoto');
    await waitFor(() => photo.complete && photo.naturalWidth, 'backup photo');
    const png = urls.get(photo.src);
    check(visible('backupPhoto') && png?.type === 'image/png', 'A local PNG is available to save to the album');
    await upload(png, true, true);
    check(get('verifyResult').textContent && !get('verifyResult').hasAttribute('data-warning') && !canMerge(),
      'The saved PNG matches the export without starting a merge');
    await upload(await w.BoxBackup.encode([piece(1)]), false, true);
    check(get('verifyResult').hasAttribute('data-warning') && !canMerge(),
      'Verification warns when the saved file is a different backup');
    await click('importBox');
    check(visible('importFile') && visible('backupPhotoFile'), 'The file and photo inputs are directly tappable');
    await upload(png, true);
    check(!warning() && !canMerge() && get('boxMessage').textContent.includes('2') && (await records()).length === 2,
      'Re-importing the generated photo recognizes both existing pieces');
    const ordinary = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
    await upload(ordinary, true);
    check(warning() && !canMerge() && (await records()).length === 2,
      'An unrelated image reports a warning and leaves the collection unchanged');

    const pixelsAndAlpha = new w.Uint8ClampedArray(1200 * 1200 * 4);
    for (let i = 0; i < pixelsAndAlpha.length; i++) pixelsAndAlpha[i] = i % 256;
    const large = {...piece(40), image: {width:1200, height:1200, data:pixelsAndAlpha}};
    const albumFile = await w.BoxBackup.encode([large]);
    const album = await w.BoxPhoto.prepare(albumFile, 1);
    const first = await album.render(0), last = await album.render(1);
    await upload([first, png], true);
    check(warning() && !canMerge(), 'Mixing images from different backup sets stops the import');
    await upload([first, first], true);
    check(warning() && !canMerge(), 'Duplicate pages in a selection are rejected');
    await upload(last, true);
    check(!canMerge() && (await records()).length === 2 && get('boxMessage').textContent.includes('1 / 2'),
      'A partial set waits for the next selection without writing');
    await upload(first, true);
    check(canMerge() && (await records()).length === 2, 'Reverse order and one image per tap produce a validated preview');
    await click('cancelImport');
    await upload([last, first], true);
    check(canMerge(), 'The entire photo set can also be selected in one step');
    await click('cancelImport');

    const pair = await w.BoxBackup.encode([piece(3), piece(4)]);
    const damaged = new Uint8Array(await pair.arrayBuffer());
    damaged[damaged.length - 1] ^= 1;
    await upload(damaged);
    check(!canMerge() && (await records()).length === 2 && get('boxMessage').textContent.trim(),
      'A damaged backup reports an error and imports no partial data');

    // Force a real IndexedDB constraint violation after the first insert.
    await upload(pair);
    const proto = w.IDBObjectStore.prototype;
    const add = proto.add;
    let writes = 0;
    try {
      proto.add = function (value) {
        return add.call(this, ++writes === 2 ? {...value, id: 1} : value);
      };
      await click('confirmImport');
    } finally { proto.add = add; }
    check(writes === 2 && (await records()).length === 2 && countIs(2),
      'A failed second insert rolls back the whole merge');

    // Simulate a second tab writing between preview and confirmation.
    await upload(pair);
    await request(db.transaction('pieces', 'readwrite').objectStore('pieces').add(piece(125)));
    await click('confirmImport');
    check((await records()).length === 3 && countIs(3) && row('item-125'),
      'A concurrent edit invalidates the preview and refreshes the count');
    const more = Array.from({length: 96}, (_, n) => piece(n + 5));
    more[0].name = 'item-1';
    await upload(await w.BoxBackup.encode(more));
    await click('confirmImport');
    const updated = await records();
    check(updated.length === 99 && updated.filter(item => item.name === 'item-1').length === 2,
      'Distinct pieces with the same name are preserved');
    await upload(pair);
    check(!canMerge() && (await records()).length === 99, 'An oversized merge cannot partially fill the last slot');
    get('pieceName').value = 'last item';
    await click('savePiece');
    check((await records()).length === 100 && countIs(100) &&
      get('savePiece').disabled && row('last item'), 'The box stops at 100 pieces');
    await click('nextPieces');
    check(!row('last item') && get('savedPieces').children.length > 0, 'The next page contains older pieces');
    await click('prevPieces');
    check(row('last item'), 'The first page returns to the latest piece');
    await click('exportBox');
    const full = await w.BoxBackup.open(urls.get(link.href));
    check(full.count === 100, 'A full backup includes all pages');
  } finally {
    frame.remove();
    db.close();
    await request(indexedDB.deleteDatabase(dbName));
  }
}

run().then(() => {
  result.textContent = 'Jewelry box tests passed';
  result.dataset.status = 'pass';
}).catch(error => {
  result.textContent = error.message;
  result.dataset.status = 'fail';
  console.error(error);
});
