// Recover foreground RGB after estimating coverage on an opaque product photo.
(function (root) {
  'use strict';

  const weight = new Float32Array(19);
  for (let d = 0; d < weight.length; d++) weight[d] = (1 + d) ** -1.5;

  // Both passes read the original RGB and the final coverage only. No second
  // image-sized buffer is needed and replay never compounds the correction.
  function restore({ width: w, height: h, data: src }, data) {
    if (data === src || data.length !== w*h*4 || data.length !== src.length) return;
    // A diffuse mask can cover most of an 1800px frame. Avoid millions of
    // neighborhood searches on the UI thread when there is no clear edge.
    let count = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] && data[i] !== 255 && ++count > 160000) return;
    }
    if (!count) return;

    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        if (!data[i+3] || data[i+3] === 255 || src[i+3] !== 255) continue;
        // Do not tint a white specular glint to match a nearby colored stone.
        if (Math.min(src[i], src[i+1], src[i+2]) >= 244) continue;
        let fg = 0, fr = 0, fgreen = 0, fb = 0;
        let bg = 0, br = 0, bgreen = 0, bb = 0;
        for (let v = Math.max(0, y-3); v <= Math.min(h-1, y+3); v++) {
          for (let u = Math.max(0, x-3); u <= Math.min(w-1, x+3); u++) {
            const j = 4 * (v*w + u);
            if (src[j+3] !== 255) continue;
            const k = weight[(u-x)**2 + (v-y)**2];
            if (data[j+3] === 255) {
              fg += k;
              fr += k * src[j]; fgreen += k * src[j+1]; fb += k * src[j+2];
            } else if (!data[j+3]) {
              bg += k;
              br += k * src[j]; bgreen += k * src[j+1]; bb += k * src[j+2];
            }
          }
        }
        if (fg < .12 || bg < .12) continue;
        br /= bg; bgreen /= bg; bb /= bg;
        const dr = fr/fg-br, dg = fgreen/fg-bgreen, db = fb/fg-bb;
        const contrast = dr*dr + dg*dg + db*db;
        if (contrast < 30*30) continue;

        // Test whether the measured color is a plausible mixture of the
        // nearby metal and backdrop. Reject unrelated hues and reflections.
        const r = src[i]-br, g = src[i+1]-bgreen, b = src[i+2]-bb;
        const mix = (r*dr + g*dg + b*db) / contrast;
        if (mix < .08 || mix >= 1) continue;
        const residual = (r-mix*dr)**2 + (g-mix*dg)**2 + (b-mix*db)**2;
        const alpha = data[i+3] / 255;
        const agreement = 1 - 3*Math.abs(alpha-mix);
        if (residual > 80*80 || agreement <= 0) continue;

        // C = aF + (1-a)B. Unmix conservatively where the mask and the
        // color estimate disagree, limiting amplification on faint strands.
        const a = Math.max(alpha, mix);
        const confidence = agreement / (1 + residual/2500 + 900/contrast);
        const gain = confidence * (1-a) / Math.max(.25, a);
        data[i] = src[i] + gain*r;
        data[i+1] = src[i+1] + gain*g;
        data[i+2] = src[i+2] + gain*b;
      }
    }
  }

  root.TryFringe = { restore };
  if (typeof module === 'object' && module.exports) module.exports = root.TryFringe;
})(globalThis);
