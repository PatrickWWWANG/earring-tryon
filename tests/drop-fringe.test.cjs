'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../studio/removal.js');

// Keep the true opening separate from the compressed red edge. The second
// scene uses similarly colored hair everywhere, with no compression halo.
function scene(face, hair, bleed) {
  const width=face, height=Math.round(face*.63);
  const data=new Uint8ClampedArray(width*height*4);
  const pin={x:Math.round(face*.5),y:Math.round(face*.24)};
  const opening=[], fringe=[], skin=[], outside=[];
  const radius=.043*face;
  const y0=pin.y+.16*face;
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const dx=x-pin.x, dy=y-pin.y;
    const stud=Math.hypot(dx,dy)<=face*(.037+.007*Math.cos(7*Math.atan2(dy,dx)));
    const link=dy>0 && dy<.13*face && Math.abs(dx)<=.004*face;
    const dist=Math.hypot(dx,(y-y0)*.6);
    const ring=dist<=radius && dist>=.55*radius;
    let rgb=hair;
    const p=y*face+x;
    if (stud || link || ring) rgb=[218,162,89];
    else if (dy<.008*face) {
      rgb=[148,98,79];
      if (dy<-.015*face) skin.push(p);
    } else if (dist<.35*radius) opening.push(p);
    else if (bleed && dist>radius && dist<radius+1.5 && Math.abs(dx)>.01*face) {
      rgb=dist-radius<.8 ? [26,2,0] : [18,1,0];
      fringe.push(p);
    } else if (dy>.1*face && dist<radius+5) outside.push(p);
    data.set([...rgb,255],4*p);
  }
  return {base:{width,height,data}, pin, opening, skin, fringe, outside};
}

for (const face of [360,480]) {
  test('Repair red clipping below a gold clasp without growing over dark hair at width '+face,()=>{
    for (const [hair,bleed] of [[[5,2,4],true],[[21,4,3],false],[[18,12,10],false]]) {
      const {base,pin,opening,skin,fringe,outside}=scene(face,hair,bleed);
      const result=detect(base,[pin],face);
      assert.ok(result?.pins[0]);
      const {mask}=result;
      const covered=p=>{
        const x=p%face-mask.x, y=Math.floor(p/face)-mask.y;
        return x>=0 && y>=0 && x<mask.width && y<mask.height && !!mask.data[y*mask.width+x];
      };
      if (bleed) {
        assert.ok(fringe.length>150);
        assert.ok(fringe.every(covered),'cover both bands of the red fringe');
      }
      assert.ok(!skin.some(covered),'preserve the skin above the pendant');
      assert.ok(!opening.some(covered),'retain the original hair in the opening');
      assert.ok(!outside.some(covered),'avoid a fixed halo outside the drop');
    }
  });
}
