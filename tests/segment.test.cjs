'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { prepare, refine } = require('../studio/segment.js');
const assets = path.resolve(__dirname, '../studio/assets/segmentation');

function ring() {
  const width = 420, height = 540;
  const data = new Uint8ClampedArray(width * height * 4);
  const truth = new Uint8Array(width * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const ripple = 55 + 29 * Math.sin(0.04 * x + Math.sin(y * 0.03)) + 11 * Math.cos(0.1 * y);
      const d = Math.hypot(x - 210, (y - 300) * 0.76);
      const stud = Math.hypot(x - 210, y - 93) < 32;
      const jewelry = stud || (d > 107 && d < 136);
      const highlight = 34 * Math.cos(d * 0.27) + 21 * Math.sin(x * 0.05);
      data[i] = jewelry ? 226 + highlight : ripple;
      data[i + 1] = jewelry ? 173 + highlight : ripple + 25;
      data[i + 2] = jewelry ? 77 + highlight : ripple + 43;
      data[i + 3] = 255;
      truth[i / 4] = Number(jewelry);
    }
  }
  return { source: { width, height, data }, truth };
}

function page(Worker) {
  const sandbox = {
    document: { currentScript: { src: 'https://studio.example/shop/studio/segment.js?v=1' } },
    location: { origin: 'https://studio.example' },
    URL, Worker, WebAssembly, Math, Uint8ClampedArray, setTimeout, clearTimeout
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../studio/segment.js'), 'utf8'), sandbox);
  return sandbox.TrySegment;
}

test('packaged model and runtime match the documented releases', () => {
  const notice = fs.readFileSync(path.join(assets, 'NOTICE.txt'), 'utf8');
  for (const name of ['u2netp.onnx', 'ort.wasm.bundle.min.js', 'ort-wasm-simd-threaded.wasm']) {
    const bytes = fs.readFileSync(path.join(assets, name));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.ok(notice.includes(digest), name + ' must match NOTICE.txt');
    assert.ok(bytes.length < 20 * 1024 * 1024);
  }
});

test('uniform input and invalid sizes do not start a worker or load a model', async () => {
  let workers = 0;
  const { segment } = page(class { constructor() { workers++; } });
  const data = new Uint8ClampedArray(100 * 160 * 4).fill(255);
  assert.equal(await segment({ width: 100, height: 160, data }), null);
  assert.equal(await segment({ width: 160, height: 160, data }), null);
  assert.equal(await segment({ width: 1801, height: 2, data }), null);
  assert.equal(workers, 0);
});

test('unsupported workers and load errors fall back without editing the input', async () => {
  const { source } = ring();
  const original = source.data.slice();
  let terminated = false;
  const api = page(class {
    postMessage() { this.onerror(); }
    terminate() { terminated = true; }
  });
  assert.equal(await page(undefined).segment(source), null);
  assert.equal(await api.segment(source), null);
  assert.equal(terminated, true);
  assert.deepEqual(source.data, original);
});

test('a newer product cancels the old worker and ignores late events from it', async () => {
  const jobs = [];
  const api = page(class {
    postMessage() { jobs.push(this); }
    terminate() { this.stopped = true; }
  });
  const first = ring().source;
  const second = ring().source;
  second.data[0] = 183;
  const oldResult = api.segment(first);
  const newResult = api.segment(second);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].stopped, true);
  assert.equal(await oldResult, null);
  jobs[0].onmessage({ data: null });
  assert.ok(!jobs[1].stopped);
  const mask = new Float32Array(320 * 320);
  for (let y = 60; y < 260; y++) mask.fill(1, y * 320 + 60, y * 320 + 260);
  jobs[1].onmessage({ data: mask });
  assert.equal((await newResult).data[0], 183);
  assert.equal(jobs[1].stopped, true);
  const abandoned = api.segment(first);
  api.cancel();
  api.cancel();
  assert.equal(await abandoned, null);
  assert.equal(jobs[2].stopped, true);
});

test('a canceled large cutout cannot resume between full-resolution passes', async () => {
  const source = { width: 640, height: 640, data: new Uint8ClampedArray(640*640*4).fill(255) };
  source.data[0] = 10;
  const mask = new Float32Array(320*320);
  for (let y=80; y<240; y++) mask.fill(1,y*320+80,y*320+240);
  const api = page(class {
    postMessage() { this.onmessage({ data:mask }); }
    terminate() {}
  });
  const job = api.segment(source);
  await new Promise(resolve => setTimeout(resolve,0));
  api.cancel();
  assert.equal(await job,null);
});

