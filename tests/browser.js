'use strict';

// Run through the real controls over local HTTP. No private test photos are needed.
const frame = document.querySelector('iframe');
// Assign the target once. WebKit can fire the parent load event during
// the transition from a source page to its built counterpart.
frame.src=new URLSearchParams(location.search).has('dist') ? '../dist/index.html' : '../index.html';
const heading = document.querySelector('h1');
const get = id => frame.contentDocument.getElementById(id);
const idle = () => get('busy').hidden;
const phase = () => get('flow').dataset.phase;
const settled = () => idle() && !['locating','segmenting'].includes(phase());
const ready = () => settled() && !get('export').disabled;

function check(ok, message) {
  if (!ok) throw new Error(message);
  const item = document.createElement('li');
  item.textContent = message;
  document.querySelector('ol').append(item);
}

async function waitFor(condition, step) {
  const deadline = performance.now() + 40000;
  while (!condition()) {
    if (performance.now() > deadline) {
      const alert = get('notice');
      throw new Error('Timed out waiting for ' + step + ' (' + phase() + ')' +
        (alert.hidden ? '' : ' — ' + alert.textContent));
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

function png(ctx) {
  return new Promise(resolve => ctx.canvas.toBlob(resolve, 'image/png'));
}

function sendFile(id, blob) {
  const transfer = new DataTransfer();
  transfer.items.add(new File([blob], id + '.png', {type: 'image/png'}));
  get(id).files = transfer.files;
  get(id).dispatchEvent(new Event('change', {bubbles: true}));
}

async function upload(id, blob, nextProduct = null) {
  // Queue the second file as soon as photo decoding releases the controls.
  // A slow detector must not overwrite this choice when it finishes.
  const handoff = new MutationObserver(() => {
    if (!idle() || !nextProduct) return;
    handoff.disconnect();
    sendFile('productFile', nextProduct);
    nextProduct = null;
  });
  if (nextProduct) handoff.observe(get('busy'), {attributes: true, attributeFilter: ['hidden']});
  let opened = false;
  const editor = new MutationObserver(() => { opened = true; });
  editor.observe(get('productBox'), {attributes: true, attributeFilter: ['open']});
  try {
    sendFile(id, blob);
    await waitFor(() => !nextProduct && settled(), id);
    if (opened || get('productBox').open) throw new Error('Upload unexpectedly opened the cutout editor');
  } finally {
    handoff.disconnect();
    editor.disconnect();
  }
}

function productFixture(white) {
  const product = draw(120, 200);
  if (white) {
    product.fillStyle = 'white';
    product.fillRect(0, 0, 120, 200);
  }
  product.strokeStyle = '#db193f';
  product.lineWidth = 16;
  product.strokeRect(28, 28, 64, 144);
  return png(product);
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

async function closeResult() {
  get('resultBox').querySelector('[data-close]').click();
  await waitFor(() => !get('resultBox').open && idle(), 'return to editor');
}

async function checkAutomatic(portrait, mirrored, step) {
  check(phase() === 'ready' && ready() && get('pair').hidden && !get('custom').hidden,
    step + ' automatically applies a single earring');
  const {width, height} = portrait.canvas;
  const image = await exportPng(width, height);
  const output = draw(width, height);
  output.drawImage(image, 0, 0);
  // The known lobe of the bundled sample is near (0.72, 0.45). Look for
  // actual changed fixture pixels, independently of the app's placement data.
  const area = [Math.floor(width * (mirrored ? 0.18 : 0.62)), Math.floor(height * 0.35),
    Math.floor(width * 0.20), Math.floor(height * 0.25)];
  const before = portrait.getImageData(...area).data;
  const after = output.getImageData(...area).data;
  let red = 0;
  for (let i = 0; i < after.length; i += 4) {
    if (Math.abs(after[i] - 219) < 20 && Math.abs(after[i+1] - 25) < 20 &&
        Math.abs(after[i+2] - 63) < 20 && Math.abs(after[i+1] - before[i+1]) > 30) red++;
  }
  check(red > 20, step + ' exports the uploaded red earring at the visible ear');
  await closeResult();
}

function noWhiteRectangle() {
  // The striped test portrait and red cutout contain no white. Sample the
  // middle of the fitted canvas, away from any letterboxing.
  const canvas = get('portrait');
  const side = Math.floor(0.7 * Math.min(canvas.width, canvas.height));
  const pixels = canvas.getContext('2d').getImageData(
    (canvas.width - side) / 2, (canvas.height - side) / 2, side, side).data;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] > 245 && pixels[i+1] > 245 && pixels[i+2] > 245 && pixels[i+3] > 245) return false;
  }
  return true;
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

async function testDemoGestures() {
  const canvas = get('portrait');
  const ctx = canvas.getContext('2d');
  const size = 1254;
  const scale = () => Math.min(canvas.clientWidth, canvas.clientHeight) / size;
  const clientX = x => canvas.clientWidth / 2 + (x - size / 2) * scale();
  const clientY = y => canvas.clientHeight / 2 + (y - size / 2) * scale();
  function touch(type, x, y, id = 6) {
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType: 'touch', isPrimary: id === 6, bubbles: true, cancelable: true,
      clientX: rect.left + clientX(x), clientY: rect.top + clientY(y),
      buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0
    }));
  }
  // Average a patch in device pixels. The demo's dark eye and pearl highlight
  // contrast with the skin under them even after fractional scaling.
  function blue(x, y) {
    const sx = canvas.width / canvas.clientWidth, sy = canvas.height / canvas.clientHeight;
    const radius = Math.max(2, Math.round(12 * scale() * sx));
    const patch = ctx.getImageData(Math.round(clientX(x) * sx) - radius,
      Math.round(clientY(y) * sy) - radius, radius * 2, radius * 2).data;
    let sum = 0;
    for (let i = 2; i < patch.length; i += 4) sum += patch[i];
    return sum / (patch.length / 4);
  }
  async function exportedPixels() {
    const output = draw(size, size);
    output.drawImage(await exportPng(size, size), 0, 0);
    await closeResult();
    return new Uint32Array(output.getImageData(0, 0, size, size).data.buffer);
  }

  get('fit').click();
  const eye = blue(500, 360), pearl = blue(896, 650);
  const eyeAt = x => Math.abs(blue(x, 360) - eye) < 24;
  const pearlAt = x => Math.abs(blue(x, 650) - pearl) < 24;
  const centered = () => eyeAt(500) && pearlAt(896) && !pearlAt(771) && get('undo').disabled;
  const original = await exportedPixels();
  touch('pointerdown', 610, 530);
  touch('pointerup', 610, 530);
  check(centered(), 'A stray touch on the face leaves the earring in place');
  touch('pointerdown', 610, 530);
  touch('pointermove', 485, 530);
  touch('pointerup', 485, 530);
  check(get('fit').textContent === '100%' && eyeAt(375) && !eyeAt(500) && pearlAt(771) &&
    !pearlAt(896) && get('undo').disabled, 'At 100%, dragging the face pans the portrait and earring together');
  const panned = await exportedPixels();
  check(original.every((value, i) => value === panned[i]), 'Panning leaves every exported pixel unchanged');
  touch('pointerdown',771,685);
  touch('pointermove',646,685);
  touch('pointerup',646,685);
  check(eyeAt(375) && pearlAt(646) && !get('undo').disabled,
    'A second drag hits the earring at its new screen position while the view stays panned');
  get('undo').click();
  get('recenter').click();
  check(centered(), 'Recenter restores the original view without an edit');

  touch('pointerdown',896,685);
  touch('pointermove',896+2/scale(),685);
  touch('pointerup',896+2/scale(),685);
  check(centered(), 'Two CSS pixels of finger jitter do not move jewelry or create history');

  touch('pointerdown', 896, 685);
  touch('pointermove', 771, 685);
  touch('pointerup', 771, 685);
  check(eyeAt(500) && pearlAt(771) && !pearlAt(896) && !get('undo').disabled,
    'Dragging the pearl moves only the earring and preserves the grab offset');
  get('undo').click();
  check(centered(), 'One undo restores the earring');
  touch('pointerdown', 896, 685);
  touch('pointermove', 771, 685);
  touch('pointercancel', 771, 685);
  check(centered(), 'A cancelled drag restores the pearl without recording an edit');

  touch('pointerdown', 896, 685);
  touch('pointermove', 830, 685);
  touch('pointerdown', 490, 685, 7);
  touch('pointermove', 310, 685, 7);
  touch('pointerup', 310, 685, 7);
  touch('pointerup', 830, 685);
  const zoomed = parseInt(get('fit').textContent, 10) > 100;
  get('fit').click();
  check(zoomed && centered(), 'A pinch starting on the pearl zooms without moving it');

  frame.contentDocument.querySelector('[data-tab="adjust"]').click();
  get('place').click();
  touch('pointerdown',610,530);
  touch('pointermove',485,530);
  touch('pointerup',485,530);
  check(eyeAt(375) && pearlAt(771) && get('place').getAttribute('aria-pressed')==='true',
    'Dragging during tap placement pans without consuming the pending tap');
  get('recenter').click();
  touch('pointerdown',771,559);
  touch('pointerup',771,559);
  check(eyeAt(500) && pearlAt(771) && !get('export').disabled,
    'Explicit tap placement moves just the selected earring');
  get('undo').click();
  frame.contentDocument.querySelector('[data-tab="styles"]').click();
  check(centered(), 'Tap placement is undoable');
}

