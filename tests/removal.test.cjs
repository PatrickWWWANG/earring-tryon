'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detect, baseline, training } = require('../studio/removal.js');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const engine = require('../studio/engine.js');
const styles = [
  ['drop',161,6,214,499,269,101,.195],
  ['hoop',603,42,316,414,760,115,.168],
  ['gem',1136,31,255,456,1265,107,.19],
  ['stud',131,628,275,267,270,761,.067],
  ['stars',688,504,158,510,766,571,.302],
  ['flower',1063,554,403,381,1264,761,.132]
];
function fixture() {
  const decode = 'from PIL import Image; import sys; ' +
    'sys.stdout.buffer.write(Image.open(sys.argv[1]).convert("RGBA").tobytes()); ' +
    'sys.stdout.buffer.write(Image.open(sys.argv[2]).convert("RGBA").tobytes())';
  const folder = path.join(__dirname, '..', 'studio', 'assets');
  const proc = spawnSync('python', ['-c', decode, path.join(folder,'portrait.webp'),
    path.join(folder,'collection.webp')], { maxBuffer:16*1024*1024 });
  if (proc.error?.code === 'ENOENT' || /No module named .PIL/.test(proc.stderr)) return;
  if (proc.status) throw Error(proc.stderr.toString());
  const data = new Uint8ClampedArray(proc.stdout);
  const portrait = {width:1254,height:1254,data:data.subarray(0,1254*1254*4)};
  const atlas = data.subarray(portrait.data.length);
  const pieces = styles.map(([name,sx,sy,width,height,ax,ay,ratio]) => {
    const bytes = new Uint8ClampedArray(4*width*height);
    for (let y=0;y<height;y++) {
      const offset = 4*(sx+(sy+y)*1536);
      const count = name==='hoop' && y<150 ? 193 : width;
      bytes.set(atlas.subarray(offset,offset+4*count),y*width*4);
    }
    return {name,image:{width,height,data:bytes},x:896,y:559,anchorX:ax-sx,anchorY:ay-sy,
      scale:ratio*portrait.width/height};
  });
  return {portrait,pieces};
}

function paint(fn, width=520, height=400) {
  const data = new Uint8ClampedArray(width*height*4);
  for(let y=0, p=0;y<height;y++) for(let x=0;x<width;x++) {
    const rgb=fn(x,y);
    data[p++]=rgb[0]; data[p++]=rgb[1]; data[p++]=rgb[2]; data[p++]=255;
  }
  return {width,height,data};
}
const left={x:110,y:135}, right={x:410,y:135};
const skin=[193,136,101];
function offset(x,y,p=left) {
  return Math.hypot(x-p.x,y-p.y);
}

function marked(mask,x,y) {
  const i=x-mask.x,j=y-mask.y;
  return i>=0 && i<mask.width && j>=0 && j<mask.height && !!mask.data[j*mask.width+i];
}

test('Skin, stray hair, small glints and jewelry far from the lobe are ignored', () => {
  const portrait=paint((x,y)=>{
    if (x>138) return [235,240,243];
    if (x>119 && x<136) return x===124 ? [210,213,221] : [42,31,24];
    if (offset(x,y)<1.6) return [255,255,255];
    if (Math.hypot(x-100,y-210)<9) return [244,190,56];
    const light=Math.exp(-((x-99)**2+(y-113)**2)/40);
    return skin.map(s=>s+(255-s)*light+Math.sin(x+y)*3);
  });
  assert.equal(detect(portrait,[left],300),null);
  assert.equal(detect(portrait,[left],0),null);
  assert.equal(detect(portrait,[],300),null);
});

test('Gold, silver, pearl and saturated gemstone studs give a tightly cropped proposal', () => {
  for (const rgb of [[253,190,47],[212,215,220],[241,237,219],[35,85,164],[23,127,88],[172,34,36]]) {
    const portrait=paint((x,y)=>offset(x,y)<=9 ? rgb : skin);
    const original=portrait.data.slice();
    const result=detect(portrait,[{x:116,y:139},right],300);
    assert.ok(result, String(rgb));
    const {mask,pins}=result;
    assert.ok(mask.data instanceof Uint8Array);
    assert.equal(mask.width,19);
    assert.equal(mask.height,19);
    assert.ok(marked(mask,left.x,left.y));
    assert.ok(!marked(mask,left.x+9,left.y+9));
    assert.ok(offset(pins[0].x,pins[0].y)<2);
    assert.equal(pins[1],null);
    assert.deepEqual(portrait.data,original);
  }
});

test('A compact stud includes the fading contact shadow but stops before an adjacent dark silhouette', () => {
  const portrait=paint((x,y)=>{
    const r=offset(x,y);
    if (r<=9) return [35,75,157];
    if (x>left.x+9) return [16,10,8];
    if (r<=10) return [122,68,50];
    if (r<=11) return [163,104,73];
    return skin;
  });
  const {mask}=detect(portrait,[left],300);
  assert.ok(marked(mask,left.x-11,left.y));
  assert.ok(!marked(mask,left.x-12,left.y));
  assert.ok(!marked(mask,left.x+11,left.y));
});

