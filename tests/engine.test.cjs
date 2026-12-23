'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { render, repair, verify } = require('../studio/engine.js');

function raster(width, height, rgba = [20, 40, 90, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

function pixel(image, x, y) {
  const i = 4 * (image.width * y + x);
  return Array.from(image.data.subarray(i, i + 4));
}

function stroke(x, y, width, height, values) {
  const data = new Uint8Array(width * height).fill(255);
  if (values) data.set(values);
  return { x, y, width, height, data };
}

const black = [0, 0, 0, 255];
const red = [255, 0, 0, 255];
const gold = [240, 209, 117, 255];
const clear = [255, 255, 255, 0];
const layer = (image, props) => ({
  image, x: 1, y: 1, anchorX: 0, anchorY: 0, scale: 1, ...props
});

test('add leaves the portrait, image and transparent holes intact', () => {
  const base = raster(5, 3);
  const jewel = raster(3, 1, gold);
  jewel.data.set(clear, 4);
  const before = new Uint8ClampedArray(base.data);
  const originalJewel = new Uint8ClampedArray(jewel.data);
  const result = render(base, [layer(jewel)]);
  assert.deepEqual(result.allowed, Uint8Array.from([
    0, 0, 0, 0, 0,
    0, 1, 0, 1, 0,
    0, 0, 0, 0, 0
  ]));
  assert.equal(result.changedOnJewelry, 2);
  assert.equal(result.repairedPixels, 0);
  assert.deepEqual(pixel(result, 1, 1), gold);
  assert.deepEqual(pixel(result, 2, 1), pixel(base, 2, 1));
  assert.deepEqual(base.data, before);
  assert.deepEqual(jewel.data, originalJewel);
  assert.notEqual(base.data, result.data);
  assert.deepEqual(verify(base, result, result.allowed), {
    changedOutside: 0, changedInside: 2, maxDeltaOutside: 0
  });
  result.data[4 * 7 + 1] += 1;
  assert.deepEqual(verify(base, result, result.allowed), {
    changedOutside: 1, changedInside: 2, maxDeltaOutside: 1
  });
});

test('hiding a strand, soft alpha and soft occlusion leave independent footprints', () => {
  const base = raster(6, 3, black);
  const jewel = raster(4, 1, red);
  jewel.data[11] = 128;
  const hidden = stroke(2, 1, 3, 1, [255, 0, 127]);
  const result = render(base, [layer(jewel)], null, hidden);
  assert.deepEqual(pixel(result, 1, 1), red);
  assert.deepEqual(pixel(result, 2, 1), black);
  assert.equal(result.allowed[8], 0);
  assert.deepEqual(pixel(result, 3, 1), [188, 0, 0, 255]);
  assert.deepEqual(pixel(result, 4, 1), [188, 0, 0, 255]);
  assert.equal(result.changedOnJewelry, 3);
});

test('reducing transparent jewelry filters premultiplied channels without white halos', () => {
  const base = raster(5, 3, black);
  const jewel = raster(8, 8, clear);
  for (let y = 0; y < 8; y++) jewel.data.set(red, 4 * (y * 8 + 3));
  const result = render(base, [layer(jewel, { scale: 1 / 8 })]);
  assert.equal(result.changedOnJewelry, 1);
  assert.deepEqual(pixel(result, 1, 1), [99, 0, 0, 255]);
});

test('mirror, rotation and scale preserve the chosen hanging point', () => {
  const base = raster(14, 14, black);
  const jewel = raster(2, 1, gold);
  jewel.data.set(red, 4);
  const pos = { x: 6.5, y: 6.5, anchorX: 0.5, anchorY: 0.5 };
  const rotated = render(base, [layer(jewel, { ...pos, angle: 90 })]);
  assert.deepEqual(pixel(rotated, 6, 6), gold);
  assert.deepEqual(pixel(rotated, 6, 7), red);
  const mirrored = render(base, [layer(jewel, { ...pos, mirror: true, angle: 90 })]);
  assert.deepEqual(pixel(mirrored, 6, 6), gold);
  assert.deepEqual(pixel(mirrored, 6, 5), red);
  const enlarged = render(base, [layer(jewel, { ...pos, scale: 3 })]);
  assert.deepEqual(pixel(enlarged, 6, 6), gold);
  assert.deepEqual(pixel(enlarged, 9, 6), red);
  assert.equal(enlarged.changedOnJewelry, 18);
  const smaller = render(base, [layer(jewel, { ...pos, scale: 3 * 2 / 3 })]);
  assert.deepEqual(pixel(smaller, 6, 6), gold);
  assert.deepEqual(pixel(smaller, 8, 6), red);
});

test('subpixel offsets blend each edge, clipped placements never wrap rows', () => {
  const base = raster(4, 3, black);
  const jewel = raster(1, 1, red);
  const shifted = render(base, [layer(jewel, { x: 1.5 })]);
  assert.equal(shifted.changedOnJewelry, 2);
  assert.deepEqual(pixel(shifted, 1, 1), [188, 0, 0, 255]);
  assert.deepEqual(pixel(shifted, 2, 1), [188, 0, 0, 255]);
  const clipped = render(base, [layer(jewel, { x: -0.5, y: 0 })]);
  assert.equal(clipped.changedOnJewelry, 1);
  assert.equal(clipped.allowed[0], 1);
  const offscreen = render(base, [layer(jewel, { x: base.width })]);
  assert.equal(offscreen.changedOnJewelry, 0);
  assert.equal(offscreen.allowed.some(Boolean), false);
});

test('overlap reports only pixels that differ from the clean plate in the final image', () => {
  const base = raster(4, 3, black);
  const first = layer(raster(2, 1, red));
  const second = layer(raster(2, 1, black), { x: 2 });
  const result = render(base, [first, second]);
  assert.equal(result.changedOnJewelry, 1);
  assert.equal(result.allowed.reduce((n, val) => n + val, 0), 3);
  assert.equal(render(base, [second]).changedOnJewelry, 0);
  const dimmed = render(base, [{ ...first, brightness: 0.5 }]);
  assert.deepEqual(pixel(dimmed, 1, 1), [128, 0, 0, 255]);
});

test('repair reconstructs a gradient from neighboring colors and preserves unpainted skin', () => {
  const base = raster(9, 7);
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 9; x++) base.data.set([x * 10, y * 15, 55, 255], 4 * (y * 9 + x));
  }
  const clean = base.data.slice();
  for (let y = 2; y < 5; y++) {
    for (let x = 2; x < 6; x++) base.data.set(gold, 4 * (y * 9 + x));
  }
  const mask = stroke(0, 1, 8, 5);
  mask.data.fill(0);
  for (let y = 1; y <= 3; y++) mask.data.fill(255, y * 8 + 2, y * 8 + 6);
  const patch = repair(base, mask);
  assert.deepEqual([patch.x, patch.y, patch.width, patch.height], [2, 2, 4, 3]);
  const result = render(base, [], mask, null, patch);
  assert.equal(result.changedOnJewelry, 0);
  assert.equal(result.repairedPixels, 12);
  assert.deepEqual(result.data, clean);
  assert.equal(verify(base, result, result.allowed).changedOutside, 0);
  const sameAsClean = layer(raster(1, 1, [20, 30, 55, 255]), { x: 2, y: 2 });
  assert.equal(render(base, [sameAsClean], mask, null, patch).changedOnJewelry, 0);
  const visible = layer(raster(1, 1, gold), { x: 2, y: 2 });
  assert.equal(render(base, [visible], mask, null, patch).changedOnJewelry, 1);
});

