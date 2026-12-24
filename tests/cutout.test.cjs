const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { extract, analyze, selectRegion, applyRegion } = require('../studio/cutout.js');

const white = [255, 255, 255, 255];
const clear = [10, 100, 90, 0];
const gold = [235, 175, 65, 255];

function fixture(width, height, background = white) {
  const data = new Uint8ClampedArray(width * height * 4);
  function rect(x, y, w, h, color) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) data.set(color, (row * width + col) * 4);
    }
    return image;
  }
  const image = { width, height, data, rect };
  return rect(0, 0, width, height, background);
}

function at(image, x, y) {
  const start = (y * image.width + x) * 4;
  return Array.from(image.data.subarray(start, start + 4));
}

test('classic script defines the same public API in a browser global', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../studio/cutout.js'), 'utf8'), sandbox);
  assert.deepEqual(Object.keys(sandbox.TryCutout).sort(),
    ['analyze', 'applyRegion', 'extract', 'insetPhoto', 'isolate', 'needsModel', 'selectRegion']);
});

test('white holes survive inside the jewelry and thin gold chains stay intact', () => {
  const source = fixture(40, 55).rect(10, 5, 21, 11, gold)
    .rect(12, 7, 17, 7, white).rect(10, 16, 1, 31, gold)
    .rect(20, 16, 1, 33, gold).rect(30, 16, 1, 31, gold);
  const cut = extract(source);
  assert.equal(cut.removed, true);
  assert.deepEqual(cut.background, [255, 255, 255]);
  assert.deepEqual(cut.bounds, { x: 10, y: 5, width: 21, height: 44 });
  assert.equal(cut.splitX, null);
  assert.equal(at(cut, 0, 0)[3], 0);
  assert.equal(at(cut, 20, 8)[3], 0);
  assert.equal(at(cut, 19, 30)[3], 0);
  assert.deepEqual(at(cut, 20, 30), gold);
  assert.deepEqual(at(source, 20, 8), white);
  assert.deepEqual(at(cut, Math.floor(cut.anchorX), Math.floor(cut.anchorY)), gold);
});

test('source alpha is preserved in Auto, including colored pixels under zero alpha', () => {
  const source = fixture(28, 20, clear).rect(4, 5, 9, 9, white).rect(4, 4, 1, 1, [25, 92, 3, 62]);
  const cut = extract(source);
  assert.equal(cut.removed, false);
  assert.deepEqual(cut.data, source.data);
  assert.notEqual(cut.data, source.data);
  assert.deepEqual(cut.bounds, { x: 4, y: 4, width: 9, height: 10 });
});

test('a colored background can be removed automatically or from an explicit sample', () => {
  const teal = [28, 106, 120, 255];
  const source = fixture(60, 60, teal).rect(21, 11, 15, 30, gold);
  const auto = extract(source);
  assert.equal(auto.removed, true);
  assert.equal(at(auto, 2, 2)[3], 0);
  assert.deepEqual(at(auto, 26, 15), gold);
  source.rect(0, 0, 30, 60, white);
  const cluttered = extract(source);
  assert.equal(cluttered.removed, false);
  assert.deepEqual(cluttered.data, source.data);
  const picked = extract(source, { mode: 'remove', sample: teal.slice(0, 3) });
  assert.equal(at(picked, 55, 44)[3], 0);
  assert.deepEqual(at(picked, 0, 0), white);
  assert.deepEqual(at(picked, 33, 20), gold);
  assert.deepEqual(extract(source, { mode: 'keep' }).data, source.data);
});

test('feathered gold edges have no white halo when placed on dark surfaces', () => {
  const source = fixture(30, 40).rect(12, 10, 6, 20, gold).rect(11, 10, 1, 20, [245, 215, 160, 255]);
  const cut = extract(source);
  const [r, g, b, a] = at(cut, 11, 16);
  assert.ok(Math.abs(a - 127.5) <= 1);
  assert.ok(Math.abs(r - gold[0]) <= 1 && Math.abs(g - gold[1]) <= 1 && Math.abs(b - gold[2]) <= 1);
});

test('small tinted metal highlights remain while exact white gaps are transparent', () => {
  const source = fixture(20, 20).rect(3, 3, 14, 14, gold)
    .rect(7, 7, 1, 1, [254, 251, 249, 255]).rect(12, 12, 1, 1, white);
  const cut = extract(source);
  assert.deepEqual(at(cut, 7, 7), [254, 251, 249, 255]);
  assert.equal(at(cut, 12, 12)[3], 0);
});

