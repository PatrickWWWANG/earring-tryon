'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { estimate } = require('../studio/fit.js');

function picture(w, h, paint) {
  const data = new Uint8ClampedArray(4*w*h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a=255] = typeof paint === 'function' ? paint(x, y) : paint;
      data.set([r, g, b, a], (y*w+x)*4);
    }
  }
  return { width:w, height:h, data };
}
const gray = y => [y, y, y];
const background = color => picture(160, 128, color);
const silver = {image:picture(24, 24, gray(185)), anchorX:12, anchorY:12, ratio:0.06};
const drop = {image:picture(16, 72, gray(185)), anchorX:8, anchorY:4, ratio:0.25};
const point = {x:80, y:64, faceWidth:100};
const neutral = {light:100, warmth:0, angle:0, widthScale:1};

test('Local exposure tracks opposite sides of a portrait and leaves input pixels untouched', () => {
  const base = background(x => gray(Math.round(30 + x*1.4)));
  const original = base.data.slice(), jewelry = silver.image.data.slice();
  const dim = estimate(base, {...point, x:32, side:-1}, silver);
  const lit = estimate(base, {...point, x:128, side:1}, silver);
  assert.ok(dim.light < 95 && lit.light > 105);
  assert.equal(dim.warmth, 0);
  assert.equal(lit.warmth, 0);
  assert.deepEqual(base.data, original);
  assert.deepEqual(silver.image.data, jewelry);
});

test('Near-neutral references guide warm and cool adjustments, colored surfaces are discounted', () => {
  const warm = background([217,197,176]), cool = background([176,197,217]);
  const positive = estimate(warm, point, silver).warmth;
  const negative = estimate(cool, point, silver).warmth;
  assert.ok(positive > 4 && positive <= 35);
  assert.ok(negative < -4 && negative >= -35);
  assert.ok(Math.abs(positive + negative) <= 1);
  for (const color of [[237,198,172], [220,184,152], [159,105,74], [81,46,24], [30,140,55]]) {
    assert.ok(Math.abs(estimate(background(color), point, silver).warmth) <= 2);
  }
  const enamel = {...silver, image:picture(24, 24, [219,25,63])};
  assert.equal(estimate(cool, point, enamel).warmth, 0);
});

test('A bright piercing and the old drop below it cannot drive the light estimate', () => {
  const photo = background((x, y) => x >= 76 && x <= 84 && y >= 62 ? [235,200,167] : gray(158));
  assert.deepEqual(estimate(photo, point, silver), neutral);
});

test('Adjustment respects existing product exposure and ignores transparent background RGB', () => {
  const portrait = background(gray(210));
  const shiny = {...silver, image:picture(24, 24, gray(249))};
  const dark = {...silver, image:picture(24, 24, gray(92))};
  assert.ok(estimate(portrait, point, shiny).light < estimate(portrait, point, dark).light);
  const hollow = color => ({...silver, image:picture(24, 24, (x, y) =>
    x >= 3 && x < 21 && y >= 3 && y < 21 ? [...color,0] : gray(185))});
  assert.deepEqual(estimate(portrait, point, hollow([0,255,0])),
    estimate(portrait, point, hollow(gray(255))));
});

test('Studs follow head roll, drops stay close to vertical and far ears narrow more', () => {
  const portrait = background(gray(158));
  const far = {...point, side:1, yaw:0.9, roll:19};
  const near = {...far, side:-1};
  const studFit = estimate(portrait, far, silver);
  const dropFit = estimate(portrait, far, drop);
  const nearFit = estimate(portrait, near, silver);
  assert.ok(studFit.angle > 8 && studFit.angle <= 14);
  assert.ok(Math.abs(dropFit.angle) <= 3);
  assert.ok(studFit.widthScale < nearFit.widthScale && nearFit.widthScale < 1);
  assert.ok(dropFit.widthScale > studFit.widthScale);
  const flipped = estimate(portrait, {...point, side:-1, yaw:-0.9, roll:-19}, silver);
  assert.equal(flipped.widthScale, studFit.widthScale);
  assert.equal(flipped.angle, -studFit.angle);
});

test('A sloped hanging product is straightened about the pin, respecting reflection', () => {
  const base = background(gray(158));
  const rod = {...drop, image:picture(30, 100, (x,y) =>
    Math.abs(x - 5 - 0.18*y) < 4 ? gray(185) : [0,0,0,0]), anchorX:6, anchorY:4};
  const correction = estimate(base, point, rod).angle;
  assert.ok(correction >= 5 && correction <= 10);
  assert.equal(estimate(base, {...point, mirror:true}, rod).angle, -correction);
  assert.equal(estimate(base, point, {...rod, anchorX:25}).angle, 0);
});

test('Manual positions can use light without landmarks and malformed input stays neutral', () => {
  const base = background(gray(55));
  const manual = estimate(base, {x:0, y:0}, silver);
  assert.ok(manual.light < 100);
  assert.equal(manual.angle, 0);
  assert.equal(manual.widthScale, 1);
  for (const bad of [null, {}, {x:-1,y:0}, {x:160,y:40}, {x:NaN,y:1}]) {
    assert.deepEqual(estimate(base, bad, silver), neutral);
  }
  assert.deepEqual(estimate(null, point, silver), neutral);
  assert.deepEqual(estimate(base, point, {}), neutral);
  assert.deepEqual(estimate(base, point, {image:picture(1,1,[255,255,255,0])}), neutral);
  for (const y of [0, 255]) {
    const result = estimate(picture(1,1,gray(y)), {x:0, y:0, yaw:9, roll:-80, side:1}, silver);
    assert.ok(Number.isInteger(result.light) && result.light >= 70 && result.light <= 125);
    assert.ok(Number.isInteger(result.angle) && Math.abs(result.angle) <= 14);
    assert.equal(result.widthScale, 0.75);
  }
});
