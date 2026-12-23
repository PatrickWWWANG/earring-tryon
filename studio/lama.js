// Only small RGB crops and binary inference masks cross the worker boundary.
// TryEngine.enhance applies the original, unexpanded permission mask at export.
(function (root) {
  'use strict';

  const script = root.document?.currentScript?.src;
  const version = '38f1ce8b69a8372e6db1b483aca7c3d619adce54d434994652743c2650e20890';
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const simd = new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11]);

  function available() {
    try {
      return !!(script && root.Worker && root.crypto?.subtle && root.AbortController &&
        root.WebAssembly?.validate(simd) && !(root.navigator.deviceMemory < 2) &&
        new URL(script).origin === root.location.origin);
    } catch { return false; }
  }

  function bounds(base, mask) {
    if (!mask || ![base.width, base.height, mask.x, mask.y, mask.width, mask.height].every(Number.isSafeInteger) ||
        base.data?.length !== base.width * base.height * 4 || mask.width < 1 || mask.height < 1 ||
        mask.data?.length !== mask.width * mask.height || mask.width > 16384 || mask.height > 16384) {
      throw new Error('修补范围无效。');
    }
    // A wide empty vertical strip usually separates the two ears. Keep all
    // disconnected links, gems and fine brush strokes on one ear together.
    const cols = [];
    for (let y = Math.max(0, -mask.y); y < Math.min(mask.height, base.height - mask.y); y++) {
      let p = y * mask.width;
      for (let x = Math.max(0, -mask.x); x < Math.min(mask.width, base.width - mask.x); x++) {
        if (!mask.data[p + x]) continue;
        if (!cols[x]) cols[x] = { x: x + mask.x, top: y + mask.y };
        cols[x].bottom = y + mask.y;
      }
    }
    const active = cols.filter(Boolean);
    if (!active.length) throw new Error('未找到需要增强的区域。');
    let gap = 0, split = 0;
    for (let i = 1; i < active.length; i++) {
      const dx = active[i].x - active[i - 1].x - 1;
      if (dx > gap) { gap = dx; split = i; }
    }
    const span = active[active.length - 1].x - active[0].x + 1;
    const groups = gap > Math.max(16, span * 0.3) ?
      [active.slice(0, split), active.slice(split)] : [active];
    return groups.map(group => {
      const x = group[0].x, y = Math.min(...group.map(c => c.top));
      const width = group[group.length - 1].x - x + 1;
      const height = Math.max(...group.map(c => c.bottom)) - y + 1;
      if (width * height > 1500000 || Math.max(width, height) > 2400) {
        throw new Error('修补范围过大，请缩小范围。');
      }
      const size = Math.max(100, Math.ceil(Math.max(width, height) * 2.25));
      const center = (v, len, max) => {
        const first = Math.round(v + (len - size) / 2);
        const margin = Math.floor((size - len) / 4);
        return clamp(clamp(first, Math.min(0, max - size), Math.max(0, max - size)),
          first - margin, first + margin);
      };
      return { x, y, width, height, size, left: center(x, width, base.width), top: center(y, height, base.height) };
    });
  }

  function sample(src, offset, stride, width, height, x, y) {
    x = clamp(x, 0, width - 1);
    y = clamp(y, 0, height - 1);
    const u = Math.floor(x), v = Math.floor(y);
    const a = offset + (v * width + u) * stride;
    const b = u < width - 1 ? a + stride : a;
    const dy = v < height - 1 ? width * stride : 0;
    const dx = x - u;
    return (src[a] * (1 - dx) + src[b] * dx) * (1 - y + v) +
      (src[a + dy] * (1 - dx) + src[b + dy] * dx) * (y - v);
  }

  function prepare(base, region, box, side) {
    const { size, left, top } = box;
    const area = side * side, step = size / side;
    const image = new Float32Array(3 * area), mask = new Float32Array(area);
    // Dilate for inference only. Max pooling prevents small highlights and
    // chain links leaking into a downscaled input through subpixel gaps.
    const pad = clamp(Math.round(1.75 / step), 2, 6);
    for (let v = 0; v < side; v++) {
      const y0 = top + v * step;
      const first = Math.max(top + Math.floor(v * step), region.y, 0);
      const end = Math.min(Math.ceil(y0 + step), region.y + region.height, base.height);
      for (let u = 0; u < side; u++) {
        const x0 = left + u * step, p = v * side + u;
        for (let c = 0; c < 3; c++) {
          image[p + c * area] = sample(base.data, c, 4, base.width, base.height,
            x0 + step / 2 - 0.5, y0 + step / 2 - 0.5) / 255;
        }
        const last = Math.min(Math.ceil(x0 + step), region.x + region.width, base.width);
        find: for (let y = first; y < end; y++) {
          const row = (y - region.y) * region.width - region.x;
          for (let x = Math.max(Math.floor(x0), region.x, 0); x < last; x++) {
            if (!region.data[row + x]) continue;
            for (let k = Math.max(v - pad, 0); k <= Math.min(v + pad, side - 1); k++) {
              mask.fill(1, k * side + Math.max(0, u - pad), k * side + Math.min(side, u + pad + 1));
            }
            break find;
          }
        }
      }
    }
    return { image, mask };
  }

  // The decoder reconstructs context as well as the missing area. Match its
  // low-frequency offset to nearby intact pixels without fading the original
  // jewelry back in. The one-pixel border is read-only, including every hole.
  function reconcile(base, region, tile, predict) {
    const { x, y, width, height, data } = tile;
    if (width * height > 160000) return;
    const stride = width + 2;
    const residual = new Float32Array(stride * (height + 2) * 3);
    const active = [];
    for (let v = -1; v <= height; v++) {
      const row = (y + v - region.y) * region.width + x - region.x;
      for (let u = -1; u <= width; u++) {
        const q = ((v + 1) * stride + u + 1) * 3;
        if (u >= 0 && u < width && v >= 0 && v < height && region.data[row + u]) {
          active.push(q);
          continue;
        }
        if (x + u < 0 || x + u >= base.width || y + v < 0 || y + v >= base.height) continue;
        const a = ((y + v) * base.width + x + u) * 4;
        let diff = 0;
        for (let c = 0; c < 3; c++) {
          const d = base.data[a + c] - predict(u, v, c);
          residual[q + c] = d;
          diff = Math.max(diff, Math.abs(d));
        }
        // Suppress conflicting donors at a hair/skin boundary or a glint.
        const weight = 1 / (1 + (diff / 50) ** 2);
        for (let c = 0; c < 3; c++) residual[q + c] *= weight;
      }
    }
    for (let step = 0; step < 12; step++) {
      for (const q of active) {
        for (let j = q; j < q + 3; j++) {
          residual[j] = (residual[j-3] + residual[j+3] +
            residual[j-stride*3] + residual[j+stride*3]) / 4.09;
        }
      }
    }
    for (const q of active) {
      const p = q / 3, index = ((Math.floor(p / stride) - 1) * width + p % stride - 1) * 4;
      for (let c = 0; c < 3; c++) data[index + c] += residual[q + c];
    }
  }

  function restore(box, result, side, base, region) {
    const { x, y, width, height, left, top, size } = box;
    const area = side * side;
    if (!(result instanceof Float32Array) || result.length !== area * 3 ||
        !result.every(v => v >= 0 && v <= 1) || !result.some(v => v > 0 && v < 1)) throw new Error('增强结果异常。');
    const data = new Uint8ClampedArray(width * height * 4);
    const blend = new Uint8Array(width * height).fill(255);
    function predict(i, j, c) {
      const u = (x + i + 0.5 - left) * side / size - 0.5;
      const v = (y + j + 0.5 - top) * side / size - 0.5;
      return sample(result, c * area, 1, side, side, u, v) * 255;
    }
    for (let j = 0, p = 0; j < height; j++) {
      for (let i = 0; i < width; i++, p += 4) {
        for (let c = 0; c < 3; c++) data[p + c] = predict(i, j, c);
        data[p + 3] = 255;
      }
    }
    const tile = { x, y, width, height, data, blend };
    reconcile(base, region, tile, predict);
    return tile;
  }

  function runWorker(inputs, side, { signal, onProgress }) {
    return new Promise((resolve, reject) => {
      const url = new URL('assets/lama/worker.js', script);
      url.search = new URL(script).search;
      const worker = new root.Worker(url, { type: 'module' });
      const downloads = new AbortController();
      let closed = false, assets;
      // Bound stalls independently of overall time on a slow first download.
      let stall;
      const expire = () => finish(new Error('本机增强超时。'));
      const timeout = setTimeout(expire, 240000);
      const heartbeat = () => {
        clearTimeout(stall);
        stall = setTimeout(expire, 60000);
      };
      heartbeat();
      const abort = () => finish(new DOMException('Aborted', 'AbortError'));
      function finish(error, output) {
        if (closed) return;
        closed = true;
        downloads.abort();
        clearTimeout(timeout);
        clearTimeout(stall);
        signal?.removeEventListener('abort', abort);
        worker.terminate();
        if (error) reject(error);
        else resolve(output);
      }
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessageerror = worker.onerror = () => finish(new Error('本机增强加载失败。'));
      worker.onmessage = async ({ data }) => {
        if (closed) return;
        heartbeat();
        if (data?.asset) {
          try {
            if (!assets) assets = root.TryLamaAssets.connect(version, side, downloads.signal,
              message => { if (!closed) onProgress?.(message); });
            const bytes = await (await assets).read(data.asset);
            if (!closed) {
              heartbeat();
              worker.postMessage({ asset: data.asset, bytes }, [bytes]);
            }
          } catch (error) { finish(error); }
        } else if (data?.message) onProgress?.(data.message);
        else if (data?.output?.length === inputs.length) finish(null, data.output);
        else finish(Object.assign(new Error(data?.error || '增强结果异常。'), { retry: data?.retry }));
      };
      try {
        worker.postMessage({ inputs, side }, inputs.flatMap(t => [t.image.buffer, t.mask.buffer]));
      } catch (error) { finish(error); }
    });
  }

  function smallGraph(base) {
    // Some WebViews report no RAM. Use the smaller graph for large originals
    // on those devices and for small CPU budgets. Avoid user-agent guesses.
    const { deviceMemory, hardwareConcurrency } = root.navigator;
    return deviceMemory <= 3 || hardwareConcurrency <= 2 ||
      (!deviceMemory && base && base.width * base.height > 12000000);
  }

  async function run(base, mask, options = {}) {
    if (!available()) throw new Error('此设备暂不支持增强。');
    const boxes = bounds(base, mask);
    const low = smallGraph(base);
    async function attempt(side) {
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const inputs = boxes.map(b => prepare(base, mask, b, side));
      const outputs = await runWorker(inputs, side, options);
      return boxes.map((b, i) => restore(b, outputs[i], side, base, mask));
    }
    try {
      return await attempt(low ? 160 : 256);
    } catch (error) {
      if (!error.retry || low || options.signal?.aborted) throw error;
      options.onProgress?.('正在切换到轻量修补…');
      return attempt(160);
    }
  }

  root.TryLama = Object.freeze({
    available, run, sizeMB: 70,
    storage: base => root.TryLamaAssets.storage(version, smallGraph(base) ? 160 : 256),
    clearStorage: () => root.TryLamaAssets.clearStorage()
  });
  if (typeof module === 'object' && module.exports) module.exports = { bounds, prepare, restore, version };
})(globalThis);
