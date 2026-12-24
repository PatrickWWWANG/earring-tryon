'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recover } = require('../studio/links.js');

function fixture({ missing = false, broken = false, weak = false, broad = false,
  camouflage = false, transparent = false } = {}) {
  const width = 96, height = 128, n = width*height;
  const src = new Uint8ClampedArray(4*n), output = new Uint8ClampedArray(4*n);
  const support = new Uint8Array(n);
  const path = [];
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const stud = Math.hypot(x-44,y-29) <= 13;
      const pendant = !missing && Math.hypot(x-49,y-95) <= 13;
      const center = 44 + Math.round(5*Math.sin((y-42)/26));
      const link = y >= 42 && y <= 82 && Math.abs(x-center) <= (broad ? 25 : 1);
      const metal = stud || pendant || (link && !(broken && y === 60));
      const dim = y % 7 < 3;
      const gold = dim ? [165,128,62] : [245,208,142];
      src.set(metal || camouflage ? gold : [151,100,60], 4*p);
      src[4*p+3] = transparent && link && y === 60 ? 0 : 255;
      output.set(src.subarray(4*p,4*p+3),4*p);
      if (stud || pendant) {
        output[4*p+3] = 255;
        support[p] = 240;
      } else if (link) {
        path.push(p);
        support[p] = weak ? 0 : 35;
      }
    }
  }
  return { source: { width, height, data: src }, output, support, path };
}

test('recover the actual curved chain between supported pieces without changing RGB or nearby pixels', () => {
  const { source, output, support, path } = fixture();
  const before = source.data.slice(), prior = output.slice(), scores = support.slice();
  assert.equal(recover(source,output,support),path.length);
  assert.deepEqual(source.data,before);
  assert.deepEqual(support,scores);
  for (const p of path) {
    assert.ok(output[4*p+3] >= 200);
    prior[4*p+3] = output[4*p+3];
  }
  assert.deepEqual(output,prior);
});

test('do not thicken the weak edges along an intact chain', () => {
  const { source, output, support, path } = fixture();
  for (const p of path) {
    output[4*p+3] = 42;
    if (!path.includes(p-1) || !path.includes(p+1)) continue;
    output[4*p+3] = 255;
    support[p] = 255;
  }
  const prior = output.slice();
  assert.equal(recover(source,output,support),0);
  assert.deepEqual(output,prior);
});

for (const [name, options] of [
  ['one-ended trail', { missing: true }],
  ['gap in the visible trace', { broken: true }],
  ['no model evidence', { weak: true }],
  ['broad spill', { broad: true }],
  ['indistinguishable background', { camouflage: true }],
  ['transparent break', { transparent: true }]
]) {
  test('skip a suspected link with ' + name, () => {
    const { source, output, support } = fixture(options);
    const prior = output.slice();
    assert.equal(recover(source,output,support),0);
    assert.deepEqual(output,prior);
  });
}
