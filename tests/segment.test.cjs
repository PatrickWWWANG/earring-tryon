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
