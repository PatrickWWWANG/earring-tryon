'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isolate, needsModel } = require('../studio/cutout.js');

// The original alpha is used for scoring only. Each input is a single
// opaque RGB photo. Missing results count as zero, as do incorrect splits.
const styles = [
  ['pearl', 161, 6, 214, 499],
  ['hoop', 603, 42, 316, 414],
  ['emerald', 1136, 31, 255, 456],
  ['diamond', 131, 628, 275, 267],
  ['chains', 688, 504, 158, 510],
  ['flower', 1063, 554, 403, 381]
];
const surfaces = {
  paper: [255,255,255], cream: [235,225,203], slate: [29,41,54],
  blush: [225,169,171], gradient: [232,228,219], silver: [247,247,247],
  mist: [244,244,244], framed: [58,85,80], shadow: [246,243,240]
};

function scene(atlas, [name,left,top,w,h], mode, pair) {
  const width = w*(pair?2:1) + (pair?42:0) + 260, height = h + 232;
  const data = new Uint8ClampedArray(width*height*4);
  const truth = new Uint8Array(width*height);
  const base = surfaces[mode];
  for (let y=0,p=0;y<height;y++) {
    for (let x=0;x<width;x++,p++) {
      const u=x-122-(pair && x>=width/2?w+42:0), v=y-119;
      const i=4*((top+v)*1536+left+u);
      const a=u>=0 && v>=0 && u<w && v<h?atlas[i+3]:0;
      truth[p]=a;
      const frame=mode==='framed' && (x<64 || x>=width-61 || y<49 || y>=height-53);
      let factor=0;
      if (mode==='gradient') factor=14*x/width-90*y/height+25*x*y/(width*height);
      if (mode==='shadow') factor=-43*Math.exp(-((x/width-.62)**2+(y/height-.51)**2)*10);
      for (let c=0;c<3;c++) {
        const bg=frame?255:base[c]+factor;
        let metal=a?atlas[i+(mode==='silver'?1:c)]:0;
        if (mode==='mist') metal=bg*.81+metal*.19;
        data[p*4+c]=bg+(metal-bg)*a/255;
      }
      data[p*4+3]=255;
    }
  }
  return {source:{width,height,data},truth};
}

function score(cut,truth,pair) {
  if (!cut || !!cut.splitX!==pair) return 0;
  let hit=0,total=0;
  for (let i=0;i<truth.length;i++) {
    const a=cut.data[i*4+3];
    hit+=Math.min(a,truth[i]);
    total+=Math.max(a,truth[i]);
  }
  return hit/total;
}

test('catalog photos retain solid, open, bright and low-contrast jewelry', t => {
  const decode = spawnSync('python', ['-c',
    'import sys; from PIL import Image; sys.stdout.buffer.write(Image.open(sys.argv[1]).tobytes())',
    path.resolve(__dirname,'../studio/assets/collection.webp')],{maxBuffer:8*1024*1024});
  if (decode.error?.code==='ENOENT' || decode.stderr?.toString().includes('No module named')) {
    return t.skip('Install Python and Pillow to decode the collection atlas');
  }
  assert.equal(decode.status,0,decode.stderr?.toString());
  assert.equal(decode.stdout.length,1536*1024*4);
  const scores=[];
  for (const mode in surfaces) {
    const row=[];
    for (const [idx,style] of styles.entries()) {
      const pair=idx%3===1;
      const {source,truth}=scene(decode.stdout,style,mode,pair);
      const cut=isolate(source);
      const iou=score(cut,truth,pair);
      if (style[0]==='pearl' && mode==='mist') {
        // Mean IoU alone can hide a punched-out white reflection.
        let solid=0, holes=0;
        for (let p=0;p<truth.length;p++) {
          if (truth[p]<245) continue;
          solid++;
          if (cut?.data[4*p+3]<75) holes++;
        }
        assert.ok(holes/solid<.01,'pearl has a missing highlight');
      }
      assert.ok(cut && !needsModel(source,true),mode+' '+style[0]+' should stay local without AI');
      assert.ok(iou>=.88,mode+' '+style[0]+' lost too much material or included the backdrop');
      row.push(iou.toFixed(3));
      scores.push(iou);
    }
    t.diagnostic(mode+' '+row.join(' '));
  }
  const mean=scores.reduce((a,b)=>a+b,0)/scores.length;
  const passed=scores.filter(s=>s>=.90).length;
  t.diagnostic('Mean alpha IoU '+mean.toFixed(4)+', '+passed+'/'+scores.length+' at 0.90');
  assert.ok(mean>=.95 && passed>=52);
});
