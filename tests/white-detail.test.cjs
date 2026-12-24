'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { extract, isolate } = require('../studio/cutout.js');

function paper(width, height) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  return {
    width, height, data,
    paint(left, top, w, h, rgb) {
      for (let y=top; y<top+h; y++) for (let x=left; x<left+w; x++) {
        data.set(rgb, 4*(y*width+x));
      }
    }
  };
}

const alpha = (image,x,y) => image.data[4*(y*image.width+x)+3];
const gold = [227,186,99];

test('repeated openings reject dark paper and soft cast shadows without cutting colored stones or chains', () => {
  const input=paper(420,420);
  for (const x of [100,320]) {
    input.paint(x-55,52,111,102,gold);
    for (let y=62; y<148; y+=24) for (let left=x-46; left<x+44; left+=24) {
      input.paint(left,y,13,12,[204,192,178]);
      input.paint(left+1,y+1,11,10,[122,120,123]);
    }
    input.paint(x-49,154,97,3,[215,215,217]);
    input.paint(x-8,34,17,18,[135,108,112]);
    input.paint(x-6,36,13,11,[141,42,60]);
    input.paint(x-8,112,17,16,[103,118,108]);
    for (const dx of [-37,0,37]) {
      input.paint(x+dx,154,1,158,gold);
      input.paint(x+dx-3,312,7,8,gold);
    }
    input.paint(x-7,320,15,24,[201,202,205]);
  }
  const saved=input.data.slice();
  const cut=isolate(input);
  assert.ok(cut?.splitX>155 && cut.splitX<265);
  for (const x of [100,320]) {
    assert.equal(alpha(cut,x-40,67),0,'neutral gray paper in a cavity');
    assert.ok(alpha(cut,x-40,62)<80,'warm spill at the opening');
    assert.ok(alpha(cut,x+20,155)<20,'cast shadow below the rim');
    assert.equal(alpha(cut,x,40),255,'ruby');
    assert.equal(alpha(cut,x,119),255,'green stone');
    assert.equal(alpha(cut,x,333),255,'pale pendant away from the lattice');
    for (const dx of [-37,0,37]) for (let y=154;y<312;y++) {
      assert.equal(alpha(cut,x+dx,y),255,'single-pixel wire');
    }
  }
  assert.deepEqual(input.data,saved);
});

test('bright facets regain coverage while neighboring flat paper holes stay open', () => {
  const input=paper(260,260);
  input.paint(28,28,104,104,gold);
  for (const x of [60,100]) {
    input.paint(x-6,72,12,12,[241,221,179]);
    input.paint(x-4,74,8,8,[255,255,255]);
  }
  for (let y=74;y<82;y++) for (let x=56;x<64;x++) {
    input.paint(x,y,1,1,(x+y)%2 ? [253,250,244] : [255,247,242]);
  }
  const cut=extract(input);
  assert.equal(alpha(cut,60,77),255);
  assert.equal(alpha(cut,100,77),0);
  const i=4*(77*input.width+60);
  assert.deepEqual(cut.data.slice(i,i+4),input.data.slice(i,i+4));
  assert.deepEqual(extract(input,{mode:'remove'}).data,cut.data,'editing replays the same matte');
});

test('an existing transparent product bypasses paper cleanup, including faint highlights', () => {
  const input=paper(320,300);
  input.paint(90,60,88,134,gold);
  input.paint(102,110,32,19,[252,245,220,43]);
  input.paint(108,112,18,13,[219,221,223,0]);
  const cut=extract(input);
  assert.equal(cut.removed,false);
  assert.deepEqual(cut.data,input.data);
});