test('The trained fallback recovers a dark reflective stud and a deep blue stone', () => {
  for (const [color,shine] of [[[20,24,27],true],[[18,28,48],false]]) {
    const portrait=paint((x,y)=>{
      if (offset(x,y)>=10) return skin;
      return shine && Math.hypot(x-left.x+3,y-left.y+4)<2 ? [148,147,159] : color;
    });
    assert.equal(baseline(portrait,[left],300),null);
    const result=detect(portrait,[left],300);
    assert.ok(result);
    assert.ok(marked(result.mask,left.x,left.y));
    assert.ok(marked(result.mask,left.x-3,left.y-4));
    assert.ok(!marked(result.mask,left.x+11,left.y));
    assert.ok(offset(result.pins[0].x,result.pins[0].y)<2);
  }
});

test('Pigmentation and small reflections on warm spots are left alone', () => {
  for (const shine of [false,true]) {
    const portrait=paint((x,y)=>{
      if (offset(x,y)>=10) return skin;
      return shine && Math.hypot(x-left.x+3,y-left.y+4)<2 ? [148,147,159] : [65,49,36];
    });
    // The reflection qualifies for scoring, then fails the learned decision.
    const {objects}=training(portrait,left,300);
    assert.equal(objects.length,1);
    assert.equal(objects[0].distinctive,shine);
    assert.equal(detect(portrait,[left],300),null);
  }
});

test('Two earrings share one sparse mask with a clear middle and a dangling stone', () => {
  const portrait=paint((x,y)=>{
    if (offset(x,y)<7 || offset(x,y,right)<7) return [230,179,68];
    if (Math.abs(x-left.x)<=1 && y>=141 && y<=172) return [219,178,84];
    if (Math.hypot(x-left.x,y-182)<11) return [32,154,103];
    return skin;
  });
  const {mask,pins}=detect(portrait,[left,right],300);
  assert.ok(marked(mask,left.x,165));
  assert.ok(marked(mask,left.x,182));
  assert.ok(marked(mask,right.x,right.y));
  assert.ok(!marked(mask,260,left.y));
  assert.ok(!marked(mask,right.x,182));
  assert.ok(pins.every(Boolean));
  assert.ok(offset(pins[0].x,pins[0].y)<2);
  assert.ok(offset(pins[1].x,pins[1].y,right)<2);
});

test('Full-resolution coordinates survive downsampling and an image boundary', () => {
  const p={x:92,y:108};
  const portrait=paint((x,y)=>offset(x,y,p)<30 ? [244,211,67] : [87,54,43],1350,900);
  const {mask,pins}=detect(portrait,[p],1120);
  assert.ok(marked(mask,p.x,p.y));
  assert.ok(Math.abs(mask.width-60)<=4);
  assert.ok(offset(pins[0].x,pins[0].y,p)<3);
});

test('The bare demo is ignored and all six rendered catalog styles are recovered', t => {
  // Optional Pillow only decodes the same fixtures used by the web editor.
  const source=fixture();
  if (!source) return t.skip('Install Python and Pillow to decode the WebP files');
  const {portrait,pieces}=source;
  const lobes=[{x:908,y:550}];
  assert.equal(detect(portrait,lobes,732),null);
  for (const x of [860,908,954]) for (const y of [502,585]) {
    assert.equal(detect(portrait,[{x,y}],732),null);
  }
  for (const piece of [pieces[3],pieces[5]]) {
    // The bundled portrait is absent from training. Exercise underexposed
    // metals over its real texture at sizes different from training.
    const rendered=engine.render(portrait,[{...piece,scale:50/piece.image.width,brightness:0.5}]);
    assert.equal(baseline(rendered,lobes,732),null);
    const result=detect(rendered,lobes,732);
    assert.ok(result,piece.name+' in shadow');
    assert.ok(marked(result.mask,piece.x,piece.y));
    assert.ok(offset(result.pins[0].x,result.pins[0].y,piece)<3);
    assert.ok(result.mask.width<55 && result.mask.height<55);
  }
  for (const piece of pieces) {
    const rendered=engine.render(portrait,[piece]);
    const result=detect(rendered,lobes,732);
    assert.ok(result,piece.name);
    const {mask,pins}=result;
    const alpha=rendered.masks.footprints[0];
    let total=0,found=0,overlap=0;
    for (let i=0;i<alpha.data.length;i++) {
      total+=alpha.data[i];
      if (marked(mask,alpha.x+i%alpha.width,alpha.y+Math.floor(i/alpha.width))) {
        found+=alpha.data[i];
        if (alpha.data[i]) overlap++;
      }
    }
    const count=mask.data.reduce((n,value)=>n+Number(value>0),0);
    assert.ok(found/total>0.96,piece.name+' opacity coverage');
    assert.ok(overlap/count>0.96,piece.name+' mask precision');
    if (piece.name==='hoop') assert.equal(pins[0],null);
    else assert.ok(offset(pins[0].x,pins[0].y,piece)<6,piece.name+' attachment');
  }
});
