// Only the selected jewelry is processed here. The portrait is never an input.
(function (root) {
  'use strict';

  const side = 320;
  const area = side * side;
  const script = root.document?.currentScript?.src;
  let pending = null;

  // Integrate the footprint of each output pixel, including fractional edges.
  // This avoids skipping narrow chains when shrinking a large product photo.
  function prepare(source) {
    const { width, height, data } = source;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 ||
        width > 1800 || height > 1800 || data?.length !== width * height * 4) return null;
    const rgb = new Uint8ClampedArray(area * 3);
    const dx = width / side, dy = height / side;
    const divisor = 1 / (dx * dy);
    const low = [255, 255, 255], high = [0, 0, 0];
    for (let y = 0, j = 0; y < side; y++) {
      const top = y * dy, bottom = Math.min(height, (y + 1) * dy);
      for (let x = 0; x < side; x++, j += 3) {
        const left = x * dx, right = Math.min(width, (x + 1) * dx);
        let red = 0, green = 0, blue = 0;
        for (let yy = Math.floor(top); yy < bottom; yy++) {
          const wy = Math.min(yy + 1, bottom) - Math.max(yy, top);
          for (let xx = Math.floor(left); xx < right; xx++) {
            const i = (yy * width + xx) * 4;
            const weight = wy * (Math.min(xx + 1, right) - Math.max(xx, left));
            const a = data[i + 3] / 255;
            red += weight * (255 + (data[i] - 255) * a);
            green += weight * (255 + (data[i + 1] - 255) * a);
            blue += weight * (255 + (data[i + 2] - 255) * a);
          }
        }
        rgb[j] = red * divisor;
        rgb[j + 1] = green * divisor;
        rgb[j + 2] = blue * divisor;
        for (let c = 0; c < 3; c++) {
          low[c] = Math.min(low[c], rgb[j + c]);
          high[c] = Math.max(high[c], rgb[j + c]);
        }
      }
    }
    return high.some((v, c) => v - low[c] >= 8) ? rgb : null;
  }

  // A disposable worker keeps inference off the UI thread and releases the
  // WASM heap after each image. Only the 320 x 320 RGB thumbnail crosses over.
  function predict(rgb) {
    return new Promise(resolve => {
      const url = new URL('assets/segmentation/worker.js', script);
      url.search = new URL(script).search;
      if (url.origin !== root.location.origin) return resolve(null);
      const worker = new Worker(url, { type: 'module' });
      const timeout = setTimeout(() => finish(null), 60000);
      function finish(mask) {
        if (pending !== finish) return;
        pending = null;
        clearTimeout(timeout);
        worker.terminate();
        resolve(mask);
      }
      pending = finish;
      worker.onerror = worker.onmessageerror = () => finish(null);
      worker.onmessage = event => finish(event.data);
      try {
        worker.postMessage(rgb);
      } catch {
        finish(null);
      }
    });
  }

  // The model can produce a weak or nearly full-frame response to a pattern
  // with no clear object. Reject those before stretching the score range.
  function normalize(mask) {
    if (mask?.length !== area) return false;
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < area; i++) {
      low = Math.min(low, mask[i]);
      high = Math.max(high, mask[i]);
    }
    if (!(high >= 0.4 && high <= 1.001 && low >= -0.001 && high - low >= 0.3)) return false;
    let core = 0, mass = 0, border = 0;
    for (let y = 0, i = 0; y < side; y++) {
      for (let x = 0; x < side; x++, i++) {
        const value = mask[i] = (mask[i] - low) / (high - low);
        if (value > 0.7) core++;
        mass += value;
        if (x < 3 || y < 3 || x >= side - 3 || y >= side - 3) border += value;
      }
    }
    return core >= 24 && core > mass * 0.18 && mass < area * 0.83 &&
      border < (area - (side - 6) ** 2) * 0.26;
  }

  // Model pixels cover several original pixels. Estimate the local foreground
  // and background colors in a 5 x 5 window, then use their difference to
  // project full-resolution colors onto the matte near a predicted edge.
  function edgeGuide(rgb, mask) {
    const coeff = new Float32Array(area * 4);
    for (let y = 0, p = 0; y < side; y++) {
      for (let x = 0; x < side; x++, p++) {
        let fg = 0, fr = 0, fgreen = 0, fb = 0;
        let bg = 0, br = 0, bgreen = 0, bb = 0;
        for (let yy = Math.max(0, y - 2); yy <= Math.min(side - 1, y + 2); yy++) {
          for (let xx = Math.max(0, x - 2); xx <= Math.min(side - 1, x + 2); xx++) {
            const q = yy * side + xx, j = q * 3;
            const f = Math.max(0, mask[q] - 0.5);
            const b = Math.max(0, 0.5 - mask[q]);
            fg += f; bg += b;
            fr += rgb[j] * f; br += rgb[j] * b;
            fgreen += rgb[j + 1] * f; bgreen += rgb[j + 1] * b;
            fb += rgb[j + 2] * f; bb += rgb[j + 2] * b;
          }
        }
        if (fg < 0.5 || bg < 0.5) continue;
        br /= bg; bgreen /= bg; bb /= bg;
        const dr = fr / fg - br, dg = fgreen / fg - bgreen, db = fb / fg - bb;
        const distance = dr * dr + dg * dg + db * db;
        if (distance < 256) continue;
        // Near-identical colors or too few samples favor the model estimate.
        const weight = Math.min(0.82, fg / 2, bg / 2) / (distance + 900);
        const i = p * 4;
        coeff[i] = dr * weight;
        coeff[i + 1] = dg * weight;
        coeff[i + 2] = db * weight;
        coeff[i + 3] = -(dr * br + dg * bgreen + db * bb + mask[p] * distance) * weight;
      }
    }
    return coeff;
  }

  function correction(coeff, p, r, g, b) {
    const i = 4 * p;
    return coeff[i] * r + coeff[i + 1] * g + coeff[i + 2] * b + coeff[i + 3];
  }

  // Saliency at 320 px can both bridge two separate chains and entirely
  // miss a link narrower than one model pixel. Use evidence from the
  // original *opaque* product only. Preserve colors for manual restoration.
  function refineChains(source, data) {
    const {width:w, height:h, data:src} = source;
    const metal = new Uint32Array(4096), backdrop = new Uint32Array(4096);
    const foreground = new Uint32Array(4096);
    // Pool similar shades in a 16 x 16 x 16 RGB histogram.
    const bin = i => ((src[i] & 240) << 4) | (src[i+1] & 240) | (src[i+2] >> 4);
    const warm = i => {
      const r = src[i], g = src[i+1], b = src[i+2];
      return r >= 110 && g >= 68 && r >= g - 4 && g - b >= Math.max(26, (r-g)*0.65);
    };
    let anchors = 0, outside = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (src[i+3] !== 255) continue;
      if (!data[i+3]) {
        backdrop[bin(i)]++;
        outside++;
      } else if (data[i+3] >= 192) {
        foreground[bin(i)]++;
        if (warm(i)) {
          metal[bin(i)]++;
          anchors++;
        }
      }
    }
    if (outside < w*h*0.1 || anchors < 24) return;
    const common = Math.max(12, outside * 0.0003);
    // Protect shades disproportionately concentrated on the object, e.g.
    // a gemstone that shares its color with a few marks on the fabric.
    const enrichment = 3 * (w*h - outside) / outside;
    // Each bit records a separate constraint. A one-sided color match
    // cannot grow an isolated fleck or extend a chain past a terminal bead.
    const gold = 1, background = 2, above = 4, below = 8;
    const flags = new Uint8Array(w*h);
    for (let p = 0, i = 0; p < flags.length; p++, i += 4) {
      if (src[i+3] !== 255) continue;
      const k = bin(i);
      if (warm(i) && metal[k] >= 3 && metal[k] * 3 > backdrop[k]) {
        flags[p] = gold;
        if (data[i+3] >= 192) flags[p] |= above | below;
      } else if (backdrop[k] >= common && !metal[k] && src[i+1] > 24 &&
                 foreground[k] <= backdrop[k] * enrichment) {
        flags[p] = background;
      }
    }
    // Follow vertical and diagonal links down from the head and back up
    // from the lower ornament. No added pixels outside that intersection.
    for (let y = 1; y < h; y++) {
      for (let p = y*w + 1; p < (y+1)*w - 1; p++) {
        if ((flags[p] & gold) && ((flags[p-w-1] | flags[p-w] | flags[p-w+1]) & above)) {
          flags[p] |= above;
        }
      }
    }
    for (let y = h-2; y >= 0; y--) {
      let left = -1;
      for (let p = y*w + 1; p < (y+1)*w - 1; p++) {
        if (!(flags[p] & gold)) continue;
        if ((flags[p+w-1] | flags[p+w] | flags[p+w+1]) & below) flags[p] |= below;
        if ((flags[p] & (above | below)) !== (above | below)) continue;
        data[4*p+3] = 255;
        // A hole needs backdrop samples on multiple rows, bounded by
        // supported gold on both sides. Keep small glints and dark gems.
        if (left >= 0 && y > 0 && p-left >= 4) {
          for (let q = left+1; q < p; q++) {
            if ((flags[q-w] & flags[q] & flags[q+w]) === background &&
                (flags[q-1] === background || flags[q+1] === background)) {
              data[4*q+3] = 0;
            }
          }
        }
        left = p;
      }
    }
  }

  function refine(source, rgb, mask) {
    if (!normalize(mask)) return null;
    const { width, height } = source;
    const data = new Uint8ClampedArray(source.data);
    const coeff = edgeGuide(rgb, mask);
    let kept = 0;
    for (let y = 0, i = 0; y < height; y++) {
      const sy = Math.max(0, Math.min(side - 1, (y + 0.5) * side / height - 0.5));
      const y0 = Math.floor(sy), y1 = Math.min(side - 1, y0 + 1), fy = sy - y0;
      for (let x = 0; x < width; x++, i += 4) {
        if (!data[i + 3]) continue;
        const sx = Math.max(0, Math.min(side - 1, (x + 0.5) * side / width - 0.5));
        const x0 = Math.floor(sx), x1 = Math.min(side - 1, x0 + 1), fx = sx - x0;
        const a = y0 * side + x0, b = y0 * side + x1, c = y1 * side + x0, d = y1 * side + x1;
        const wa = (1 - fy) * (1 - fx), wb = (1 - fy) * fx, wc = fy * (1 - fx), wd = fy * fx;
        let score = wa * mask[a] + wb * mask[b] + wc * mask[c] + wd * mask[d];
        if (score > 0.01 && score < 0.99) {
          const alpha = data[i + 3] / 255;
          const red = 255 + (data[i] - 255) * alpha;
          const green = 255 + (data[i + 1] - 255) * alpha;
          const blue = 255 + (data[i + 2] - 255) * alpha;
          const adjustment = wa * correction(coeff, a, red, green, blue) +
            wb * correction(coeff, b, red, green, blue) +
            wc * correction(coeff, c, red, green, blue) +
            wd * correction(coeff, d, red, green, blue);
          score += Math.max(-0.55, Math.min(0.55, adjustment));
        }
        const t = Math.max(0, Math.min(1, (score - 0.16) / 0.68));
        data[i + 3] *= t * t * (3 - 2 * t);
        if (data[i + 3] >= 64) kept++;
      }
    }
    if (kept >= 6) refineChains(source, data);
    return kept >= 6 ? { width, height, data } : null;
  }

  function cancel() {
    if (pending) pending(null);
  }

  async function segment(source) {
    // A replacement selection must release the previous WASM heap before
    // creating another worker. Late events from a cancelled job are ignored.
    cancel();
    if (!script || !root.Worker || !root.WebAssembly) return null;
    try {
      const rgb = prepare(source);
      if (!rgb) return null;
      const mask = await predict(rgb);
      return refine(source, rgb, mask);
    } catch {
      // Unsupported WebViews, cached deployment failures and low memory all
      // leave the original available for manual editing.
      return null;
    }
  }

  root.TrySegment = { segment, cancel };
  if (typeof module === 'object' && module.exports) module.exports = { prepare, refine, segment, cancel };
})(globalThis);
