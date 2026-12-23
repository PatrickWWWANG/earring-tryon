'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { estimate, shape, finish, appearance } = require('../studio/fit.js');
const { preview } = require('../studio/engine.js');

function picture(w, h, paint) {
  const data = new Uint8ClampedArray(4*w*h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a=255] = typeof paint === 'function' ? paint(x, y) : paint;
      data.set([r, g, b, a], (y*w+x)*4);
    }
  }
  return { width:w, height:h, data };
}
const gray = y => [y, y, y];
const background = color => picture(160, 128, color);
const silver = {image:picture(24, 24, gray(185)), anchorX:12, anchorY:12, ratio:0.06};
const drop = {image:picture(16, 72, gray(185)), anchorX:8, anchorY:4, ratio:0.25};
const point = {x:80, y:64, faceWidth:100};
const neutral = {light:100, warmth:0, angle:0, widthScale:1};

test('Local exposure tracks opposite sides of a portrait and leaves input pixels untouched', () => {
  const base = background(x => gray(Math.round(30 + x*1.4)));
  const original = base.data.slice(), jewelry = silver.image.data.slice();
  const dim = estimate(base, {...point, x:32, side:-1}, silver);
  const lit = estimate(base, {...point, x:128, side:1}, silver);
  assert.ok(dim.light < 95 && lit.light > 105);
  assert.equal(dim.warmth, 0);
  assert.equal(lit.warmth, 0);
  assert.deepEqual(base.data, original);
  assert.deepEqual(silver.image.data, jewelry);
});

test('Near-neutral references guide warm and cool adjustments, colored surfaces are discounted', () => {
  const warm = background([217,197,176]), cool = background([176,197,217]);
  const positive = estimate(warm, point, silver).warmth;
  const negative = estimate(cool, point, silver).warmth;
  assert.ok(positive > 4 && positive <= 35);
  assert.ok(negative < -4 && negative >= -35);
  assert.ok(Math.abs(positive + negative) <= 1);
  for (const color of [[237,198,172], [220,184,152], [159,105,74], [81,46,24], [30,140,55]]) {
    assert.ok(Math.abs(estimate(background(color), point, silver).warmth) <= 2);
  }
  const enamel = {...silver, image:picture(24, 24, [219,25,63])};
  assert.equal(estimate(cool, point, enamel).warmth, 0);
});

test('A bright piercing and the old drop below it cannot drive the light estimate', () => {
  const photo = background((x, y) => x >= 76 && x <= 84 && y >= 62 ? [235,200,167] : gray(158));
  assert.deepEqual(estimate(photo, point, silver), neutral);
});

test('Adjustment respects existing product exposure and ignores transparent background RGB', () => {
  const portrait = background(gray(210));
  const shiny = {...silver, image:picture(24, 24, gray(249))};
  const dark = {...silver, image:picture(24, 24, gray(92))};
  assert.ok(estimate(portrait, point, shiny).light < estimate(portrait, point, dark).light);
  const hollow = color => ({...silver, image:picture(24, 24, (x, y) =>
    x >= 3 && x < 21 && y >= 3 && y < 21 ? [...color,0] : gray(185))});
  assert.deepEqual(estimate(portrait, point, hollow([0,255,0])),
    estimate(portrait, point, hollow(gray(255))));
});

test('Studs follow head roll, drops stay close to vertical and far ears narrow more', () => {
  const portrait = background(gray(158));
  const far = {...point, side:1, yaw:0.9, roll:19};
  const near = {...far, side:-1};
  const studFit = estimate(portrait, far, silver);
  const dropFit = estimate(portrait, far, drop);
  const nearFit = estimate(portrait, near, silver);
  assert.ok(studFit.angle > 8 && studFit.angle <= 14);
  assert.ok(Math.abs(dropFit.angle) <= 3);
  assert.ok(studFit.widthScale < nearFit.widthScale && nearFit.widthScale < 1);
  assert.ok(dropFit.widthScale > studFit.widthScale);
  const flipped = estimate(portrait, {...point, side:-1, yaw:-0.9, roll:-19}, silver);
  assert.equal(flipped.widthScale, studFit.widthScale);
  assert.equal(flipped.angle, -studFit.angle);
});

