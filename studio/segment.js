// Only the selected jewelry is processed here. The portrait is never an input.
(function (root) {
  'use strict';

  const side = 320;
  const area = side * side;
  const script = root.document?.currentScript?.src;
  const local = typeof module === 'object' && module.exports;
  const links = local ? require('./links.js') : root.TryLinks;
  const trimap = local ? require('./trimap.js') : root.TryTrimap;
  const quality = local ? require('./quality.js') : root.TryQuality;
  let pending = null;
  let revision = 0;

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

  // A thin reflective hoop on a similarly colored stone surface can make
  // the network select the entire opening instead of the rim. Check for a
  // filled ellipse with a continuous narrow band of contrast around it.
  function recoverHoop(source, data, support, backing) {
    const { width:w, height:h, data:src } = source;
    let n = 0, cx = 0, cy = 0, xx = 0, yy = 0;
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        if (support[p] < 128) continue;
        n++; cx += x; cy += y; xx += x*x; yy += y*y;
      }
    }
    if (!n) return false;
    cx /= n; cy /= n;
    // For a filled ellipse each variance is one quarter of its squared radius.
    const rx = 2*Math.sqrt(xx/n-cx*cx), ry = 2*Math.sqrt(yy/n-cy*cy);
    if (rx < 70 || ry < 70 || rx > 1.45*ry || ry > 1.45*rx || n < Math.PI*rx*ry*.96) return false;

    // Unwrap a narrow annulus into a fixed-size polar grid. The model's
    // estimated edge sits at radius 256, but neither contour is fixed to it.
    const rays = 960, depth = 150, start = 180, scale = rays/(2*Math.PI);
    const contrast = new Uint8Array(rays*depth);
    const step = Math.max(1, Math.round((rx+ry)/512));
    for (let j = 0; j < rays; j++) {
      const dx = rx*Math.cos(j/scale)/256, dy = ry*Math.sin(j/scale)/256;
      for (let k = 0; k < depth; k++) {
        const x = Math.round(cx+dx*(k+start)), y = Math.round(cy+dy*(k+start));
        if (x < step || x >= w-step || y < step || y >= h-step) continue;
        const i = (y*w+x)*4+1;
        contrast[j*depth+k] = (1-.65*backing(i-1))*Math.min(100, Math.max(Math.abs(src[i-4*step]-src[i+4*step]),
          Math.abs(src[i-4*w*step]-src[i+4*w*step])));
      }
    }
    // Find the strongest contiguous strip along each ray. Pool neighboring
    // directions to avoid following isolated flecks and veins in the backing.
    const inner = new Float32Array(rays), outer = new Float32Array(rays);
    let good = 0;
    for (let j = 0; j < rays; j++) {
      let run = 0, first = 0, best = 0;
      for (let k = 0; k < depth; k++) {
        let energy = 0;
        for (let d = -3; d <= 3; d++) energy += contrast[((j+d+rays)%rays)*depth+k];
        const offset = (k+start-256)/60;
        run += energy/7 - 24 - 10*offset*offset;
        if (run <= 0) {
          run = 0; first = k+1;
        } else if (run > best) {
          best = run; inner[j] = start+first; outer[j] = start+k;
        }
      }
      const width = outer[j]-inner[j];
      if (best > 150 && width >= 6 && width <= 72) good++;
    }
    if (good < rays*.86) return false;

    // Use a trimmed local mean. This keeps the hinge and thinner post while
    // rejecting abrupt jumps to a shadow or a nearby marble pattern.
    const aligned = Math.abs(outer.slice().sort()[rays/2]-256) < 5;
    for (const radius of [inner, outer]) {
      const samples = radius.slice(), window = new Float32Array(19);
      for (let j = 0; j < rays; j++) {
        for (let d = 0; d < 19; d++) window[d] = samples[(j+d-9+rays)%rays];
        window.sort();
        radius[j] = (window[7]+window[8]+window[9]+window[10]+window[11])/5;
        if (j && Math.abs(radius[j]-radius[j-1]) > 32) return false;
      }
    }
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const dx = (x-cx)/rx, dy = (y-cy)/ry, radius = 256*Math.sqrt(dx*dx+dy*dy);
        if (radius < start || radius >= start+depth) {
          data[4*p+3] = 0;
          continue;
        }
        const t = (Math.atan2(dy,dx)*scale+rays)%rays;
        const j = Math.floor(t), next = (j+1)%rays, f = t-j;
        // If the network already traced the outer edge, retain post details
        // outside a broad rim, including the opening under an extended wire.
        if (aligned && radius > 240 && inner[j] < 232 && (support[p] < 30 || radius > 260)) continue;
        const a = radius - inner[j]*(1-f) - inner[next]*f;
        const b = outer[j]*(1-f) + outer[next]*f - radius;
        data[4*p+3] = src[4*p+3]*Math.max(0, Math.min(1, Math.min(a,b)-.67));
      }
    }
    return true;
  }

  // Learn two color distributions from confident regions of the prediction.
  // Only opaque input pixels participate. RGB remains available for editing.
  function refineDetails(source, data, support) {
    const {width:w, height:h, data:src} = source;
    // Reserve finer bins in the shadows. Dark ruby facets and navy fabric
    // otherwise share the same near-black bin in the 16 x 16 x 16 histogram.
    const bins = 4096 + 64;
    const backdrop = new Uint32Array(bins), foreground = new Uint32Array(bins);
    const texture = new Float32Array(bins);
    const bin = i => (src[i] | src[i+1] | src[i+2]) < 32
      ? 4096 + ((src[i] >> 3) << 4) + ((src[i+1] >> 3) << 2) + (src[i+2] >> 3)
      : ((src[i] & 240) << 4) | (src[i+1] & 240) | (src[i+2] >> 4);
    // Local contrast at a two-pixel offset distinguishes smooth, glossy
    // pearl surfaces from a woven backing even when their colors overlap.
    function contrast(i) {
      const row = 8*w;
      if (i < row || i + row >= src.length || i % (4*w) < 8 || i % (4*w) >= 4*w-8) return 0;
      const g = src[i+1];
      return (Math.abs(g-src[i-7]) + Math.abs(g-src[i+9]) +
        Math.abs(g-src[i+1-row]) + Math.abs(g-src[i+1+row])) * .25;
    }
    const backingColor = [0,0,0], objectColor = [0,0,0];
    let inside = 0, outside = 0, pale = 0;
    for (let p = 0, i = 0; p < support.length; p++, i += 4) {
      if (src[i+3] !== 255) continue;
      if (support[p] <= 6) {
        const k = bin(i);
        backdrop[k]++;
        texture[k] += contrast(i);
        for (let c = 0; c < 3; c++) backingColor[c] += src[i+c];
        outside++;
      } else if (data[i+3] >= 192) {
        foreground[bin(i)]++;
        for (let c = 0; c < 3; c++) objectColor[c] += src[i+c];
        if (support[p] >= 246 && src[i+1] >= 160 && contrast(i) < 5 &&
            Math.max(src[i],src[i+1],src[i+2])-Math.min(src[i],src[i+1],src[i+2]) < 28) pale++;
        inside++;
      }
    }
    if (outside < w*h*0.1 || inside < 24) return;
    // Only try contour recovery when the predicted object mostly shares
    // colors with the backing. A distinct solid stud should stay solid.
    let overlap = 0, peak = 0;
    for (let k = 0; k < bins; k++) {
      overlap += Math.min(backdrop[k]/outside, foreground[k]/inside);
      peak = Math.max(peak, backdrop[k]);
    }
    const backing = i => {
      const k = bin(i);
      return backdrop[k] / (outside*.0001 + backdrop[k] + foreground[k]*outside/inside);
    };
    if (overlap > .48 && recoverHoop(source, data, support, backing)) return;
    // Satin and pearls can share entire ranges of RGB values. If smooth,
    // confidently predicted material dominates, color alone gives unreliable
    // evidence of openings. Leave a flat, distinctive background eligible
    // for removal even when a large opening looks white to the model.
    const ambiguous = peak < outside*.55 && overlap > .2;
    if (ambiguous && pale > inside*.48) return;
    const facets = ambiguous && pale > inside*.12;
    const common = Math.max(12, outside * 0.0003);
    // Protect shades disproportionately concentrated on the object, e.g.
    // a gemstone that shares its color with a few marks on the fabric.
    const ratio = inside / outside;
    // Each bit records a separate constraint. A one-sided color match
    // cannot grow an isolated fleck or extend a chain past a terminal bead.
    const strand = 1, background = 2, above = 4, below = 8;
    const candidate = 16, attached = 32, distinct = 64, backingEdge = 128;
    const flags = new Uint8Array(w*h);
    let extension = 0;
    for (let p = 0, i = 0; p < flags.length; p++, i += 4) {
      if (src[i+3] !== 255) continue;
      const k = bin(i);
      if (foreground[k] >= 3 && foreground[k] * 3 > backdrop[k] &&
          (foreground[k] > backdrop[k] * 2 * ratio || backdrop[k] < common)) {
        flags[p] = strand;
        if (data[i+3] >= 192) flags[p] |= above | below;
      } else if (backdrop[k] >= common && foreground[k] <= backdrop[k] * 3 * ratio) {
        const grain = texture[k] / backdrop[k];
        if (support[p] <= 180 || grain <= 11 || contrast(i) >= grain * .68) {
          flags[p] = background;
          if (foreground[k] < backdrop[k] * ratio) flags[p] |= backingEdge;
        }
      }
      if (support[p] > 6 && backdrop[k] < common * 0.2) flags[p] |= distinct;
      if (data[i+3] >= 192) flags[p] |= attached;
    }
    // Diamonds and their settings may have very little color in common.
    // Local groups of unusual shades are stronger evidence than a single
    // surprising color, particularly near an anti-aliased boundary.
    for (let y = 2; y < h-2; y++) {
      for (let p = y*w+2; p < (y+1)*w-2; p++) {
        if (support[p] < 10 || (flags[p] & attached) || src[p*4+3] !== 255) continue;
        let count = 0;
        for (let q = p-2*w; q <= p+2*w; q += w) {
          for (let r = q-2; r <= q+2; r++) count += flags[r] & distinct;
        }
        const weak = support[p] < 90 && Math.max(support[p-2], support[p+2],
          support[p-2*w], support[p+2*w]) < 140;
        if (count >= distinct * (weak ? 11 : 19)) {
          flags[p] |= candidate;
          extension++;
        }
      }
    }
    // Two directional sweeps connect faint posts and gemstones to the core.
    // Reject broad uncertain additions, e.g. an entire second background.
    const recover = extension <= inside * 0.4;
    // Follow vertical and diagonal links down from the head and back up
    // from the lower ornament. No added pixels outside that intersection.
    for (let y = 1; y < h; y++) {
      for (let p = y*w + 1; p < (y+1)*w - 1; p++) {
        const prev = flags[p-w-1] | flags[p-w] | flags[p-w+1];
        if ((flags[p] & strand) && (prev & above)) flags[p] |= above;
        if ((flags[p] & candidate) && ((prev | flags[p-1]) & attached)) flags[p] |= attached;
      }
    }
    const openings = new Uint8Array(w*h);
    for (let y = h-2; y >= 0; y--) {
      let right = -1;
      for (let p = (y+1)*w - 2; p > y*w; p--) {
        const next = flags[p+w-1] | flags[p+w] | flags[p+w+1];
        if (recover && (flags[p] & candidate) && ((next | flags[p+1] | flags[p]) & attached)) {
          flags[p] |= attached;
          data[4*p+3] = 255;
        } else if ((flags[p] & backingEdge) && support[p] < 240 &&
                   ((flags[p+1] | flags[p-1] | flags[p+w] | flags[p-w]) & background)) {
          data[4*p+3] *= 0.18;
        }
        if (!(flags[p] & strand)) continue;
        if (next & below) flags[p] |= below;
        if ((flags[p] & (above | below)) !== (above | below)) continue;
        // Keep the original soft transitions on edges. A single-pixel
        // filament surrounded by backing needs full coverage instead.
        if (support[p] < 8 || support[p] >= 200 || (flags[p-1] & flags[p+1] & background)) {
          data[4*p+3] = 255;
        }
        // A hole needs backdrop samples on multiple rows, bounded by
        // supported metal on both sides. Keep small glints and dark gems.
        if (right >= 0 && y > 0 && right-p >= 4) {
          for (let q = p+1; q < right; q++) {
            if ((flags[q-w] & flags[q] & flags[q+w] & background) &&
                ((flags[q-1] | flags[q+1]) & background)) {
              openings[q] = 1;
            }
          }
        }
        right = p;
      }
    }
    // A facet can reflect the same shade as the surface behind it. Check
    // both the local color patch and a much wider grid of model samples.
    // A broad, solid setting can protect a reflection, but a line of high
    // scores bridging two strands should still allow the gap to be cleared.
    const step = Math.max(2, Math.round(Math.min(w,h) / 36));
    const directions = [1, -1, w, -w];
    for (let y = 2; y < h-2; y++) {
      for (let p = y*w+2; p < (y+1)*w-2; p++) {
        if (!(flags[p] & background) || !data[4*p+3]) continue;
        let count = 0;
        for (let q = p-2*w; q <= p+2*w; q += w) {
          count += openings[q-2] + openings[q-1] + openings[q] + openings[q+1] + openings[q+2];
        }
        if (count < 12) continue;
        if (support[p] >= 248) {
          let solid = 0, gaps = 0;
          const x = p % w;
          for (let v = y-2*step; v <= y+2*step; v += step) {
            if (v < 0 || v >= h) continue;
            for (let u = x-2*step; u <= x+2*step; u += step) {
              if (u < 0 || u >= w) continue;
              const q = v*w+u;
              if (support[q] >= 245) solid++;
              gaps += openings[q];
            }
          }
          // Faceted stones can reflect the backdrop between broad pale
          // glints. Protect only deep interiors, never a narrow chain span.
          if (facets && solid >= 21) continue;
          if (solid >= 17 && gaps <= 12) {
            // A real opening punched through a wider plate can also sit
            // inside a confident prediction. Follow continuous runs of
            // backing, stopping at the first break in each direction.
            let span = 0;
            for (const d of directions) {
              for (let j = 1; j <= 1.5*step; j++) {
                if ((d === 1 && x+j >= w) || (d === -1 && x < j) || !openings[p+j*d]) break;
                span++;
              }
            }
            if (span < 2*step) continue;
          }
        }
        data[4*p+3] = 0;
      }
    }

    // With silver on saturated fabric, a cast shadow has almost the same
    // chromaticity as the backing but falls into a different brightness bin.
    // Protect distinct interior shades (e.g. colored stones in a silver stud).
    const spread = rgb => Math.max(...rgb)-Math.min(...rgb);
    const mean = rgb => (rgb[0]+rgb[1]+rgb[2])/3;
    if (spread(backingColor) <= 32*outside || spread(objectColor) >= mean(objectColor)*.09) return;
    const light = mean(backingColor);
    const u = (backingColor[0]-backingColor[1])/light;
    const v = (backingColor[2]-backingColor[1])/light;
    for (let p = 0, i = 0; p < flags.length; p++, i += 4) {
      if (!data[i+3] || src[i+3] !== 255 || (support[p] > 170 && (flags[p] & strand))) continue;
      const r = src[i], g = src[i+1], b = src[i+2], luma = (r+g+b)/3;
      if (luma < 6 || luma > light/outside*1.6) continue;
      const norm = luma*(u*u+v*v);
      const match = ((r-g)*u+(b-g)*v)/norm;
      const error = Math.abs((r-g)*v-(b-g)*u)/norm;
      if (match > .5 && error < .75) data[i+3] *= Math.max(0, 1-(match-.5)/.27);
    }
  }

  // The 320px guide can average a narrow post and its background into
  // one color. Re-estimate coverage from nearby source-resolution samples.
  // Keep the exact endpoints reserved for seeds, so the pass is independent
  // of scan direction and requires no second full-size image buffer.
  function refineEdges({ width:w, height:h, data:src }, data) {
    const weights = new Float32Array(25);
    for (let y = -2, k = 0; y <= 2; y++) {
      for (let x = -2; x <= 2; x++) weights[k++] = (1 + x*x + y*y) ** -1.5;
    }
    for (let y = 2; y < h-2; y++) {
      for (let p = y*w+2; p < (y+1)*w-2; p++) {
        const i = p*4, a = data[i+3] / 255;
        if (a < .01 || a > .99 || src[i+3] !== 255) continue;
        let fg = 0, fr = 0, fgreen = 0, fb = 0;
        let bg = 0, br = 0, bgreen = 0, bb = 0;
        for (let q = p-2*w, k = 0; q <= p+2*w; q += w) {
          for (let j = 4*(q-2); j <= 4*(q+2); j += 4, k++) {
            const weight = weights[k];
            if (data[j+3] === 255) {
              fg += weight;
              fr += src[j]*weight; fgreen += src[j+1]*weight; fb += src[j+2]*weight;
            } else if (!data[j+3] && src[j+3] === 255) {
              bg += weight;
              br += src[j]*weight; bgreen += src[j+1]*weight; bb += src[j+2]*weight;
            }
          }
        }
        if (!fg || !bg) continue;
        br /= bg; bgreen /= bg; bb /= bg;
        const r = fr/fg-br, g = fgreen/fg-bgreen, b = fb/fg-bb;
        const distance = r*r + g*g + b*b;
        const dot = (src[i]-br)*r + (src[i+1]-bgreen)*g + (src[i+2]-bb)*b;
        // Regularize against the existing estimate when the two colors
        // overlap, and cap the effect of metal glints on neighboring pixels.
        const change = Math.max(-.25, Math.min(.25, (dot - a*distance)/(distance + 85*85)));
        data[i+3] = Math.max(1, Math.min(254, (a + change)*255));
      }
    }
  }

  // On larger images give the WebView an opportunity to paint or cancel
  // between passes. Only the thumbnail travels through the WASM worker.
  function* stages(source, rgb, mask) {
    if (!normalize(mask)) return null;
    const { width, height } = source;
    const data = new Uint8ClampedArray(source.data);
    const support = new Uint8ClampedArray(width * height);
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
        support[i >> 2] = score * 255;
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
        // Retain soft transitions until the full-resolution edge pass.
        const t = Math.max(0, Math.min(1, (score - 0.05) / 0.90));
        data[i + 3] *= t * t * (3 - 2 * t);
        if (data[i + 3] >= 64) kept++;
      }
    }
    if (kept < 6) return null;
    yield;
    refineDetails(source, data, support);
    refineEdges(source, data);
    yield;
    // Keep long repairs reviewable even when reconnecting the parts removes
    // the geometric gap that would ordinarily trigger the review prompt.
    const repaired = links?.recover(source, data, support, support) || 0;
    yield;
    // The trimap may reuse support once the chain search is finished.
    trimap?.refine(source, data, support);
    // Reuse the expendable confidence plane after all consumers finish.
    const opened = quality?.openings(source, data, support);
    // Suppress the faint skirt of the wider transition so it cannot join
    // independent components or expand the bounds around a one-pixel chain.
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] <= 10 && source.data[i] === 255) data[i] = 0;
    }
    return { width, height, data, review: repaired > 0 || !!opened };
  }

  function refine(source, rgb, mask) {
    const passes = stages(source, rgb, mask);
    let pass;
    do { pass = passes.next(); } while (!pass.done);
    return pass.value;
  }

  function cancel() {
    revision++;
    if (pending) pending(null);
  }

  async function segment(source) {
    // A replacement selection must release the previous WASM heap before
    // creating another worker. Late events from a cancelled job are ignored.
    cancel();
    const job = revision;
    if (!script || !root.Worker || !root.WebAssembly) return null;
    try {
      const rgb = prepare(source);
      if (!rgb) return null;
      const mask = await predict(rgb);
      if (!mask || job !== revision) return null;
      if (source.width*source.height <= 512*512) return refine(source, rgb, mask);
      const passes = stages(source, rgb, mask);
      while (job === revision) {
        const pass = passes.next();
        if (pass.done) return pass.value;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      return null;
    } catch {
      // Unsupported WebViews, cached deployment failures and low memory all
      // leave the original available for manual editing.
      return null;
    }
  }

  root.TrySegment = { segment, cancel };
  if (typeof module === 'object' && module.exports) module.exports = { prepare, refine, segment, cancel };
})(globalThis);
