'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { refine } = require('../studio/trimap.js');

function fixture(lowContrast = false) {
  const width = 128, height = 128;
  const src = new Uint8ClampedArray(width*height*4);
  const out = new Uint8ClampedArray(src.length);
  const background = [30,67,127,255];
  const foreground = lowContrast ? [32,68,124,255] : [212,172,76,255];
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const i = (y*width+x)*4;
    const full = x>=36 && x<=92 && y>18 && y<110;
    src.set(full ? foreground : background, i);
    out.set(src.subarray(i,i+4), i);
    if (!full) out[i+3]=0;
    if (y>=40 && y<=85) {
      if (x===36) out[i+3]=0;
      if (x===93) out[i+3]=255;
    }
  }
  return { source:{width,height,data:src}, out, at:(x,y) => 4*(y*width+x)+3 };
}

test('reconsider hard mistakes only beside a supported transition and preserve the source', () => {
  const { source,out,at } = fixture();
  const highlight=at(70,55), hidden=at(36,64);
  source.data.set([255,255,255,255],highlight-3);
  source.data[hidden]=0;
  const before=source.data.slice(), original=out.slice();
  assert.ok(refine(source,out)>0);
  assert.ok(out[at(36,52)]>90, 'missed edge comes back');
  assert.ok(out[at(93,52)]<170, 'excess fabric fades');
  assert.equal(out[highlight],255);
  assert.equal(out[hidden],0);
  assert.equal(out[at(34,52)],0);
  for (let i=0; i<out.length; i++) if (i%4!==3) assert.equal(out[i],original[i]);
  assert.deepEqual(source.data,before);
});

test('reusing a retired probability plane does not change the result', () => {
  const {source,out} = fixture();
  const copy=out.slice();
  const scratch=new Uint8ClampedArray(source.width*source.height).fill(192);
  const n=refine(source,out);
  assert.ok(n>0);
  assert.equal(refine(source,copy,scratch),n);
  assert.deepEqual(copy,out);
});

test('skip a low-contrast trimap and never write back to a source alias', () => {
  const {source,out}=fixture(true);
  const before=out.slice(), original=source.data.slice();
  assert.equal(refine(source,out),0);
  assert.deepEqual(out,before);
  assert.equal(refine(source,source.data.subarray()),0);
  assert.deepEqual(source.data,original);
});

test('an excessive number of transitions leaves the entire prior mask intact', () => {
  const width=560, height=520;
  const data=new Uint8ClampedArray(width*height*4);
  for (let p=0;p<width*height;p++) data.set(p%2 ? [240,171,86,255] : [20,66,110,255],4*p);
  const out=data.slice();
  for (let i=3;i<out.length;i+=8) out[i]=0;
  const before=out.slice();
  assert.equal(refine({width,height,data},out),0);
  assert.deepEqual(out,before);
});
