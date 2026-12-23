'use strict';

// Run through the real controls over local HTTP. No private test photos are needed.
const frame = document.querySelector('iframe');
const heading = document.querySelector('h1');
const get = id => frame.contentDocument.getElementById(id);
const idle = () => get('busy').hidden;
const ready = () => idle() && !get('export').disabled;

function check(ok, message) {
  if (!ok) throw new Error(message);
  const item = document.createElement('li');
  item.textContent = message;
  document.querySelector('ol').append(item);
}

async function waitFor(condition, step) {
  const deadline = performance.now() + 20000;
  while (!condition()) {
    if (performance.now() > deadline) {
      const alert = get('notice');
      throw new Error('Timed out waiting for ' + step + (alert.hidden ? '' : ' — ' + alert.textContent));
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
}

function draw(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d');
}

async function upload(id, ctx) {
  const blob = await new Promise(resolve => ctx.canvas.toBlob(resolve, 'image/png'));
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob], id + '.png', {type: 'image/png'}));
  get(id).files = transfer.files;
  get(id).dispatchEvent(new Event('change', {bubbles: true}));
  await waitFor(idle, id);
}

function adjust(id, value) {
  get(id).value = value;
  for (const type of ['input', 'change']) get(id).dispatchEvent(new Event(type, {bubbles: true}));
}

async function exportPng(width, height) {
  await waitFor(ready, 'placement');
  get('export').click();
  const image = get('resultImg');
  await waitFor(() => get('resultBox').open && image.complete && image.naturalWidth, 'export');
  check(image.naturalWidth === width && image.naturalHeight === height,
    'Export preserves the ' + width + ' × ' + height + ' resolution');
  const link = get('download').href;
  if (!/^(blob:|data:image\/png)/.test(link)) throw new Error('Expected a local download');
  const blob = await (await fetch(link)).blob();
  check(blob.type === 'image/png' && get('verified').textContent.trim(), 'Verified PNG is available');
  return image;
}

function tap(x, y, w, h) {
  const canvas = get('portrait');
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(canvas.clientWidth / w, canvas.clientHeight / h);
  for (const type of ['pointerdown', 'pointerup']) {
    canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 5, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true,
      clientX: rect.left + canvas.clientWidth / 2 + (x - w / 2) * scale,
      clientY: rect.top + canvas.clientHeight / 2 + (y - h / 2) * scale,
      buttons: type === 'pointerdown' ? 1 : 0
    }));
  }
}

