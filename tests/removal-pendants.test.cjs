'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../studio/removal.js');
const { render, verify } = require('../studio/engine.js');

// Keep these independent of any photo. Distances are in face widths. The
// analytic mask records only the original metal, stone and pearl pixels.
function scene(kind, face, flip) {
  const width = Math.round(.6*face), height = face;
  const data = new Uint8ClampedArray(width*height*4), label = new Uint8Array(width*height);
  const x = width/2, y = .20*face;
  const gold = [229,186,98];
  for (let j=0, p=0; j<height; j++) for (let i=0; i<width; i++, p++) {
    const u = (i+.5-x)/face * (flip ? -1 : 1), v = (j+.5-y)/face;
    const skin = v < .021 - u*.27;
    const light = Math.round(3*Math.sin(i*.13+j*.12));
    const background = skin ? [195+light,135+light,110+light] : [29+light,19+light,16+light];
    let rgb;
    if (kind==='openwork' || kind==='fabric') {
      const dy = v-.335;
      const outer = (u/.092)**2 + (dy/.27)**2;
      const inner = (u/.073)**2 + (dy/.245)**2;
      if (u*u+v*v<.047**2 || Math.abs(u)<.006 && v>0 && v<.09 ||
          outer<1 && (inner>1 || kind==='fabric')) rgb=gold;
    } else {
      const long = kind==='gem';
      const cy = long ? .219 : .088;
      const r = Math.hypot(u, v-cy)/.034;
      if (Math.hypot(u,v)<.014) rgb=gold;
      if (Math.abs(u)<(long ? .005 : .003) && v>0 && v<cy &&
          (long || v>.028 && v<.045)) rgb=gold;
      if (long && Math.hypot(u/.043,(v-.09)/.059)<1) rgb=[35,116,166];
      if (r<1) {
        // Diffuse warm reflection around the rim and a neutral hotspot.
        const mix = Math.min(1,r*r*2.1);
        rgb=[240-57*mix,241-90*mix,235-110*mix];
      }
    }
    if (rgb) label[p]=1;
    data.set(rgb || background,4*p);
    data[4*p+3]=255;
  }
  return {base:{width,height,data},label,x,y,estimate:{x:x+.029*face,y:y-.044*face}};
}

for (const kind of ['openwork','pearl','gem']) {
  test('Remove the complete '+kind+' pendant while preserving its surroundings', () => {
    for (const face of [180,325,520]) for (const flip of [true,false]) {
      const {base,label,x,y,estimate}=scene(kind,face,flip);
      const result=detect(base,[estimate],face);
      const tag=kind+' face='+face+' flip='+flip;
      assert.ok(result?.pins[0],tag+' pin');
      const {pins:[pin],mask}=result;
      assert.ok(Math.hypot(pin.x-x,pin.y-y)<face*.02,tag+' pin error');
      let covered=0,area=0;
      for (let j=0,p=0;j<mask.height;j++) for(let i=0;i<mask.width;i++,p++) {
        if (!mask.data[p]) continue;
        area++;
        covered+=label[(j+mask.y)*base.width+i+mask.x];
      }
      assert.ok(covered/label.reduce((a,b)=>a+b)>.97,tag+' coverage');
      assert.ok(covered/area>.89,tag+' precision');
      const clean=render(base,[],mask);
      assert.equal(verify(base,clean,clean.allowed).changedOutside,0);
    }
  });
}

test('A solid warm patch is not openwork jewelry', () => {
  for (const face of [180,325,520]) {
    const {base,estimate}=scene('fabric',face,false);
    assert.equal(detect(base,[estimate],face),null);
  }
});