test('repair uses the current mask and portrait even when a stale preview is passed', () => {
  const base = raster(8, 6, black);
  base.data.set(red, (2 * 8 + 2) * 4);
  const mask = stroke(1, 2, 3, 1);
  const patch = repair(base, mask);
  mask.data[1] = 128;
  const result = render(base, [], mask, null, patch);
  assert.deepEqual(pixel(result, 2, 2), [127, 0, 0, 255]);
  mask.data[1] = 0;
  const sparse = render(base, [], mask, null, patch);
  assert.deepEqual(pixel(sparse, 2, 2), red);
  assert.equal(sparse.allowed[2 * 8 + 2], 0);
  mask.data[1] = 255;
  const otherBase = raster(8, 6, gold);
  const other = render(otherBase, [], mask, null, patch);
  assert.deepEqual(other.data, otherBase.data);
});

test('repair accepts clipped crops and rejects a mask with no donor pixels', () => {
  const base = raster(4, 4, gold);
  base.data.set(red, 0);
  const mask = stroke(-1, -1, 2, 2);
  const result = render(base, [], mask);
  assert.equal(result.repairedPixels, 1);
  assert.deepEqual(pixel(result, 0, 0), gold);
  assert.equal(repair(base, stroke(0, 1, 1, 1, [0])), null);
  assert.equal(repair(base, stroke(0, 4, 1, 1)), null);
  assert.throws(() => render(base, [], stroke(0, 0, 4, 4)), /涂满/);
});