test('paired earrings split at their empty column gap and each hook can be reanalyzed', () => {
  const source = fixture(58, 55).rect(5, 4, 7, 7, gold).rect(8, 11, 1, 38, gold)
    .rect(39, 5, 7, 7, gold).rect(42, 12, 1, 38, gold);
  const cut = extract(source);
  assert.ok(cut.splitX >= 24 && cut.splitX <= 26);
  source.rect(30, 0, 28, 55, white);
  const left = analyze(extract(source));
  assert.equal(left.splitX, null);
  assert.equal(left.anchorX, 8.5);
  assert.ok(left.anchorY >= 6 && left.anchorY < 9);
});

test('a stray pixel does not move the mount away from the stud', () => {
  const source = fixture(160, 160, clear).rect(18, 35, 15, 15, gold)
    .rect(25, 50, 1, 100, gold).rect(155, 1, 1, 1, gold);
  const result = analyze(source);
  assert.equal(result.splitX, null);
  assert.equal(result.anchorX, 25.5);
  assert.equal(result.anchorY, 42.5);
  assert.equal(result.bounds.y, 1);
});

test('unrelated objects at opposite heights do not trigger a pair suggestion', () => {
  const source = fixture(50, 40, clear).rect(6, 3, 9, 9, gold).rect(37, 28, 9, 9, gold);
  assert.equal(analyze(source).splitX, null);
});

test('strength increases removal monotonically for backgrounds near white', () => {
  const source = fixture(20, 20).rect(6, 4, 8, 8, gold).rect(3, 3, 1, 7, [228, 228, 228, 255]);
  const alpha = strength => at(extract(source, { strength }), 3, 4)[3];
  assert.ok(alpha(8) > alpha(32));
  assert.ok(alpha(32) > alpha(75));
  assert.equal(alpha(75), 0);
});

test('empty, tiny, and uniform inputs are safe, including full manual erasure', () => {
  const source = fixture(4, 4);
  assert.equal(extract(source).removed, false);
  assert.equal(extract(source, { mode: 'remove' }).bounds, null);
  assert.equal(analyze(fixture(1, 1, clear)).bounds, null);
  assert.deepEqual(analyze(fixture(1, 1)).bounds, { x: 0, y: 0, width: 1, height: 1 });
  assert.throws(() => extract({ width: 1, height: 1, data: [] }), TypeError);
});

test('local deletion removes only the tapped background, leaving enclosed holes untouched', () => {
  const source = fixture(21, 17).rect(4, 4, 13, 9, gold).rect(5, 5, 11, 7, white);
  const original = source.data.slice();
  const cut = extract(source, { mode: 'keep' });
  const outer = selectRegion(source, { x: 1.4, y: 2.8 });
  assert.equal(outer.count, 21 * 17 - 13 * 9);
  assert.equal(applyRegion(source, cut, outer, false), outer.count);
  assert.equal(at(cut, 0, 0)[3], 0);
  assert.deepEqual(at(cut, 4, 4), gold);
  assert.deepEqual(at(cut, 5, 5), white);
  const inner = selectRegion(source, { x: 5, y: 5 });
  assert.equal(applyRegion(source, cut, inner, false), 11 * 7);
  assert.equal(at(cut, 10, 7)[3], 0);
  assert.deepEqual(at(cut, 4, 4), gold);
  assert.deepEqual(source.data, original);
});

test('a yellow JPEG band on white paper is not a second layer of metal', () => {
  const image = fixture(64, 64).rect(15, 10, 10, 35, gold)
    .rect(14, 10, 1, 35, [255, 253, 217, 255]);
  const cut = extract(image);
  assert.equal(at(cut, 14, 22)[3], 0);
  assert.deepEqual(at(cut, 15, 22), gold);
});

test('a fine chain retains the same total coverage on and between pixel centers', () => {
  const image = fixture(80, 80).rect(24, 6, 28, 12, gold)
    .rect(29, 18, 1, 45, onPaper(gold, 0.8))
    .rect(41, 18, 2, 45, onPaper(gold, 0.4));
  const cut = extract(image);
  const first = at(cut, 29, 36)[3];
  const second = at(cut, 41, 36)[3] + at(cut, 42, 36)[3];
  assert.ok(Math.abs(first - 204) <= 3 && Math.abs(second - first) <= 3);
});

