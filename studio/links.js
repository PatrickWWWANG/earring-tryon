// Recover a weak hanging chain only along a visible, supported color trace.
(function (root) {
  'use strict';

  function recover({ width: w, height: h, data: src }, data, support, scratch) {
    const size = w * h;
    if (h < 12 || !support || support.length !== size) return 0;

    // Normalize chroma to follow metal through changes in brightness. The
    // floor keeps noise on near-neutral surfaces from looking like color.
    function bin(i) {
      const r = src[i], g = src[i+1], b = src[i+2];
      const range = Math.max(60, Math.max(r,g,b) - Math.min(r,g,b));
      return 32 + Math.round(32*(r-g)/range) + 65*(32 + Math.round(32*(g-b)/range));
    }

    const fg = new Uint32Array(65*65), bg = new Uint32Array(fg.length);
    let inside = 0, outside = 0;
    for (let p = 0, i = 0; p < size; p++, i += 4) {
      if (src[i+3] !== 255) continue;
      if (support[p] >= 222 && data[i+3] >= 192) {
        fg[bin(i)]++;
        inside++;
      } else if (support[p] <= 3 && (p & 3) === 0) {
        // Subsample the larger background class to bound the mobile cost.
        bg[bin(i)]++;
        outside++;
      }
    }
    if (inside < 32 || outside < size*.025) return 0;
    const confidence = new Uint8Array(fg.length);
    const floor = Math.max(6, inside/10000);
    for (let k = 0; k < fg.length; k++) {
      confidence[k] = 255 * fg[k] / (fg[k] + floor + 4 * bg[k] * inside / outside);
    }

    // Freeze the original anchors. Recovered pixels cannot seed new links.
    const anchor = 1, weak = 2;
    // The caller can retire the support map in place. No later stage
    // needs the scores once each pixel has been classified.
    const state = scratch || new Uint8Array(size);
    for (let p = 0, i = 0; p < size; p++, i += 4) {
      const score = support[p];
      state[p] = 0;
      if (src[i+3] !== 255 || score <= 3) continue;
      const match = confidence[bin(i)];
      if (data[i+3] >= 180 && score >= 130 && match >= 150) state[p] = anchor;
      if (data[i+3] < 180 && match >= 186) state[p] = weak;
    }

    // A single bounded queue doubles as the list of pixels to restore. An
    // oversized region suggests a broad surface, so stop without filling it.
    const limit = Math.min(65536, Math.max(128, Math.ceil(inside*.28)));
    const queue = new Uint32Array(limit), contact = new Uint8Array(h);
    let budget = limit;
    for (let p = 0; p < size; p++) {
      if (state[p] !== weak) continue;
      let n = 1, top = h, bottom = 0, left = w, right = 0, mass = 0, score = 0;
      queue[0] = p;
      state[p] = 0;
      for (let j = 0; j < n; j++) {
        const q = queue[j], u = q % w, v = Math.floor(q / w);
        top = Math.min(top,v);
        bottom = Math.max(bottom,v);
        left = Math.min(left,u);
        right = Math.max(right,u);
        mass += data[4*q+3];
        score += confidence[bin(4*q)];
        for (let y = Math.max(0,v-1); y <= Math.min(h-1,v+1); y++) {
          for (let x = Math.max(0,u-1); x <= Math.min(w-1,u+1); x++) {
            const neighbor = y*w+x;
            if (state[neighbor] === anchor) contact[y] = 1;
            if (state[neighbor] !== weak) continue;
            if (n >= limit) return limit - budget;
            queue[n++] = neighbor;
            state[neighbor] = 0;
          }
        }
      }

      // A true gap has a run of rows with no adjacent core between two
      // contacts. A fringe along an intact contour touches it on most rows.
      let gap = 0, last = -1;
      for (let y = Math.max(0,top-1); y <= Math.min(h-1,bottom+1); y++) {
        if (!contact[y]) continue;
        if (last >= 0) gap = Math.max(gap,y-last);
        last = y;
        contact[y] = 0;
      }
      const span = bottom-top+1;
      if (n > budget || gap < Math.max(10,span*.30) || right-left+1 > span*.70 ||
          score < 232*n || mass > 88*n || n/span > Math.max(8,gap*.33)) continue;
      budget -= n;
      for (let j = 0; j < n; j++) {
        const i = 4*queue[j];
        data[i+3] = Math.round(.94*confidence[bin(i)]);
      }
    }
    return limit - budget;
  }

  root.TryLinks = { recover };
  if (typeof module === 'object' && module.exports) module.exports = root.TryLinks;
})(globalThis);