// Start with a real portrait and a known old piece. A small replacement
// cannot cover the lower pearl. Check that the automatic repair removes it,
// that the old image can be restored, and that the rest of the face is exact.
async function replacement(demo) {
  const {width,height}=demo.canvas;
  const sheet=new Image();
  sheet.src='../studio/assets/collection.webp';
  await sheet.decode();
  const old=draw(width,height);
  old.drawImage(demo.canvas,0,0);
  const f=.46;
  old.drawImage(sheet,161,6,214,499,896-108*f,559-95*f,214*f,499*f);
  const complex=new URLSearchParams(location.search).has('ai');
  const stud=complex ? patternedScene() : draw(320,320);
  stud.drawImage(sheet,131,628,275,267,complex ? 152:22,complex ? 166:26,275,267);
  await upload('photoFile',await png(old),await png(stud));
  if (complex) check(get('addProduct').textContent.includes('AI') && get('autoFit').checked,
    'A textured stud photo and a portrait wearing a pearl require only the two uploads');
  check(ready() && get('cleanOld').checked && !get('autoLabel').hidden,
    'An existing drop is recognized and removed automatically');
  const result=draw(width,height);
  result.drawImage(await exportPng(width,height),0,0);
  await closeResult();
  if (new URLSearchParams(location.search).has('lama')) {
    check(!get('lamaRun').hidden && !get('lamaRun').disabled, 'Local enhancement is available after detection');
    get('lamaRun').click();
    check(!get('lamaCancel').hidden && get('export').disabled, 'Long-running repair can be cancelled');
    get('lamaCancel').click();
    check(!get('export').disabled && !get('lamaRun').hidden, 'Cancellation leaves the standard repair usable');
    get('lamaRun').click();
    await waitFor(() => get('lamaCancel').hidden, 'Local inpainting');
    check(get('lamaEnhanced').getAttribute('aria-pressed') === 'true',
      'Real model selects the enhanced patch. ' + get('lamaStatus').textContent);
    const enhanced=draw(width,height);
    enhanced.drawImage(await exportPng(width,height),0,0);
    await closeResult();
    const base=old.getImageData(0,0,width,height).data;
    const normal=result.getImageData(0,0,width,height).data;
    const neural=enhanced.getImageData(0,0,width,height).data;
    const truth=demo.getImageData(0,0,width,height).data;
    let delta=0, before=0, after=0, standard=0;
    for (let y=0,i=0;y<height;y++) for (let x=0;x<width;x++,i+=4) {
      for (let c=i;c<i+3;c++) {
        if (x<817 || x>980 || y<476 || y>769) {
          if (neural[c]!==base[c]) throw Error('LaMa escaped the repair area');
        }
        if (normal[c]!==neural[c]) delta++;
        if (x<854 || x>940 || y<646 || y>733) continue;
        before+=Math.abs(base[c]-truth[c]);
        standard+=Math.abs(normal[c]-truth[c]);
        after+=Math.abs(neural[c]-truth[c]);
      }
    }
    check(delta>100 && after<before*.65, 'LaMa reduces held-out pearl error by '+
      Math.round(100*(1-after/before))+'%, standard by '+Math.round(100*(1-standard/before))+'%');
    get('lamaStandard').click();
    const restored=draw(width,height);
    restored.drawImage(await exportPng(width,height),0,0);
    await closeResult();
    check(restored.getImageData(0,0,width,height).data.every((v,i)=>v===normal[i]),
      'Standard mode restores the exact pre-enhancement PNG pixels');
  }
  const unrepaired=draw(width,height);
  get('cleanOld').click();
  unrepaired.drawImage(await exportPng(width,height),0,0);
  await closeResult();
  // Leave a small comparison on the development test page for visual QA.
  const figures=document.createElement('div');
  figures.style.cssText='display:flex;gap:12px;flex-wrap:wrap;margin:1rem 0';
  for (const [title,source] of [['Original drop',old],['Replacement',result],['Repair disabled',unrepaired],['Bare ear reference',demo]]) {
    const card=document.createElement('div');
    const crop=draw(215,350);
    crop.drawImage(source.canvas,785,446,215,350,0,0,215,350);
    crop.canvas.style.display='block';
    card.append(title,crop.canvas);
    figures.append(card);
  }
  heading.after(figures);
  const base=old.getImageData(0,0,width,height).data;
  const on=result.getImageData(0,0,width,height).data;
  const off=unrepaired.getImageData(0,0,width,height).data;
  const reference=demo.getImageData(0,0,width,height).data;
  let originalError=0, repairedError=0;
  for (let y=0,i=0;y<height;y++) {
    for (let x=0;x<width;x++,i+=4) {
      if (x<817 || x>980 || y<476 || y>769) {
        for (let c=i;c<i+3;c++) if (base[c]!==on[c]) throw Error('Repair escaped test area');
      }
      if (x<854 || x>940 || y<646 || y>733) continue;
      for (let c=i;c<i+3;c++) {
        if (base[c]!==off[c]) throw Error('Turning off the repair must restore the pearl');
        originalError+=Math.abs(base[c]-reference[c]);
        repairedError+=Math.abs(on[c]-reference[c]);
      }
    }
  }
  const reduction=Math.round(100*(1-repairedError/originalError));
  check(reduction>35, 'Automatic removal reduces old pearl error by '+reduction+'%');
  check(true,'Untouched face pixels match exactly and disabling repair restores the old drop');
  get('undo').click();
  check(get('cleanOld').checked,'Undo restores the automatic repair');
  get('reviewOld').click();
  check(get('showBrush').checked,'Automatic repair is reviewable with the manual brush');
  get('done').click();
}