test('separate thin chains can belong to a matched pair without painting in the missing links', () => {
  const image = fixture(192, 160);
  for (const cx of [48, 144]) {
    image.rect(cx-15, 16, 31, 4, gold);
    for (const x of [cx-14, cx, cx+14]) {
      image.rect(x, 22, 1, 96, gold).rect(x-2, 118, 5, 6, gold);
    }
  }
  const pair = productEditor().automatic(image);
  assert.ok(pair?.left && pair.right);
  assert.equal(pair.left.image.width, 33);
  assert.equal(at(pair.left.image, 16, 4)[3], 0);
  assert.equal(at(pair.left.image, 16, 6)[3], 255);
});

test('a single-pixel diagonal gap and truly transparent pixels stop local selection', () => {
  const source = fixture(6, 4, clear).rect(0, 0, 2, 2, white)
    .rect(2, 2, 2, 2, white).rect(5, 2, 1, 2, white);
  assert.equal(selectRegion(source, { x: 1, y: 1, tolerance: 100 }).count, 4);
  assert.equal(selectRegion(source, { x: 2, y: 2, tolerance: 100 }).count, 4);
  assert.equal(selectRegion(source, { x: 4, y: 2 }), null);
  assert.equal(selectRegion(source, { x: 6, y: 2 }), null);
});

test('a region is clipped to its active half and restores the exact original RGBA values', () => {
  const tint = [197, 160, 93, 116];
  const source = fixture(37, 9, tint);
  const target = fixture(37, 9, clear);
  const saved = selectRegion(source, { x: 8, y: 3, area: { x: 8, y: 3, width: 18, height: 4 } });
  assert.equal(saved.count, 18 * 4);
  assert.equal(applyRegion(source, target, saved, true), saved.count);
  assert.deepEqual(at(target, 7, 5), clear);
  assert.deepEqual(at(target, 8, 3), tint);
  assert.deepEqual(at(target, 25, 6), tint);
  assert.deepEqual(at(target, 26, 6), clear);
  assert.deepEqual(at(target, 24, 7), clear);
  assert.equal(applyRegion(source, target, saved, true), 0);
  assert.equal(applyRegion(source, target, saved, false), saved.count);
  assert.equal(applyRegion(source, target, saved, true), saved.count);
  assert.deepEqual(at(target, 10, 3), tint);
  assert.throws(() => applyRegion(source, source, saved, false), TypeError);
});

test('edge and seed thresholds independently bound selection across shading and texture', () => {
  const gradient = fixture(15, 1);
  for (let x = 0; x < 15; x++) {
    const value = 235 - x * 5;
    gradient.rect(x, 0, 1, 1, [value, value, value, 255]);
  }
  // Adjacent changes of five are small, but the total drift must be bounded.
  assert.equal(selectRegion(gradient, { x: 0, y: 0, tolerance: 0 }).count, 1);
  assert.equal(selectRegion(gradient, { x: 0, y: 0, tolerance: 20 }).count, 7);
  assert.equal(selectRegion(gradient, { x: 0, y: 0, tolerance: 70 }).count, 15);
  // A sudden neutral edge is inside the seed range but above the step threshold.
  const wall = fixture(15, 1).rect(5, 0, 10, 1, [227, 227, 227, 255]);
  assert.equal(selectRegion(wall, { x: 0, y: 0, tolerance: 20 }).count, 5);
  assert.equal(selectRegion(wall, { x: 0, y: 0, tolerance: 70 }).count, 15);
});

test('large flat selections do not depend on the call stack', () => {
  const source = fixture(768, 512);
  const region = selectRegion(source, { x: 260, y: 220 });
  assert.equal(region.count, 768 * 512);
  assert.equal(region.mask.length, 768 * 512 / 8);
});

