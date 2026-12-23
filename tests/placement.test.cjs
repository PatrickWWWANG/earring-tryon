'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { weights, lobes, estimate, suggest } = require('../studio/placement.js');

const assets = path.join(__dirname, '..', 'studio', 'assets');
const file = fs.readFileSync(path.join(assets, 'vision', 'blaze_face_short_range.tflite'));
const model = weights(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const frame = data => ({ data, x:0, y:0, s:1, width:128, height:128 });
const uniform = frame(new Uint8ClampedArray(128 * 128 * 4).fill(180));

test('The local BlazeFace model matches the published file', () => {
  assert.equal(createHash('sha256').update(file).digest('hex'),
    'b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f');
  assert.throws(() => weights(new ArrayBuffer(10)));
});

test('No placement on empty input or a blank photo', async () => {
  assert.deepEqual(await suggest(null), []);
  assert.deepEqual(estimate(model, uniform), []);
});

test('Frontal landmarks give two estimates below the ears, excluding clipped or hidden ears', () => {
  const face = { width:64, points:[[53,43],[75,43],[64,56],[64,67],[34,52],[94,52]]
    .map(([x,y]) => ({x,y})) };
  const points = lobes(face, uniform);
  assert.equal(points.length, 2);
  assert.ok(points.every(p => p.y > 52/128 && p.y < 70/128 && p.faceWidth === 64));
  assert.ok(points.every(p => p.roll === 0 && p.yaw === 0 && p.side === Math.sign(p.x - 0.5)));
  // The same landmarks projected back from an upper-center crop of a
  // 1000px tall preview whose 580px square was resized to 128px.
  const crop = { ...uniform, x:10, y:151.2, s:128/580, width:600, height:1000 };
  const cropped = lobes(face, crop);
  assert.equal(cropped.length, 2);
  for (const [i, p] of cropped.entries()) {
    assert.equal(p.faceWidth, 290);
    assert.ok(Math.abs(p.x * crop.width - (crop.x + points[i].x * 580)) < 1e-6);
    assert.ok(Math.abs(p.y * crop.height - (crop.y + points[i].y * 580)) < 1e-6);
  }
  assert.equal(lobes(face, { ...uniform, x:-40, width:48 }).length, 0);
  face.points[4].x = 51;
  const side = lobes(face, uniform);
  assert.equal(side.length, 1);
  assert.ok(side[0].x > 0.7);
});

test('Turning and tilting the head give separate pose cues for each visible ear', () => {
  const turned = [[53,43],[75,43],[70,56],[67,67],[31,52],[85,52]];
  for (const degrees of [-22, 0, 17]) {
    const angle = degrees * Math.PI/180;
    const points = turned.map(([x,y]) => ({
      x:64 + (x-64)*Math.cos(angle) - (y-64)*Math.sin(angle),
      y:64 + (x-64)*Math.sin(angle) + (y-64)*Math.cos(angle)
    }));
    const ears = lobes({width:64, points}, uniform);
    assert.deepEqual(ears.map(ear => ear.side).sort(), [-1,1]);
    for (const ear of ears) {
      assert.ok(Math.abs(ear.roll - degrees) < 1e-8);
      assert.ok(Math.abs(ear.yaw - 0.45) < 1e-8);
    }
  }
});

function sample(t) {
  // Pillow is optional. Use it solely to decode the existing WebP fixture.
  const decode = 'from PIL import Image; import sys; ' +
    'sys.stdout.buffer.write(Image.open(sys.argv[1]).convert("RGBA").resize((128,128)).tobytes())';
  const result = spawnSync('python', ['-c', decode, path.join(assets, 'portrait.webp')]);
  if (result.error?.code === 'ENOENT' || /No module named .PIL/.test(result.stderr)) {
    t.skip('Install Python and Pillow to test the WebP portrait');
    return null;
  }
  assert.equal(result.status, 0, String(result.stderr));
  return new Uint8ClampedArray(result.stdout);
}

test('The bundled sample gives one visible lobe and follows horizontal reflection', t => {
  const data = sample(t);
  if (!data) return;
  const points = estimate(model, frame(data), () => assert.fail('A large face needs no extra crop'));
  assert.equal(points.length, 1);
  assert.ok(Math.abs(points[0].x - 0.72) < 0.04 && Math.abs(points[0].y - 0.45) < 0.04);
  assert.ok(Math.abs(points[0].faceWidth / 128 - 0.584) < 0.025);
  const crop = {data, x:37, y:170, width:600, height:880, s:128/320};
  const [offset] = estimate(model, crop);
  assert.ok(Math.abs(offset.x * crop.width - (crop.x + points[0].x * 320)) < 1e-6);
  assert.ok(Math.abs(offset.y * crop.height - (crop.y + points[0].y * 320)) < 1e-6);
  assert.ok(Math.abs(offset.roll - points[0].roll) < 1e-6);
  const pixels = new Uint32Array(data.buffer);
  for (let i = 0; i < pixels.length; i += 128) pixels.subarray(i, i + 128).reverse();
  const mirrored = estimate(model, frame(data));
  assert.equal(mirrored.length, 1);
  assert.ok(Math.abs(mirrored[0].x + points[0].x - 1) < 0.01);
  assert.ok(Math.abs(mirrored[0].y - points[0].y) < 0.01);
  assert.ok(Math.abs(mirrored[0].faceWidth - points[0].faceWidth) < 0.01);
  assert.equal(points[0].side, 1);
  assert.equal(mirrored[0].side, -1);
  assert.ok(points[0].yaw < -0.5 && points[0].yaw >= -1);
  assert.ok(Math.abs(mirrored[0].yaw + points[0].yaw) < 0.01);
  assert.ok(Math.abs(mirrored[0].roll + points[0].roll) < 0.1);
});

test('A small off-center face gets one sharper crop and rejects a different face location', t => {
  const source = sample(t);
  if (!source) return;
  // Place the bundled portrait inside a larger scene. Read each model
  // input directly from the fixture, so the second pass sees finer details.
  const pixels = new Uint32Array(source.buffer);
  function scene({x=0, y=0, side=128} = {}, left=25) {
    const data = new Uint8ClampedArray(128*128*4).fill(155);
    const dst = new Uint32Array(data.buffer);
    for (let j = 0; j < 128; j++) {
      for (let i = 0; i < 128; i++) {
        const u = Math.floor((x + (i+0.5)*side/128 - left)*4);
        const v = Math.floor((y + (j+0.5)*side/128 - 38)*4);
        if (u >= 0 && u < 128 && v >= 0 && v < 128) dst[j*128+i] = pixels[v*128+u];
      }
    }
    return {...frame(data), x, y, s:128/side};
  }
  const full = scene(), coarse = estimate(model, full);
  let crops = 0;
  const refined = estimate(model, full, crop => {
    crops++;
    assert.ok(crop.side < 95 && crop.side > 48);
    assert.ok(crop.x >= 0 && crop.y >= 0 && crop.x + crop.side <= 128 && crop.y + crop.side <= 128);
    return scene(crop);
  });
  assert.equal(crops, 1);
  assert.equal(refined.length, 1);
  assert.equal(refined[0].side, 1);
  const error = p => Math.hypot(p.x*128 - (25 + 0.72*32), p.y*128 - (38 + 0.45*32));
  assert.ok(error(refined[0]) < 1.5);
  assert.ok(error(refined[0]) < error(coarse[0]));
  assert.deepEqual(estimate(model, full, crop => scene(crop, 41)), coarse);
});

test('A stalled model body times out, retries once, and allows a subsequent load', async t => {
  const attempts = [];
  // Accelerate the network deadline while letting inference yield normally.
  const schedule = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => schedule(fn, ms ? 10 : 0));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    attempts.push({ url, ...options });
    if (attempts.length === 1) return { ok:true, arrayBuffer:() => new Promise(() => {}) };
    if (attempts.length === 2) throw Error('Offline');
    return { ok:true, arrayBuffer:async () => file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) };
  });
  globalThis.document = { createElement:() => ({
    getContext:() => ({ drawImage() {}, getImageData:() => uniform })
  }) };
  t.after(() => { delete globalThis.document; });
  const canvas = { width:128, height:128 };
  await assert.rejects(suggest(canvas), { name:'Error', message:/[\u4e00-\u9fff]/ });
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].signal.aborted, true);
  assert.equal(attempts[1].cache, 'reload');
  assert.equal((await suggest(canvas)).length, 0);
  assert.equal(attempts.length, 3);
  assert.ok(attempts.every(p => p.mode === 'same-origin' && p.url === 'studio/assets/vision/blaze_face_short_range.tflite'));
});