test('weak, full-frame and invalid maps fail safely, while partial alpha and hidden RGB survive', () => {
  const source = { width: 320, height: 320, data: new Uint8ClampedArray(320 * 320 * 4).fill(210) };
  const mask = new Float32Array(320 * 320);
  let rgb = prepare(source);
  assert.equal(refine(source, rgb, mask.fill(0.85)), null);
  mask[0] = 0;
  assert.equal(refine(source, rgb, mask), null);
  mask.fill(0.1);
  mask[1] = NaN;
  assert.equal(refine(source, rgb, mask), null);
  mask.fill(0);
  for (let y = 90; y < 230; y++) mask.fill(1, y * 320 + 90, y * 320 + 230);
  const index = (160 * 320 + 160) * 4;
  source.data.set([10, 20, 30, 0, 211, 153, 91, 130], index);
  rgb = prepare(source);
  const result = refine(source, rgb, mask);
  assert.deepEqual(result.data.slice(index, index + 8), source.data.slice(index, index + 8));
  assert.equal(result.data[3], 0);
});

test('real U²-NetP and WASM extract a hoop on a textured surface without uploading the source', async () => {
  const { source, truth } = ring();
  const original = source.data.slice();
  const { infer } = await import('../studio/assets/segmentation/worker.js');
  const requests = [];
  let terminated = false;
  const api = page(class {
    constructor(url, options) {
      assert.equal(url.href, 'https://studio.example/shop/studio/assets/segmentation/worker.js?v=1');
      assert.equal(options.type, 'module');
    }
    postMessage(rgb) {
      assert.equal(rgb.length, 320 * 320 * 3);
      infer(rgb, name => {
        requests.push(name);
        return new Uint8Array(fs.readFileSync(path.join(assets, name)));
      }).then(data => this.onmessage({ data }), error => this.onerror(error));
    }
    terminate() { terminated = true; }
  });
  const result = await api.segment(source);
  assert.deepEqual(requests, ['ort-wasm-simd-threaded.wasm', 'u2netp.onnx']);
  assert.equal(terminated, true);
  assert.equal(result.width, source.width);
  assert.equal(result.height, source.height);
  assert.deepEqual(source.data, original);
  let overlap = 0, union = 0, soft = 0;
  for (let p = 0, j = 0; p < truth.length; p++, j += 4) {
    const alpha = result.data[j + 3];
    if (alpha >= 128 && truth[p]) overlap++;
    if (alpha >= 128 || truth[p]) union++;
    if (alpha > 0 && alpha < 255) soft++;
    for (let c = 0; c < 3; c++) assert.equal(result.data[j + c], original[j + c]);
  }
  assert.ok(overlap / union > 0.85);
  assert.ok(soft > 0);
  assert.equal(result.data[(300 * source.width + 210) * 4 + 3], 0);
});

// A generated pendant on wavy fabric. The left, center and right links are
// one, three and five pixels wide. The left one is narrower than a model cell.
function chandelier(width = 768, height = 960) {
  const data = new Uint8ClampedArray(width * height * 4);
  const truth = new Uint8Array(width * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const u = x - width/2, v = y;
      const stud = Math.hypot(u,v-116);
      const arc = Math.hypot(u,(v-320)*1.5);
      const arch = v <= 320 && arc > 125 && arc < 146;
      const post = Math.abs(u) <= 4 && v >= 145 && v <= 238;
      let strand = false, bead = false, gem = false;
      for (const k of [-1,0,1]) {
        const axis = u - 135*k, start = k ? 312 : 230;
        const end = k ? 708 : 840;
        if (Math.abs(axis) <= (k + 1) && v >= start && v < end) strand = true;
        const d = Math.min(Math.hypot(axis, v - end), Math.hypot(axis, v - start));
        if (d < 26) bead = true;
        if (d < 17) gem = true;
      }
      const type = stud < 26 || gem ? 3 : bead || stud < 39 || arch || post ? 2 : strand ? 1 : 0;
      const grain = 85 + 37*Math.sin(0.035*x + 0.7*Math.sin(0.07*y)) + 14*Math.cos(y*0.08);
      const glint = 35 * Math.sin(0.08*x + 0.15*y);
      data[i] = type === 3 ? 85 : type ? 210+glint : grain;
      data[i+1] = type === 3 ? 5 : type ? 163+glint : grain+27;
      data[i+2] = type === 3 ? 22 : type ? 62+glint : grain+53;
      data[i+3] = 255;
      truth[i/4] = type;
    }
  }
  return {source:{width,height,data},truth};
}