// Run the real product entry points and Apply handler without a display.
function productEditor(segment, locator = require('../studio/locator.js')) {
  const elements = {};
  const document = {
    getElementById(id) {
      if (!elements[id]) elements[id] = {
        classList: { remove() {} }, setAttribute() {}, validity: { badInput: false }
      };
      return elements[id];
    }
  };
  const dialog = document.getElementById('productBox');
  dialog.querySelectorAll = () => [];
  dialog.addEventListener = (event, fn) => { dialog[event + 'Handler'] = fn; };
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.closeHandler(); };
  let hooks;
  const Studio = {
    View: class {
      constructor(canvas, events) { hooks = events; }
      bind() {}
      draw() {}
      fit() {}
    },
    range() {},
    makeCanvas() {
      return { getContext: () => ({ createImageData: (w, h) => fixture(w, h, clear), putImageData() {} }) };
    }
  };
  const sandbox = { document, Studio, TrySegment: { segment }, TryCutout: require('../studio/cutout.js'),
    TrySubject: require('../studio/subject.js'), TryQuality: require('../studio/quality.js'),
    TryLocator: locator, Uint8ClampedArray };
  vm.runInNewContext(fs.readFileSync(require.resolve('../studio/product.js'), 'utf8'), sandbox);
  const { automatic, open } = sandbox.TryProduct;
  function reopen(source, product, point) {
    let result;
    open(source, next => { result = next; }, product.editState);
    if (point) {
      hooks.onStart(point);
      hooks.onEnd(point);
    }
    elements.useProduct.onclick();
    assert.equal(dialog.open, false);
    return result;
  }
  return { automatic, reopen, dialog, separate: sandbox.TryProduct.separate };
}

test('display cards trigger at most one crop and never serve as a fallback',async()=>{
  const source=fixture(400,400,[52,30,20,255]).rect(114,100,30,100,gold);
  const crop={x:80,y:75,width:100,height:180};
  for (const mode of ['good','no match','cancel','empty','clipped','second card','offline']) {
    let calls=0;
    const reasons=[];
    const ui=productEditor(async part=>{
      calls++;
      const result=fixture(part.width,part.height,clear);
      if (calls===1) return result.rect(58,62,284,276,gold);
      assert.equal(part.width,100);
      assert.equal(part.height,180);
      if (mode==='offline') throw Error('offline');
      if (mode==='empty') return result;
      if (mode==='second card') return result.rect(12,17,75,135,gold);
      return result.rect(mode==='clipped'?0:34,25,30,100,gold);
    },{locate:()=>mode==='no match'?null:crop});
    const task=ui.separate(source,()=>mode!=='cancel'||calls===1,reason=>reasons.push(reason));
    if (mode==='offline') await assert.rejects(task,/offline/);
    else {
      const pair=await task;
      if (mode==='good') {
        assert.ok(pair.localized && pair.review && !pair.right);
        assert.deepEqual(pair.left.editState.crop,crop);
        const replay=ui.reopen(source,pair.left);
        assert.deepEqual(replay.image.data,pair.left.image.data);
        assert.equal(replay.anchorY,pair.left.anchorY);
      } else assert.equal(pair,null,mode);
    }
    assert.equal(calls,mode==='no match'?1:2);
    assert.deepEqual(reasons,['backing']);
  }
});

test('large round studs are kept while comparable rectangular displays require a closer look',()=>{
  const Q=require('../studio/quality.js');
  const stud=fixture(240,240);
  for (let y=30;y<=210;y++) {
    const dx=Math.floor(Math.sqrt(90**2-(y-120)**2));
    stud.rect(120-dx,y,2*dx+1,1,gold);
  }
  assert.ok(productEditor().automatic(stud)?.left);
  const card=fixture(240,240,clear).rect(40,30,160,180,gold);
  assert.ok(Q.backing(Q.profile(card)));
  assert.ok(productEditor().automatic(card)?.left);
  assert.equal(productEditor().automatic(fixture(240,240).rect(40,30,160,180,gold)),null);
});

test('a nearby matching pair can exclude a distinctly colored prop on another row',()=>{
  const matte=fixture(400,400,clear).rect(107,145,55,90,gold).rect(237,145,55,90,gold);
  const source=fixture(400,400);
  const ui=productEditor();
  assert.equal(ui.automatic(source,matte.rect(310,316,51,66,gold)),null);
  const pair=ui.automatic(source,matte.rect(310,316,51,66,[20,93,89,255]));
  assert.ok(pair?.review && pair.left && pair.right);
  assert.equal(pair.right.image.width,55);
  assert.equal(pair.right.image.height,90);
});

