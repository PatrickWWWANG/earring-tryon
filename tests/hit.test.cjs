'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {pick} = require('../studio/hit.js');

function piece(width, height, opacity = () => 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data[(y*width + x)*4 + 3] = opacity(x,y);
  }
  return {image:{width, height, data}, x:100, y:100, anchorX:width/2, anchorY:height/2, scale:1};
}
const stud = piece(4, 4);
const at = (x, y=100) => ({x,y});

test('Photo drags pass through the center, corners and empty pin of a large hoop', () => {
  const hoop = piece(100, 100, (x,y) =>
    Math.abs(Math.hypot(x+0.5-50, y+0.5-50) - 44) < 1.5 ? 255 : 0);
  for (const pointer of ['mouse', 'touch']) {
    assert.equal(pick([hoop], at(144), 1, null, pointer), 0);
    for (const p of [at(100), at(51,51), at(149,149), at(100,70)]) {
      assert.equal(pick([hoop], p, 1, null, pointer, 0), -1);
    }
    assert.equal(pick([piece(16,16, () => 0)], at(100), 1, null, pointer), -1);
  }
});

test('Small targets and narrow chains get a limited CSS margin which follows zoom', () => {
  for (const sign of [-1,1]) {
    assert.equal(pick([stud], at(100 + sign*13), 1, null, 'touch'), 0);
    assert.equal(pick([stud], at(100 + sign*15), 1, null, 'touch'), -1);
    assert.equal(pick([stud], at(100 + sign*13), 2, null, 'touch'), -1);
    assert.equal(pick([stud], at(100 + sign*4), 1, null, 'mouse'), -1);
    assert.equal(pick([stud], at(100 + sign*4), 1, null, 'pen'), 0);
  }
  const chain = piece(1,90);
  assert.equal(pick([chain], at(106,123), 1, null, 'touch'), 0);
  assert.equal(pick([chain], at(106,123), 1, null, 'mouse'), -1);
  assert.equal(pick([chain], at(103,123), 4, null, 'touch'), -1);
  assert.equal(pick([chain], at(50000,123), 0.01, null, 'touch'), -1);
});

test('Inverse projection includes anchor, rotation, horizontal compression and reflection', () => {
  const layer = {...piece(100,70, (x,y) => x >= 65 && x <= 68 && y >= 50 && y <= 52 ? 255 : 0),
    x:300, y:240, anchorX:15.5, anchorY:4.5, angle:90, scale:2, widthScale:0.65, mirror:true};
  // Source pixel center (66.5, 51.5) is offset by (-66.3, 94) before rotating.
  assert.equal(pick([layer], at(206,173.7), 1, null, 'mouse'), 0);
  assert.equal(pick([layer], at(206,138), 1, null, 'touch'), -1);
  assert.equal(pick([layer], at(206,306.3), 1, null, 'touch'), -1);
  assert.equal(pick([layer], at(300,240), 1, null, 'touch'), -1);
  const mask = {x:200,y:168,width:12,height:12,data:new Uint8Array(144).fill(255)};
  assert.equal(pick([layer], at(206,173.7), 1, mask, 'mouse'), -1);
  assert.equal(pick([layer], at(206,167), 1, mask, 'touch'), -1);
});

test('Occlusion blocks direct and nearby hits, including the far edge of a cropped mask', () => {
  const mask = {x:98, y:98, width:4, height:4, data:new Uint8Array(16).fill(255)};
  assert.equal(pick([stud], at(100), 1, mask, 'touch'), -1);
  assert.equal(pick([stud], at(103), 1, mask, 'touch'), -1);
  mask.data.fill(128);
  assert.equal(pick([stud], at(100), 1, mask, 'touch'), 0);
  mask.data[10] = 255;
  assert.equal(pick([stud], at(100.5,100.5), 1, mask, 'touch'), -1);
  assert.equal(pick([stud], at(101.5,100.5), 1, mask, 'mouse'), 0);
  assert.equal(pick([piece(4,4, () => 1)], at(100), 1, null, 'touch'), -1);
});

test('Scanning a downscaled masked cutout still finds a single exposed wire at a mask boundary', () => {
  const layer = {...piece(120,40, x => x >= 79 ? 255 : 0), scale:0.05};
  const mask = {x:97,y:99,width:6,height:2,data:new Uint8Array(12).fill(255)};
  assert.equal(pick([layer], at(104), 1, mask, 'touch'), -1);
  mask.data[3] = 0;
  assert.equal(pick([layer], at(104), 1, mask, 'touch'), 0);
});

test('Direct contact wins over proximity, then distance, selection and drawing order resolve ties', () => {
  const layers = [stud, {...stud, x:108}];
  assert.equal(pick(layers, at(101), 1, null, 'touch', 1), 0);
  assert.equal(pick(layers, at(105), 1, null, 'touch', 0), 1);
  assert.equal(pick(layers, at(104), 1, null, 'touch'), 1);
  assert.equal(pick(layers, at(104), 1, null, 'touch', 0), 0);
  assert.equal(pick([stud,stud], at(100), 1, null, 'mouse'), 1);
  assert.equal(pick([stud,stud], at(100), 1, null, 'mouse', 0), 0);
});

test('Fine traces in reduced product photos remain reachable without target-sized boxes', () => {
  const chain = {...piece(900,900, x => x === 679 ? 255 : 0), scale:0.08};
  assert.equal(pick([chain], at(121,112), 1, null, 'touch'), 0);
  assert.equal(pick([chain], at(100,112), 1, null, 'touch'), -1);
  const pixel = {...piece(1,1), scale:32};
  assert.equal(pick([pixel], at(115), 1, null, 'mouse'), 0);
  assert.equal(pick([pixel], at(118), 1, null, 'mouse'), -1);
});

test('Missing, invalid or unplaced inputs leave the photo available to pan', () => {
  assert.equal(pick([], at(100), 1), -1);
  assert.equal(pick([stud], null, 1), -1);
  assert.equal(pick([stud], at(NaN), 1), -1);
  assert.equal(pick([stud], at(100), 0), -1);
  assert.equal(pick([null, {...stud, scale:0}, {...stud, x:undefined}], at(100), 1), -1);
});
