/* Product photos stay in their original coordinate system throughout extraction. */
(function (root) {
  'use strict';

  function checkImage(image) {
    const { width, height, data } = image;
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) ||
        height < 1 || !data || data.length !== width * height * 4) {
      throw new TypeError('图片尺寸或像素数据异常，请重新选择耳环图片。');
    }
  }

  function percentile(histogram, rank) {
    for (let i = 0; i < histogram.length; i++) {
      rank -= histogram[i];
      if (rank <= 0) return i;
    }
    return histogram.length - 1;
  }

  // A channel spread boosts fine colored metal against a nearly neutral backdrop.
  function contrast(r, g, b) {
    const largest = Math.max(r, g, b);
    const smallest = Math.min(r, g, b);
    return Math.min(255, Math.max(largest, -smallest, (largest - smallest) * 1.25));
  }

  function backdrop({ width: w, height: h, data }, sample) {
    const red = new Uint32Array(256);
    const green = new Uint32Array(256);
    const blue = new Uint32Array(256);
    const indices = [];
    const depth = Math.max(1, Math.floor(Math.min(w, h) * 0.018));
    const stride = Math.max(1, Math.ceil(Math.sqrt(2 * depth * (w + h) / 20000)));
    for (let y = 0; y < h; y += stride) {
      for (let x = 0; x < w; x += stride) {
        if (y >= depth && y < h - depth && x >= depth && x < w - depth) {
          x = w - depth - stride;
          continue;
        }
        const i = (y * w + x) * 4;
        if (data[i + 3] < 240) continue;
        indices.push(i);
        red[data[i]]++;
        green[data[i + 1]]++;
        blue[data[i + 2]]++;
      }
    }
    const count = indices.length;
    const rank = Math.ceil(count / 2);
    const rgb = sample ? Array.from(sample).slice(0, 3)
      : count ? [percentile(red, rank), percentile(green, rank), percentile(blue, rank)]
      : [255, 255, 255];
    if (rgb.length !== 3 || rgb.some(c => !Number.isFinite(c) || c < 0 || c > 255)) {
      throw new TypeError('无法读取背景颜色，请重新取色。');
    }
    const spread = new Uint32Array(256);
    for (const i of indices) {
      const d = contrast(data[i] - rgb[0], data[i + 1] - rgb[1], data[i + 2] - rgb[2]);
      spread[Math.round(d)]++;
    }
    const noise = count ? percentile(spread, Math.ceil(count * 0.78)) : 255;
    return { rgb, noise, confident: count > 0 && noise <= 22 };
  }

  function hasAlpha(data) {
    let transparent = 0;
    const enough = Math.max(1, Math.ceil(data.length / 4000));
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250 && ++transparent >= enough) return true;
    }
    return false;
  }

  function key(image, background, threshold) {
    const { width: w, height: h, data: source } = image;
    const [r, g, b] = background;
    const result = new Uint8ClampedArray(source);
    const distance = new Uint8Array(w * h);
    const fade = 10 + threshold * 0.68;
    const solid = threshold + fade;
    for (let p = 0, i = 0; p < distance.length; p++, i += 4) {
      if (source[i + 3]) {
        distance[p] = Math.round(contrast(source[i] - r, source[i + 1] - g, source[i + 2] - b));
      }
    }
    let erased = 0;
    let remaining = 0;
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const d = distance[p];
        const i = p * 4;
        const a = source[i + 3];
        if (!a) continue;
        if (d <= threshold) {
          // Keep a tinted glint encircled by metal. Exact backdrop colors and
          // continuous gaps between chains must still be transparent.
          if (d > 2 && x && y && x + 1 < w && y + 1 < h &&
              distance[p - 1] > solid && distance[p + 1] > solid &&
              distance[p - w] > solid && distance[p + w] > solid &&
              distance[p - w - 1] > solid && distance[p - w + 1] > solid &&
              distance[p + w - 1] > solid && distance[p + w + 1] > solid) {
            remaining += a;
            continue;
          }
          result[i + 3] = 0;
          erased += a;
          continue;
        }
        const t = Math.min(1, (d - threshold) / fade);
        let coverage = t * t * (3 - 2 * t);
        // At a real edge, estimate partial coverage from a neighboring
        // foreground color. Thin free-standing wires retain their opacity.
        if (x && y && x + 1 < w && y + 1 < h) {
          const l = distance[p - 1], rt = distance[p + 1];
          const u = distance[p - w], dn = distance[p + w];
          if (Math.min(l, rt, u, dn) <= threshold) {
            const peak = Math.max(l, rt, u, dn);
            if (peak > solid && peak > d) coverage = Math.min(coverage, d / peak);
          }
        }
        if (coverage < 1) {
          // Remove the old backdrop's contribution before compositing on hair.
          const opacity = Math.round(a * coverage);
          result[i + 3] = opacity;
          if (opacity) {
            const inverse = a / opacity;
            result[i] = r + (source[i] - r) * inverse;
            result[i + 1] = g + (source[i + 1] - g) * inverse;
            result[i + 2] = b + (source[i + 2] - b) * inverse;
          }
          erased += a - opacity;
        }
        remaining += result[i + 3];
      }
    }
    return { data: result, erased, remaining };
  }

  // A gap must divide two objects of similar size placed at roughly the
  // same height. This avoids splitting a hoop, a tassel, or an isolated speck.
  function splitPair(cols, moments, total, top, bottom) {
    const left = percentile(cols, total * 0.001);
    const right = percentile(cols, total * 0.999);
    const span = right - left + 1;
    const floor = Math.min(180, total / span * 0.015);
    let mass = 0, yMass = 0, completeY = 0;
    for (const value of moments) completeY += value;
    let score = 0, split = null;
    for (let x = 0; x <= right;) {
      if (cols[x] > floor || x <= left) {
        mass += cols[x];
        yMass += moments[x++];
        continue;
      }
      const start = x;
      while (x <= right && cols[x] <= floor) {
        mass += cols[x];
        yMass += moments[x++];
      }
      const gap = x - start;
      const other = total - mass;
      const w1 = start - left, w2 = right - x + 1;
      if (w2 < 1 || gap < Math.max(1, Math.floor(span * 0.006))) continue;
      const widthRatio = Math.min(w1, w2) / Math.max(w1, w2);
      const massRatio = Math.min(mass, other) / Math.max(mass, other);
      if (widthRatio < 0.36 || massRatio < 0.25) continue;
      const offset = Math.abs(yMass / mass - (completeY - yMass) / other);
      if (offset > (bottom - top + 1) * 0.26) continue;
      const candidate = gap * widthRatio * massRatio;
      if (candidate > score) {
        score = candidate;
        split = start + Math.floor(gap / 2);
      }
    }
    return split;
  }

  function mount({ width: w, data }, bounds, splitX, cols) {
    // Use the left object if two are visible. Ignore tiny stray specks for
    // placement while keeping the exact alpha bounds in the public result.
    const span = splitX || bounds.x + bounds.width;
    let mass = 0;
    for (let x = bounds.x; x < span; x++) mass += cols[x];
    const trim = Math.min(0.025 * mass, Math.max(256, 0.001 * mass));
    const startX = percentile(cols, trim);
    const endX = percentile(cols, mass - trim) + 1;
    const width = endX - startX;
    const trimRows = (first, step) => {
      let sum = 0;
      for (let y = first; y >= bounds.y && y < bounds.y + bounds.height; y += step) {
        for (let x = startX; x < endX; x++) {
          sum += data[(y * w + x) * 4 + 3];
          if (sum >= trim) return y;
        }
      }
      return first;
    };
    const startY = trimRows(bounds.y, 1);
    const endY = trimRows(bounds.y + bounds.height - 1, -1) + 1;
    const height = endY - startY;
    const capHeight = Math.min(height, Math.max(1, Math.ceil(height * 0.12)));
    let total = 0, moment = 0, capWidth = 0;
    for (let y = startY; y < startY + capHeight; y++) {
      let x1 = endX, x2 = -1;
      for (let x = startX; x < endX; x++) {
        const alpha = data[(y * w + x) * 4 + 3];
        if (!alpha) continue;
        total += alpha;
        moment += (x + 0.5) * alpha;
        if (alpha >= 32) {
          x1 = Math.min(x1, x);
          x2 = x;
        }
      }
      capWidth = Math.max(capWidth, x2 - x1 + 1);
    }
    const targetX = total ? moment / total : startX + width / 2;
    const targetY = startY + (width >= height * 0.78 ? height / 2
      : Math.min(height * 0.3, Math.max(0.5, capWidth / 2)));
    let best = Infinity, anchorX = targetX, anchorY = targetY;
    // Snap the estimate onto the actual jewelry, even for a hollow hoop.
    for (let y = startY; y < endY; y++) {
      const dy = y + 0.5 - targetY;
      if (dy > 0 && dy * dy > best) break;
      for (let x = startX; x < endX; x++) {
        const alpha = data[(y * w + x) * 4 + 3];
        if (!alpha) continue;
        const dx = x + 0.5 - targetX;
        const score = 1.6 * dx * dx + dy * dy + (255 - alpha) / 100;
        if (score < best) {
          best = score;
          anchorX = x + 0.5;
          anchorY = y + 0.5;
        }
      }
    }
    return { anchorX, anchorY };
  }

  function analyze(image) {
    checkImage(image);
    const { width: w, height: h, data } = image;
    const cols = new Float64Array(w), moments = new Float64Array(w);
    let left = w, top = h, right = -1, bottom = -1, total = 0;
    for (let y = 0, i = 3; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const alpha = data[i];
        if (!alpha) continue;
        total += alpha;
        cols[x] += alpha;
        moments[x] += alpha * y;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = y;
      }
    }
    if (!total) return { bounds: null, splitX: null, anchorX: w / 2, anchorY: h / 2 };
    const bounds = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
    const splitX = splitPair(cols, moments, total, top, bottom);
    return { bounds, splitX, ...mount(image, bounds, splitX, cols) };
  }

  // Traverse a single connected color region. The seed distance limits drift
  // through smooth gradients, while the step distance stops abrupt local edges.
  // Four neighbors prevent diagonal leaks through a chain or a one-pixel ring.
  function selectRegion(image, { x, y, tolerance = 32, area } = {}) {
    checkImage(image);
    const { width: w, height: h, data } = image;
    const rect = area || { x: 0, y: 0, width: w, height: h };
    const left = Math.max(0, Math.floor(rect.x));
    const top = Math.max(0, Math.floor(rect.y));
    const right = Math.min(w, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(h, Math.ceil(rect.y + rect.height));
    x = Math.floor(x);
    y = Math.floor(y);
    if (!(x >= left && x < right && y >= top && y < bottom)) return null;
    const seed = y * w + x;
    if (!data[seed * 4 + 3]) return null;
    const r = data[seed * 4], g = data[seed * 4 + 1], b = data[seed * 4 + 2];
    const amount = Number.isFinite(+tolerance) ? Math.max(0, Math.min(100, +tolerance)) : 32;
    const maxDrift = amount * 1.65;
    const maxEdge = amount * 0.54 + Math.min(4, amount);
    const queue = new Uint32Array((right - left) * (bottom - top));
    const bits = new Uint8Array(Math.ceil(w * h / 8));
    let first = seed, last = seed;
    let count = 0;

    function visit(p, prev) {
      const bit = 1 << (p & 7);
      if (bits[p >> 3] & bit) return;
      const i = p * 4;
      if (!data[i + 3]) return;
      const pr = data[i], pg = data[i + 1], pb = data[i + 2];
      if (contrast(pr - r, pg - g, pb - b) > maxDrift ||
          contrast(pr - data[prev], pg - data[prev + 1], pb - data[prev + 2]) > maxEdge) return;
      bits[p >> 3] |= bit;
      queue[count++] = p;
      first = Math.min(first, p);
      last = Math.max(last, p);
    }

    visit(seed, seed * 4);
    for (let head = 0; head < count; head++) {
      const p = queue[head];
      const col = p % w;
      if (col > left) visit(p - 1, p * 4);
      if (col + 1 < right) visit(p + 1, p * 4);
      if (p >= (top + 1) * w) visit(p - w, p * 4);
      if (p < (bottom - 1) * w) visit(p + w, p * 4);
    }
    // One bit per selected position keeps undo compact. No source pixels
    // are cached in this mask, and replay requires no new flood fill.
    const offset = first >> 3;
    const mask = bits.slice(offset, (last >> 3) + 1);
    return { width: w, height: h, offset, mask, count };
  }

  function applyRegion(source, target, region, keep) {
    checkImage(source);
    checkImage(target);
    if (!region || region.width !== target.width || region.height !== target.height ||
        source.width !== target.width || source.height !== target.height ||
        source.data === target.data || (source.data.buffer && source.data.buffer === target.data.buffer)) {
      throw new TypeError('选区与当前图片不匹配，请重新点选。');
    }
    const src = source.data, dst = target.data;
    let changed = 0;
    for (let byte = 0; byte < region.mask.length; byte++) {
      let bits = region.mask[byte];
      while (bits) {
        const i = ((byte + region.offset) * 8 + 31 - Math.clz32(bits & -bits)) * 4;
        bits &= bits - 1;
        if (keep) {
          if (dst[i + 3] === src[i + 3] && dst[i] === src[i] &&
              dst[i + 1] === src[i + 1] && dst[i + 2] === src[i + 2]) continue;
          dst[i] = src[i];
          dst[i + 1] = src[i + 1];
          dst[i + 2] = src[i + 2];
          dst[i + 3] = src[i + 3];
        } else {
          if (!dst[i + 3]) continue;
          dst[i + 3] = 0;
        }
        changed++;
      }
    }
    return changed;
  }

  function extract(image, { strength = 32, mode = 'auto', sample = null } = {}) {
    checkImage(image);
    if (!['auto', 'remove', 'keep'].includes(mode)) throw new TypeError('无法识别抠图模式，请重新选择。');
    const { width, height, data: original } = image;
    const { rgb: background, noise, confident } = backdrop(image, sample);
    let data, removed = false;
    if (mode === 'remove' || (mode === 'auto' && confident && !hasAlpha(original))) {
      const amount = Number.isFinite(+strength) ? Math.max(0, Math.min(100, +strength)) : 32;
      const threshold = 74 * Math.pow(amount / 100, 1.35) + (sample ? 0 : Math.min(7, noise * 0.65));
      const result = key(image, background, threshold);
      // A uniform image or a badly keyed border should stay editable in Auto.
      if (mode === 'remove' ||
          (result.remaining >= 32 && result.erased > width * height * 255 * 0.015)) {
        data = result.data;
        removed = result.erased > 0;
      }
    }
    if (!data) data = new Uint8ClampedArray(original);
    const output = { width, height, data };
    return { ...output, removed, background, ...analyze(output) };
  }

  const api = { extract, analyze, selectRegion, applyRegion };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TryCutout = api;
})(globalThis);