test('repeated gaps on dark tinted cloth are cleared without removing the chains',()=>{
  const {openings}=require('../studio/quality.js');
  for (const backdrop of [[9,14,41,255],white]) {
    const source=fixture(256,256,backdrop);
    const matte=fixture(256,256,clear).rect(87,45,32,160,backdrop);
    for (const x of [87,96,105,114]) {
      source.rect(x,45,5,160,gold);
      matte.rect(x,45,5,160,gold);
    }
    const changed=openings(source,matte.data,new Uint8Array(256*256));
    assert.equal(changed,backdrop!==white);
    assert.equal(at(matte,93,120)[3],changed?0:255);
    assert.deepEqual(at(matte,96,120),gold);
  }
});

test('automatic extraction crops a white-background hoop, preserves the hole and skips stray dust', () => {
  const { automatic, reopen, dialog } = productEditor();
  const source = fixture(80, 70).rect(13, 10, 25, 35, gold).rect(15, 12, 21, 31, white)
    .rect(69, 1, 2, 1, gold).rect(2, 58, 1, 1, gold);
  const saved = source.data.slice();
  const { left, right } = automatic(source);
  assert.equal(right, null);
  assert.ok(!dialog.open);
  assert.equal(left.lengthMm, null);
  assert.equal(left.image.width, 25);
  assert.equal(left.image.height, 35);
  assert.deepEqual(at(left.image, 0, 0), gold);
  assert.equal(at(left.image, 12, 15)[3], 0);
  assert.deepEqual(at(left.image, Math.floor(left.anchorX), Math.floor(left.anchorY)), gold);
  assert.deepEqual(reopen(source, left), left);
  const changed = reopen(source, left, { x: 14.5, y: 24.5 });
  assert.equal(changed.anchorX, 1.5);
  assert.equal(changed.anchorY, 14.5);
  assert.deepEqual(changed.image.data, left.image.data);
  assert.deepEqual(source.data, saved);
});

test('automatic pairs retain their own colors, anchor coordinates and editable source halves', () => {
  const { automatic, reopen } = productEditor();
  const blue = [15, 95, 140, 255];
  const source = fixture(90, 64).rect(9, 4, 7, 7, gold).rect(12, 11, 1, 39, gold)
    .rect(65, 6, 9, 9, blue).rect(69, 15, 1, 36, blue).rect(80, 2, 1, 1, gold);
  const { left, right } = automatic(source);
  assert.equal(left.editState.half, 'left');
  assert.equal(right.editState.half, 'right');
  assert.equal(left.editState.split, right.editState.split);
  assert.equal(left.image.width, 7);
  assert.equal(left.image.height, 46);
  assert.equal(right.image.width, 9);
  assert.equal(right.image.height, 45);
  assert.equal(left.anchorX, 3.5);
  assert.equal(right.anchorX, 4.5);
  assert.deepEqual(at(left.image, 3, 5), gold);
  assert.deepEqual(at(right.image, 4, 5), blue);
  assert.deepEqual(reopen(source, left), left);
  assert.deepEqual(reopen(source, right), right);
});

test('a broad hoop mounts on its upper rim while a solid stud stays centered', () => {
  const { automatic } = productEditor();
  const source = fixture(90, 90, clear).rect(17, 18, 51, 51, gold);
  const stud = automatic(source).left;
  assert.equal(stud.anchorX, 25.5);
  assert.equal(stud.anchorY, 25.5);
  source.rect(21, 24, 43, 43, clear).rect(56, 13, 8, 5, gold);
  const hoop = automatic(source).left;
  assert.equal(hoop.anchorX, 25.5);
  assert.ok(hoop.anchorY >= 5 && hoop.anchorY < 11);
});

test('automatic transparent products retain their antialiasing, original colors and thin diagonal wires', () => {
  const { automatic, reopen } = productEditor();
  const source = fixture(80, 80, clear).rect(8, 7, 7, 7, white);
  const half = [232, 210, 190, 130];
  source.rect(7, 7, 1, 7, half);
  for (let j = 0; j < 42; j++) source.rect(15 + j, 14 + j, 1, 1, gold);
  const { left, right } = automatic(source);
  assert.equal(right, null);
  assert.equal(left.editState.remove, false);
  assert.deepEqual(at(left.image, 0, 2), half);
  assert.deepEqual(at(left.image, 4, 2), white);
  assert.deepEqual(at(left.image, 49, 48), gold);
  assert.deepEqual(reopen(source, left), left);
});