test('A sloped hanging product is straightened about the pin, respecting reflection', () => {
  const base = background(gray(158));
  const rod = {...drop, image:picture(30, 100, (x,y) =>
    Math.abs(x - 5 - 0.18*y) < 4 ? gray(185) : [0,0,0,0]), anchorX:6, anchorY:4};
  const correction = estimate(base, point, rod).angle;
  assert.ok(correction >= 5 && correction <= 10);
  assert.equal(estimate(base, {...point, mirror:true}, rod).angle, -correction);
  assert.equal(estimate(base, point, {...rod, anchorX:25}).angle, 0);
});

test('Manual positions can use light without landmarks and malformed input stays neutral', () => {
  const base = background(gray(55));
  const manual = estimate(base, {x:0, y:0}, silver);
  assert.ok(manual.light < 100);
  assert.equal(manual.angle, 0);
  assert.equal(manual.widthScale, 1);
  for (const bad of [null, {}, {x:-1,y:0}, {x:160,y:40}, {x:NaN,y:1}]) {
    assert.deepEqual(estimate(base, bad, silver), neutral);
  }
  assert.deepEqual(estimate(null, point, silver), neutral);
  assert.deepEqual(estimate(base, point, {}), neutral);
  assert.deepEqual(estimate(base, point, {image:picture(1,1,[255,255,255,0])}), neutral);
  for (const y of [0, 255]) {
    const result = estimate(picture(1,1,gray(y)), {x:0, y:0, yaw:9, roll:-80, side:1}, silver);
    assert.ok(Number.isInteger(result.light) && result.light >= 70 && result.light <= 125);
    assert.ok(Number.isInteger(result.angle) && Math.abs(result.angle) <= 14);
    assert.equal(result.widthScale, 0.75);
  }
});

function chandelier() {
  const image=picture(80,240,(x,y)=>{
    if (y<18 && Math.abs(x-40)<9) return [133,24,55];
    if (y<52 && y>=18 && Math.abs(x-40)<y*.75) return [219,193,143];
    if (y>=52 && [13,40,67].some(v=>Math.abs(v-x)<=1)) return [213,181,138];
    return [251,250,253,0];
  });
  return {image,anchorX:40,anchorY:9,ratio:.28};
}

test('A suspended multi-chain piece keeps its proportions on the near ear',()=>{
  const design=chandelier();
  const actual=shape(design);
  assert.ok(actual.tassel && actual.ratio>.25 && actual.ratio<.30);
  assert.ok(!shape(drop).tassel && !shape(silver).tassel);
  const photo=background(gray(105));
  const pose={...point,yaw:-1,roll:17,side:1};
  const near=estimate(photo,pose,design),far=estimate(photo,{...pose,side:-1},design);
  assert.equal(near.widthScale,1);
  assert.ok(far.widthScale<near.widthScale);
  assert.ok(Math.abs(near.angle)<=2);
});

test('Adapt pale reflective gold without changing holes, source pixels or gem hue',()=>{
  const design=chandelier(), {image}=design;
  const source=image.data.slice();
  const fit=base=>finish(base,point,design,estimate(base,point,design));
  const shade=fit(background(gray(56))), light=fit(background(gray(211)));
  const dim=appearance(image,shade), bright=appearance(image,light);
  const index=(x,y)=>(y*image.width+x)*4;
  const chain=index(40,140), ruby=index(40,8);
  assert.ok(dim.data[chain+1]<bright.data[chain+1]);
  assert.ok(dim.data[chain]-dim.data[chain+2]>source[chain]-source[chain+2]);
  assert.ok(dim.data[ruby]>4*dim.data[ruby+1] && dim.data[ruby+2]>dim.data[ruby+1]);
  for(let i=3;i<source.length;i+=4) assert.equal(dim.data[i],source[i]);
  assert.deepEqual(image.data,source);
  assert.equal(appearance(image,shade),dim);
  assert.equal(appearance(image,null),image);
  for(const color of [[192,192,192],[246,242,237],[110,13,71],[10,104,72]]) {
    const other={...design,image:picture(22,76,color)};
    assert.equal(finish(background(gray(56)),point,other,neutral),null);
  }
});