function patternedScene() {
  const scene=draw(580,600);
  const bg=scene.createLinearGradient(0,0,580,600);
  bg.addColorStop(0,'#263544');
  bg.addColorStop(.38,'#726782');
  bg.addColorStop(.65,'#3c6a78');
  bg.addColorStop(1,'#193947');
  scene.fillStyle=bg;
  scene.fillRect(0,0,580,600);
  for (let x=-500;x<620;x+=40) {
    scene.strokeStyle='rgba(225,202,219,0.19)';
    scene.lineWidth=10;
    scene.beginPath();
    scene.moveTo(x,0); scene.lineTo(x+450,600);
    scene.stroke();
  }
  return scene;
}

async function jpegCatalog() {
  const collection = new Image();
  collection.src='../studio/assets/collection.webp';
  await collection.decode();
  const designs = [
    ['pearl', 161,6,214,499],['hoop',603,42,316,414],
    ['emerald',1136,31,255,456],['diamond',131,628,275,267],
    ['chains',688,504,158,510],['flower',1063,554,403,381]
  ];
  for (const background of ['#ffffff','#312c36','#e4b194']) {
    for (const [name,x,y,w,h] of designs) {
      const width=w+154, height=h+100;
      const photo=draw(width,height);
      photo.drawImage(collection,x,y,w,h,77,50,w,h);
      const reference=photo.getImageData(0,0,width,height).data;
      photo.globalCompositeOperation='destination-over';
      photo.fillStyle=background;
      photo.fillRect(0,0,width,height);
      const jpeg=await new Promise(resolve=>photo.canvas.toBlob(resolve,'image/jpeg',.8));
      const image=new Image();
      image.src=URL.createObjectURL(jpeg);
      await image.decode();
      photo.globalCompositeOperation='copy';
      photo.drawImage(image,0,0);
      URL.revokeObjectURL(image.src);
      const source=photo.getImageData(0,0,width,height);
      const cut=frame.contentWindow.TryCutout.isolate(source);
      let hit=0, total=0;
      for (let i=3;i<reference.length;i+=4) {
        const a=cut?.data[i] || 0;
        hit+=Math.min(a,reference[i]);
        total+=Math.max(a,reference[i]);
      }
      const iou=hit/total;
      check(iou >= (name==='chains' ? .84 : .90) && !cut?.splitX,
        name+' JPEG on '+background+' has alpha IoU '+iou.toFixed(3));
    }
  }
}