async function run() {
  await waitFor(ready, 'sample');
  const initial = get('size').valueAsNumber;
  get('shrink').click();
  const smaller = get('size').valueAsNumber;
  check(Math.abs(smaller - initial * 2 / 3) <= 1, 'Shrink reduces the size by one third');
  get('undo').click();
  check(get('size').valueAsNumber === initial, 'Undo restores the original size');
  get('redo').click();
  check(get('size').valueAsNumber === smaller, 'Redo reapplies the size');
  adjust('angle', 17);
  const sample = new Image();
  sample.src = '../studio/assets/portrait.webp';
  await sample.decode();
  await exportPng(sample.naturalWidth, sample.naturalHeight);
  get('diffButton').click();
  check(!get('difference').hidden, 'The change map opens');
  get('resultBox').querySelector('[data-close]').click();
  await waitFor(() => !get('resultBox').open, 'return to editor');

  const demo = draw(sample.naturalWidth, sample.naturalHeight);
  demo.drawImage(sample, 0, 0);
  await upload('photoFile', demo);
  check(!get('locate').hidden, 'Assisted placement is available on upload');
  get('locate').click();
  await waitFor(idle,'placement model');
  check(ready() && get('pair').hidden, 'The local model suggests a single ear on the profile');
  get('focus').click();
  check(get('fit').textContent !== '100%', 'Zoom in on the selected ear');
  get('focus').click();
  get('addSide').click();
  tap(350, 550, sample.naturalWidth, sample.naturalHeight);
  check(!get('pair').hidden, 'A second piece is placed');
  get('linked').click();
  adjust('warmth', 23);
  get('first').click();
  check(get('warmth').valueAsNumber === 23, 'Both earrings share linked tone adjustments');
  get('remove').click();
  get('looks').click();
  get('keepLook').click();
  get('looksBox').close();
  await new Promise(resolve=>setTimeout(resolve,50));
  adjust('angle', -21);
  get('looks').click();
  get('lookList').querySelector('button').click();
  check(get('angle').valueAsNumber === 0, 'Comparison restores a saved look');

  const w = 480, h = 400, x = 144, y = 152;
  const photo = draw(w, h);
  photo.fillStyle = '#2d5268';
  photo.fillRect(0, 0, w, h);
  photo.fillStyle = '#9ba7ad';
  for (let i = 0; i < w; i += 13) photo.fillRect(i, 0, 5, h);
  const base = new Uint32Array(photo.getImageData(0, 0, w, h).data.buffer);
  await upload('photoFile', photo);

  tap(x, y, w, h);
  await waitFor(ready, 'portrait tap');
  const product = draw(120, 200);
  product.fillStyle = 'white';
  product.fillRect(0, 0, 120, 200);
  product.strokeStyle = '#db193f';
  product.lineWidth = 16;
  product.strokeRect(28, 28, 64, 144);
  await upload('productFile', product);
  await waitFor(() => get('productBox').open && !get('useProduct').disabled, 'cutout');
  check(get('removeBG').checked, 'A solid white product background is detected');
  get('cutLength').value = '30';
  get('useProduct').click();
  await waitFor(() => !get('productBox').open && ready(), 'apply cutout');
  // Exercise persistence with a generated fixture, deleting only the record
  // created here. Never touch an existing jewelry-box item.
  const fixture='fixture-'+Date.now().toString(36);
  const row=()=>Array.from(get('savedPieces').children).find(el=>el.textContent.includes(fixture));
  get('closet').click();
  await waitFor(()=>!get('savePiece').disabled,'jewelry box');
  get('pieceName').value=fixture;
  get('savePiece').click();
  await waitFor(row,'saved piece');
  get('closetBox').close();
  await new Promise(resolve=>setTimeout(resolve,50));
  get('gallery').firstElementChild.click();
  get('closet').click();
  await waitFor(row,'reopen jewelry box');
  row().querySelector('button').click();
  await waitFor(()=>!get('closetBox').open,'apply saved piece');
  check(get('custom').textContent.includes(fixture), 'The jewelry box restores the selected cutout');
  await new Promise(resolve=>setTimeout(resolve,50));
  get('closet').click();
  await waitFor(row,'temporary record');
  const previousConfirm=frame.contentWindow.confirm;
  try {
    frame.contentWindow.confirm=()=>true;
    row().lastElementChild.click();
  } finally { frame.contentWindow.confirm=previousConfirm; }
  await waitFor(()=>!row(),'remove temporary record');
  get('closetBox').close();
  get('measure').click();
  check(get('realLength').valueAsNumber === 30, 'The cutout remembers its physical drop length');
  get('refLength').value = '20';
  get('calibrate').click();
  tap(80, 200, w, h);
  tap(120, 200, w, h);
  check(!get('calibrated').hidden, 'Two reference points calibrate the earring');
  get('undo').click();
  check(get('calibrated').hidden, 'Calibration can be undone');
  adjust('angle', 0);
  adjust('size', 80);
  adjust('light', 90);
  for (const id of ['protect','zone']) {
    get('retouch').click();
    frame.contentDocument.querySelector('[data-brush="'+id+'"]').click();
    tap(x,y,w,h);
    get('export').click();
    await waitFor(idle, id);
    check(!get('resultBox').open && !get('notice').hidden, id + ' blocks invalid export');
    get('undo').click();
    get('done').click();
  }
  const image = await exportPng(w, h);
  get('auditDownload').click();
  await waitFor(() => get('auditDownload').href.startsWith('blob:'), 'archive');
  const archive = await (await fetch(get('auditDownload').href)).arrayBuffer();
  check(new DataView(archive).getUint32(0,true) === 0x04034b50, 'A local audit ZIP was generated');
  const output = draw(w, h);
  output.drawImage(image, 0, 0);
  const actual = new Uint32Array(output.getImageData(0, 0, w, h).data.buffer);

  // The permitted test window is fixed independently of the app's own masks.
  let count = 0, near = 0, left = w, right = 0, top = h, bottom = 0;
  for (let i = 0; i < base.length; i++) {
    if (base[i] === actual[i]) continue;
    const px = i % w, py = Math.floor(i / w);
    if (Math.abs(px - x) > 50 || py < y - 25 || py > y + 120) {
      throw new Error('Unexpected change at (' + px + ', ' + py + ')');
    }
    count++;
    if (Math.abs(px - x) < 5 && Math.abs(py - y) < 5) near++;
    left = Math.min(left, px);
    top = Math.min(top, py);
    right = Math.max(right, px);
    bottom = Math.max(bottom, py);
  }
  check(count > 20 && near > 0, 'Changes are confined to the tapped placement');
  const center = Math.floor((top + bottom) / 2) * w + Math.floor((left + right) / 2);
  check(base[center] === actual[center], 'The hollow center retains the original portrait pixel');
}

window.addEventListener('load', async () => {
  try {
    await run();
    document.body.dataset.status = 'pass';
    heading.textContent = 'PASS — browser smoke test';
  } catch (error) {
    document.body.dataset.status = 'fail';
    heading.textContent = 'FAIL — ' + error.message;
    console.error(error);
  }
});
