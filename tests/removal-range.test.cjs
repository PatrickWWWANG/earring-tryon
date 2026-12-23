'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {detect} = require('../studio/removal.js');

// The label is the fractional area covered by the rendered object, before
// compositing it with a textured backdrop. There are no portrait fixtures.
const palettes = [
  [[235, 183, 155], [37, 25, 20]],
  [[160, 105, 78], [79, 53, 44]],
  [[96, 60, 43], [20, 15, 19]],
  [[204, 138, 103], [157, 123, 90]]
];
const stones = [[21, 116, 88], [42, 74, 156], [173, 40, 72], [110, 56, 153]];

function sample(kind, x, y, index, dim) {
  const glint = 36 * Math.sin(278 * x + 97 * y);
  const silver = dim ? [150 + glint, 151 + glint, 143 + glint] :
    [167 + glint, 171 + glint, 176 + glint];
  if (kind === 'hoop') {
    const r = Math.hypot(x / .061, (y - .084) / .084);
    if (Math.abs(r - 1) <= .068) return silver;
  } else if (kind === 'drop') {
    if (x*x + y*y < .017**2) return silver;
    if (Math.hypot(x/.034, (y-.174)/.05) < 1) {
      return stones[index].map(c => c + glint * .36);
    }
    // A glint interrupted by two dark links at the clasp.
    if (Math.abs(x) < .0036 && y > 0 && y < .14 &&
        Math.abs(y-.049) > .004 && Math.abs(y-.092) > .004) return silver;
  } else if (kind === 'pearl') {
    const r = Math.hypot(x, y) / .026;
    const c = (dim ? 214 - 54 * r*r : 239 - 46 * r*r) - 600 * (x + y);
    if (r <= 1) return [c+5, c+1, c-9];
  } else if (kind === 'hair') {
    if (Math.abs(x - .024 * Math.sin(y*7)) < .004 && y > -.08 && y < .25) return silver;
  } else if (kind === 'eye') {
    if (x*x + y*y < .022**2) return [60, 45, 32];
    if (Math.abs(y) < .018 * (1 - (x/.065)**2)) return [197, 186, 181];
  } else if (kind === 'collar') {
    if (y > .13 + .7*Math.abs(x)) return silver;
  } else if (kind === 'mole') {
    if (x*x + y*y < .012**2) return [61, 36, 24];
  } else if (kind === 'glints') {
    if (Math.hypot(x, y) < .005 || Math.hypot(x-.035, y+.025) < .006) return silver;
  }
}

function scene(kind, face, index, dim) {
  const width = Math.round(.68 * face), height = Math.round(.92 * face);
  const data = new Uint8ClampedArray(width * height * 4);
  const truth = new Uint8Array(width * height);
  const [skin, hair] = palettes[index];
  const x = width / 2, y = face * .28;
  const lean = (dim ? [.15, -.13, .18, -.17] : [-.09, .04, .11, 0])[index];
  const sx = dim ? [.82,1.1,.94,1.17][index] : 1;
  const sy = dim ? [1.14,.9,1.08,1][index] : 1;
  for (let row=0, p=0; row<height; row++) for (let col=0; col<width; col++, p++) {
    const u = (col + .5 - x) / face, v = (row + .5 - y) / face;
    const blend = Math.max(0, Math.min(1, (.066 - v - .47*u) * 70));
    const light = 3*Math.sin(.64*col - .17*row) + 7*Math.cos(.12*col + .06*row);
    for (let k=0; k<3; k++) data[p*4+k] = blend*skin[k] + (1-blend)*hair[k] + light;
    data[p*4+3] = 255;
    if (Math.abs(u) > .14 || v < -.1 || v > .3) continue;
    let r=0, g=0, b=0;
    for (const i of [-.25, .25]) for (const j of [-.25, .25]) {
      const rgb = sample(kind, (u+i/face-lean*v)/sx, (v+j/face)/sy, index, dim);
      if (!rgb) continue;
      r+=rgb[0]; g+=rgb[1]; b+=rgb[2];
      truth[p]++;
    }
    if (truth[p]) {
      const free = 4 - truth[p];
      data[4*p] = (free*data[4*p] + r)/4;
      data[4*p+1] = (free*data[4*p+1] + g)/4;
      data[4*p+2] = (free*data[4*p+2] + b)/4;
    }
  }
  const dx = [.012, -.039, .067, -.08][index];
  const dy = [-.027, .039, -.051, -.035][index];
  return {image:{width, height, data}, truth, x, y,
    estimate:{x:x+dx*face, y:y+dy*face}};
}

