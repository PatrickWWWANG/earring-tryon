/* Full-resolution rendering. All coordinates use the top-left pixel corner as the origin. */
(function (root) {
  'use strict';

  const patches = new WeakMap();
  const byteArray = value => value instanceof Uint8Array || value instanceof Uint8ClampedArray;

  function checkRaster(image, channels) {
    if (!image || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) ||
        image.width < 1 || image.height < 1 || !byteArray(image.data) ||
        image.data.length !== image.width * image.height * channels) {
      throw new Error('图片尺寸或像素格式无效，请重新选图。');
    }
  }

  function checkMask(mask) {
    if (!mask) return;
    checkRaster(mask, 1);
    if (!Number.isSafeInteger(mask.x) || !Number.isSafeInteger(mask.y)) {
      throw new Error('蒙版位置必须对齐到整数像素。');
    }
  }

  function maskAt(mask, x, y) {
    if (!mask) return 0;
    const u = x - mask.x, v = y - mask.y;
    return u < 0 || v < 0 || u >= mask.width || v >= mask.height
      ? 0 : mask.data[v * mask.width + u];
  }

  // Limit patch memory to the bounding box of the actual strokes, even when
  // the editor supplies a full-size grayscale mask.
  function cropMask(base, mask) {
    if (!mask) return null;
    let left = base.width, top = base.height, right = -1, bottom = -1;
    let repairedPixels = 0;
    const endY = Math.min(base.height, mask.y + mask.height);
    const endX = Math.min(base.width, mask.x + mask.width);
    for (let y = Math.max(0, mask.y); y < endY; y++) {
      const row = (y - mask.y) * mask.width - mask.x;
      for (let x = Math.max(0, mask.x); x < endX; x++) {
        if (!mask.data[row + x]) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
        repairedPixels++;
      }
    }
    if (!repairedPixels) return null;
    if (repairedPixels === base.width * base.height) {
      throw new Error('修补需要参考周围的像素，请勿涂满整张照片。');
    }
    const width = right - left + 1, height = bottom - top + 1;
    const data = new Uint8Array(width * height);
    for (let v = 0; v < height; v++) {
      const start = (top + v - mask.y) * mask.width + left - mask.x;
      data.set(mask.data.subarray(start, start + width), v * width);
    }
    return { x: left, y: top, width, height, data, repairedPixels };
  }

  // Fill each continuous stroke using pairs of unpainted donor pixels.
  // Short spans with similar endpoints carry more weight, which helps
  // preserve edges across strands of hair and neighboring patches of skin.
  function interpolate(base, crop, out, weights, dx, dy) {
    const { x, y, width, height, data } = crop;
    const step = dy * width + dx;
    const inside = (u, v) => u >= 0 && u < width && v >= 0 && v < height;
    function indexAt(u, v) {
      u += x;
      v += y;
      if (u < 0 || v < 0 || u >= base.width || v >= base.height) return -1;
      return (v * base.width + u) * 4;
    }
    const src = base.data;
    // JPEG chroma can extend beyond the metal into almost black hair. A
    // red fringe on both sides would be interpolated across the entire
    // pendant. Look for a neutral neighbor without widening the edit.
    function donor(u, v, direction) {
      const i = indexAt(u, v);
      if (i < 0 || crop.repairedPixels < 100 || src[i + 1] > 12 || src[i + 2] > 12 ||
          src[i] > 65 || src[i] < Math.max(src[i + 1], src[i + 2]) + 6) return i;
      for (let k = 1; k <= 4; k++) {
        u += direction * dx;
        v += direction * dy;
        if (inside(u, v) && data[v * width + u]) break;
        const j = indexAt(u, v);
        if (j < 0 || Math.abs(src[j + 1] - src[i + 1]) > 7 ||
            Math.abs(src[j + 2] - src[i + 2]) > 7 || src[j] > src[i] + 6) break;
        if (src[j] <= src[i] - 6 && src[j] <= src[j + 1] + 5) return j;
      }
      return i;
    }
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        const start = v * width + u;
        if (!data[start] || (inside(u - dx, v - dy) && data[start - step])) continue;
        let length = 1;
        while (inside(u + length * dx, v + length * dy) && data[start + length * step]) {
          length++;
        }
        let a = donor(u - dx, v - dy, -1);
        let b = donor(u + length * dx, v + length * dy, 1);
        if (a < 0 && b < 0) continue;
        const oneSided = a < 0 || b < 0;
        if (a < 0) a = b;
        if (b < 0) b = a;
        const delta = (src[a] - src[b]) ** 2 + (src[a + 1] - src[b + 1]) ** 2 +
          (src[a + 2] - src[b + 2]) ** 2;
        // Prefer an uninterrupted edge along the stroke over a shorter
        // span that crosses from hair to skin. Retain gradual gradients.
        const contrast = delta / 4096;
        const weight = (oneSided ? 0.04 : 1) /
          ((dx * dx + dy * dy) * (length + 1) ** 2 * (1 + contrast + contrast ** 2));
        for (let j = 0; j < length; j++) {
          const index = start + j * step;
          const fraction = (j + 1) / (length + 1);
          const mix = weight / (weights[index] + weight);
          weights[index] += weight;
          for (let c = 0; c < 3; c++) {
            const estimate = src[a + c] + (src[b + c] - src[a + c]) * fraction;
            const k = index * 4 + c;
            out[k] += (estimate - out[k]) * mix;
          }
        }
      }
    }
  }

  // On a larger drop, switching between directional donors can leave seams.
  // Average symmetric pairs at several scales inside the repair only. Weaken
  // the filter across color edges and preserve linear gradients exactly.
  function softenRepair(crop, pixels) {
    const {width, height, data, repairedPixels:count} = crop;
    if (count < 225 || count > 700000 || Math.min(width,height) < 8) return;
    const indices = new Uint32Array(count);
    const next = new Uint8ClampedArray(count*3);
    for (let p=0,i=0;p<data.length;p++) if (data[p]) indices[i++]=p;
    const limit = Math.min(16, Math.sqrt(count)/10);
    const strides = [1];
    for (let s=2;s<=limit;s*=2) strides.push(s);
    for (const step of strides.concat(strides.slice(0,-1).reverse())) {
      const offsets=[step,step*width,step*(width+1),step*(width-1)];
      for (let j=0,k=0;j<count;j++) {
        const p=indices[j], x=p%width, i=4*p;
        const r=pixels[i], g=pixels[i+1], b=pixels[i+2];
        let sr=r, sg=g, sb=b, sum=1;
        for (const d of offsets) {
          if (d!==step*width && (x<step || x+step>=width)) continue;
          if (!data[p-d] || !data[p+d]) continue;
          const u=i-4*d, v=i+4*d;
          const distance=(pixels[u]-pixels[v])**2 + (pixels[u+1]-pixels[v+1])**2 +
            (pixels[u+2]-pixels[v+2])**2;
          const weight=1/(1+distance/2400);
          sr+=weight*(pixels[u]+pixels[v]);
          sg+=weight*(pixels[u+1]+pixels[v+1]);
          sb+=weight*(pixels[u+2]+pixels[v+2]);
          sum+=2*weight;
        }
        next[k++]=sr/sum;
        next[k++]=sg/sum;
        next[k++]=sb/sum;
      }
      for (let j=0,k=0;j<count;j++) {
        const i=4*indices[j];
        pixels[i]=next[k++];
        pixels[i+1]=next[k++];
        pixels[i+2]=next[k++];
      }
    }
  }

  // Return a little local texture to broad fills without copying contours.
  // Sample only unmasked donors of similar color. A symmetric high pass
  // vanishes on flat fields and linear ramps, including smooth studio shots.
  function transferGrain(base, crop, pixels) {
    if (crop.repairedPixels < 400 || crop.repairedPixels > 700000) return;
    const {width,height,data} = crop;
    const src=base.data, stride=base.width*4;
    const offsets=[-8,8,-2*stride,2*stride];
    for (let row=0;row<height;row++) {
      const y=row+crop.y;
      if (y<2 || y>=base.height-2) continue;
      for (let end=0;end<width;) {
        const start=end++;
        if (!data[row*width+start]) continue;
        while (end<width && data[row*width+end]) end++;
        if (end-start<12) continue;
        const shift=end-start+4;
        for (let u=start+2;u<end-2;u++) {
          const i=(row*width+u)*4;
          let best=1800, grain=0;
          for (const sign of [-1,1]) {
            const x=crop.x+u+shift*sign;
            if (x<2 || x>=base.width-2 || maskAt(crop,x,y) || maskAt(crop,x-2,y) ||
                maskAt(crop,x+2,y) || maskAt(crop,x,y-2) || maskAt(crop,x,y+2)) continue;
            const j=(y*base.width+x)*4;
            const cost=(src[j]-pixels[i])**2+(src[j+1]-pixels[i+1])**2+(src[j+2]-pixels[i+2])**2;
            if (cost>=best) continue;
            let sum=0, contrast=0;
            for (const offset of offsets) {
              const d=src[j+1]-src[j+1+offset];
              contrast=Math.max(contrast,Math.abs(d));
              sum+=d;
            }
            if (contrast>20) continue;
            best=cost;
            grain=Math.max(-4,Math.min(4,sum*0.18))*(1-cost/1800);
            if (cost<144) break;
          }
          for (let c=0;c<3;c++) pixels[i+c]+=grain;
        }
      }
    }
  }

  function inpaint(base, crop) {
    const { x, y, width, height, data, repairedPixels } = crop;
    const out = new Uint8ClampedArray(width * height * 4);
    const weights = new Float32Array(width * height);
    interpolate(base, crop, out, weights, 1, 0);
    interpolate(base, crop, out, weights, 0, 1);
    interpolate(base, crop, out, weights, 1, 1);
    interpolate(base, crop, out, weights, -1, 1);
    softenRepair(crop,out);
    transferGrain(base,crop,out);
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        const p = v * width + u;
        const i = p * 4, j = ((v + y) * base.width + u + x) * 4;
        if (data[p] && !weights[p]) {
          throw new Error('附近没有足够的参考像素，请缩小修补区域。');
        }
        const opacity = data[p] / 255;
        for (let c = 0; c < 3; c++) {
          const original = base.data[j + c];
          out[i + c] = original + (out[i + c] - original) * opacity;
        }
        out[i + 3] = base.data[j + 3];
      }
    }
    const patch = { x, y, width, height, data: out, repairedPixels };
    // The editor treats the portrait and returned patch as immutable.
    // Keep our own copy of the mask so painting or undoing invalidates it.
    patches.set(patch, { source: base.data, stride: base.width, crop });
    return patch;
  }

  function repair(base, mask) {
    checkRaster(base, 4);
    checkMask(mask);
    const crop = cropMask(base, mask);
    return crop ? inpaint(base, crop) : null;
  }

  function matchingPatch(base, crop, patch) {
    const memo = patches.get(patch);
    if (!memo || memo.source !== base.data || memo.stride !== base.width ||
        crop.x !== memo.crop.x || crop.y !== memo.crop.y ||
        crop.width !== memo.crop.width || crop.height !== memo.crop.height) return false;
    for (let i = 0; i < crop.data.length; i++) {
      if (crop.data[i] !== memo.crop.data[i]) return false;
    }
    return true;
  }

  const linear = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const s = i / 255;
    linear[i] = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }
  function encode(value) {
    return Math.round(255 * (value <= 0.0031308
      ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055));
  }

  // Use separate bounds for each earring so the area between two ears
  // does not automatically become part of the export zone.
  function wholeFrame(width, height, zone, boxes) {
    if (zone) {
      if (zone.width < width || zone.height < height) return false;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) if (!maskAt(zone, x, y)) return false;
      }
      return true;
    }
    for (let y = 0; y < height; y++) {
      let x = 0;
      while (x < width) {
        let end = x;
        for (const b of boxes) {
          if (b.left <= x && b.top <= y && y <= b.bottom) end = Math.max(end, b.right + 1);
        }
        if (end === x) return false;
        x = end;
      }
    }
    return true;
  }

  // An audit can be requested after the render. Snapshot the masks at the
  // time of authorization, independent of later editor history changes.
  function snapshot(mask) {
    if (!mask) return null;
    const { x, y, width, height, data } = mask;
    return { x, y, width, height, data: new Uint8Array(data) };
  }

  function paintLayer(base, out, authorize, patch, hideMask, layer, masks) {
    const { image, x, y, anchorX, anchorY, scale, angle = 0, mirror = false,
      brightness = 1, warmth = 0, widthScale = 1 } = layer;
    checkRaster(image, 4);
    if (![x, y, anchorX, anchorY, scale, angle, brightness, warmth, widthScale].every(Number.isFinite) ||
        scale <= 0 || widthScale < .5 || widthScale > 1.5 || brightness < 0 || Math.abs(warmth) > 50) {
      throw new Error('耳饰的位置、大小或颜色参数无效。');
    }
    const sw = image.width, sh = image.height, src = image.data;
    const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
    const flip = mirror ? -1 : 1;
    // Approximate the projected width of a piece on a turned ear. The
    // attachment remains stationary even for an asymmetric mirrored piece.
    const across = scale * widthScale;
    const offsetU = (sw / 2 - anchorX) * across * flip;
    const offsetV = (sh / 2 - anchorY) * scale;
    const centerX = x + cos * offsetU - sin * offsetV;
    const centerY = y + sin * offsetU + cos * offsetV;
    const radiusX = scale * (Math.abs(cos) * sw * widthScale + Math.abs(sin) * sh) / 2;
    const radiusY = scale * (Math.abs(sin) * sw * widthScale + Math.abs(cos) * sh) / 2;
    const left = Math.max(0, Math.floor(centerX - radiusX) - 1);
    const right = Math.min(base.width, Math.ceil(centerX + radiusX) + 1);
    const top = Math.max(0, Math.floor(centerY - radiusY) - 1);
    const bottom = Math.min(base.height, Math.ceil(centerY + radiusY) + 1);
    if (right <= left || bottom <= top) return 0;
    const footprint = {
      x: left, y: top, width: right - left, height: bottom - top,
      data: new Uint8Array((right - left) * (bottom - top))
    };
    const box = { left: right, right: -1, top: bottom, bottom: -1 };
    const tint = gain => brightness === 1 && gain === 1 ? linear : Float64Array.from(linear,
      (_, i) => linear[Math.min(255, Math.round(i * brightness * gain))]);
    const redLUT = tint(1 + warmth / 250), greenLUT = tint(1), blueLUT = tint(1 - warmth / 250);

    // Take more samples when reducing a product photo to retain fine chains.
    // Premultiply before filtering, so transparent white never adds a halo.
    const samples = Math.min(128, Math.ceil(1 / Math.min(scale, across)));
    const sampleScale = scale * samples;
    const horizontal = across * samples;
    const du = cos * flip / horizontal, dv = -sin / sampleScale;
    const edgeU = 0.5 / horizontal;
    const edge = 0.5 / sampleScale;
    let alpha, red, green, blue;
    function add(k, weight) {
      const a = src[k + 3] * weight;
      alpha += a;
      red += a * redLUT[src[k]];
      green += a * greenLUT[src[k + 1]];
      blue += a * blueLUT[src[k + 2]];
    }
    function sample(u, v) {
      if (u <= -edgeU || v <= -edge || u >= sw + edgeU || v >= sh + edge) return;
      const coverage = Math.min(1, 0.5 + horizontal * Math.min(u, sw - u)) *
        Math.min(1, 0.5 + sampleScale * Math.min(v, sh - v));
      u = Math.max(0, Math.min(sw - 1, u - 0.5));
      v = Math.max(0, Math.min(sh - 1, v - 0.5));
      const i = Math.floor(u), j = Math.floor(v);
      const fx = u - i, fy = v - j, k = (j * sw + i) * 4;
      add(k, coverage * (1 - fx) * (1 - fy));
      if (fx) add(k + 4, coverage * fx * (1 - fy));
      if (fy) {
        add(k + sw * 4, coverage * (1 - fx) * fy);
        if (fx) add(k + sw * 4 + 4, coverage * fx * fy);
      }
    }

    let changes = 0;
    for (let py = top; py < bottom; py++) {
      const dy = py + 0.5 / samples - y;
      for (let px = left; px < right; px++) {
        const visible = 1 - maskAt(hideMask, px, py) / 255;
        if (!visible) continue;
        const dx = px + 0.5 / samples - x;
        const cornerU = anchorX + (cos * dx + sin * dy) * flip / across;
        const cornerV = anchorY + (cos * dy - sin * dx) / scale;
        alpha = red = green = blue = 0;
        for (let row = 0; row < samples; row++) {
          let u = cornerU + row * sin * flip / horizontal;
          let v = cornerV + row * cos / sampleScale;
          for (let col = 0; col < samples; col++, u += du, v += dv) sample(u, v);
        }
        const coverage = Math.round(alpha * visible / (samples * samples));
        if (!coverage) continue;
        const opacity = coverage / 255;
        const p = py * base.width + px, i = p * 4;
        // This decision uses only coverage and the approved stroke mask.
        // A transparent gap remains protected even inside the bounding box.
        authorize(px, py);
        footprint.data[(py - top) * footprint.width + px - left] = coverage;
        box.left = Math.min(box.left, px);
        box.top = Math.min(box.top, py);
        box.right = Math.max(box.right, px);
        box.bottom = Math.max(box.bottom, py);
        const r = encode(linear[out[i]] * (1 - opacity) + red / alpha * opacity);
        const g = encode(linear[out[i + 1]] * (1 - opacity) + green / alpha * opacity);
        const b = encode(linear[out[i + 2]] * (1 - opacity) + blue / alpha * opacity);

        // Compare against the clean plate rather than the unretouched face.
        // Account for overlapping layers exactly once, including cancellation.
        let ref = base.data, j = i;
        if (patch && px >= patch.x && py >= patch.y &&
            px < patch.x + patch.width && py < patch.y + patch.height) {
          ref = patch.data;
          j = ((py - patch.y) * patch.width + px - patch.x) * 4;
        }
        if (ref[j] !== out[i] || ref[j + 1] !== out[i + 1] || ref[j + 2] !== out[i + 2]) changes--;
        if (ref[j] !== r || ref[j + 1] !== g || ref[j + 2] !== b) changes++;
        out[i] = r;
        out[i + 1] = g;
        out[i + 2] = b;
      }
    }
    if (box.right >= 0) {
      masks.footprints.push(footprint);
      masks.boxes.push(box);
    }
    return changes;
  }

  function render(base, layers, repairMask, hideMask, previewPatch, protectMask, zoneMask) {
    checkRaster(base, 4);
    checkMask(repairMask);
    checkMask(hideMask);
    checkMask(protectMask);
    checkMask(zoneMask);
    const { width, height } = base;
    for (let i = 3; i < base.data.length; i += 4) {
      if (base.data[i] !== 255) throw new Error('请使用不含透明像素的人像照片。');
    }
    const crop = cropMask(base, repairMask);
    const masks = { old: crop, protect: snapshot(protectMask), zone: snapshot(zoneMask),
      boxes: [], footprints: [] };
    let patch = null;
    if (crop) patch = matchingPatch(base, crop, previewPatch) ? previewPatch : inpaint(base, crop);
    const data = new Uint8ClampedArray(base.data);
    const allowed = new Uint8Array(width * height);
    function authorize(x, y) {
      if (maskAt(masks.protect, x, y)) {
        throw new Error('耳饰或修补区与保护区重叠，请调整位置或笔迹后再导出。');
      }
      if (masks.zone && !maskAt(masks.zone, x, y)) {
        throw new Error('耳饰或修补区超出允许区域，请调整后再导出。');
      }
      allowed[y * width + x] = 1;
    }
    if (crop) {
      masks.boxes.push({ left: crop.x, top: crop.y, right: crop.x + crop.width - 1,
        bottom: crop.y + crop.height - 1 });
      for (let v = 0; v < crop.height; v++) {
        const first = (v + crop.y) * width + crop.x;
        for (let u = 0; u < crop.width; u++) {
          const i = v * crop.width + u;
          if (!crop.data[i]) continue;
          const p = first + u;
          authorize(crop.x + u, crop.y + v);
          data[p * 4] = patch.data[i * 4];
          data[p * 4 + 1] = patch.data[i * 4 + 1];
          data[p * 4 + 2] = patch.data[i * 4 + 2];
        }
      }
    }
    let changedOnJewelry = 0;
    for (const layer of layers) {
      changedOnJewelry += paintLayer(base, data, authorize, patch, hideMask, layer, masks);
    }
    if (wholeFrame(width, height, masks.zone, masks.boxes)) {
      throw new Error('允许区域不能覆盖整张照片。请缩小耳饰或手动限定耳部范围。');
    }
    return { width, height, data, allowed, masks, changedOnJewelry,
      repairedPixels: crop ? crop.repairedPixels : 0 };
  }

  function verify(base, decoded, allowed) {
    checkRaster(base, 4);
    checkRaster(decoded, 4);
    if (base.width !== decoded.width || base.height !== decoded.height ||
        !byteArray(allowed) || allowed.length !== base.width * base.height) {
      throw new Error('导出尺寸与人像原图不一致。');
    }
    let changedOutside = 0, changedInside = 0, maxDeltaOutside = 0;
    const a = base.data, b = decoded.data;
    for (let p = 0; p < allowed.length; p++) {
      if (allowed[p] > 1) throw new Error('修改范围蒙版的值必须为 0 或 1。');
      const i = p * 4;
      if (a[i] === b[i] && a[i + 1] === b[i + 1] &&
          a[i + 2] === b[i + 2] && a[i + 3] === b[i + 3]) continue;
      if (allowed[p]) {
        changedInside++;
      } else {
        changedOutside++;
        for (let c = 0; c < 4; c++) {
          maxDeltaOutside = Math.max(maxDeltaOutside, Math.abs(a[i + c] - b[i + c]));
        }
      }
    }
    return { changedOutside, changedInside, maxDeltaOutside };
  }

  const api = Object.freeze({ render, repair, verify });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TryEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
