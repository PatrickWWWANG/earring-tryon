/* Local BlazeFace short-range inference. See assets/vision/NOTICE.txt.
 * Only six landmarks are needed. No remote runtime, dynamic code or GPU. */
(function (root) {
  'use strict';
  const size = 128;
  const modelPath = 'studio/assets/vision/blaze_face_short_range.tflite';
  let pending;

  // This reader supports only the bundled v1 model. Each pair identifies
  // the FP16 filter and adjacent bias in its TensorFlow Lite tensor table.
  function weights(buffer) {
    const view = new DataView(buffer);
    const u32 = pos => view.getUint32(pos, true);
    if (buffer.byteLength !== 229746 || u32(4) !== 0x334c4654) throw Error('模型文件不可用。');
    const field = (table, key) =>
      table + view.getUint16(table - view.getInt32(table, true) + 4 + 2 * key, true);
    const pointer = offset => offset + u32(offset);
    const at = (vector, index) => pointer(vector + 4 + 4 * index);
    const model = u32(0);
    const graph = at(pointer(field(model, 2)), 0);
    const tensors = pointer(field(graph, 0)), blobs = pointer(field(model, 4));
    function read(id, count) {
      const blob = at(blobs, u32(field(at(tensors, id), 2)));
      const offset = pointer(field(blob, 0));
      if (u32(offset) !== count * 2) throw Error('模型版本不匹配。');
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const bits = view.getUint16(offset + 4 + i * 2, true);
        const exp = (bits >> 10) & 31, mantissa = bits & 1023;
        const value = exp ? (1024 + mantissa) * 2 ** (exp - 25) : mantissa * 2 ** -24;
        out[i] = bits & 32768 ? -value : value;
      }
      return out;
    }
    const pair = (id, count, channels) => ({ kernel:read(id, count), bias:read(id + 1, channels) });
    const blocks = [];
    let channels = 24;
    // Depthwise filter, pointwise filter, output channels, stride.
    for (const [depth, point, next, stride] of [
      [5,8,24,1], [13,16,28,1], [23,27,32,2], [34,37,36,1], [44,47,42,1],
      [54,58,48,2], [65,68,56,1], [75,78,64,1], [85,88,72,1], [95,98,80,1],
      [105,108,88,1], [115,119,96,2], [126,129,96,1], [134,137,96,1],
      [142,145,96,1], [150,153,96,1]
    ]) {
      blocks.push({ depth:pair(depth, 9 * channels, channels),
        point:pair(point, channels * next, next), stride, channels });
      channels = next;
    }
    return { start:pair(1, 24 * 75, 24), blocks,
      scores:[pair(158, 88 * 2, 2), pair(161, 96 * 6, 6)],
      boxes:[pair(164, 88 * 32, 32), pair(167, 96 * 96, 96)] };
  }

  async function requestModel(retry) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    // Cover response bodies as well as connection setup. Some webviews
    // ignore AbortSignal, so never rely on abort alone to settle the request.
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(Error('定位模型加载超时。'));
        controller?.abort();
      }, 3200);
    });
    try {
      const download = fetch(modelPath, { mode:'same-origin', signal:controller?.signal,
        cache:retry ? 'reload' : 'default',
        integrity:'sha256-tFePNZQL9aGmVSFKHM5cqxPrpzwSl8144aBMI4CwFS8=' })
        .then(response => {
          if (!response.ok) throw Error('无法加载定位模型。');
          return response.arrayBuffer();
        });
      return weights(await Promise.race([download, deadline]));
    } finally {
      clearTimeout(timer);
    }
  }

  function load() {
    if (!pending) {
      pending = requestModel(false).catch(() => requestModel(true)).catch(() => {
        pending = null;
        throw Error('无法加载定位模型，请点耳垂手动放置。');
      });
    }
    return pending;
  }

  // All feature maps use interleaved channels, with zero padding as in
  // TFLite SAME. The initial 5x5 RGB filter has stride two and a ReLU.
  function first(rgb, { kernel, bias }) {
    const out = new Float32Array(64 * 64 * 24);
    for (let y = 0, p = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const left = x * 2 - 1, top = y * 2 - 1;
        for (let c = 0; c < 24; c++) {
          let sum = bias[c];
          for (let j = Math.max(0, -top); j < 5 && top + j < size; j++) {
            const row = ((top + j) * size + left) * 3, k = c * 75 + j * 15;
            for (let i = Math.max(0, -left * 3); i < Math.min(15, (size - left) * 3); i++) {
              sum += rgb[row + i] * kernel[k + i];
            }
          }
          out[p++] = Math.max(0, sum);
        }
      }
    }
    return out;
  }

  function pointwise(src, channels, { kernel, bias }) {
    const out = new Float32Array(src.length / channels * bias.length);
    for (let p = 0, j = 0; p < src.length; p += channels) {
      for (let c = 0; c < bias.length; c++) {
        let sum = bias[c];
        const k = c * channels;
        for (let i = 0; i < channels; i++) sum += src[p + i] * kernel[k + i];
        out[j++] = sum;
      }
    }
    return out;
  }

  function residual(src, width, { channels, stride, depth, point }) {
    const side = width / stride, pad = 2 - stride, row = width * channels;
    const features = new Float32Array(side * side * channels);
    for (let y = 0, p = 0; y < side; y++) {
      for (let x = 0; x < side; x++, p += channels) {
        features.set(depth.bias, p);
        for (let v = 0; v < 3; v++) {
          const iy = y * stride + v - pad;
          if (iy < 0 || iy >= width) continue;
          for (let u = 0; u < 3; u++) {
            const ix = x * stride + u - pad;
            if (ix < 0 || ix >= width) continue;
            const offset = iy * row + ix * channels, k = (v * 3 + u) * channels;
            for (let c = 0; c < channels; c++) {
              features[p + c] += src[offset + c] * depth.kernel[k + c];
            }
          }
        }
      }
    }
    const out = pointwise(features, channels, point);
    const next = point.bias.length;
    // A downsampling shortcut uses a 2x2 max pool. Extra channels get zeros.
    for (let y = 0, j = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const start = stride * (y * row + x * channels);
        for (let c = 0; c < next; c++, j++) {
          const i = start + c;
          const skip = c >= channels ? 0 : stride === 1 ? src[i] :
            Math.max(src[i], src[i + channels], src[i + row], src[i + row + channels]);
          out[j] = Math.max(0, out[j] + skip);
        }
      }
    }
    return out;
  }

  function* detect(model, rgba) {
    const rgb = new Float32Array(size * size * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4) {
      for (let c = 0; c < 3; c++) rgb[j++] = rgba[i + c] / 127.5 - 1;
    }
    let side = 64, map = first(rgb, model.start);
    const faces = [];
    for (let b = 0; b < model.blocks.length; b++) {
      yield;
      const block = model.blocks[b];
      map = residual(map, side, block);
      side /= block.stride;
      if (b !== 10 && b !== 15) continue;
      const head = b === 10 ? 0 : 1;
      const scores = pointwise(map, block.point.bias.length, model.scores[head]);
      const boxes = pointwise(map, block.point.bias.length, model.boxes[head]);
      const anchors = head ? 6 : 2;
      for (let i = 0; i < scores.length; i++) {
        const score = 1 / (1 + Math.exp(-scores[i]));
        if (!(score >= 0.5)) continue;
        const cell = Math.floor(i / anchors), k = i * 16;
        const cx = (cell % side + 0.5) * size / side;
        const cy = (Math.floor(cell / side) + 0.5) * size / side;
        const xy = j => ({ x:cx + boxes[k + j], y:cy + boxes[k + j + 1] });
        const width = boxes[k + 2];
        if (!(width > 12 && width < size * 1.25)) continue;
        faces.push({ score, center:xy(0), width, points:[4,6,8,10,12,14].map(xy) });
      }
    }
    faces.sort((a, b) => b.score - a.score);
    const best = faces[0];
    if (!best || best.score < 0.65) return null;
    // Combine overlapping predictions to reduce jumps at anchor boundaries.
    const group = faces.filter(f => Math.hypot(f.center.x - best.center.x,
      f.center.y - best.center.y) < best.width * 0.28);
    const sum = group.reduce((s, f) => s + f.score, 0);
    const average = field => group.reduce((s, f) => s + f.score * field(f), 0) / sum;
    return { score:best.score, width:average(f => f.width),
      center:{x:average(f => f.center.x), y:average(f => f.center.y)},
      points:best.points.map((_, j) => ({
      x:average(f => f.points[j].x), y:average(f => f.points[j].y)
    })) };
  }

  function frame(canvas, scale, crop) {
    const side = crop?.side ?? scale * Math.max(canvas.width, canvas.height);
    const x = crop?.x ?? (canvas.width - side) / 2;
    const y = crop?.y ?? (canvas.height - side) * (scale === 1 ? 0.5 : 0.36);
    const small = document.createElement('canvas');
    small.width = small.height = size;
    const ctx = small.getContext('2d', { alpha:false });
    ctx.imageSmoothingQuality = 'high';
    const s = size / side;
    ctx.drawImage(canvas, -x * s, -y * s, canvas.width * s, canvas.height * s);
    const data = ctx.getImageData(0, 0, size, size).data;
    return { data, x, y, s, width:canvas.width, height:canvas.height };
  }

  // Use the same portrait's cheek colors to rank plausibly exposed lobes.
  // Avoid assuming a particular skin tone or a fixed lighting level.
  function color(rgba, point) {
    const x = Math.floor(point.x), y = Math.floor(point.y);
    if (x < 0 || x >= size || y < 0 || y >= size) return null;
    const i = (y * size + x) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2]];
  }

  function match(a, b) {
    if (!a || !b) return 0;
    const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    return Math.max(0, 1 - distance / (55 + Math.hypot(...a) * 0.48));
  }

  // The tragion is above a piercing. Offset along the head's vertical axis
  // and refine the estimate near a transition from lobe to neck or hair.
  function lobes(face, image) {
    if (!face) return [];
    const { width:w, points:p } = face;
    const [left, right, nose, mouth] = p;
    const eyeDistance = Math.hypot(right.x - left.x, right.y - left.y);
    if (eyeDistance < 0.11 * w || eyeDistance > 0.65 * w) return [];
    const ux = (right.x - left.x) / eyeDistance, uy = (right.y - left.y) / eyeDistance;
    const down = ((mouth.y - left.y) * ux - (mouth.x - left.x) * uy) / w;
    if (down < 0.16 || down > 0.68) return [];
    const offset = (origin, across, vertical) => ({
      x:origin.x + w * (ux * across - uy * vertical),
      y:origin.y + w * (uy * across + ux * vertical)
    });
    const gaps = [0, 1].map(i => (i ? 1 : -1) *
      ((p[4 + i].x - p[i].x) * ux + (p[4 + i].y - p[i].y) * uy) / w);
    // Project onto the eye line to separate head tilt from a sideways turn.
    // A nose pointing image-right shortens the right eye-to-ear gap. Combine
    // these two cues as a bounded turn indicator, not a metric 3D angle.
    const roll = Math.atan2(uy, ux) * 180 / Math.PI;
    const noseOffset = (nose.x - (left.x + right.x) / 2) * ux +
      (nose.y - (left.y + right.y) / 2) * uy;
    const signed = value => Math.min(1, Math.max(-1, value));
    const yaw = 0.7 * signed((gaps[0] - gaps[1]) / Math.max(0.36, gaps[0] + gaps[1])) +
      0.3 * signed(noseOffset / (0.15 * w));
    const candidates = [];
    for (const i of [0, 1]) {
      // On a turned head the far tragion can be predicted inside the face.
      if (gaps[i] < Math.max(0.06, gaps[1 - i] * 0.32)) continue;
      const sign = i ? 1 : -1, ear = p[4 + i];
      const cheek = color(image.data, offset(p[i], sign * gaps[i] * 0.28, down * 0.48));
      const inner = color(image.data, offset(p[i], -sign * 0.035, down * 0.37));
      const similarity = point => {
        const c = color(image.data, point);
        return Math.max(match(cheek, c), match(inner, c));
      };
      let best = null;
      for (let a = -2; a <= 2; a++) {
        for (let d = -3; d <= 3; d++) {
          const point = offset(ear, sign * (0.008 + a * 0.018), 0.19 + d * 0.017);
          const x = (image.x + point.x / image.s) / image.width;
          const y = (image.y + point.y / image.s) / image.height;
          if (!(x > 0 && x < 1 && y > 0 && y < 1)) continue;
          const surface = (similarity(point) + similarity(offset(point, -0.02, 0)) +
            similarity(offset(point, 0.02, 0))) / 3;
          const edge = Math.max(0, surface - similarity(offset(point, sign * 0.02, 0.068)));
          const quality = surface + 0.22 * edge - 0.018 * (a * a + d * d);
          if (!best || quality > best.quality) best = { x, y, quality };
        }
      }
      if (best && best.quality > 0.14) {
        best.quality += Math.min(gaps[i], 0.5) * 0.45;
        candidates.push({ ...best, side:sign });
      }
    }
    // Positions are normalized, but width is in preview pixels. Undo both
    // letterboxing and the tighter crop's scale before returning it.
    return candidates.sort((a,b) => b.quality - a.quality)
      .map(({x, y, side}) => ({x, y, faceWidth:w / image.s, roll, yaw, side}));
  }

  // A second pass in the opposite orientation reduces directional bias. Only
  // average predictions that agree on the same side of the same face.
  function* mirror(model, image, face, points, requireAgreement = false) {
    if (!points.length) return [];
    const flipped = new Uint8ClampedArray(image.data.length);
    const src = new Uint32Array(image.data.buffer, image.data.byteOffset, size * size);
    const dst = new Uint32Array(flipped.buffer);
    for (let row = 0; row < src.length; row += size) {
      for (let x = 0; x < size; x++) dst[row + x] = src[row + size - x - 1];
    }
    yield;
    const reverseFace = yield* detect(model, flipped);
    // The reflected crop has the opposite margin in the full photo. For a
    // crop centered on a face this need not equal the original left margin.
    const reverse = lobes(reverseFace, { ...image, data:flipped,
      x:image.width - image.x - size/image.s });
    let {faceWidth, roll, yaw} = points[0];
    const confirmed = [];
    for (const point of points) {
      const match = reverse.find(p => p.side === -point.side && Math.hypot(
        (1 - p.x - point.x) * image.width, (p.y - point.y) * image.height
      ) * image.s < face.width * 0.14);
      if (match) {
        confirmed.push(point);
        point.x = (point.x + 1 - match.x) / 2;
        point.y = (point.y + match.y) / 2;
        faceWidth = (points[0].faceWidth + match.faceWidth) / 2;
        roll = (points[0].roll - match.roll) / 2;
        yaw = (points[0].yaw - match.yaw) / 2;
      }
    }
    for (const point of points) Object.assign(point, {faceWidth, roll, yaw});
    // On a turned face the far-side estimate can land on the cheek. If
    // reflection confirms only the near ear, do not place an extra earring
    // or start a repair search on the unconfirmed side.
    if (confirmed.length===1 && confirmed[0].side*yaw<-.4) return confirmed;
    return requireAgreement ? confirmed : points;
  }

  function bounds(face, image) {
    return { x:image.x + face.center.x/image.s, y:image.y + face.center.y/image.s,
      width:face.width/image.s };
  }

  function* passes(model, image, refocus, face, recovery = false) {
    if (face === undefined) face = yield* detect(model, image.data);
    if (!face) return [];
    const points = lobes(face, image);
    // A few detector pixels can span the whole lobe on a small face. Read
    // one tighter crop from the preview, never from the 128 px model input.
    // Mirror only after choosing a scale, so this costs one extra detection.
    if (refocus && (face.width < 28 || recovery)) {
      const coarse = bounds(face, image);
      const side = 3.25 * coarse.width;
      const origin = (center, limit) => side >= limit ? (limit - side)/2 :
        Math.max(0, Math.min(limit - side, center - side/2));
      yield;
      const crop = refocus({side, x:origin(coarse.x, image.width), y:origin(coarse.y, image.height)});
      const detail = yield* detect(model, crop.data);
      if (detail && detail.score >= (recovery ? 0.8 : 0.72)) {
        const fine = bounds(detail, crop);
        // Small, distant faces often produce inflated boxes and inaccurate
        // ear keypoints. Confirm the face center, then trust only the sharper
        // crop's landmarks when its reflection also agrees.
        if (recovery && sameFace(coarse, fine)) {
          return yield* mirror(model, crop, detail, lobes(detail, crop), true);
        }
        // A second person in the crop must not take over the first face.
        if (!recovery && fine.width >= coarse.width * 0.65 && fine.width <= coarse.width * 1.4 &&
            Math.hypot(fine.x - coarse.x, fine.y - coarse.y) <= coarse.width * 0.28) {
          const refined = lobes(detail, crop).filter(p => !points.length || points.some(q =>
            p.side === q.side && Math.hypot((p.x-q.x)*image.width, (p.y-q.y)*image.height)
              <= coarse.width * 0.14));
          if (refined.length && refined.length >= points.length) {
            return yield* mirror(model, crop, detail, refined);
          }
        }
      }
    }
    if (recovery) return [];
    return yield* mirror(model, image, face, points);
  }

  function sameFace(a, b) {
    const ratio = b.width / a.width;
    return ratio >= 0.5 && ratio <= 1.6 &&
      Math.hypot(a.x - b.x, a.y - b.y) <= 0.35 * Math.min(a.width, b.width);
  }

  // Stretch only flat exposures. Exclude the square frame's black padding
  // from the histogram and leave the actual portrait pixels untouched.
  function exposure(image) {
    const { data, s, width, height } = image;
    const bins = new Uint16Array(256);
    let n = 0;
    for (let i = 0; i < size*size; i++) {
      const x = image.x + (i % size + 0.5) / s;
      const y = image.y + (Math.floor(i/size) + 0.5) / s;
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      bins[(data[4*i] + 2*data[4*i+1] + data[4*i+2]) >> 2]++;
      n++;
    }
    let lo = 0, hi = 255, left = 0, right = 0;
    while (lo < 255 && (left += bins[lo]) <= n*0.01) lo++;
    while (hi > 0 && (right += bins[hi]) <= n*0.01) hi--;
    // A distant subject on a flat backdrop can occupy very few pixels.
    // Never amplify its colors using the backdrop's narrow range.
    if (hi-lo < 6 || hi-lo > 80 || Math.max(...bins) > n*0.65) return null;
    return { mid:(hi+lo)/2, gain:Math.min(12, 190/(hi-lo)) };
  }

  function enhance(image, levels) {
    if (!levels) return image;
    const data = image.data.slice();
    for (let j = 0; j < data.length; j += 4) {
      for (let c = 0; c < 3; c++) data[j+c] = 128 + (data[j+c] - levels.mid)*levels.gain;
    }
    return { ...image, data };
  }

  // A quarter turn permutes input pixels exactly. Map both ear and face
  // center back to the letterboxed frame before comparing or returning.
  function* sideways(model, image, target, turn) {
    const data = new Uint8ClampedArray(image.data.length);
    const src = new Uint32Array(image.data.buffer, image.data.byteOffset, size*size);
    const dst = new Uint32Array(data.buffer);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      dst[y*size+x] = src[turn > 0 ? (size-1-x)*size+y : x*size+size-1-y];
    }
    const face = yield* detect(model, data);
    if (!face || face.score < 0.8) return [];
    const undo = (x, y) => turn > 0 ? { x:y, y:size-x } : { x:size-y, y:x };
    const center = undo(face.center.x, face.center.y);
    if (target && !sameFace(target, bounds({ ...face, center }, image))) return [];
    const rotated = { x:0, y:0, width:size, height:size, s:1, data };
    const points = yield* mirror(model, rotated, face, lobes(face, rotated), true);
    return points.map(p => {
      const q = undo(p.x*size, p.y*size);
      return { ...p, x:(image.x+q.x/image.s)/image.width, y:(image.y+q.y/image.s)/image.height,
        faceWidth:p.faceWidth/image.s, roll:p.roll-turn*90 };
    }).filter(p => p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1);
  }

  function* search(model, canvas) {
    const full = frame(canvas, 1);
    const first = yield* detect(model, full.data);
    let target = first && bounds(first, full);
    const refocus = crop => frame(canvas, 1, crop);
    const levels = exposure(full);
    const normalized = enhance(full, levels);
    const crop = box => enhance(refocus(box), levels);
    if (levels) {
      const face = yield* detect(model, normalized.data);
      if (face && face.score >= 0.8 && (!target || sameFace(target, bounds(face, full)))) {
        if (!target) target = bounds(face, full);
        const points = yield* passes(model, normalized, crop, face);
        if (points.length) return points;
      }
    }
    if (first && first.score >= 0.72) {
      const points = yield* passes(model, full, refocus, first);
      if (points.length) return points;
    }
    const center = enhance(frame(canvas, 0.58), levels);
    const middle = yield* detect(model, center.data);
    if (middle && (!target || (middle.score >= 0.8 && sameFace(target, bounds(middle, center))))) {
      if (!target) target = bounds(middle, center);
      const points = yield* passes(model, center, crop, middle, middle.score < 0.72);
      if (points.length) return points;
    }
    // Search four overlapping tiles for distant, off-axis subjects. Do
    // not let scan order choose between competing people. Only the best
    // tile gets a high-resolution verification and a reflection check.
    const { width, height } = canvas;
    const side = 0.55*Math.max(width, height);
    const starts = limit => limit <= side ? [(limit-side)/2] : [0, limit-side];
    const hits = [];
    const rows = target && target.width > 0.5*side ? [] : starts(height);
    for (const y of rows) for (const x of starts(width)) {
      const view = crop({x,y,side});
      const face = yield* detect(model, view.data);
      if (!face) continue;
      const box = bounds(face, view);
      if ((!target || sameFace(target, box)) && face.width < 48) hits.push({ view, face, box });
    }
    hits.sort((a,b) => b.face.score-a.face.score);
    if (hits.length) {
      const best = hits[0];
      if (hits.some(hit => !sameFace(best.box, hit.box))) return [];
      if (!target) target = best.box;
      const points = yield* passes(model, best.view, crop, best.face, true);
      if (points.length) return points;
    }
    for (const turn of [1,-1]) {
      const points = yield* sideways(model, normalized, target, turn);
      if (points.length) return points;
    }
    return [];
  }

  // The Node test API can consume the generator synchronously. The optional
  // callback supplies a higher-resolution crop in the same photo coordinates.
  function estimate(model, image, refocus) {
    const work = passes(model, image, refocus);
    let step;
    do { step = work.next(); } while (!step.done);
    return step.value;
  }

  async function suggest(canvas) {
    if (!canvas || !canvas.width || !canvas.height) return [];
    const model = await load();
    await new Promise(resolve => setTimeout(resolve, 0));
    // Keep taps and scrolling responsive during CPU inference on phones.
    const work = search(model, canvas);
    let start = Date.now(), step;
    while (!(step = work.next()).done) {
      if (Date.now() - start >= 12) {
        await new Promise(resolve => setTimeout(resolve, 0));
        start = Date.now();
      }
    }
    return step.value;
  }

  if (typeof module === 'object' && module.exports) module.exports = { weights, estimate, lobes, suggest };
  else root.TryPlacement = Object.freeze({ suggest });
})(globalThis);
