'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createHash, webcrypto} = require('node:crypto');
const {bounds, prepare, restore, version} = require('../studio/lama.js');
const dir = path.join(__dirname, '../studio/assets/lama');
const source = fs.readFileSync(path.join(dir, '../../lama.js'), 'utf8');
const base = {width:300, height:200, data:new Uint8ClampedArray(300*200*4).fill(125)};
const region = {x:31, y:28, width:13, height:17, data:new Uint8Array(13*17).fill(255)};

test('The model is pinned, bounded, and has both resolutions with shared packed weights', () => {
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const raw = fs.readFileSync(path.join(dir, 'manifest.json'));
  assert.equal(digest(raw), version);
  const {bits, files} = JSON.parse(raw);
  assert.equal(bits, 8);
  assert.equal(Object.keys(files).length, 14);
  for (const [name, [size, hash]] of Object.entries(files)) {
    assert.match(name, /^(?:(?:encode|decode|block)-(?:160|256)\.onnx|(?:encode|decode|block-[0-5])\.bin)$/);
    const bytes = fs.readFileSync(path.join(dir, name));
    assert.equal(size, bytes.length);
    assert.ok(size < 9e6);
    assert.equal(digest(bytes), hash);
  }
  const wasm = fs.readFileSync(path.join(dir, '../segmentation/ort-wasm-simd-threaded.wasm'));
  assert.ok(fs.readFileSync(path.join(dir,'../../lama-assets.js'),'utf8').includes(digest(wasm)));
});

test('Disconnected chains stay on one ear, separated lobes get distinct square crops', () => {
  const mask = {x:-2,y:-5,width:305,height:210,data:new Uint8Array(305*210)};
  const points = [[0,0],[9,8],[7,62],[292,89],[299,199]];
  for (const [x,y] of points) mask.data[(y+5)*305+x+2]=255;
  mask.data[0]=255;
  const original=structuredClone(mask);
  const boxes=bounds(base,mask);
  assert.deepEqual(boxes.map(({x,y,width,height})=>[x,y,width,height]),[[0,0,10,63],[292,89,8,111]]);
  for (const side of [160,256]) for (const box of boxes) {
    const model=prepare(base,mask,box,side);
    assert.ok(model.image.every(v=>Math.abs(v-125/255)<1e-5));
    for (const [x,y] of points) {
      if (x<box.x || x>=box.x+box.width) continue;
      const u=Math.floor((x+.5-box.left)*side/box.size);
      const v=Math.floor((y+.5-box.top)*side/box.size);
      assert.equal(model.mask[v*side+u],1);
    }
  }
  assert.deepEqual(mask,original);
});

test('Malformed or excessive areas and corrupt model results fail closed', () => {
  assert.throws(()=>bounds(base,{...region,data:new Uint8Array(13*17)}));
  assert.throws(()=>bounds(base,{...region,width:20}));
  const big={width:2500,height:1,data:new Uint8Array(10000)};
  assert.throws(()=>bounds(big,{x:0,y:0,width:2500,height:1,data:new Uint8Array(2500).fill(1)}));
  const [box]=bounds(base,region);
  for (const v of [NaN,-.1,Infinity,0,1]) {
    assert.throws(()=>restore(box,new Float32Array(3*160*160).fill(v),160,base,region));
  }
});

function fakeWindow(handler, deviceMemory=8) {
  const workers=[];
  class Worker {
    constructor(url,options) {
      assert.equal(url.origin,'https://example.test');
      assert.equal(options.type,'module');
      this.closed=false;
      workers.push(this);
    }
    postMessage(message) {
      this.side=message.side;
      assert.equal(message.inputs.length,1);
      assert.notEqual(message.inputs[0].image.buffer,base.data.buffer);
      assert.notEqual(message.inputs[0].mask.buffer,region.data.buffer);
      queueMicrotask(()=>handler(this,message,workers.length));
    }
    terminate() {this.closed=true;}
  }
  const location=new URL('https://example.test');
  const scope={WebAssembly,URL,Worker,location,navigator:{deviceMemory},DOMException,
    document:{currentScript:{src:location.href+'studio/lama.js'}},AbortController,crypto:webcrypto,
    setTimeout,clearTimeout,Float32Array};
  vm.runInNewContext(source,scope);
  return {workers,api:scope.TryLama};
}

test('Loading is opt-in, abort kills the worker and ignores late replies', async () => {
  const {workers,api}=fakeWindow(w=>w.onmessage({data:{message:'late progress'}}));
  const controller=new AbortController();
  const log=[];
  assert.equal(api.available(),true);
  assert.equal(workers.length,0);
  const promise=api.run(base,region,{signal:controller.signal,onProgress:msg=>log.push(msg)});
  controller.abort();
  await assert.rejects(promise,{name:'AbortError'});
  assert.ok(workers[0].closed);
  assert.deepEqual(log,[]);
  await assert.rejects(api.run(base,region,{signal:controller.signal}),{name:'AbortError'});
  assert.equal(workers.length,1);
});

test('A runtime failure gets one smaller retry, while network errors never trigger a second download', async () => {
  const {workers,api}=fakeWindow((w,m,n)=>w.onmessage({data:n===1 ? {retry:true} :
    {output:[new Float32Array(3*m.side*m.side).fill(.5)]}}));
  const tiles=await api.run(base,region);
  assert.equal(tiles[0].width,13);
  assert.ok(workers.every(w=>w.closed));
  assert.deepEqual(workers.map(w=>w.side),[256,160]);
  const failed=fakeWindow(w=>w.onmessage({data:{error:'network'}}));
  await assert.rejects(failed.api.run(base,region),/network/);
  assert.equal(failed.workers.length,1);
  assert.equal(fakeWindow(null,1).api.available(),false);
  const small=fakeWindow(w=>w.onmessage({data:{error:'memory',retry:true}}),2);
  await assert.rejects(small.api.run(base,region),/memory/);
  assert.deepEqual(small.workers.map(w=>w.side),[160]);
});