async function testSegmentation() {
  const collection=new Image();
  collection.src='../studio/assets/collection.webp';
  await collection.decode();
  const scene=patternedScene();
  scene.drawImage(collection,161,6,214,499,183,50,214,499);
  await upload('productFile', await png(scene));
  check(phase()==='ready' && get('addProduct').textContent.includes('AI'),
    'The local segmentation model isolates a pendant on a striped multicolor background');
  const thumbnail=get('custom').querySelector('canvas');
  check(thumbnail.height>410 && thumbnail.width>120 && thumbnail.width<280,
    'The AI cutout is cropped around the product');
  const examples=document.createElement('div');
  examples.style.cssText='display:flex;gap:16px;align-items:center';
  const source=draw(290,300), masked=draw(290,300);
  source.drawImage(scene.canvas,0,0,290,300);
  masked.fillStyle='#f4efea';
  masked.fillRect(0,0,290,300);
  const ratio=250/thumbnail.height;
  masked.drawImage(thumbnail,145-thumbnail.width*ratio/2,25,thumbnail.width*ratio,250);
  examples.append(source.canvas,masked.canvas);
  heading.after(examples);
  // Compare the unpremultiplied product, including RGB on fine translucent edges.
  const before=get('custom').current;
  const pixels=before.image.data.slice();
  get('custom').querySelector('button.plain').click();
  check(get('productBox').open && get('removeBG').checked,'The model result can be manually refined');
  get('useProduct').click();
  await waitFor(()=>ready() && !get('productBox').open && get('custom').current!==before,'accept AI cutout');
  const after=get('custom').current;
  check(before.anchorX===after.anchorX && before.anchorY===after.anchorY &&
    before.image.width===after.image.width && before.image.height===after.image.height &&
    pixels.every((v,i)=>after.image.data[i]===v),
    'Reopening and applying an AI cutout preserves all RGBA values and its attachment point');
}