function score(kind, face, index, dim) {
  const {image, truth, estimate, x, y} = scene(kind, face, index, dim);
  const result = detect(image, [estimate], face);
  if (!result) return {coverage:0, precision:0, error:1};
  const {mask, pins} = result;
  let covered=0, hit=0, marked=0;
  for (let j=0, i=0; j<mask.height; j++) for (let k=0; k<mask.width; k++, i++) {
    if (!mask.data[i]) continue;
    marked++;
    const alpha = truth[(j+mask.y)*image.width + k+mask.x];
    if (alpha) hit++;
    covered+=alpha;
  }
  const pin = pins[0] || estimate;
  return {coverage:covered/truth.reduce((a,b)=>a+b, 0), precision:hit/marked,
    error:Math.hypot(pin.x-x, pin.y-y)/face};
}

const series = [[false, [180, 330, 540]], [true, [140, 225, 410, 650]]];
for (const [dim, sizes] of series) for (const kind of ['hoop', 'drop', 'pearl']) {
  const lighting = dim ? 'dim' : 'bright';
  test('Automatic repair coverage, precision and attachment for ' + lighting + ' ' + kind, t => {
    let accepted=0, count=0;
    for (const face of sizes) for (let i=0; i<palettes.length; i++) {
      const {coverage, precision, error} = score(kind, face, i, dim);
      count++;
      if (coverage>=.9 && precision>=.86 && error<=.024) accepted++;
      else t.diagnostic(`face=${face} palette=${i} coverage=${coverage.toFixed(2)} ` +
        `precision=${precision.toFixed(2)} pinError=${error.toFixed(3)}`);
    }
    t.diagnostic(kind + ' ' + accepted + '/' + count);
    assert.equal(accepted,count);
  });
}

const distractions = ['bare','hair','eye','collar','mole','glints'];

test('Bare ears, strands, eyes, glints, collars and skin marks stay untouched', () => {
  const rejected = [];
  for (const kind of distractions) {
    for (const [dim,sizes] of series) for (const face of sizes) for (let i=0; i<palettes.length; i++) {
      const {image, x, y} = scene(kind, face, i, dim);
      if (detect(image, [{x,y}], face)) rejected.push([kind, face, i]);
    }
  }
  assert.deepEqual(rejected, []);
});

// At these scales a chain or rim can be narrower than one pixel. Track
// misses separately from false repairs to keep conservative abstention safe.
test('Small face stress sweep across both lighting conditions', t => {
  let accepted=0, positives=0, negatives=0;
  for (const face of [95,111,128,154,167,197,238]) for (const dim of [false,true]) {
    for (let i=0; i<palettes.length; i++) {
      for (const kind of ['hoop','drop','pearl']) {
        const {coverage, precision, error}=score(kind,face,i,dim);
        positives++;
        if (coverage>=.9 && precision>=.86 && error<=.024) accepted++;
      }
      for (const kind of distractions) {
        const {image,x,y}=scene(kind,face,i,dim);
        assert.ok(!detect(image,[{x,y}],face), `${kind} face=${face} palette=${i} dim=${dim}`);
        negatives++;
      }
    }
  }
  t.diagnostic(`Passed ${accepted}/${positives} placements. Preserved ${negatives} negatives.`);
  assert.ok(accepted/positives>=.8);
});
