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

  // Fit a smooth tabletop or studio backdrop. Corner medians tolerate JPEG
  // artifacts. The entire border must agree with the fit before we use it.
  function fitGradient(w, h, data) {
    const cw = Math.min(24, Math.ceil(w * 0.04));
    const ch = Math.min(24, Math.ceil(h * 0.04));
    if (w <= cw || h <= ch) return null;
    const corners = [];
    for (const top of [0, h - ch]) {
      for (const left of [0, w - cw]) {
        const channels = [new Uint16Array(256), new Uint16Array(256), new Uint16Array(256)];
        let count = 0;
        for (let y = top; y < top + ch; y++) {
          for (let x = left; x < left + cw; x++) {
            const i = (y * w + x) * 4;
            if (data[i + 3] < 240) continue;
            for (let c = 0; c < 3; c++) channels[c][data[i + c]]++;
            count++;
          }
        }
        if (count < cw * ch * 0.7) return null;
        corners.push(channels.map(hist => percentile(hist, Math.ceil(count / 2))));
      }
    }
    const [tl, tr, bl, br] = corners;
    const x0 = (cw - 1) / 2, y0 = (ch - 1) / 2;
    return tl.map((v, c) => {
      const dx = (tr[c] - v) / (w - cw), dy = (bl[c] - v) / (h - ch);
      const cross = (br[c] - bl[c] - tr[c] + v) / ((w - cw) * (h - ch));
      return [v - x0 * dx - y0 * dy + x0 * y0 * cross, dx - y0 * cross, dy - x0 * cross, cross];
    });
  }

  function valueAt(channel, x, y) {
    return Math.max(0, Math.min(255, channel[0] + channel[1] * x + y * (channel[2] + channel[3] * x)));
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
    if (!sample && noise >= 5 && count >= 12) {
      const gradient = fitGradient(w, h, data);
      if (gradient) {
        spread.fill(0);
        for (const i of indices) {
          const p = i / 4, x = p % w, y = Math.floor(p / w);
          const d = contrast(data[i] - valueAt(gradient[0], x, y),
            data[i + 1] - valueAt(gradient[1], x, y), data[i + 2] - valueAt(gradient[2], x, y));
          spread[Math.round(d)]++;
        }
        const residual = percentile(spread, Math.ceil(count * 0.9));
        if (residual <= 8 && residual <= noise - 3) {
          return { rgb, noise: residual, confident: true, gradient };
        }
      }
    }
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

  // A soft edge can span several pixels. Search along a short ramp from
  // paper to solid material. After subtracting the paper, samples of the
  // same material should lie on the same RGB ray, scaled by coverage.
  function paperEdge(source, distance, p, w, h, r, g, b, threshold, solid, directions) {
    const i = p * 4, dr = r - source[i], dg = g - source[i+1], db = b - source[i+2];
    const norm = dr*dr + dg*dg + db*db;
    const x = p % w, y = Math.floor(p / w);
    const range = Math.min(3, x, w - x - 1, y, h - y - 1);
    let match = 1;
    for (const step of directions) {
      if (distance[p + step] <= distance[p] + 3) continue;
      let n = 1;
      while (n <= range && distance[p - step*n] > threshold) n++;
      if (n > range) continue;
      for (let k = 1; k <= range; k++) {
        const q = p + step*k;
        if (distance[q] < distance[q-step] - 4) break;
        if (distance[q] <= solid) continue;
        const j = 4*q, vr = r - source[j], vg = g - source[j+1], vb = b - source[j+2];
        // Chroma subsampling often yellows a strip of otherwise white paper.
        // A real blend with this metal would also darken the green channel.
        if (dr <= 3 && dg <= 4 && db >= 18 && db <= 55 &&
            vb > db * 2 && vg > 0.32*vb && vr < vg) return 0;
        const dot = dr*vr + dg*vg + db*vb;
        const alpha = dot / Math.max(1, vr*vr + vg*vg + vb*vb);
        // Stop at a color change, e.g. a saturated stone next to a bezel.
        if (alpha <= 0 || norm - alpha*dot > 12 + 0.018*norm) break;
        match = Math.min(match, alpha);
      }
    }
    return match;
  }

  // A pierced gold piece photographed on paper can cast a dark gray shadow
  // inside each opening. Require several small, smooth neutral regions with
  // nearby gold before discounting them. Leave isolated reflected highlights
  // and colored stones alone. This pass never runs on supplied alpha.
  function openwork(src, dst, w, h, metal) {
    const n=w*h, candidates=new Uint8Array(n);
    for (let p=0, i=0; p<n; p++,i+=4) {
      if (!dst[i+3]) continue;
      const r=src[i],g=src[i+1],b=src[i+2];
      if (g>=100 && Math.abs(r-g)<=10 && Math.abs(b-g)<=13 && Math.abs(r-b)<16)
        candidates[p]=1;
    }
    const side=Math.min(w,h);
    const reach=Math.max(3,Math.round(side*.021));
    // Count occupied cells to avoid treating a single small inset as
    // many separate openings. Check local metal support again below.
    const offsets=[1,-1,w,-w];
    function nearMetal(p, required) {
      let gold=0;
      const x=p%w;
      for (const d of offsets) {
        for (let j=1; j<=reach; j+=2) {
          if ((d===1 && x+j>=w) || (d===-1 && x<j) || p+d*j<0 || p+d*j>=n) break;
          const i=(p+d*j)*4;
          if (src[i]>src[i+1]+4 && src[i+1]>src[i+2]+21) {gold++;break;}
        }
      }
      return gold>=required;
    }
    let patches=0;
    const cell=Math.max(6,reach);
    const bins=Math.ceil(w/cell);
    const occupied=new Uint8Array(bins*Math.ceil(h/cell));
    for (let y=reach; y<h-reach; y+=2) {
      for (let x=reach; x<w-reach; x+=2) {
        const p=y*w+x;
        if (!candidates[p] || !offsets.every(d=>candidates[p+d])) continue;
        const bin=Math.floor(y/cell)*bins+Math.floor(x/cell);
        if (!occupied[bin] && nearMetal(p,3)) {
          occupied[bin]=1;
          patches++;
        }
      }
      if (patches>=8) break;
    }
    if (patches<8) return 0;
    // JPEG compression tints the paper near a gold edge. Estimate coverage
    // from the chroma ramp between neutral paper and the piece's metal. This
    // also reaches faint, detached shadows just outside each opening.
    const radius=Math.max(2,Math.min(9,Math.round(side*.0075)));
    const high=Math.max(33,Math.min(54,metal*.39)), low=high*.35;
    const matte=candidates; // The patch detector no longer needs this plane.
    for (let p=0;p<n;p++) {
      const i=4*p, a=dst[i+3];
      matte[p]=a;
      if (!a || src[i+1]<94 || p<w*radius || p>=n-w*radius ||
          p%w<radius || p%w>=w-radius) continue;
      const r=src[i],g=src[i+1],b=src[i+2];
      const chroma=Math.max(r,g,b)-Math.min(r,g,b);
      // A ruby, a green stone or a blue cast can be as dim as a hole.
      if (chroma>=high || g<b-14 || r<g-12 || (r>g+12 && r-g>g-b+5)) continue;
      let neutral=0,core=0,green=0;
      for (const step of offsets) for (let k=1;k<=radius;k++) {
        const j=4*(p+step*k);
        if (src[j+1]>105 && Math.abs(src[j]-src[j+2])<24 &&
            Math.abs(src[j+1]-src[j+2])<18) neutral++;
        if (src[j]-src[j+2]>high && src[j+1]>src[j+2]+12) core++;
        if (k<=radius*.68 && src[j+1]>src[j]+4 && src[j+1]>src[j+2]+4) green++;
      }
      // A separate pale pendant may have the same color as a cast shadow.
      // Require nearby metal, with stronger evidence for a dark opening.
      if (neutral<3 || green>=3 || (!core && !nearMetal(p,g<200 ? 3 : 1))) continue;
      if (r>=251 && g>=235 && chroma>14 && neutral<radius*1.5) continue;
      // A thin strand standing alone between two clear neighbors has no
      // opaque interior. Do not attenuate it a second time.
      const alpha=i+3;
      if ((!dst[alpha-4] && !dst[alpha+4]) || (!dst[alpha-w*4] && !dst[alpha+w*4])) continue;
      const t=Math.max(0,(chroma-low)/(high-low));
      matte[p]=Math.round(a*t*t*(3-2*t));
    }

    // Smooth the alpha within similar colors only. Keep the new openings
    // and avoid spreading opacity into the original transparent background.
    let removed=0;
    for (let y=1;y<h-1;y++) for (let x=1;x<w-1;x++) {
      const p=y*w+x,i=4*p,a=dst[i+3];
      if (!a) continue;
      let sum=matte[p]*2, weight=2;
      for (const d of offsets) {
        const j=4*(p+d);
        const delta=Math.abs(src[i]-src[j])+Math.abs(src[i+1]-src[j+1])+Math.abs(src[i+2]-src[j+2]);
        const f=Math.max(0,1-delta/90);
        sum+=f*matte[p+d];
        weight+=f;
      }
      const opacity=Math.min(src[i+3],Math.round(sum/weight));
      removed+=a-opacity;
      dst[i+3]=opacity;
    }
    return removed;
  }

  // Follow gradual lighting changes outwards from known background. An
  // abrupt edge blocks propagation, including where a pale stone happens
  // to match the average paper color. Never fill enclosed hoop openings.
  function traceSurface(distance, src, w, h, noise, [red,green,blue]) {
    const size=w*h;
    const queue=new Uint32Array(size), seen=new Uint8Array(size);
    const tolerance=Math.min(4,2+noise), seedLimit=2+noise*2;
    let count=0, shaded=0;
    function add(p) {
      seen[p]=1;
      queue[count++]=p;
    }
    function extend(p,q) {
      if (seen[q] || distance[q]>58) return;
      if (distance[q]>seedLimit && (Math.abs(src[p*4]-src[q*4])>tolerance ||
          Math.abs(src[p*4+1]-src[q*4+1])>tolerance ||
          Math.abs(src[p*4+2]-src[q*4+2])>tolerance)) return;
      if (distance[q]>seedLimit) {
        const i=q*4;
        if (Math.abs(src[i]-src[i+2])>10 || Math.abs(src[i]-src[i+1])>7) return;
      }
      if (distance[q]>10) shaded++;
      add(q);
    }
    for (let x=0;x<w;x++) {
      if (distance[x]<=seedLimit) add(x);
      if (distance[size-w+x]<=seedLimit) add(size-w+x);
    }
    for (let y=1;y<h-1;y++) {
      if (distance[y*w]<=seedLimit) add(y*w);
      if (distance[y*w+w-1]<=seedLimit) add(y*w+w-1);
    }
    for (let k=0;k<count;k++) {
      const p=queue[k], x=p%w;
      if (x) extend(p,p-1);
      if (x+1<w) extend(p,p+1);
      if (p>=w) extend(p,p-w);
      if (p<size-w) extend(p,p+w);
    }
    if (shaded<=size*.035) return null;
    // Extend the local shade a few pixels under the silhouette. Subtract
    // it at blended edges so the paper shadow does not become a dark halo.
    // Gaps between chains need not connect to the outer margin. Accept
    // interior paper only when its color agrees with the shade interpolated
    // from actual background on both sides of the gap.
    const reach=Math.min(120,Math.ceil(w*.16));
    for (let y=0;y<h;y++) {
      let left=-1;
      for (let x=0;x<w;x++) {
        const p=y*w+x;
        if (!seen[p]) continue;
        if (left>=0 && x-left>2 && x-left<=reach) {
          const a=y*w+left, from=src[a*4+1], slope=(src[p*4+1]-from)/(x-left);
          for (let q=a+1;q<p;q++) {
            const d=from+slope*(q-a)-green, i=q*4;
            if (Math.abs(src[i]-red-d)<=4 && Math.abs(src[i+1]-green-d)<=4 &&
                Math.abs(src[i+2]-blue-d)<=4) add(q);
          }
        }
        left=x;
      }
    }
    const offset=new Int8Array(size);
    for (let k=0;k<count;k++) {
      const p=queue[k];
      offset[p]=Math.max(-58,Math.min(58,src[p*4+1]-green));
      distance[p]=0;
    }
    function share(p,q) {
      if (seen[q]) return;
      offset[q]=offset[p];
      const i=q*4, d=offset[p];
      distance[q]=Math.round(contrast(src[i]-red-d,src[i+1]-green-d,src[i+2]-blue-d));
      add(q);
    }
    let first=0;
    for (let n=0;n<5;n++) {
      const end=count;
      for (let k=first;k<end;k++) {
        const p=queue[k],x=p%w;
        if (x) share(p,p-1);
        if (x+1<w) share(p,p+1);
        if (p>=w) share(p,p-w);
        if (p<size-w) share(p,p+w);
      }
      first=end;
    }
    return offset;
  }

  // A glint that nearly matches the backdrop may be inside a solid
  // silver surface. Require stronger material on every side. Long uniform
  // spans or an exact match to the backdrop stay transparent.
  function reflection(distance,p,w,solid) {
    for (let axis=0;axis<4;axis++) {
      const stride=axis===0 ? -1 : axis===1 ? 1 : axis===2 ? -w : w;
      let k=1;
      for (;k<=9;k++) {
        const value=distance[p+stride*k];
        if (value>solid) break;
        if (!value && !distance[p+stride*(k+1)]) return false;
      }
      if (k>9) return false;
    }
    return true;
  }

  // JPEG chroma can bleed beyond a bright edge on a dark background.
  // Use the higher-resolution brightness channel to cap that contribution
  // when there is both clear background and a brighter core on this line.
  function darkEdge(src,distance,p,w,h,bg,threshold,directions) {
    const x=p%w, y=Math.floor(p/w);
    if (x<3 || x+3>=w || y<3 || y+3>=h) return 1;
    const light=q=>(src[4*q]*2+src[4*q+1]*5+src[4*q+2])/8-bg;
    const here=light(p);
    if (here>95 || here< -8) return 1;
    let best=1;
    for (const step of directions) {
      if (distance[p+step]<=distance[p] || distance[p-step]>distance[p]) continue;
      if (distance[p-step]>threshold && distance[p-2*step]>threshold) continue;
      const inside=light(p+step);
      if (inside<here+12) continue;
      const core=Math.max(inside,light(p+2*step));
      if (core<60 || here>core*.8) continue;
      best=Math.min(best,Math.max(0,(here+3)/core));
    }
    return best;
  }

  // A pearl highlight approaches paper color gradually from all sides.
  // A real aperture usually meets an abrupt metal edge or has a flat
  // interior. Examine whole connected patches before restoring any pixels.
  function smoothGlints(src,dst,distance,w,h,solid,visible,preserve,polished) {
    const limit=Math.ceil(visible*.088/255);
    if (limit<6) return 0;
    // Keep every sample of a recoverable patch. For larger ones (including
    // the surrounding paper) recycle popped slots as a breadth-first queue.
    // At 1800² this caps both buffers together below 1.6 MB.
    const size=w*h;
    const seen=new Uint8Array(Math.ceil(size/8));
    const queue=new Uint32Array(Math.min(size,Math.max(limit,4*(w+h))));
    const steps=[1,-1,w,-w];
    let restored=0;
    for (let start=0;start<size;start++) {
      if ((seen[start>>3] & (1<<(start&7))) || dst[4*start+3]>=235) continue;
      let flat=0,edge=0,soft=0,count=1,glow=0,dim=0,near=0,bright=0;
      let reject=false;
      queue[0]=start;
      seen[start>>3]|=1<<(start&7);
      for (let head=0;head<count;head++) {
        const p=queue[head%queue.length];
        if (p<w || p>=w*(h-1) || !(p%w) || p%w===w-1) reject=true;
        if (!distance[p]) flat++;
        if (distance[p]<4) near++;
        if (polished && src[4*p+1]>=245) bright++;
        for (const step of steps) {
          const q=p+step;
          if (q<0 || q>=w*h || (step===1 && q%w===0) || (step===-1 && p%w===0)) continue;
          if (dst[4*q+3]<235) {
            const bit=1<<(q&7);
            if (seen[q>>3] & bit) continue;
            // If a pathological frontier exceeds the bound, skip the
            // remaining optional repairs rather than filling a partial patch.
            if (count-head>queue.length) return restored;
            seen[q>>3]|=bit;
            queue[count%queue.length]=q;
            count++;
            if (count>limit) reject=true;
          } else {
            edge++;
            if (distance[q]<92 && distance[p]<55) glow++;
            if (distance[q]>118) dim++;
            if (distance[q]<=solid*2.1+2 && distance[p]<=solid*1.3) soft++;
          }
        }
      }
      if (reject || count<6 || flat>count*.62 || edge<8) continue;
      // Faceted highlights have brighter and darker portions of the rim.
      // Only recover small patches with a bright transition, few deep
      // edges and enough internal variation to distinguish them from paper.
      const smooth=preserve && soft>=edge*.72;
      const facet=glow>=edge*.42 && dim<=edge*.22 && near<=count*.74 && count<=limit*.21;
      // Broad specular streaks often have one dark side. Require enough
      // softly lit boundary and color variation to rule out plain paper.
      const specular=polished && bright>count*.65 && near<count*.78 && glow>edge*.12;
      if (!smooth && !facet && !specular) continue;
      for (let k=0;k<count;k++) {
        const i=queue[k]*4;
        restored+=src[i+3]-dst[i+3];
        for (let c=0;c<4;c++) dst[i+c]=src[i+c];
      }
    }
    return restored;
  }

  function key(image, background, threshold, gradient, adaptive, noise) {
    const { width: w, height: h, data: source } = image;
    let [r, g, b] = background;
    const result = new Uint8ClampedArray(source);
    const distance = new Uint8Array(w * h);
    let fade = 10 + threshold * 0.68;
    let solid = threshold + fade;
    const paper = Math.min(r, g, b) >= 185 && Math.max(r, g, b) - Math.min(r, g, b) < 32;
    const gold = new Uint32Array(256);
    const directions = [-1, 1, -w, w, -w-1, -w+1, w-1, w+1];
    let warm = 0, dense = 0;
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const i = p * 4;
        if (!source[i + 3]) continue;
        if (gradient) {
          r = valueAt(gradient[0], x, y);
          g = valueAt(gradient[1], x, y);
          b = valueAt(gradient[2], x, y);
        }
        distance[p] = Math.round(contrast(source[i] - r, source[i + 1] - g, source[i + 2] - b));
        if (paper && distance[p] > Math.max(52, solid)) {
          dense++;
          if (source[i] - r > source[i+1] - g + 2 && source[i+1] - g > source[i+2] - b + 9) {
            gold[distance[p]]++;
            warm++;
          }
        }
      }
    }
    // Only suppress paper shadows for predominantly warm-metal pieces.
    // Keep pearls, silver and other neutral materials on the normal path.
    const metal = warm >= 8 && warm >= dense * 0.3 ? percentile(gold, warm * 0.72) : 0;
    // Measure the contrast of each photo. A fixed threshold hollows out
    // white stones on paper and leaves soft edges opaque on dark backdrops.
    let preserve=false, offsets=null, darkJPEG=false, cast=0;
    if (adaptive) {
      const hist=new Uint32Array(256);
      let soft=0, middle=0, strong=0;
      for (let p=0;p<distance.length;p++) {
        const d=distance[p];
        hist[d]++;
        // Require a substantial area of weakly tinted paper. JPEG ringing
        // around bright petals and chains can look like isolated shadows.
        if (metal && d>=20 && d<=85) {
          const chroma=source[4*p]-source[4*p+2];
          if (chroma>5 && chroma<d*.55) cast++;
        }
        if (d>54) strong++;
        else if (d>15) middle++;
        else if (d>=3) soft++;
      }
      if (paper && !gradient && soft>distance.length*.18) {
        offsets=traceSurface(distance,source,w,h,noise,background);
      }
      const peak=percentile(hist, distance.length-(strong+middle)*.14);
      darkJPEG=Math.max(r,g,b)<110 && peak>95 && soft>(strong+middle)*.25;
      const pale=peak<78 && (!metal || metal<85) && middle>distance.length*.003;
      const neutral=metal && warm<dense*.83 && soft<Math.max(strong,middle)*.9 && middle<1.5*strong;
      // Keep the stronger original cutoff for vivid contrast on a
      // colored surface. Low-contrast material needs a gentler matte.
      preserve=!!offsets || pale || neutral || (!metal && (paper || peak<100 ||
        (middle>strong*.12 && soft<middle*.5)));
      if (preserve) {
        const amount=threshold/16;
        // JPEG ringing produces a wide band of weak differences around
        // sharply contrasting edges. Avoid treating it as translucent wire.
        const ringing=!offsets && soft>(strong+middle)*.34 && peak>90;
        const floor=ringing ? 14 : Math.max(.75,noise*1.7,peak*.023);
        threshold=Math.min(threshold, floor*amount);
        fade=ringing ? 22 : Math.max(1.5,peak*.072,threshold*.6);
        solid=threshold+fade;
      }
    }
    // Reflections on polished gold range from near white to deep amber.
    // A flat-colored lattice or a mixed silver setting uses the ordinary key.
    const polished=adaptive && !preserve && !gradient && paper && Math.min(r,g,b)>235 &&
      metal>80 && warm>dense*.92 && warm>w*h*.025 && cast>warm*.09 &&
      percentile(gold,warm*.9)-percentile(gold,warm*.1)>45;
    if (metal && !preserve && !polished) {
      const shadow = new Uint8Array(w*h);
      for (let y = 1; y < h-1; y++) for (let x = 1; x < w-1; x++) {
        const p = y*w+x, d = distance[p];
        if (d <= threshold || d > threshold + 22) continue;
        const i = 4*p;
        if (gradient) {
          r = valueAt(gradient[0], x, y);
          g = valueAt(gradient[1], x, y);
          b = valueAt(gradient[2], x, y);
        }
        const red = source[i] - r, green = source[i+1] - g, blue = source[i+2] - b;
        if (Math.max(red, green, blue) - Math.min(red, green, blue) > 8) continue;
        // Broad neutral patches also occur inside pierced metalwork.
        // Leave single-pixel highlights and wires alone.
        if (Math.min(Math.abs(d-distance[p-1]), Math.abs(d-distance[p+1])) <= 8 &&
            Math.min(Math.abs(d-distance[p-w]), Math.abs(d-distance[p+w])) <= 8) shadow[p] = 1;
      }
      for (let p = 0; p < shadow.length; p++) if (shadow[p]) distance[p] = 0;
    }
    let erased = 0;
    let remaining = 0;
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const d = distance[p];
        const i = p * 4;
        const a = source[i + 3];
        if (!a) continue;
        if (preserve && d>noise && (d<24 ||
            (d<95 && Math.abs(source[i]-source[i+2])<10 && Math.abs(source[i]-source[i+1])<7)) && x>=10 && y>=10 && x+10<w && y+10<h &&
            reflection(distance,p,w,solid)) {
          remaining+=a;
          continue;
        }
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
        if (gradient) {
          r = valueAt(gradient[0], x, y);
          g = valueAt(gradient[1], x, y);
          b = valueAt(gradient[2], x, y);
        }
        if (offsets) {
          r=background[0]+offsets[p];
          g=background[1]+offsets[p];
          b=background[2]+offsets[p];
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
          if (darkJPEG && d<150) {
            const edge=darkEdge(source,distance,p,w,h,(r*2+g*5+b)/8,threshold,directions);
            coverage=Math.min(coverage,edge);
          }
          if ((paper || preserve) && d < 235) {
            const edge = paperEdge(source, distance, p, w, h, r, g, b, threshold, solid, directions);
            if (edge < 1) coverage = Math.min(coverage, edge);
            // A strand thinner than a pixel may have no opaque core to
            // sample, even when centered between two columns. Bound its
            // coverage using the piece's own metal tone.
            if (d < metal && source[i] - r >= source[i+1] - g &&
                source[i+1] - g > source[i+2] - b + 6) {
              const thin = Math.max(l, rt) <= threshold || Math.max(u, dn) <= threshold ||
                (l <= threshold && x+2 < w && distance[p+2] <= threshold) ||
                (rt <= threshold && x >= 2 && distance[p-2] <= threshold) ||
                (u <= threshold && y+2 < h && distance[p+2*w] <= threshold) ||
                (dn <= threshold && y >= 2 && distance[p-2*w] <= threshold);
              if (thin) coverage = Math.min(coverage, d / metal);
            }
          }
        }
        if (polished && source[i+1]>=150 && source[i]+8>=source[i+1] && source[i+1]+8>=source[i+2]) {
          // Gold casts warm shadows too. Discount their weak chroma in
          // proportion to the darkening, leaving saturated metal opaque.
          const color=source[i]-source[i+2];
          const shade=Math.min(46,.61*(255-source[i+1]));
          coverage=Math.min(coverage,Math.max(0,(color-shade-9)/14));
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
    let holes=0;
    // Repeated gray apertures can make a mostly gold lattice look like
    // mixed material. Require stronger metal support in that case.
    if (metal && !polished && !offsets && warm>=dense*(preserve ? .78 : .55) &&
        warm>450 && threshold>2 && !hasAlpha(source)) {
      holes=openwork(source,result,w,h,metal);
      erased+=holes;
      remaining-=holes;
    }
    if (!holes && paper && (polished || preserve || (adaptive && threshold>=8 && threshold<=20)) && !offsets) {
      const highlights=smoothGlints(source,result,distance,w,h,solid,remaining,preserve,polished);
      remaining+=highlights;
      erased-=highlights;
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
    let total = 0, moment = 0, capWidth = 0, studWidth = 0;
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
      if (y < startY + capHeight * 0.6) studWidth = capWidth;
    }
    // A hoop's center is empty. Aim near the upper rim even if a clasp on
    // one side is taller, or the lower rim is closer to the visual center.
    let hoop = false;
    if (width >= 0.55 * height && width <= 1.7 * height) {
      const x0 = startX + Math.floor(width * 0.4), x1 = endX - Math.floor(width * 0.4);
      const y0 = startY + Math.floor(height * 0.4), y1 = endY - Math.floor(height * 0.4);
      let center = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) center += data[(y * w + x) * 4 + 3];
      }
      hoop = center < (x1 - x0) * (y1 - y0) * 24;
    }
    const targetX = total && !hoop ? moment / total : startX + width / 2;
    // On a long, flared pendant the bottom of the cap can already include
    // a wide lattice. Keep the piercing in the upper mounting stud.
    if (height > width*2.25 && studWidth && capWidth > studWidth*1.3) {
      capWidth = Math.min(capWidth, Math.max(studWidth, .11*height));
    }
    // Favor the post across the top over an off-center hinge that extends
    // farther down into a thin hoop's opening.
    const targetY = startY + (hoop ? height * 0.06 : width >= height * 0.78 ? height / 2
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

  // A product screenshot may have a uniform margin around a second photo.
  // Find four long aligned transitions, not the bounding box of the subject.
  // Retain the source coordinate system so a later brush stroke still lines up.
  function insetPhoto({width:w,height:h,data}) {
    if (Math.min(w,h)<120) return null;
    function boundary(length, across, step, stride, reverse) {
      const votes=new Uint16Array(Math.floor(length*.34));
      const spacing=Math.ceil(across/100);
      const start=reverse ? (length-1)*step : 0, delta=reverse ? -step : step;
      let lines=0;
      for (let line=0;line<across;line+=spacing) {
        lines++;
        const first=4*(start+line*stride);
        for (let k=1,i=first+delta*4;k<votes.length;k++,i+=delta*4) {
          if (Math.max(Math.abs(data[i]-data[first]),Math.abs(data[i+1]-data[first+1]),
              Math.abs(data[i+2]-data[first+2]))<19) continue;
          votes[k]++;
          break;
        }
      }
      let peak=0;
      for (let k=1;k<votes.length;k++) if (votes[k]>votes[peak]) peak=k;
      return peak>=3 && votes[peak]>=lines*.43 ? peak : null;
    }
    const left=boundary(w,h,1,w,false);
    if (!left) return null;
    const right=boundary(w,h,1,w,true), top=boundary(h,w,w,1,false), bottom=boundary(h,w,w,1,true);
    if (!right || !top || !bottom) return null;
    // A rectangular shadow behind the subject is not a photo frame.
    // Check for strands or a clasp extending beyond the apparent inset.
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      if (x>=left-2 && x<w-right+2 && y>=top-2 && y<h-bottom+2) continue;
      const i=4*(y*w+x);
      if (Math.abs(data[i]-data[0])>32 || Math.abs(data[i+1]-data[1])>32 ||
          Math.abs(data[i+2]-data[2])>32) return null;
    }
    const pad=Math.min(7,Math.max(2,Math.round(Math.min(w,h)*.006)));
    const width=w-left-right-pad*2, height=h-top-bottom-pad*2;
    if (width<w*.46 || height<h*.46) return null;
    return {x:left+pad,y:top+pad,width,height};
  }

  function innerKey(source, rect, strength) {
    const {x,y,width,height}=rect;
    const data=new Uint8ClampedArray(width*height*4);
    for (let j=0;j<height;j++) {
      const begin=4*((j+y)*source.width+x);
      data.set(source.data.subarray(begin,begin+width*4),j*width*4);
    }
    const inner=extract({width,height,data},{strength,inner:true});
    if (!inner.removed || !inner.bounds) return null;
    // A geometric hoop looks like a frame, but the entire central
    // opening matches the outside. Do not invert jewelry and paper.
    let visible=0, distinct=0;
    for (let i=0;i<data.length;i+=4) {
      const a=inner.data[i+3];
      if (!a) continue;
      visible+=a;
      if (contrast(data[i]-source.data[0],data[i+1]-source.data[1],data[i+2]-source.data[2])>14) {
        distinct+=a;
      }
    }
    if (distinct<visible*.1) return null;
    const output={width:source.width,height:source.height,data:new Uint8ClampedArray(source.data.length)};
    for (let j=0;j<height;j++) {
      output.data.set(inner.data.subarray(j*width*4,(j+1)*width*4),4*((y+j)*source.width+x));
    }
    return {...output,removed:true,background:inner.background,...analyze(output)};
  }

  function extract(image, { strength = 32, mode = 'auto', sample = null, inner = false } = {}) {
    checkImage(image);
    if (!['auto', 'remove', 'keep'].includes(mode)) throw new TypeError('无法识别抠图模式，请重新选择。');
    const { width, height, data: original } = image;
    const { rgb: background, noise, confident, gradient } = backdrop(image, sample);
    let data, removed = false;
    if (mode === 'remove' || (mode === 'auto' && confident && !hasAlpha(original))) {
      const amount = Number.isFinite(+strength) ? Math.max(0, Math.min(100, +strength)) : 32;
      const threshold = 74 * Math.pow(amount / 100, 1.35) + (sample ? 0 : Math.min(7, noise * 0.65));
      const automatic = !sample && (mode==='auto' || !hasAlpha(original));
      const adaptive = automatic && noise<=4 && Math.min(width,height)>=96;
      if (!inner && automatic && confident) {
        const frame=insetPhoto(image);
        if (frame) {
          const inset=innerKey(image,frame,amount);
          if (inset) return inset;
        }
      }
      const result = key(image, background, threshold, gradient, adaptive, noise);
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

  // A large empty span between substantial objects is ambiguous unless it
  // corresponds to the detected left/right pair.
  function unexplainedGap(masses, total, limit, split = null) {
    let before = 0, gap = 0;
    for (let i = 0; i < masses.length; i++) {
      if (!masses[i]) {
        gap++;
        continue;
      }
      if (gap > limit && before > total * 0.05 && before < total * 0.95 &&
          !(split !== null && i - gap <= split && split < i)) return true;
      before += masses[i];
      gap = 0;
    }
    return false;
  }

  // Automatic placement must never paste an unkeyed photo onto the portrait.
  // Reject uncertain results here, but leave extract() permissive for editing.
  function isolate(image, inferred = false, select = null) {
    const cut = extract(image);
    const { width: w, height: h, data } = cut;
    const size = w * h;
    if (!cut.bounds) return null;
    // Only filter estimated mattes. Keep photographer-supplied alpha intact.
    const selection = select && (inferred || cut.removed) ? select(cut, inferred) : null;
    if (selection?.reject) return null;
    if (selection?.review) cut.review = true;
    let visible = 0, total = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (!data[i]) continue;
      visible++;
      total += data[i];
    }
    if (visible < 6 || visible > size * 0.95 || total < 4 * 255) return null;

    // Eight neighbors keep fine diagonal chains together. Save discarded
    // components as an ordinary selection so the editor can replay the mask.
    const seen = new Uint8Array(size);
    const queue = new Uint32Array(visible);
    const dust = Math.max(2, Math.min(64, total / 255 * 0.0005));
    let count = 0, mask = selection?.mask || null, removed = 0, largest = 0, edges = 0;
    function visit(p) {
      if (seen[p] || !data[p * 4 + 3]) return;
      seen[p] = 1;
      queue[count++] = p;
    }
    for (let seed = 0; seed < size; seed++) {
      if (seen[seed] || !data[seed * 4 + 3]) continue;
      count = 0;
      visit(seed);
      let mass = 0, border = 0;
      for (let head = 0; head < count; head++) {
        const p = queue[head], x = p % w;
        const alpha = data[p * 4 + 3];
        mass += alpha;
        if (!x || x === w - 1 || p < w || p >= size - w) border += alpha;
        for (let row = p < w ? p : p - w; row <= p + w && row < size; row += w) {
          if (x) visit(row - 1);
          if (row !== p) visit(row);
          if (x + 1 < w) visit(row + 1);
        }
      }
      if (mass <= dust * 255 && count <= dust * 4) {
        if (!mask) mask = new Uint8Array(Math.ceil(size / 8));
        for (let j = 0; j < count; j++) {
          const p = queue[j];
          mask[p >> 3] |= 1 << (p & 7);
          data[p * 4 + 3] = 0;
        }
        removed += count;
        total -= mass;
      } else {
        largest = Math.max(largest, mass);
        edges += border;
      }
    }
    visible -= removed;
    if (visible < 6 || total < 4 * 255 ||
        edges > 0.2 * (w + h) * 2 * 255) return null;
    if (mask) {
      cut.excluded = { width: w, height: h, offset: 0, mask, count: removed + (selection?.removed || 0) };
      Object.assign(cut, analyze(cut));
      if (!cut.bounds) return null;
    }
    // A nearly solid inset rectangle is usually the frame of a product photo.
    const area = cut.bounds.width * cut.bounds.height;
    if (area > size * 0.5 && visible > area * 0.97) return null;
    if ((cut.removed || inferred) && cut.bounds.width>w*.44 && cut.bounds.height>h*.44 && total>area*255*.95) return null;
    const cols = new Float64Array(w), rows = new Float64Array(h);
    for (let y = 0, i = 3; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        if (!data[i]) continue;
        cols[x] += data[i];
        rows[y] += data[i];
      }
    }
    if (unexplainedGap(cols, total, cut.bounds.width * 0.12, cut.splitX) ||
        unexplainedGap(rows, total, cut.bounds.height * 0.22)) return null;
    // An interrupted clasp can leave two matching earrings with several
    // sizeable components each. Require aligned dense rows and a real split
    // before accepting a fragmented pair. Never bridge holes in its alpha.
    if (largest < total * 0.22 && (!cut.splitX || largest < total * 0.12 ||
        cut.bounds.width > cut.bounds.height * 1.7 ||
        unexplainedGap(rows, total, Math.max(2, cut.bounds.height * 0.04)))) return null;
    return cut;
  }

  // Reserve model downloads for real scenes. Already-transparent assets
  // have a matte from the photographer and blank swatches have no subject.
  function needsModel(image, hasCutout) {
    checkImage(image);
    if (hasAlpha(image.data)) return false;
    const edge=backdrop(image);
    if (hasCutout && edge.confident && edge.noise<=12) return false;
    const channels=image.data;
    for (let i=4;i<channels.length;i+=4) {
      if (Math.max(Math.abs(channels[i]-channels[0]),Math.abs(channels[i+1]-channels[1]),
          Math.abs(channels[i+2]-channels[2]))>10) return true;
    }
    return false;
  }

  const api = { extract, analyze, selectRegion, applyRegion, isolate, needsModel, insetPhoto };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.TryCutout = api;
})(globalThis);
