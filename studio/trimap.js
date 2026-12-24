// Refine a trimap at the product's working resolution after the coarse model.
(function (root) {
  'use strict';

  // Opponent colors can distinguish metal from cloth even across cast
  // shadows. Include luminance for light metal against a dark surface.
  const axes = [
    [1,0,-1], [1,-1,0], [0,1,-1], [.5,-1,.5], [1,-.5,-.5], [.5,.5,-1], [.25,.5,.25]
  ];

  function percentile(hist, n, fraction) {
    let left = n * fraction;
    for (let i = 0; i < hist.length; i++) if ((left -= hist[i]) <= 0) return i - 256;
  }

  function estimate(src, data) {
    let best = null;
    const stride = 4 * Math.max(1, Math.ceil(src.length / 400000));
    for (const [r,g,b] of axes) {
      const fg = new Uint32Array(513), bg = new Uint32Array(513);
      let n = 0, m = 0;
      for (let i = 0; i < src.length; i += stride) {
        if (src[i+3] !== 255) continue;
        const alpha = data[i+3];
        const value = Math.round(r*src[i] + g*src[i+1] + b*src[i+2]) + 256;
        if (alpha > 245) { fg[value]++; n++; }
        if (alpha < 5) { bg[value]++; m++; }
      }
      if (n < 80 || m < 200) return null;
      // Prefer widely separated central distributions. An outlying stone
      // or specular highlight must not set the endpoint of the entire piece.
      const front = percentile(fg,n,.5), back = percentile(bg,m,.5);
      const sign = front > back ? 1 : -1;
      const low = percentile(fg,n,sign > 0 ? .15 : .85);
      const high = percentile(bg,m,sign > 0 ? .85 : .15);
      const gap = (low - high) * sign;
      const score = gap / (Math.abs(front-back) + 12);
      if (!best || score > best.score) best = { r,g,b,score,front,back,low,high,gap };
    }
    return best;
  }

  function refine({ width:w, height:h, data:src }, data, scratch) {
    const size = w*h;
    if (data.buffer === src.buffer || size > 1800*1800 || data.length !== size*4 ||
        src.length !== data.length || Math.min(w,h) < 16) return 0;
    const model = estimate(src, data);
    if (!model || model.score < .28 || model.gap < 9) return 0;

    const { r,g,b,front,back,low,high } = model;
    const measure = i => (r*src[i]+g*src[i+1]+b*src[i+2]-back)/(front-back);
    const fgMin = (low-back)/(front-back), bgMax = (high-back)/(front-back);
    const radius = Math.min(7, Math.max(4, Math.round(Math.max(w,h)/140)));
    let partial = 0, solid = 0, neutralCore = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] >= 220) {
        solid++;
        if (Math.max(src[i-3],src[i-2],src[i-1])-Math.min(src[i-3],src[i-2],src[i-1]) <= 12) neutralCore++;
      }
      else if (data[i] >= 24) partial++;
    }
    // Thin openwork typically has more transition pixels than a broad hoop.
    // On a solid piece brightness alone cannot distinguish a dark reflection.
    const fine = partial > .055*solid;
    if (partial > 160000 || (!fine && r+g+b !== 0)) return 0;
    const brightWire = fine && front > back && r+g+b === 1 && neutralCore > .75*solid;
    const neutral = fine && Math.abs(front) < 5 && r+g+b === 0;

    // Reuse the retired support map to stage sparse (pixel, alpha) updates.
    // Every estimate reads the same original mask. If the search budget is
    // exceeded, the whole previous result survives, with no half-refined row.
    const changes = scratch && scratch.buffer !== src.buffer && scratch.buffer !== data.buffer &&
      scratch.byteOffset % 4 === 0 && scratch.byteLength >= size
      ? new Uint32Array(scratch.buffer, scratch.byteOffset, Math.floor(size/4))
      : new Uint32Array(Math.min(size, 120000));
    const offsets = [1,-1,w,-w,1+w,1-w,w-1,-1-w];
    let count = 0, searched = 0;
    for (let y = radius; y < h-radius; y++) {
      for (let p = w*y+radius; p < (y+1)*w-radius; p++) {
        const i = p*4, alpha = data[i+3];
        if (src[i+3] !== 255) continue;
        // The unknown band includes hard predictions beside a transition.
        // This lets us reclaim a missed edge or reopen a filled chain link.
        if ((alpha === 255 || !alpha) && data[i+3+4*radius] === alpha &&
            data[i+3-4*radius] === alpha && data[i+3+4*radius*w] === alpha &&
            data[i+3-4*radius*w] === alpha && data[i+7] === alpha &&
            data[i-1] === alpha && data[i+3+4*w] === alpha && data[i+3-4*w] === alpha) continue;
        if (++searched > 160000) return 0;
        let fg = 0, bg = 0, fs = 0, bs = 0, distF = Infinity, distB = Infinity;
        for (let j = 0; j < offsets.length; j++) {
          const step = offsets[j];
          for (let d = 1; d <= radius; d++) {
            const q = (p+step*d)*4;
            if (src[q+3] !== 255) continue;
            const k = data[q+3];
            if (k < 20) {
              const t = measure(q);
              if (t < bgMax+.28 && t > -.8) {
                bg += t; bs++; distB = Math.min(distB,d); break;
              }
            } else if (k > 235) {
              const t = measure(q);
              if (t > fgMin-.12 && t < 1.65) {
                fg += t; fs++; distF = Math.min(distF,d); break;
              }
            }
          }
        }
        // A compact dark fleck may be connected to a bright chain by
        // a few translucent pixels. Require surrounding backing on several
        // rays and a close color match before clearing the remaining spill.
        if (brightWire && alpha && bs >= 3 && distB <= 3 &&
            measure(i) < .19 && Math.abs(measure(i) - bg/bs) < .14) {
          if (count >= changes.length) return 0;
          changes[count++] = p << 8;
          continue;
        }
        if (!bs || !fs) continue;
        // Regularize the nearby foreground and background with their global
        // medians (normalized to one and zero), then solve for coverage.
        const f = (fg+1)/(fs+1), base = bg/(bs+.5);
        if (f-base < .18) continue;
        const v = measure(i);
        let m = Math.min(1,Math.max(0,(v-base)/(f-base)));
        if (neutral) {
          // Dark, saturated backing can look like a silver glint in shadow.
          const peak = Math.max(src[i],src[i+1],src[i+2]);
          const range = peak - Math.min(src[i],src[i+1],src[i+2]);
          if (peak > 12) m = Math.min(m,1.04-range/peak);
          if (range <= 4 && v > .8) m = Math.max(m,.92);
        }
        if (m < .04) m = 0;
        if (m > .975) m = 1;
        if (alpha === 255 && (distB > (fine ? 3 : 1) || m > (fine ? .94 : .58))) continue;
        if (!alpha && (distF > (fine ? 2 : 1) || m < .45 || v < .42)) continue;
        const old = alpha / 255;
        if (m > old && (v < bgMax+.15 || (v < .5 && distF > 1))) continue;
        const next = Math.round(255*(old + (m-old)*(fine ? .92 : .45)));
        if (next === alpha) continue;
        if (count >= changes.length) return 0;
        changes[count++] = (p << 8) | next;
      }
    }
    for (let j = 0; j < count; j++) {
      const entry = changes[j];
      data[4*(entry >>> 8)+3] = entry & 255;
    }
    return count;
  }

  root.TryTrimap = { refine };
  if (typeof module === 'object' && module.exports) module.exports = root.TryTrimap;
})(globalThis);