test('real U²-NetP retains all three fine gold links and dark red stones on fabric', async () => {
  const { source, truth } = chandelier();
  const { infer } = await import('../studio/assets/segmentation/worker.js');
  const rgb = prepare(source);
  const raw = await infer(rgb, name => new Uint8Array(fs.readFileSync(path.join(assets, name))));
  const result = refine(source, rgb, raw);
  assert.ok(result);
  const count = [0, 0, 0, 0], visible = [0, 0, 0, 0];
  for (let p = 0; p < truth.length; p++) {
    const label = truth[p];
    count[label]++;
    if (result.data[p*4+3] >= 128) visible[label]++;
  }
  assert.ok(visible[0] < 0.001 * count[0], 'little fabric remains');
  assert.ok(visible[1] > 0.98 * count[1], 'most strand pixels survive');
  assert.ok(visible[2] > 0.97 * count[2], 'gold stays intact');
  assert.ok(visible[3] > 0.99 * count[3], 'preserve dark stones');
  const thin = source.width / 2 - 135;
  for (let y = 350; y < 675; y++) {
    const offset = (y*source.width + thin)*4;
    assert.ok(result.data[offset+3] >= 200, 'the left chain is continuous');
    assert.equal(result.data[offset-1], 0, 'the chain does not expand');
    assert.equal(result.data[offset+7], 0);
  }
});

test('coarse saliency cannot bridge empty spaces or grow a disconnected metal fleck', () => {
  const { source } = chandelier();
  const { data, width } = source;
  const alpha = (x, y) => (y*width + x)*4 + 3;
  const center = width / 2;
  const left = center - 135;
  // Two false positives with the same color as the center of the product.
  // One is disconnected and the other extends down from a single anchor.
  for (let y = 332; y < 401; y++) {
    data.set([210, 163, 62, 255], alpha(28, y)-3);
    data.set([210, 163, 62, 255], alpha(left - 10, y)-3);
  }
  const saved = data.slice();
  const mask = new Float32Array(320*320);
  // The entire bottom is predicted solid except for the left chain.
  for (let y = 96; y < 245; y++) {
    mask.fill(1, y*320 + (y > 112 && y < 219 ? 110 : 95), y*320 + 222);
  }
  const result = refine(source, prepare(source), mask);
  assert.ok(result);
  assert.deepEqual(source.data, saved);
  for (let y = 360; y < 401; y++) {
    assert.equal(result.data[alpha(left,y)], 255);
    assert.equal(result.data[alpha(left - 10,y)], 0);
    assert.equal(result.data[alpha(28,y)], 0);
    assert.equal(result.data[alpha(center + 60,y)], 0);
  }
  assert.equal(result.data[alpha(left,708)], 255, 'ruby is still opaque');
});

test('color found occasionally on the backing cannot erase a saturated gemstone', () => {
  const width = 320, height = 320;
  const data = new Uint8ClampedArray(width * height * 4);
  const mask = new Float32Array(width * height);
  const teal = [12, 80, 73, 255];
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const frame = x >= 92 && x <= 228 && y >= 84 && y <= 236;
      const gold = frame && (x < 100 || x > 220 || y < 92 || y > 228);
      const stone = Math.hypot(x-160, y-160) < 38;
      const motif = y < 11 && x < 11;
      data.set(gold ? [214, 156, 56, 255] : stone || motif ? teal : [98, 114, 128, 255], p*4);
      mask[p] = Number(frame);
    }
  }
  const source = {width, height, data};
  const result = refine(source, prepare(source), mask);
  assert.equal(result.data[(160*width + 160)*4 + 3], 255);
  assert.equal(result.data[(160*width + 110)*4 + 3], 0);
});

