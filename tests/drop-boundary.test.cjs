'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../studio/removal.js');

// Use a scalloped stud and a hanging ring. The skin-side contact shadow
// follows the stud profile. The open ring sees only the original hair.
function scene(face, shadowed, tone, tilt) {
  const width=face, height=Math.round(face*.74);
  const data=new Uint8ClampedArray(width*height*4);
  const pin={x:Math.round(face*.5),y:Math.round(face*.31)};
  const shadow=[], skin=[], empty=[];
  const radius=Math.max(1,Math.round(.005*face));
  for (let y=0,i=0;y<height;y++) for (let x=0;x<width;x++,i+=4) {
    const dx=(x-pin.x)/face, dy=(y-pin.y)/face;
    const inSkin=dy<.008+dx*tilt;
    const edge=.037+.007*Math.cos(7*Math.atan2(dy,dx));
    const distance=(Math.hypot(dx,dy)-edge)*face;
    const hoop=Math.hypot(dx/.037,(dy-.154)/.072);
    const metal=distance<=0 || (dy>0 && dy<.095 && Math.abs(dx)<.004) ||
      (hoop<1 && hoop>.53);
    const light=tone+5*Math.sin(x*.12+y*.03);
    let rgb=inSkin ? [light+39,light,light-24] : [18,12,10];
    if (metal) rgb=[218,162,89];
    else if (inSkin && shadowed && distance<=radius && dy<0) {
      rgb=rgb.map(v=>v-35);
      if (dy<-.015) shadow.push(i/4);
    } else if (inSkin && dy<-.015 && distance>=(shadowed ? radius+1 : 1)) skin.push(i/4);
    if (hoop<.4) empty.push(i/4);
    data.set([...rgb,255],i);
  }
  return {base:{width,height,data},pin,shadow,skin,empty};
}

for (const [face,tone,tilt] of [[320,71,.19],[470,105,-.16],[615,126,.12]]) {
  test('Gold stud removal respects the skin edge at face width '+face,()=>{
    for (const shadowed of [true,false]) {
      const {base,pin,shadow,skin,empty}=scene(face,shadowed,tone,tilt);
      const result=detect(base,[pin],face);
      assert.ok(result);
      const mask=result.mask;
      const covered=p=>{
        const x=p%face-mask.x, y=Math.floor(p/face)-mask.y;
        return x>=0 && y>=0 && x<mask.width && y<mask.height && !!mask.data[y*mask.width+x];
      };
      if (shadowed) {
        assert.ok(shadow.length>40);
        assert.equal(shadow.filter(covered).length,shadow.length,'leave no dark donors at the stud');
      }
      assert.ok(!skin.some(covered),'do not grow the mask across warm intact skin');
      assert.ok(!empty.some(covered),'keep the opening of the drop clear');
    }
  });
}
