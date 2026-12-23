'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { repair, render } = require('../studio/engine.js');

// Start with a clean local portrait patch, then hide part of the known
// silhouette. The renderer sees only the decorated patch and binary mask.
function portrait(radius, tilt, curve, fringe) {
  const width = 8*radius, height = 10*radius;
  const data = new Uint8ClampedArray(width*height*4);
  const clean = new Uint8ClampedArray(data.length);
  const mask = { x:0, y:0, width, height, data:new Uint8Array(width*height) };
  for (let y=0,p=0; y<height; y++) for (let x=0; x<width; x++,p++) {
    const u=(x+.5)/radius-4, v=(y+.5)/radius-3;
    const boundary = tilt*u-curve*u*u;
    const skin = Math.max(0,Math.min(1,.5+(boundary-v)*radius/1.6));
    const light = 4*u-3*v+2*Math.sin(x*.43+y*.27);
    const dark = 4*Math.cos(x*.57-y*.09);
    const hair = [14+dark,9+dark,10+dark];
    const face = [150+light,85+light,59+light];
    const stud = Math.hypot(u,v+.16)-1-.1*Math.cos(8*Math.atan2(v+.16,u));
    const chain = Math.max(Math.abs(u)-.085, .7-v, v-2.6);
    const drop = Math.hypot(u,(v-3.45)*.7)-.78;
    const distance = Math.min(stud,chain,drop)*radius;
    mask.data[p] = distance<0 ? 255 : 0;
    // A little color left outside the detected silhouette must not be
    // propagated into the skin or dark hair. Those donors remain immutable.
    const alpha = distance<0 ? 1 : fringe && distance<1 ? .09 : 0;
    const metal = [220,162,72];
    for (let i=0; i<3; i++) {
      clean[4*p+i] = skin*face[i]+(1-skin)*hair[i];
      data[4*p+i] = alpha*metal[i]+(1-alpha)*clean[4*p+i];
    }
    clean[4*p+3] = data[4*p+3] = 255;
  }
  return { base:{width,height,data}, clean, mask };
}

function measure(radius, tilt, curve, fringe) {
  const {base,clean,mask} = portrait(radius,tilt,curve,fringe);
  const {width,data} = base;
  const original = data.slice(), support = mask.data.slice();
  const patch = repair(base,mask);
  const result = render(base,[],mask,null,patch);
  assert.deepEqual(result.data,render(base,[],mask).data,'preview and export disagree');
  assert.deepEqual(data,original);
  assert.deepEqual(mask.data,support);
  let total=0, count=0;
  for (let p=0; p<support.length; p++) {
    const i=4*p;
    if (!support[p]) {
      for (let c=0; c<4; c++) assert.equal(result.data[i+c],original[i+c]);
    } else if (p<width*radius*4) {
      // Score the contact area separately so that easy hair pixels under
      // the pendant cannot hide a bad repair at the piercing.
      for (let c=0; c<3; c++) total+=Math.abs(result.data[i+c]-clean[i+c]);
      count+=3;
    }
  }
  // Measure the vertical location of the skin/hair transition, interpolating
  // between rows. A single deep notch matters even if most columns look fine.
  function crossing(rgb,x) {
    for (let y=radius+1; y<radius*5; y++) {
      const p=(y*width+x)*4;
      const a=rgb[p-4*width], b=rgb[p];
      if (a>=82 && b<82) return y-1+(a-82)/(a-b);
    }
    throw new Error('Lost the lobe edge');
  }
  let worst=0, step=0, previous=0, mixed=0, columns=0;
  for (let x=3*radius-1; x<=5*radius; x++) {
    const error=crossing(result.data,x)-crossing(clean,x);
    worst=Math.max(worst,Math.abs(error));
    step=Math.max(step,Math.abs(error-previous));
    previous=error;
    // Measuring only a midpoint misses a diffuse brown band in place of a
    // clean contour. Count colors between the two local materials.
    if (x>=3.25*radius && x<4.75*radius) {
      columns++;
      for (let y=radius; y<radius*5; y++) {
        const value=result.data[4*(y*width+x)];
        if (value>48 && value<118) mixed++;
      }
    }
  }
  return { mae:total/count, worst, step, width:mixed/columns };
}

for (const radius of [10,18,28]) {
  test('Restores a hidden lobe edge under a '+2*radius+' px stud', t => {
    const scores=[];
    for (const direction of [-1,1]) {
      for (const [tilt,curve,fringe] of [[.32,0,false],[.12,.075,true],[.48,.04,true]]) {
        const score=measure(radius,tilt*direction,curve,fringe);
        const {mae,worst,step,width}=score;
        t.diagnostic('Tilt '+tilt*direction+', curve '+curve+', RGB MAE '+mae.toFixed(2)+
          ', worst edge error '+worst.toFixed(2)+' px, worst step '+step.toFixed(2)+
          ' px, transition width '+width.toFixed(2)+' px');
        scores.push(score);
      }
    }
    assert.ok(scores.every(s=>s.mae<=10),'Visible contamination inside the stud');
    assert.ok(scores.every(s=>s.width<=2.5+.08*radius),'Blurred contour across the lobe');
    assert.ok(scores.every(s=>s.worst<=1.25+.12*radius),'Distorted skin/hair contour');
    assert.ok(scores.every(s=>s.step<=1.5+.04*radius),'Abrupt step across the lobe');
  });
}

test('Two verified fastenings keep independent contours and invalidate stale previews', () => {
  const r=20, {base,mask}=portrait(r,0,0,false);
  const w=base.width, h=base.height;
  const image={width:2*w,height:h,data:new Uint8ClampedArray(w*h*8)};
  const pair={x:0,y:0,width:2*w,height:h,data:new Uint8Array(w*h*2),
    pins:[{x:w/2,y:3*r+3},{x:w+w/2,y:3*r-8}]};
  for (let y=0;y<h;y++) for (let side=0;side<2;side++) {
    const start=(y*2+side)*w;
    image.data.set(base.data.subarray(4*y*w,4*(y+1)*w),4*start);
    pair.data.set(mask.data.subarray(y*w,(y+1)*w),start);
  }
  const patch=repair(image,pair);
  const before=render(image,[],pair,null,patch);
  const pinIndex=(3*r+3)*2*w+w/2;
  assert.ok(before.data[4*pinIndex]>120,'skin reaches the verified piercing');
  assert.ok(before.data[4*(pinIndex+w)]<35,'the second ear retains its independent edge');
  pair.pins[0].y-=12;
  const after=render(image,[],pair,null,patch);
  assert.deepEqual(after.data,render(image,[],pair).data);
  assert.ok(after.data[4*pinIndex]<35,'the old contour was not reused');
  pair.data[pinIndex]=0;
  assert.equal(render(image,[],pair,null,patch).data[4*pinIndex],image.data[4*pinIndex]);
});