test('a weak silver setting must attach to a confident blue gem before recovery', () => {
  const width = 320, height = 320;
  const data = new Uint8ClampedArray(width * height * 4);
  const mask = new Float32Array(width * height);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const gem = x >= 110 && x <= 210 && y >= 130 && y <= 235;
      const silver = y >= 81 && y < 130 && (Math.abs(x - 160) < 18 || Math.abs(x - 50) < 12);
      data.set(gem ? [12, 34, 150, 255] : silver ? [215, 220, 225, 255] : [121, 74, 78, 255], p * 4);
      mask[p] = gem ? 1 : silver ? 0.15 : 0;
    }
  }
  const source = {width, height, data};
  const result = refine(source, prepare(source), mask);
  assert.equal(result.data[(95*width + 160)*4 + 3], 255);
  assert.equal(result.data[(95*width + 50)*4 + 3], 0);
});

// Deliberately ambiguous saliency maps isolate the refinement step. Each
// fixture provides both the model's prediction and the true silhouette.
function refineFixture(draw) {
  const width = 320, height = 320;
  const data = new Uint8ClampedArray(width*height*4);
  const mask = new Float32Array(width*height), truth = new Uint8Array(width*height);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const [color, predicted, actual] = draw(x, y);
      data.set([...color, 255], p*4);
      mask[p] = Number(predicted);
      truth[p] = Number(actual);
    }
  }
  const source = {width, height, data};
  const result = refine(source, prepare(source), mask);
  assert.ok(result);
  let overlap = 0, union = 0;
  for (let p = 0; p < truth.length; p++) {
    const visible = result.data[p*4+3] >= 128;
    if (truth[p] && visible) overlap++;
    if (truth[p] || visible) union++;
  }
  assert.ok(overlap / union > .95, 'IoU ' + (overlap / union).toFixed(4));
  return require('../studio/cutout.js').analyze(result);
}

test('recover the rim when the model selects the stone visible inside an offset hoop', () => {
  for (const [inner, outer, predicted] of [[109,121,110], [88,114,114]]) {
    const cut = refineFixture((x, y) => {
      const radius = Math.hypot(x-148, (y-156)*.95);
      const metal = radius > inner && radius < outer;
      const grain = 151 + 25*Math.sin(.032*x+.08*y) + 13*Math.cos(.19*x);
      const v = metal ? 155 + 90*Math.cos(x*1.61+y*1.47) : grain;
      return [[v+4,v,v-4], radius < predicted, metal];
    });
    assert.ok(Math.abs(cut.anchorX-148) < 5);
    assert.ok(cut.anchorY < 65, 'mount on the rim');
  }
});

test('a round prediction with no reflective band must not turn into a hoop', () => {
  const cut = refineFixture((x, y) => {
    const inside = Math.hypot(x-164, y-157) < 114;
    const v = 147 + 14*Math.cos(y*.04) + 5*Math.sin(x*.09);
    return [[v+4,v,v-4], inside, inside];
  });
  assert.ok(Math.abs(cut.anchorY-157) < 2);
});

test('a smooth pearl survives when its lowlights match the weave of the linen', () => {
  refineFixture((x, y) => {
    const radius = Math.hypot(x-160, (y-160)*.74);
    const pearl = radius < 87;
    const linen = x%5 === 0 || y%4 === 0 ? 198 : 148;
    const v = pearl ? (radius > 75 ? 242 : 148) : linen;
    return [[v+31,v+11,v], pearl, pearl];
  });
});

test('distinguish near-black ruby facets from dark blue velvet', () => {
  refineFixture((x, y) => {
    const gem = Math.hypot(x-162, (y-151)*.75) < 97;
    const facet = Math.hypot(x-161, y-141) < 32;
    const color = facet ? [12,3,3] : [116,12,21];
    return [gem ? color : [3,4,12], gem, gem];
  });
});

test('reject blue shadows on fabric without erasing a blue stone set in silver', () => {
  const cut = refineFixture((x, y) => {
    const metal = Math.hypot(x-152, y-165) < 65;
    const shadow = Math.hypot(x-145, y-159) < 65;
    const gem = Math.hypot(x-156, y-165) < 11;
    const color = gem ? [15,32,39] : metal ? [172,170,171] : [8,15,19];
    const weave = x < 12 ? 19 : 100 + 11*Math.sin(x*.79+y*.84);
    return [metal || shadow ? color : [weave*.44,weave*.8,weave], metal || shadow, metal];
  });
  assert.ok(Math.abs(cut.anchorX-152) < 2 && Math.abs(cut.anchorY-165) < 2);
});