test('verification compares all channels and rejects different dimensions or invalid masks', () => {
  const base = raster(3, 2, red);
  const result = render(base, []);
  result.data[3] = 128;
  result.data[4] = 0;
  result.data[5]++;
  assert.deepEqual(verify(base, result, result.allowed), {
    changedInside: 0, changedOutside: 2, maxDeltaOutside: 255
  });
  assert.throws(() => verify(base, raster(2, 3), result.allowed), /尺寸/);
  assert.throws(() => verify(base, result, new Uint8Array(1)), /尺寸/);
  assert.throws(() => verify(base, result, new Uint8Array(6).fill(255)), /蒙版/);
  assert.throws(() => render(base, [], stroke(0.5, 0, 1, 1)), /整数像素/);
  assert.throws(() => render(raster(3, 2, clear), []), /透明像素/);
  assert.throws(() => render(base, [layer(base, { scale: 0 })]), /参数/);
});

test('warmth is applied only to jewelry in source RGB before resampling', () => {
  const base = raster(5, 3);
  const jewel = raster(1, 1, [100, 100, 100, 255]);
  const warm = render(base, [layer(jewel, { brightness: 1.25, warmth: 50 })]);
  const cool = render(base, [layer(jewel, { warmth: -50 })]);
  assert.deepEqual(pixel(warm, 1, 1), [150, 125, 100, 255]);
  assert.deepEqual(pixel(cool, 1, 1), [80, 100, 120, 255]);
  assert.deepEqual(warm.allowed, cool.allowed);
  assert.equal(verify(base, warm, cool.allowed).changedOutside, 0);
  assert.throws(() => render(base, [layer(jewel, { warmth: 51 })]), /颜色/);
});

test('protection forbids coverage even with identical output and accepts complete occlusion', () => {
  const base = raster(5, 3, gold);
  const layers = [layer(raster(1, 1, gold))];
  const protect = stroke(1, 1, 1, 1, [1]);
  assert.throws(() => render(base, layers, null, null, null, protect), /保护区/);
  assert.throws(() => render(base, [], protect, null, null, protect), /保护区/);
  const hidden = render(base, layers, null, stroke(1, 1, 1, 1), null, protect);
  assert.equal(hidden.changedOnJewelry, 0);
  assert.equal(hidden.allowed[6], 0);
});

test('explicit zone rejects edits and repairs outside, and is copied before export', () => {
  const base = raster(5, 4, black);
  const jewel = layer(raster(2, 1, gold));
  const zone = stroke(1, 1, 2, 1);
  const saved = render(base, [jewel], null, null, null, null, zone);
  zone.data[1] = 0;
  assert.equal(saved.masks.zone.data[1], 255);
  assert.throws(() => render(base, [jewel], null, null, null, null, zone), /超出/);
  assert.throws(() => render(base, [], stroke(3, 1, 1, 1), null, null, null, zone), /超出/);
  assert.throws(() => render(base, [jewel], null, null, null, null, stroke(0, 0, 5, 4)), /整张/);
  assert.throws(() => render(base, [layer(base, { x: 0, y: 0 })]), /整张/);
});

