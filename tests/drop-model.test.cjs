'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {score,threshold}=require('../studio/drop-model.js');

function sample(shape,color=[205,152,87],px=48,py=40,back=[34,23,19]) {
  const w=110,h=160,data=new Uint8Array(w*h*3),pixels=[];
  let left=w,right=0,top=h,bottom=0;
  for (let y=0; y<h; y++) for (let x=0;x<w;x++) {
    const p=y*w+x,inside=shape(x-48,y-40);
    const shade=Math.round(4*Math.sin(x)+3*Math.cos(y));
    data.set((inside?color:back).map(v=>v+shade),3*p);
    if (!inside) continue;
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
    pixels.push(p);
  }
  return score({w,h,data,px,py,unit:210},{left,top,right,bottom,pixels});
}

function pendant(x,y) {
  return x*x+y*y<42 || y>=11 && y<23 && Math.abs(x)<=1 ||
    y>=23 && y<65 && Math.abs(x)<=4+Math.floor(5*Math.sin((y-23)*0.11)**2);
}

test('A matte drop survives offsets, mild lighting changes and a missing clasp',()=>{
  for (const scale of [0.6,0.95,1.4]) {
    const shape=(x,y)=>pendant(x/scale,y/scale);
    assert.ok(sample(shape,undefined,72,51)>=threshold);
    assert.ok(sample(shape,[163,112,62])>=threshold);
  }
  const separated=(x,y)=>x*x+y*y<56 || y>15 && y<80 && Math.abs(x)<=6;
  assert.ok(sample(separated)>=threshold);
});

test('Skin tones, broad background patches, streaks and distant jewelry are rejected',()=>{
  assert.ok(sample(pendant,[197,141,112])<threshold);
  assert.ok(sample((x,y)=>x*x+y*y<144)<threshold);
  assert.ok(sample((x,y)=>y>=0 && y<69 && Math.abs(x)<=3)<threshold);
  assert.ok(sample((x,y)=>x*x/64+(y-28)**2/784<=1)<threshold);
  assert.ok(sample(pendant,undefined,108,48)<threshold);
  assert.equal(score({}, {pixels:[]}),0);
});
