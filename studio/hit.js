// Pointer-down hit testing. Source coordinates use pixel edges, just like
// the layer transforms in the preview and the full-resolution renderer.
(function (root) {
  'use strict';
  const minAlpha = 12;
  const clamp = (n, low, high) => Math.max(low, Math.min(n, high));

  function visibility(mask, x, y) {
    if (!mask) return 1;
    const u = Math.floor(x) - mask.x, v = Math.floor(y) - mask.y;
    return u < 0 || v < 0 || u >= mask.width || v >= mask.height
      ? 1 : 1 - mask.data[v * mask.width + u] / 255;
  }

  function stepsToBoundary(position, delta) {
    if (!delta) return Infinity;
    const fraction = position - Math.floor(position);
    return delta > 0 ? (1 - fraction) / delta : -fraction / delta;
  }

  function project(layer, point, zoom, type) {
    if (!layer?.image) return null;
    const {image, x, y, anchorX, anchorY, scale, angle=0, widthScale=1, mirror} = layer;
    if (image.data?.length !== image.width * image.height * 4 ||
        ![x,y,anchorX,anchorY,scale,angle,widthScale].every(Number.isFinite) ||
        scale <= 0 || widthScale <= 0) return null;
    const c = Math.cos(angle * Math.PI/180), s = Math.sin(angle * Math.PI/180);
    const sx = scale * widthScale * (mirror ? -1 : 1);
    const dx = point.x - x, dy = point.y - y;
    const u = anchorX + (dx*c + dy*s) / sx;
    const v = anchorY + (dy*c - dx*s) / scale;
    const du = Math.abs(sx) * zoom, dv = scale * zoom;
    const w = image.width * du, h = image.height * dv;
    // A tiny stud gets a roughly 28 CSS px touch target. A large hoop gets
    // only a small margin around its actual wire, including inside its hole.
    const radius = type === 'touch'
      ? Math.max(4, 14 - Math.max(w,h)/2, 7 - Math.min(w,h)/3)
      : type === 'pen' ? 2 : 1.25;
    if (u*du < -radius || v*dv < -radius ||
        u*du > w + radius || v*dv > h + radius) return null;
    return {image, u, v, du, dv, c, s, sx, scale, radius};
  }

  // Search only the source pixels within the CSS tolerance. Visit each row
  // from the pointer outwards, stopping at the first visible texel per side.
  // Distances are to the pixel's rectangle, so zoom does not enlarge the halo.
  function distanceSquared(hit, point, mask, best) {
    const {image, u, v, du, dv, c, s, sx, scale, radius} = hit;
    const {width, height, data} = image;
    const start = clamp(Math.floor(u), 0, width - 1);
    let limit = Math.min(best, radius * radius), found = Infinity;
    const top = Math.max(0, Math.ceil(v - radius/dv) - 1);
    const bottom = Math.min(height - 1, Math.floor(v + radius/dv));
    for (let j = top; j <= bottom; j++) {
      const oy = clamp(v, j, j+1) - v, vertical = (oy*dv)**2;
      if (vertical > limit) continue;
      const reach = Math.sqrt(limit - vertical) / du;
      const left = Math.max(0, Math.ceil(u - reach) - 1);
      const right = Math.min(width - 1, Math.floor(u + reach));
      for (const step of [1,-1]) {
        const first = step === 1 ? start : start - 1;
        for (let i = first; i >= left && i <= right; i += step) {
          const alpha = data[(j*width + i)*4 + 3];
          if (alpha < minAlpha) continue;
          const ox = clamp(u, i, i+1) - u;
          const d2 = (ox*du)**2 + vertical;
          if (d2 > limit) break;
          if (mask) {
            // Move just inside this texel before looking up the portrait
            // mask. Its far edge can belong to an adjacent, unmasked pixel.
            const a = (clamp(u, i+1e-6, i+1-1e-6) - u) * sx;
            const b = (clamp(v, j+1e-6, j+1-1e-6) - v) * scale;
            const x = point.x + a*c - b*s, y = point.y + a*s + b*c;
            const visible = visibility(mask, x, y);
            if (alpha * visible < minAlpha) {
              // A single fully masked portrait pixel can cover hundreds of
              // texels on a reduced stud. Skip up to its next grid boundary.
              if (255 * visible < minAlpha && Math.abs(sx) < 0.25) {
                const span = Math.min(stepsToBoundary(x, step*sx*c), stepsToBoundary(y, step*sx*s));
                if (span >= 2) i += step * (Math.floor(span) - 1);
              }
              continue;
            }
          }
          found = limit = d2;
          break;
        }
      }
    }
    return found;
  }

  function pick(layers, point, viewScale, hideMask, pointerType, active) {
    if (!layers?.length || !Number.isFinite(point?.x) || !Number.isFinite(point.y) ||
        !Number.isFinite(viewScale) || viewScale <= 0) return -1;
    const visible = visibility(hideMask, point.x, point.y);
    if (255 * visible < minAlpha) return -1;
    // Direct contact always wins. Resolve ties in favor of the selected
    // piece, then the topmost layer in drawing order.
    const candidates = [];
    let winner = -1;
    for (let i = layers.length - 1; i >= 0; i--) {
      const hit = project(layers[i], point, viewScale, pointerType);
      if (!hit) continue;
      const {image, u, v} = hit;
      if (u >= 0 && u < image.width && v >= 0 && v < image.height &&
          image.data[(Math.floor(v)*image.width + Math.floor(u))*4 + 3] * visible >= minAlpha) {
        if (i === active) return i;
        if (winner === -1) winner = i;
      }
      candidates.push({i, hit});
    }
    if (winner !== -1) return winner;
    let best = Infinity;
    for (const {i, hit} of candidates) {
      const d2 = distanceSquared(hit, point, hideMask, best);
      if (d2 < best || (d2 === best && d2 !== Infinity && i === active)) {
        winner = i;
        best = d2;
      }
    }
    return winner;
  }

  const api = Object.freeze({pick});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TryHit = api;
})(globalThis);