test('automatic zone bounds do not span the face between two earrings', () => {
  const base = raster(15, 8);
  const jewel = raster(2, 1, red);
  const result = render(base, [layer(jewel), layer(jewel, { x: 12 })]);
  assert.deepEqual(result.masks.boxes, [
    { left: 1, top: 1, right: 2, bottom: 1 },
    { left: 12, top: 1, right: 13, bottom: 1 }
  ]);
});

test('repair favors donors along a sharp color boundary', () => {
  const base = raster(12, 12, black);
  for (let y = 0; y < 12; y++) {
    for (let x = 6; x < 12; x++) base.data.set([245, 226, 204, 255], (y * 12 + x) * 4);
    if (y >= 3 && y <= 8) base.data.set(red, (y * 12 + 5) * 4);
  }
  const result = render(base, [], stroke(5, 3, 1, 6));
  assert.ok(pixel(result, 5, 6)[0] < 4);
  assert.deepEqual(pixel(result, 6, 6), [245, 226, 204, 255]);
});

test('large sparse repairs preserve gradients and unpainted gaps', () => {
  const base = raster(80, 70);
  for (let y=0;y<70;y++) for (let x=0;x<80;x++) {
    base.data.set([x*2,y*3,x+y,255],4*(y*80+x));
  }
  const original = base.data.slice();
  const mask = stroke(0,0,80,70);
  mask.data.fill(0);
  for (let y=10;y<60;y++) for (let x=9;x<71;x++) {
    if (x>34 && x<47) continue;
    mask.data[y*80+x]=255;
    base.data.set(red,4*(y*80+x));
  }
  const result = render(base,[],mask);
  assert.deepEqual(result.data,original);
  assert.equal(verify(base,result,result.allowed).changedOutside,0);
});

test('foreshortening works about the mounting point with rotation and mirror', () => {
  const base = raster(48,48,black);
  const image = raster(8,4,gold);
  for (const angle of [0,90]) for (const mirror of [true,false]) {
    const props = {x:24,y:24,scale:4,widthScale:.75,mirror,angle,anchorX:2,anchorY:2};
    const result = render(base,[layer(image,props)]);
    const box = result.masks.boxes[0];
    const start=mirror ? 6:18;
    assert.deepEqual(box, angle===0
      ? {left:start,right:start+23,top:16,bottom:31}
      : {left:16,right:31,top:start,bottom:start+23});
    assert.deepEqual(pixel(result,24,24), gold);
    assert.equal(verify(base,result,result.allowed).changedOutside,0);
  }
  assert.throws(()=>render(base,[layer(image,{widthScale:0})]), /参数/);
});

test('large repairs borrow subtle texture without copying the old object or touching the rest', () => {
  const image = raster(112,64,[192,151,127,255]);
  const area = stroke(40,16,32,32);
  for (let y=16;y<48;y++) for (let x=4;x<36;x++) {
    const d=(x%4<2 ? 3:-3);
    image.data.set([192+d,151+d,127+d,255],4*(y*112+x));
  }
  for (let y=16;y<48;y++) for (let x=40;x<72;x++) {
    image.data.set(gold,4*(y*112+x));
  }
  const output=render(image,[],area);
  const values=new Set();
  for (let y=20;y<44;y++) for (let x=44;x<68;x++) {
    const [r,g,b]=pixel(output,x,y);
    assert.ok(Math.abs(g-151)<=4 && r-g===41 && g-b===24);
    values.add(g);
  }
  assert.ok(values.size>1);
  assert.equal(verify(image,output,output.allowed).changedOutside,0);
});

test('A red JPEG fringe on dark hair does not spread through the repaired drop', () => {
  const hair = [5, 3, 2, 255], fringe = [28, 3, 1, 255];
  const base = raster(32, 48, hair);
  for (let y = 6; y < 42; y++) for (let x = 8; x < 24; x++) {
    const inside = x >= 10 && x < 22 && y >= 8 && y < 40;
    base.data.set(inside ? gold : fringe, 4 * (y * base.width + x));
  }
  const result = render(base, [], stroke(10, 8, 12, 32));
  assert.deepEqual(pixel(result, 16, 24), hair);
  assert.deepEqual(pixel(result, 9, 24), fringe);
  assert.equal(verify(base, result, result.allowed).changedOutside, 0);
});