test('a smooth uneven backdrop is removed through openings and replays identically', () => {
  const { automatic, reopen } = productEditor();
  const source = fixture(120, 100);
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const tone = 154 + x * 0.55 + y * 0.17 + x * y * 0.001;
      source.rect(x, y, 1, 1, [tone, tone - 6, tone + 1, 255]);
    }
  }
  const hole = source.data.slice();
  source.rect(35, 10, 33, 62, gold);
  for (let y = 14; y < 68; y++) {
    const start = (y * source.width + 39) * 4;
    source.data.set(hole.subarray(start, start + 25 * 4), start);
  }
  const { left, right } = automatic(source);
  assert.equal(right, null);
  assert.equal(left.image.width, 33);
  assert.equal(left.image.height, 62);
  assert.equal(at(left.image, 14, 19)[3], 0);
  assert.deepEqual(at(left.image, 1, 1), gold);
  assert.deepEqual(reopen(source, left), left);
});

test('automatic mode refuses empty, rectangular, cluttered or ambiguous results', () => {
  const { automatic } = productEditor();
  const dark = [15, 20, 25, 255];
  const noisy = fixture(72, 48);
  for (let y = 0; y < noisy.height; y++) {
    for (let x = 0; x < noisy.width; x++) {
      if ((x + y) % 2) noisy.rect(x, y, 1, 1, dark);
    }
  }
  for (const source of [
    fixture(40, 40), fixture(40, 40, clear), fixture(40, 40, gold),
    fixture(40, 40).rect(14, 13, 1, 1, gold),
    fixture(40, 40, clear).rect(2, 2, 36, 36, gold),
    fixture(40, 40).rect(0, 0, 20, 40, dark).rect(17, 8, 6, 22, gold),
    fixture(60, 60).rect(4, 3, 13, 12, gold).rect(40, 38, 16, 18, gold),
    fixture(60, 60).rect(4, 3, 9, 40, gold).rect(24, 3, 9, 40, gold).rect(44, 3, 9, 40, gold),
    noisy
  ]) assert.equal(automatic(source), null);
});

test('AI cutout is optional on clean sources and persists as an editable alpha matte', () => {
  const {needsModel} = require('../studio/cutout.js');
  const {automatic,reopen} = productEditor();
  const clean = fixture(60,80).rect(17,15,16,47,gold);
  assert.equal(needsModel(clean,true),false);
  assert.equal(needsModel(fixture(50,50),false),false);
  const masked = fixture(60,80,clear).rect(17,15,16,47,gold).rect(16,29,1,2,[...gold.slice(0,3),130]);
  assert.equal(needsModel(masked,true),false);
  const scene = fixture(60,80).rect(0,0,30,80,[25,40,80,255]).rect(16,15,17,47,gold);
  assert.equal(needsModel(scene,false),true);
  for (let i=0;i<masked.data.length;i++) if (i%4!==3) masked.data[i]=scene.data[i];
  const {left} = automatic(scene,masked);
  assert.equal(at(left.image,0,14)[3],130);
  assert.deepEqual(at(left.image,5,8),gold);
  assert.deepEqual(reopen(scene,left),left);
});

function onPaper(ink, opacity, paper = white) {
  return [0, 1, 2].map(i => Math.round(ink[i] * opacity + paper[i] * (1 - opacity))).concat(255);
}

test('multi-pixel gold and ruby transitions lose their paper color before compositing on dark hair', () => {
  const stone = [144, 31, 55, 255];
  const paper = [249, 248, 245, 255];
  const source = fixture(100, 125, paper);
  const ramp = [0.14, 0.42, 0.77, 1];
  for (const [y, color] of [[16, stone], [46, gold]]) {
    source.rect(38, y, 25, 24, color);
    for (let x = 0; x < ramp.length; x++) source.rect(34 + x, y, 1, 24, onPaper(color, ramp[x], paper));
  }
  const cut = extract(source);
  for (const [y, color] of [[29, stone], [59, gold]]) {
    for (let x = 0; x < ramp.length; x++) {
      const rgba = at(cut, 34 + x, y);
      assert.ok(Math.abs(rgba[3] / 255 - ramp[x]) < 0.03, 'coverage at x=' + x + ' was ' + rgba[3]);
      for (let i = 0; i < 3; i++) {
        const actual = 14 + rgba[3] / 255 * (rgba[i] - 14);
        assert.ok(Math.abs(actual - (14 + ramp[x] * (color[i] - 14))) < 5, 'remove light edge contamination');
      }
    }
  }
});

