'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { locate } = require('../studio/locator.js');

// A foreground estimate containing a backing and two smaller drops. The
// frame coordinates intentionally differ from the model's working grid.
function scene({ width=480, height=384, tilt=0, single=false, round=false, gap=false,
                 striped=false, faint=false, blank=false, textured=false }={}) {
  const source={width,height,data:new Uint8ClampedArray(4*width*height)};
  const matte={width,height,data:new Uint8ClampedArray(source.data.length)};
  let state=17;
  const bounds={left:width, right:0, top:height, bottom:0};
  for (let y=0,p=0; y<height; y++) {
    for (let x=0; x<width; x++,p++) {
      const u=(x+.5)/width, v=(y+.5)/height;
      const inside=round ? Math.hypot(u-.5,v-.5)<.42 :
        (u>.13 && u<.87 && v>.1+tilt*(u-.5) && v<.90+tilt*(u-.5));
      const r=u>.5;
      const dx=u-(r?.64:.36);
      const dy=v-.5-(r?tilt*.28:0);
      const stud=Math.hypot(dx,dy+.18)<.043;
      const link=Math.abs(dx)<.012 && dy>-.18 && dy<.08;
      const drop=dx*dx/.004+((dy-.08)/.12)**2<1;
      const item=!blank && !striped && !textured && (stud || link || drop) && (!r || !single);
      if (item && !r) {
        bounds.left=Math.min(bounds.left,x);
        bounds.right=Math.max(bounds.right,x);
        bounds.top=Math.min(bounds.top,y);
        bounds.bottom=Math.max(bounds.bottom,y);
      }
      state=(Math.imul(state,1664525)+1013904223)>>>0;
      const tint=textured ? (state>>>24) : striped ? ((x%40)<20 ? 210:60) : 185;
      const bg=[185,tint,tint];
      const rgb=item ? (faint ? [185,65,145] : stud || link ? [242,208,50] : [55,124,50]) : bg;
      source.data.set(inside ? rgb : [23,34,42],4*p);
      source.data[4*p+3]=255;
      matte.data[4*p+3]=inside && !(gap && Math.abs(u-.5)<.04) ? 255 : 0;
    }
  }
  return {source,matte,bounds};
}

for (const [name,settings] of [
  ['upright card',{}],['round tray with tilted pair',{round:true,tilt:.22}],
  ['identical red channel',{faint:true}],['portrait orientation',{width:288,height:576,tilt:-.18}]
]) {
  test('propose one complete padded item on '+name,()=>{
    const {source,matte,bounds}=scene(settings);
    const rgb=source.data.slice(), alpha=matte.data.slice();
    const rect=locate(source,matte);
    assert.ok(rect);
    const {x,y,width,height}=rect;
    assert.ok([x,y,width,height].every(Number.isInteger));
    assert.ok(x>=0 && y>=0 && x+width<=source.width && y+height<=source.height);
    assert.ok(x<bounds.left && x+width>bounds.right && y<bounds.top && y+height>bounds.bottom);
    assert.ok(x+width<source.width*.565);
    assert.deepEqual(source.data,rgb);
    assert.deepEqual(matte.data,alpha);
  });
}

for (const [name,settings] of [
  ['blank backing',{blank:true}],['single item',{single:true}],['already separate silhouettes',{gap:true}],
  ['striped backing',{striped:true}],['random texture',{textured:true}],['small thumbnail',{width:64,height:64}]
]) {
  test('skip '+name,()=>{
    const {source,matte}=scene(settings);
    assert.equal(locate(source,matte),null);
  });
}

test('ignore absent and misaligned model output',()=>{
  const {source,matte}=scene();
  assert.equal(locate(source,null),null);
  assert.equal(locate(source,{...matte,width:matte.width+1}),null);
  assert.equal(locate(source,{...matte,data:new Uint8Array(1)}),null);
});
