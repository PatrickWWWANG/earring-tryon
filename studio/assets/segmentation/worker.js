import * as ort from './ort.wasm.bundle.min.mjs';

const side = 320;
const area = side * side;

async function readAsset(file) {
  const response = await fetch(new URL(file, import.meta.url), {
    mode: 'same-origin', redirect: 'error', credentials: 'same-origin'
  });
  if (!response.ok) throw new Error('无法加载抠图模型。');
  return new Uint8Array(await response.arrayBuffer());
}

// U²-NetP takes RGB in NCHW order, scaled by the brightest input value.
// Output zero is the fused saliency map. No intermediate heads are needed.
export async function infer(rgb, load = readAsset) {
  if (!rgb || rgb.length !== area * 3) return null;
  let peak = 0;
  for (let i = 0; i < rgb.length; i++) peak = Math.max(peak, rgb[i]);
  if (!peak) return null;
  const input = new Float32Array(rgb.length);
  for (let i = 0, p = 0; p < area; p++, i += 3) {
    input[p] = (rgb[i] / peak - 0.485) / 0.229;
    input[p + area] = (rgb[i + 1] / peak - 0.456) / 0.224;
    input[p + area * 2] = (rgb[i + 2] / peak - 0.406) / 0.225;
  }
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  const [wasm, model] = await Promise.all([
    load('ort-wasm-simd-threaded.wasm'), load('u2netp.onnx')
  ]);
  // Supplying the exact binary keeps the runtime from resolving a CDN path.
  ort.env.wasm.wasmBinary = wasm;
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  try {
    const tensor = new ort.Tensor('float32', input, [1, 3, side, side]);
    const name = session.outputNames[0];
    const outputs = await session.run({ [session.inputNames[0]]: tensor }, [name]);
    const mask = outputs[name].data;
    return mask.length === area ? mask.slice() : null;
  } finally {
    await session.release();
  }
}

if (typeof self !== 'undefined') {
  self.onmessage = async ({ data }) => {
    try {
      const mask = await infer(data);
      self.postMessage(mask, mask ? [mask.buffer] : []);
    } catch {
      self.postMessage(null);
    }
  };
}