test('Side lighting follows the scene when a piece is mirrored',()=>{
  const design=chandelier(), scene=background(x=>gray(x<point.x?40:190));
  const photo=scene.data.slice();
  const adapted=mirror=>appearance(design.image,finish(scene,{...point,mirror},design,neutral));
  const a=adapted(false),b=adapted(true);
  const index=x=>4*(90*design.image.width+x)+1;
  assert.ok(a.data[index(13)]<a.data[index(67)]);
  assert.ok(b.data[index(13)]>b.data[index(67)]);
  assert.deepEqual(scene.data,photo);
});

const rgb=(im,x,y)=>Array.from(im.data.subarray(4*(y*im.width+x),4*(y*im.width+x)+3));

test('Silver, pearl and stone surfaces pick up broad light without painting over holes',()=>{
  const scene=background(x=>gray(x<point.x ? 55 : 205));
  const portrait=scene.data.slice();
  for (const color of [[186,186,186],[211,201,194],[16,128,84]]) {
    const image=picture(16,72,x=>x===6 ? [251,161,25,0] : [...color,x===0 ? 90 : 255]);
    const original=image.data.slice();
    const adapt=mirror=>{
      const pose={...point,mirror}, piece={...drop,image};
      return appearance(image,finish(scene,pose,piece,estimate(scene,pose,piece)));
    };
    const forward=adapt(false), flipped=adapt(true);
    assert.ok(rgb(forward,14,36)[1] > rgb(forward,1,36)[1]);
    assert.deepEqual(rgb(forward,14,36),rgb(flipped,1,36));
    assert.ok(rgb(forward,8,4)[1] < rgb(forward,8,14)[1]);
    assert.deepEqual(rgb(forward,6,36),[251,161,25]);
    for (let k=3;k<original.length;k+=4) assert.equal(forward.data[k],original[k]);
    assert.deepEqual(image.data,original);
  }
  assert.deepEqual(scene.data,portrait);
});

test('Only small groups of warm or cool lights contribute a bounded secondary cast',()=>{
  const amber=[252,158,28], blue=[28,158,252], skin=[175,102,74];
  const cast=(color,width)=>estimate(background(x=>x<width ? color : skin),point,silver).warmth;
  assert.ok(cast(amber,3)>0 && cast(amber,3)<=7);
  assert.equal(cast(amber,3),-cast(blue,3));
  assert.equal(cast(amber,47),0);
  assert.equal(cast([245,204,175],3),0);
  assert.equal(cast(amber,0),0);
});

test('Reflected light on the lower drop favors neutral references over skin',()=>{
  const lower=color=>{
    const scene=background((x,y)=>y>80 ? color : gray(158));
    return appearance(drop.image,finish(scene,point,drop,neutral));
  };
  const warm=lower([217,197,176]), cool=lower([176,197,217]), skin=lower([237,198,172]);
  const cast=(piece,y)=>rgb(piece,8,y)[0]-rgb(piece,8,y)[2];
  assert.ok(cast(warm,65)>cast(warm,6));
  assert.ok(cast(cool,65)<cast(cool,6));
  assert.equal(cast(skin,65),0);
});

test('Automatic exposure retains pearl highlights and saturated facet hue after slider gains',()=>{
  const image=picture(24,24,x=>x<16 ? gray(145) : x<20 ? gray(219) : x<23 ? gray(247) : [24,141,94]);
  const scene=background([235,215,195]), design={...silver,image};
  const fit=estimate(scene,point,design);
  assert.ok(fit.light>100 && fit.warmth>0);
  const adjusted=appearance(image,finish(scene,point,design,fit));
  const result=preview({image:adjusted,brightness:fit.light/100,warmth:fit.warmth},1);
  const mid=rgb(result,18,0), peak=rgb(result,21,0), gem=rgb(result,23,0);
  assert.ok(peak[0]<255 && peak[0]>mid[0] && peak[0]>peak[2]);
  assert.ok(Math.abs(gem[2]/gem[1]-94/141)<.02);
});