test('paper shadows in a chandelier pair are clear while narrow gold strands and stones stay visible', () => {
  const { automatic, reopen } = productEditor();
  const ruby = [154, 26, 55, 255], shadow = [225, 225, 224, 255];
  const source = fixture(220, 190);
  source.rect(27, 28, 164, 124, shadow);
  for (const cx of [55, 161]) {
    source.rect(cx - 6, 10, 13, 13, gold).rect(cx - 4, 12, 9, 8, ruby)
      .rect(cx - 2, 23, 5, 8, gold).rect(cx - 22, 31, 45, 21, gold)
      .rect(cx - 19, 34, 16, 15, shadow).rect(cx + 4, 34, 16, 15, shadow);
    for (const dx of [-19, 0, 19]) {
      const end = dx ? 138 : 168;
      source.rect(cx + dx, 52, 1, end - 52, onPaper(gold, dx ? 0.58 : 1))
        .rect(cx + dx - 3, end, 7, 7, gold).rect(cx + dx - 1, end + 2, 3, 3, ruby);
    }
  }
  const original = source.data.slice();
  const pair = automatic(source);
  assert.ok(pair?.left && pair.right, 'shadows must not connect two earrings');
  for (const piece of [pair.left, pair.right]) {
    assert.equal(piece.image.width, 45);
    assert.equal(piece.image.height, 165);
    assert.deepEqual(at(piece.image, 22, 5), ruby);
    assert.equal(at(piece.image, 12, 30)[3], 0, 'open window');
    assert.equal(at(piece.image, 11, 87)[3], 0, 'gap between chains');
    assert.deepEqual(at(piece.image, 22, 87), gold);
    const thin = at(piece.image, 3, 87);
    assert.ok(Math.abs(thin[3] / 255 - 0.58) < 0.04, 'thin strand retains fractional opacity');
    assert.ok(Math.abs(thin[2] - gold[2]) < 6, 'no white fringe on the strand');
    assert.deepEqual(reopen(source, piece), piece);
  }
  assert.deepEqual(source.data, original);
});

test('A flared crown below the stud does not pull the piercing into the lattice',()=>{
  const source=fixture(160,390,clear)
    .rect(70,20,20,34,[131,41,59,255]).rect(36,54,88,42,gold)
    .rect(41,96,3,205,gold).rect(79,96,3,260,gold).rect(116,96,3,213,gold);
  const cut=analyze(source);
  assert.ok(Math.abs(cut.anchorX-80)<1);
  assert.ok(Math.abs(cut.anchorY-37)<4);
});

test('Repeated shaded openings are cleared while isolated pearls and color accents survive',()=>{
  const shadow=[170,172,174,255], ruby=[139,30,68,255], jade=[34,129,71,255];
  const source=fixture(400,400).rect(140,76,120,110,gold)
    .rect(197,50,16,26,ruby).rect(198,186,6,104,gold).rect(191,290,20,20,jade)
    .rect(192,310,18,19,shadow);
  for (let x=150;x<252;x+=22) for (let y=90;y<173;y+=23) source.rect(x,y,8,8,shadow);
  const cut=extract(source);
  assert.equal(at(cut,153,93)[3],0);
  assert.deepEqual(at(cut,204,65),ruby);
  assert.deepEqual(at(cut,202,297),jade);
  assert.deepEqual(at(cut,203,322),shadow);
  assert.equal(at(cut,201,250)[3],255);
  const pearl=fixture(240,240).rect(70,70,100,100,gold).rect(113,113,9,9,shadow);
  assert.deepEqual(at(extract(pearl),117,117),shadow);
});

test('a rectangular hoop is not a product photo with a frame', () => {
  const ruby = [219,25,63,255];
  const photo = fixture(120,200).rect(20,20,80,160,ruby).rect(36,36,48,128,white);
  const {left} = productEditor().automatic(photo);
  assert.deepEqual(at(left.image,8,8),ruby);
  assert.equal(at(left.image,40,80)[3],0);
});