// Sample a virtual scene on demand. Each crop reads the same source WebP
// at a different resolution, as drawImage would in the browser.
function rasterize(source, {width,height,items}, dx, dy, w, h) {
  const data = new Uint8ClampedArray(128*128*4);
  for (let y=0; y<128; y++) for (let x=0; x<128; x++) {
    const u=(x+0.5-dx)/w, v=(y+0.5-dy)/h;
    if (u<0 || v<0 || u>=1 || v>=1) continue;
    const j=4*(y*128+x);
    data.fill(155,j,j+3);
    data[j+3]=255;
    for (const {cx=0.5,cy=0.5,scale=1,angle=0,contrast=1} of items) {
      const a=angle*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
      const k=128/scale/Math.max(width,height);
      const X=k*(u-cx)*width, Y=k*(v-cy)*height;
      const sx=Math.floor(64+X*c+Y*s), sy=Math.floor(64-X*s+Y*c);
      if (sx<0 || sy<0 || sx>=128 || sy>=128) continue;
      for (let i=0; i<3; i++) data[j+i]=155+contrast*(source[4*(sy*128+sx)+i]-155);
    }
  }
  return data;
}

test('Real-model fallback recovers distant, flat and tilted portraits and rejects competing subjects', async t => {
  const source=sample(t);
  if (!source) return;
  t.mock.method(globalThis, 'fetch', async () => ({ ok:true,
    arrayBuffer:async () => file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) }));
  let draws=0;
  globalThis.document={ createElement:() => ({ getContext:() => {
    let data;
    return {
      drawImage(...args) { draws++; data=rasterize(source,...args); },
      getImageData:() => ({data})
    };
  } }) };
  t.after(() => { delete globalThis.document; });
  const corners=[[0.16,0.18],[0.84,0.19],[0.14,0.83],[0.87,0.82]];
  const cases=[
    ...corners.flatMap(([cx,cy]) => [0.115,0.15].map(scale => ({cx,cy,scale}))),
    {width:96,cx:0.15,cy:0.2,scale:0.15},
    {height:96,cx:0.83,cy:0.82,scale:0.15},
    {angle:110,scale:0.74}, {height:96,angle:-102,scale:0.74},
    {contrast:0.07,scale:0.74}, {contrast:0.1,scale:0.74}
  ];
  for (const item of cases) {
    draws=0;
    const {width=128,height=128,cx=0.5,cy=0.5,angle=0,scale}=item;
    const points=await suggest({width,height,items:[item]});
    const detail=JSON.stringify({item,points});
    assert.equal(points.length,1,detail);
    assert.equal(points[0].side,1,detail);
    const rad=angle*Math.PI/180, c=Math.cos(rad), s=Math.sin(rad);
    const k=scale*Math.max(width,height);
    // The bundled lobe lies near (0.72, 0.45) in the original photo.
    const dx=(points[0].x-cx)*width-(0.22*c+0.05*s)*k;
    const dy=(points[0].y-cy)*height-(-0.05*c+0.22*s)*k;
    assert.ok(Math.hypot(dx,dy) < 0.1*0.584*k,detail);
    assert.ok(Math.abs(points[0].roll-angle)<20,detail);
    assert.ok(draws<=7);
  }
  assert.deepEqual(await suggest({width:128,height:128,items:[cases[0],cases[6]]}),[]);
  assert.deepEqual(await suggest({width:128,height:96,items:[]}),[]);
});