async function testChandelier() {
  const ctx=draw(460,510);
  ctx.fillStyle='white';
  ctx.fillRect(0,0,460,510);
  for (const x of [130,330]) {
    ctx.fillStyle='#d4b274';
    ctx.fillRect(x-68,76,136,44);
    for (const u of [-54,0,54]) {
      const y=u ? 370 : 440;
      ctx.fillRect(x+u-2,120,4,y-120);
      ctx.fillRect(x+u-10,y,20,20);
    }
    ctx.fillStyle='#8d1433';
    ctx.fillRect(x-13,40,26,36);
    ctx.fillStyle=x<200 ? '#428236':'#8c4b8d';
    ctx.fillRect(x-7,443,14,14);
  }
  const jpeg=await new Promise(resolve=>ctx.canvas.toBlob(resolve,'image/jpeg',.92));
  await upload('productFile',jpeg);
  const canvas=get('custom').querySelector('canvas');
  check(ready() && get('addProduct').textContent.includes('一对') && canvas && canvas.width<180,
    'A light studio JPEG separates into two three-strand pendants');
  const raw=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
  const alpha=x=>raw.data[(Math.floor(raw.height*.56)*raw.width+Math.round(raw.width/2+x))*4+3];
  check([-54,0,54].every(x=>alpha(x)>150) && [-27,27].every(x=>!alpha(x)),
    'The product has three visible strands with clear space between them');
  const before=raw.data;
  get('autoFit').click();
  get('autoFit').click();
  get('custom').querySelector('button.plain').click();
  await waitFor(()=>get('productBox').open,'pendant editor');
  get('useProduct').click();
  await waitFor(()=>!get('productBox').open && ready(),'pendant replay');
  const next=get('custom').querySelector('canvas');
  const after=next.getContext('2d').getImageData(0,0,next.width,next.height).data;
  check(before.length===after.length && before.every((v,i)=>after[i]===v),
    'Replaying the matte and toggling the light never bakes a tint into the product');
  if (new URLSearchParams(location.search).has('ai')) {
    const mate=get('custom').current.mate;
    get('custom').querySelector('button.plain').click();
    get('aiCut').click();
    await waitFor(()=>!get('aiCut').disabled,'refine the left pendant');
    get('useProduct').click();
    await waitFor(()=>!get('productBox').open && ready(),'accept the refined pendant');
    const refined=get('custom').current;
    check(mate && refined.editState.aiMask && refined.mate===mate,
      'Refining the left earring with AI retains the original right earring');
  }
}

