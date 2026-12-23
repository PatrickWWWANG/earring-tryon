// One disposable module worker, one single-threaded WASM heap, no network inputs.
import * as ort from '../segmentation/ort.wasm.bundle.min.js';

const wasm = '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d';
const progress = message => self.postMessage({ message });

async function read(file, [length, hash]) {
  const url = new URL(file, import.meta.url);
  if (hash !== wasm) url.searchParams.set('v', hash.slice(0, 16));
  for (const cache of ['force-cache', 'reload']) {
    const response = await fetch(url, {
      cache, mode: 'same-origin', redirect: 'error', credentials: 'same-origin'
    }).catch(() => null);
    if (!response?.ok) throw new Error('模型下载失败，请检查网络。');
    const bytes = await response.arrayBuffer();
    if (length && bytes.byteLength !== length) continue;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(digest, x => x.toString(16).padStart(2, '0')).join('') === hash) {
      return new Uint8Array(bytes);
    }
  }
  throw new Error('模型文件校验失败，请重试。');
}

// Each group of 64 coefficients has its own FP32 scale. Reuse one set of
// tensors through all 18 residual blocks, including for a second ear.
function unpack(weights, bytes, offset) {
  for (const { data } of weights) {
    const size = data.length;
    if (size < 16384) {
      data.set(new Float32Array(bytes.buffer, offset, size));
      offset += size * 4;
      continue;
    }
    const scales = new Float32Array(bytes.buffer, offset, size / 64);
    offset += scales.byteLength;
    for (let i = 0, g = 0; i < size; g++) {
      const s = scales[g], end = i + 64;
      while (i < end) data[i++] = (bytes[offset++] - 127) * s;
    }
  }
  return offset;
}

// Convolutions near the input and output operate on high-resolution features.
// Preserve 16+ context rows on each interior side, aligned to the 8x stride.
// Stitch only the valid centers. Never stripe the nonlocal Fourier layers.
async function forward(stage, session, feeds, previous, side) {
  if (stage === 'block') {
    const out = await session.run({ ...feeds, x0: previous[0], x1: previous[1] });
    return session.outputNames.map(name => out[name]);
  }
  const encode = stage === 'encode';
  const src = encode ? 1 : 8, dst = encode ? 8 : 1;
  const height = session.inputMetadata[0].shape[2] * src;
  const output = (encode ? [128, 384] : [3]).map(channels => {
    const n = side / dst;
    return new ort.Tensor('float32', new Float32Array(n * n * channels), [1, channels, n, n]);
  });
  function copy(input, y, target, top, count) {
    const [, channels, rows, width] = input.dims;
    for (let c = 0; c < channels; c++) {
      const start = (rows * c + y) * width;
      target.data.set(input.data.subarray(start, start + count * width),
        (target.dims[2] * c + top) * width);
    }
  }
  const strips = previous.map((t, i) => {
    const shape = session.inputMetadata[i].shape;
    return new ort.Tensor('float32', new Float32Array(shape[1] * shape[2] * shape[3]), shape);
  });
  for (let top = 0; top < side;) {
    const start = Math.min(Math.max(0, top - 16), side - height);
    const end = start + height === side ? side : start + height - 16;
    previous.forEach((t, i) => copy(t, start / src, strips[i], 0, height / src));
    const out = await session.run({ ...feeds, x0: strips[0], x1: strips[1] });
    session.outputNames.forEach((name, i) => {
      copy(out[name], (top - start) / dst, output[i], top / dst, (end - top) / dst);
      out[name].dispose();
    });
    top = end;
  }
  strips.forEach(t => t.dispose());
  return output;
}

async function predict({ inputs, side, version }) {
  progress('正在加载本机运行环境…');
  const raw = await read('manifest.json', [0, version]);
  const { files } = JSON.parse(new TextDecoder().decode(raw));
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  ort.env.wasm.wasmBinary = await read('../segmentation/ort-wasm-simd-threaded.wasm', [14848852, wasm]);
  const activations = inputs.map(({ image, mask }) => [
    new ort.Tensor('float32', image, [1, 3, side, side]),
    new ort.Tensor('float32', mask, [1, 1, side, side])
  ]);
  const stages = ['encode', 'block', 'decode'];
  const names = ['encode.bin', ...Array.from({ length: 6 }, (_, i) => 'block-' + i + '.bin'), 'decode.bin'];
  // At most one compressed shard in flight in addition to the one being used.
  const load = i => read(names[i], files[names[i]]).catch(error => ({ error }));
  let next = load(0), group = 0, done = 0;
  for (const stage of stages) {
    const graph = stage + '-' + side + '.onnx';
    const session = await ort.InferenceSession.create(await read(graph, files[graph]), {
      executionProviders: ['wasm'], enableCpuMemArena: false
    });
    const feeds = {}, weights = [];
    try {
      for (const { name, shape } of session.inputMetadata.slice(2)) {
        const size = shape.reduce((a, b) => a * b, 1);
        feeds[name] = new ort.Tensor('float32', new Float32Array(size), shape);
        weights.push(feeds[name]);
      }
      for (let shard = 0; shard < (stage === 'block' ? 6 : 1); shard++) {
        progress('正在加载模型 ' + (group + 1) + '/' + names.length + '…');
        const bytes = await next;
        if (bytes.error) throw bytes.error;
        next = ++group < names.length ? load(group) : null;
        let offset = 0;
        for (let i = 0; i < (stage === 'block' ? 3 : 1); i++) {
          offset = unpack(weights, bytes, offset);
          for (let ear = 0; ear < activations.length; ear++) {
            const previous = activations[ear];
            activations[ear] = await forward(stage, session, feeds, previous, side);
            previous.forEach(t => t.dispose());
            const percent = Math.floor(++done * 100 / (20 * inputs.length));
            progress('正在本机修补… ' + percent + '%');
          }
        }
        if (offset !== bytes.length) throw new Error('模型数据不完整。');
      }
    } finally {
      weights.forEach(t => t.dispose());
      await session.release();
    }
  }
  return activations.map(a => a[0].data);
}

self.onmessage = async ({ data }) => {
  try {
    const output = await predict(data);
    self.postMessage({ output }, output.map(a => a.buffer));
  } catch (e) {
    const error = /[\u4e00-\u9fff]/.test(e.message) ? e.message : '本机增强未完成。';
    self.postMessage({ error, retry: error === '本机增强未完成。' });
  }
};