test('AI uses the inner photo and returns an editable full-resolution selection', async () => {
  const photo=fixture(400,360).rect(50,40,300,280,[44,48,65,255]).rect(146,80,30,170,gold);
  const ui=productEditor(async part=>{
    assert.ok(part.width<300 && part.height<280);
    const output=fixture(part.width,part.height,clear);
    for (let i=0;i<part.data.length;i+=4) {
      if (part.data[i]===gold[0]) output.data.set(gold,i);
    }
    return output;
  });
  const {left}=await ui.separate(photo,()=>true);
  assert.equal(left.image.width,30);
  assert.equal(left.image.height,170);
  assert.equal(left.editState.aiMask[81*photo.width+147],255);
  assert.deepEqual(ui.reopen(photo,left),left);
});

test('a fragmented foreground can be retried locally, but never after cancellation', async () => {
  const source=fixture(500,400,[32,55,74,255]).rect(240,130,20,120,gold);
  let calls=0;
  const ui=productEditor(async part=>{
    calls++;
    const out=fixture(part.width,part.height,clear);
    if (part.width===500) return out.rect(240,130,20,20,gold).rect(241,230,19,20,gold);
    for (let i=0;i<out.data.length;i+=4) if (part.data[i]===235) out.data.set(gold,i);
    return out;
  });
  assert.equal(await ui.separate(source,()=>false),null);
  assert.equal(calls,1);
  const pair=await ui.separate(source,()=>true);
  assert.equal(calls,3);
  assert.equal(pair.left.image.height,120);
  assert.deepEqual(ui.reopen(source,pair.left),pair.left);
});

test('subject selection keeps matching earrings, soft edges and a separated drop while discarding a prop', () => {
  const {automatic,reopen}=productEditor();
  const image=fixture(320,280,[235,175,65,0]);
  for (const x of [95,193]) {
    image.rect(x,40,35,140,gold).rect(x+13,197,10,22,gold);
    image.rect(x-1,50,1,80,[235,175,65,20]);
  }
  image.rect(273,0,33,34,gold);
  const source=fixture(320,280,gold);
  const saved=image.data.slice();
  const pair=automatic(source,image);
  assert.ok(pair?.right && pair.review);
  for (const piece of [pair.left,pair.right]) {
    assert.equal(piece.image.width,36);
    assert.equal(piece.image.height,179);
    assert.equal(at(piece.image,0,15)[3],20);
    assert.equal(at(piece.image,15,150)[3],0);
    assert.equal(at(piece.image,15,170)[3],255);
    const reopened=reopen(source,piece);
    assert.ok(Buffer.from(piece.image.data).equals(Buffer.from(reopened.image.data)));
    assert.equal(reopened.anchorX,piece.anchorX);
  }
  assert.deepEqual(image.data,saved);
});

test('a balanced group of three plausible items does not silently become a pair',()=>{
  const source=fixture(300,220,white);
  const matte=fixture(300,220,clear);
  for (const x of [40,130,220]) matte.rect(x,50,38,130,gold);
  assert.equal(productEditor().automatic(source,matte),null);
});

test('a second view recovers a missing stud only when the original drop survives', async()=>{
  const source=fixture(300,300,[40,45,50,255]);
  source.rect(114,125,72,102,gold).rect(146,97,8,28,gold).rect(132,78,36,25,gold);
  for (const mode of ['good','cancel','fails','clipped','swapped']) {
    let calls=0;
    const ui=productEditor(async part=>{
      calls++;
      const out=fixture(part.width,part.height,clear);
      out.data.set(part.data);
      for (let i=3;i<out.data.length;i+=4) out.data[i]=0;
      if (calls===1) return out.rect(114,125,72,102,gold);
      if (mode==='fails') throw new Error('worker unavailable');
      if (mode==='swapped') return out.rect(40,20,30,55,gold);
      for (let i=0;i<out.data.length;i+=4) if (part.data[i]===gold[0]) out.data.set(gold,i);
      if (mode==='clipped') out.rect(Math.floor(part.width/2),0,2,40,gold);
      return out;
    });
    const pair=await ui.separate(source,()=>mode!=='cancel'||calls===1);
    assert.equal(calls,2);
    if (mode==='cancel') { assert.equal(pair,null); continue; }
    assert.equal(pair.left.image.height,mode==='good'?149:102,mode);
    const reopened=ui.reopen(source,pair.left);
    assert.ok(Buffer.from(pair.left.image.data).equals(Buffer.from(reopened.image.data)));
    assert.equal(reopened.anchorY,pair.left.anchorY);
  }
});