async function run() {
  await waitFor(ready, 'sample');
  await testDemoGestures();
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
  await closeResult();

  const demo = draw(sample.naturalWidth, sample.naturalHeight);
  demo.drawImage(sample, 0, 0);
  const [portrait, white, transparent] = await Promise.all([
    png(demo), productFixture(true), productFixture(false)
  ]);
  await upload('photoFile', portrait, white);
  await checkAutomatic(demo, false, 'Portrait then white-background product');
  check(!get('cleanOld').checked, 'No repair is applied to the bare sample ear');
  // Use the manual fallback before face detection resolves. Its placement
  // must remain stable if the detector completes after the manual choice.
  sendFile('photoFile', portrait);
  await new Promise(resolve=>{
    const watcher=new MutationObserver(()=>{
      if (idle()) { watcher.disconnect(); resolve(); }
    });
    watcher.observe(get('busy'),{attributes:true,attributeFilter:['hidden']});
  });
  tap(320,440,demo.canvas.width,demo.canvas.height);
  await waitFor(ready,'early manual placement');
  const manual=await exportPng(demo.canvas.width,demo.canvas.height);
  const manualCrop=draw(130,200);
  manualCrop.drawImage(manual,255,425,130,200,0,0,130,200);
  const manualPixels=manualCrop.getImageData(0,0,130,200).data;
  let manualRed=0;
  for (let i=0;i<manualPixels.length;i+=4) {
    if (manualPixels[i]>195 && manualPixels[i+1]<50 && manualPixels[i+2]<90) manualRed++;
  }
  check(manualRed>100,'A late model result cannot displace a manual choice');
  await closeResult();

  const mirrored = draw(sample.naturalWidth, sample.naturalHeight);
  mirrored.translate(sample.naturalWidth, 0);
  mirrored.scale(-1, 1);
  mirrored.drawImage(sample, 0, 0);
  await upload('photoFile', await png(mirrored));
  await checkAutomatic(mirrored, true, 'Replacing only the portrait');

  // Start product-first from a fresh page with no previously uploaded photos.
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
  frame.contentWindow.location.reload();
  await loaded;
  await waitFor(() => ready() && phase() === 'demo', 'fresh sample');
  await upload('productFile', transparent);
  check(!get('custom').hidden && phase() !== 'ready', 'A transparent earring can be chosen first');
  await upload('photoFile', portrait);
  await checkAutomatic(demo, false, 'Transparent product then portrait');
  check(get('autoFit').checked,'Lighting and pose adaptation start enabled');
  const fit=['light','warmth','angle','perspective'].map(id=>get(id).valueAsNumber);
  get('autoFit').click();
  check(['light','warmth','angle','perspective'].every((id,i)=>get(id).valueAsNumber===[100,0,0,100][i]),
    'Disabling scene matching resets photometric and perspective adjustments');
  get('autoFit').click();
  check(['light','warmth','angle','perspective'].every((id,i)=>get(id).valueAsNumber===fit[i]),
    'Re-enabling scene matching restores the same appearance');
  await testChandelier();
  if (new URLSearchParams(location.search).has('ai')) await testSegmentation();

  get('focus').click();
  check(get('fit').textContent !== '100%', 'Zoom in on the selected ear');
  get('focus').click();
  get('addSide').click();
  tap(350, 550, sample.naturalWidth, sample.naturalHeight);
  check(!get('pair').hidden, 'A second piece is placed');
  if (!get('linked').checked) get('linked').click();
  adjust('warmth', 23);
  get('first').click();
  check(get('warmth').valueAsNumber === 23, 'Both earrings share linked tone adjustments');
  get('remove').click();
  const savedAngle = get('angle').valueAsNumber;
  get('looks').click();
  get('keepLook').click();
  get('looksBox').close();
  await new Promise(resolve=>setTimeout(resolve,50));
  adjust('angle', -21);
  get('looks').click();
  get('lookList').querySelector('button').click();
  check(get('angle').valueAsNumber === savedAngle, 'Comparison restores a saved look');

  await replacement(demo);

  const w = 480, h = 400, x = 144, y = 152;
  const photo = draw(w, h);
  photo.fillStyle = '#2d5268';
  photo.fillRect(0, 0, w, h);
  await upload('photoFile', await png(photo));
  check(phase() === 'manual' && get('export').disabled, 'A uniform photo has no automatic placement');
  tap(x, y, w, h);
  await waitFor(ready, 'manual placement');
  check(phase() === 'ready', 'One tap resolves a missed ear detection');

  photo.fillStyle = '#9ba7ad';
  for (let i = 0; i < w; i += 13) photo.fillRect(i, 0, 5, h);
  const base = new Uint32Array(photo.getImageData(0, 0, w, h).data.buffer);
  await upload('photoFile', await png(photo));
  tap(x, y, w, h);
  await waitFor(ready, 'portrait tap');

  const blank = draw(120, 200);
  blank.fillStyle = 'white';
  blank.fillRect(0, 0, 120, 200);
  await upload('productFile', await png(blank));
  check(phase() === 'cutout' && !get('manualCutout').hidden && get('export').disabled &&
    noWhiteRectangle(), 'An empty product cannot paste a rectangle or export the previous design');
  get('manualCutout').click();
  await waitFor(() => get('productBox').open, 'manual cutout');
  get('productBox').querySelector('[data-close]').click();
  await waitFor(() => !get('productBox').open && idle(), 'cancel manual cutout');
  check(get('export').disabled, 'Cancelling a failed cutout keeps export blocked');
  await upload('productFile', white);
  check(phase() === 'ready' && ready() && get('manualCutout').hidden,
    'A valid replacement restores automatic try-on without the cutout dialog');
  get('custom').querySelector('button.plain').click();
  await waitFor(() => get('productBox').open && !get('useProduct').disabled, 'optional cutout editor');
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
    await waitFor(()=>frame.contentWindow.TryCutout && get('flow'),'editor scripts');
    await jpegCatalog();
    await run();
    document.body.dataset.status = 'pass';
    heading.textContent = 'PASS — browser smoke test';
  } catch (error) {
    document.body.dataset.status = 'fail';
    heading.textContent = 'FAIL — ' + error.message;
    console.error(error);
  }
});
