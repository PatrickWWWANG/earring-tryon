// Read-only, local estimates for an earring layer. All coordinates here
// (including faceWidth) are in the original, unscaled portrait.
(function (root) {
  'use strict';
  const clamp = (n, low=0, high=1) => Math.min(high, Math.max(low, n));
  const finite = (n, fallback=0) => Number.isFinite(n) ? n : fallback;
  const valid = im => im && Number.isInteger(im.width) && Number.isInteger(im.height) &&
    im.width > 0 && im.height > 0 && im.data?.length === im.width * im.height * 4;

  function samples() {
    return { histogram:new Float64Array(256), mass:0, chroma:0, neutral:0, tint:0 };
  }

  // Measure exposure on all samples. Estimate the illuminant only from
  // plausible near-neutral surfaces with usable red and blue channels.
  function measure(s, data, i, weight) {
    const r = data[i], g = data[i+1], b = data[i+2];
    const peak = Math.max(r,g,b), low = Math.min(r,g,b);
    const saturation = (peak - low) / Math.max(1, peak);
    s.histogram[Math.round(0.2126*r + 0.7152*g + 0.0722*b)] += weight;
    s.mass += weight;
    s.chroma += saturation * weight;
    // Reject saturated colors, clipped highlights, and reddish skin or
    // makeup where red alone is elevated relative to both other channels.
    if (low < 30 || peak > 249 || saturation > 0.44 ||
        Math.abs(g - (r + b) / 2) > 5 + Math.abs(r - b) * 0.18 ||
        (r > b && r - g > (r - b) * 0.55 + 2)) return;
    const neutral = clamp((0.44 - saturation) / 0.28);
    const confidence = weight * neutral * clamp((low - 30) / 60);
    s.neutral += confidence;
    // Fade ambiguous reddish surfaces even when they fill the whole frame.
    // The renderer's temperature multiplier is 1 +/- warmth / 250.
    const redBias = r > b && r - g > g - b + 2 ? clamp((0.32 - saturation) / 0.16) : 1;
    s.tint += confidence * neutral**1.5 * redBias * 250 * (r - b) / (r + b);
  }

  function percentile(s, q) {
    let left = s.mass * q;
    for (let i = 0; i < 256; i++) if ((left -= s.histogram[i]) <= 0) return i;
    return 255;
  }

  function surroundings(base, p, roll, side) {
    const {width, height, data} = base;
    const local = samples(), room = samples();
    const face = finite(p.faceWidth) > 0 ? p.faceWidth : Math.min(width, height) * 0.44;
    const step = clamp(face, 16, Math.max(width, height)) / 100;
    const c = Math.cos(roll * Math.PI / 180), s = Math.sin(roll * Math.PI / 180);
    // A ring around the ear, biased toward the cheek. Exclude the piercing
    // and the hanging strip below it, which can contain an existing earring.
    for (let v = -16; v <= 16; v++) {
      for (let u = -16; u <= 16; u++) {
        const d2 = u*u + v*v;
        if (d2 > 256 || d2 < 16 || (v > 0 && Math.abs(u) <= 5)) continue;
        const x = Math.floor(p.x + step * (u*c - v*s));
        const y = Math.floor(p.y + step * (u*s + v*c));
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        const weight = (1 - d2 / 350) * (side * u < 0 ? 2 : 1) * (v < 0 ? 1.3 : 1);
        measure(local, data, (y * width + x) * 4, weight);
      }
    }
    // A coarse reference keeps dark hair or a small hot spot from dominating.
    for (let j = 0; j < 28; j++) {
      const y = Math.floor((j + 0.5) * height / 28);
      for (let i = 0; i < 28; i++) {
        const x = Math.floor((i + 0.5) * width / 28);
        measure(room, data, (y * width + x) * 4, 1);
      }
    }
    const level = s => percentile(s, 0.6) * 0.72 + percentile(s, 0.82) * 0.28;
    const tone = s => s.tint / Math.max(1, s.neutral, s.mass * 0.14);
    const localWeight = local.mass ? 0.82 * clamp(local.mass / 180) : 0;
    const colorWeight = localWeight * clamp(local.neutral / Math.max(1, local.mass * 0.22));
    return {
      level:localWeight * level(local) + (1 - localWeight) * level(room),
      tint:colorWeight * tone(local) + (1 - colorWeight) * tone(room)
    };
  }

  function product(design) {
    const {width, height, data} = design.image;
    const ax = finite(design.anchorX, width / 2), ay = finite(design.anchorY, height / 2);
    const s = samples();
    let x = 0, y = 0, xx = 0, xy = 0, yy = 0;
    // Bound work for large uploads. Transparent background and holes have
    // zero weight in both the material estimate and the silhouette moments.
    const dx = Math.ceil(width / 128), dy = Math.ceil(height / 128);
    for (let j = Math.floor(dy/2); j < height; j += dy) {
      for (let i = Math.floor(dx/2); i < width; i += dx) {
        const k = (j * width + i) * 4, a = data[k+3] / 255;
        if (!a) continue;
        measure(s, data, k, a);
        const u = i + 0.5 - ax, v = j + 0.5 - ay;
        x += a*u; y += a*v;
        xx += a*u*u; xy += a*u*v; yy += a*v*v;
      }
    }
    if (!s.mass) return null;
    // A stud follows the lobe. A tall shape with its pin close to the top
    // should hang close to vertical even if the wearer tilts their head.
    const gravity = clamp((0.5 - ay/height) / 0.28) *
      Math.max(clamp((height/width - 1.1) / 1.15), clamp((finite(design.ratio) - 0.085) / 0.11));
    xx -= x*x / s.mass; xy -= x*y / s.mass; yy -= y*y / s.mass;
    // Straighten an already sloped product photo only if a strong long axis
    // also passes through the pin. Leave asymmetric motifs alone.
    const axis = 0.5 * Math.atan2(2*xy, yy-xx);
    const aligned = Math.abs(x - y*Math.tan(axis)) < s.mass * width * 0.2;
    const tilt = gravity > 0.5 && yy > xx * 2 && aligned && Math.abs(axis) < 0.45
      ? gravity * clamp(axis * 180/Math.PI * 0.8, -10, 10) : 0;
    return { gravity, tilt, level:percentile(s, 0.72), high:percentile(s, 0.96),
      saturation:s.chroma / s.mass };
  }

  function estimate(base, point, design) {
    const neutral = {light:100, warmth:0, angle:0, widthScale:1};
    if (!valid(base) || !valid(design?.image) || !Number.isFinite(point?.x) ||
        !Number.isFinite(point.y) || point.x < 0 || point.y < 0 ||
        point.x >= base.width || point.y >= base.height) return neutral;
    const piece = product(design);
    if (!piece) return neutral;
    const roll = clamp(finite(point.roll), -35, 35);
    const yaw = clamp(finite(point.yaw), -1, 1);
    const side = Math.sign(finite(point.side));
    const scene = surroundings(base, point, roll, side);
    // Preserve dark materials, highly colored enamel and specular highlights.
    const exposure = (scene.level - 158) / 4 + clamp((185 - piece.level) / 14, -5, 5);
    const response = 0.32 + 0.68 * clamp((0.9 - piece.saturation) / 0.55);
    const headroom = exposure > 0 ? clamp((255 - piece.high) / 35, 0.12, 1) : 1;
    const light = clamp(Math.round(100 + exposure * response * headroom), 70, 125);
    const warmth = Math.round(clamp(scene.tint * 0.55 * clamp((0.72 - piece.saturation) / 0.5), -35, 35)) || 0;
    const angle = Math.round(clamp(roll * (0.67 - 0.59 * piece.gravity) +
      (point.mirror ? -piece.tilt : piece.tilt), -14, 14)) || 0;
    // The ear farther from the camera narrows more. Only compress the
    // earring's local horizontal axis, leaving its drop length unchanged.
    const turn = clamp((Math.abs(yaw) - 0.08) / 0.92);
    const loss = !side ? 0.16 : side * yaw > 0 ? 0.25 : 0.10;
    const widthScale = Math.round(1000 * (1 - loss * turn**1.5 * (1 - 0.42*piece.gravity))) / 1000;
    return { light, warmth, angle, widthScale };
  }

  const api = Object.freeze({ estimate });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TryFit = api;
})(globalThis);
