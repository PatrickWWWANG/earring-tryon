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
    const pins = Array.isArray(mask.pins) ? mask.pins
      .filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
      .map(({x, y}) => ({x, y})) : [];
    return { x: left, y: top, width, height, data, repairedPixels, pins };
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

  // A stud can interrupt the edge of the ear. Interpolating across both
  // materials together makes a dark notch, even with a perfect mask. Look
  // for two independent runs of intact skin-to-hair transitions instead.
  function edgeRun(base, crop, start, direction, top, span) {
    const radius=Math.max(3,Math.round(span*.1));
    const rows=Math.max(5,Math.ceil(span*.16));
    const src=base.data, stride=base.width*4;
    const light=i=>(src[i]*2+src[i+1]+src[i+2])*.25;
    const samples=[];
    const first=Math.max(radius, Math.floor(top-.28*span));
    const last=Math.min(base.height-radius-1,Math.ceil(top+1.28*span));
    for (let k=0;k<rows*2 && samples.length<rows;k++) {
      const x=start+direction*k;
      if (x<0 || x>=base.width) break;
      let score=0, hit=null;
      for (let y=first;y<=last;y++) {
        const i=(y*base.width+x)*4, a=i-radius*stride, b=i+radius*stride;
        const high=light(a), low=light(b), gap=high-low;
        if (high<48 || gap<26 || low>high*.61 || src[a]-src[a+2]<14 ||
            src[a]<src[a+1]+5 || src[a+1]<src[a+2]-6) continue;
        const drop=light(i-stride)-light(i+stride);
        if (drop<gap*.22 || drop<score) continue;
        let blocked=false, mass=0;
        for (let t=-radius;t<=radius;t++) {
          if (maskAt(crop,x,y+t)) { blocked=true; break; }
          mass+=Math.max(0,Math.min(1,(light(i+t*stride)-low)/gap));
        }
        if (blocked) continue;
        score=drop;
        hit={x:x+.5,y:y-radius+mass,high,low,blur:gap/drop};
      }
      if (!hit) continue;
      if (samples.length) {
        const prev=samples[samples.length-1];
        if (Math.abs(hit.y-prev.y)>1.5+Math.abs(hit.x-prev.x)) break;
      }
      samples.push(hit);
    }
    const n=samples.length;
    if (n<Math.max(3,rows*.5)) return null;
    const mean=key=>samples.reduce((sum,s)=>sum+s[key],0)/n;
    const x=mean('x'), y=mean('y');
    let xx=0, xy=0;
    for (const s of samples) {
      xx+=(s.x-x)**2;
      xy+=(s.x-x)*(s.y-y);
    }
    const slope=xy/xx;
    if (Math.abs(slope)>1.25 || samples.some(s=>Math.abs(s.y-y-slope*(s.x-x))>1.6)) return null;
    const contact=samples[0].x;
    return {x:contact,y:y+slope*(contact-x),slope,high:mean('high'),low:mean('low'),blur:mean('blur')};
  }

  // Match the immediate rim without copying discolored pixels from a
  // cast shadow. Clipping the residual to a few tone levels prevents a
  // sharp specular fleck or a dark hair from propagating into the lobe.
  function matchSkin(base,crop,x,y,edge,span,color) {
    const radius=Math.min(7,Math.ceil(span*.13));
    let r=0,g=0,b=0,sum=0,closest=radius+1;
    for (let dy=-radius;dy<=radius;dy++) {
      if (y+dy<0 || y+dy>=base.height || y+dy+.5>edge-2) continue;
      for (let dx=-radius;dx<=radius;dx++) {
        const d=dx*dx+dy*dy;
        if (!d || d>radius*radius || x+dx<0 || x+dx>=base.width || maskAt(crop,x+dx,y+dy)) continue;
        const p=((y+dy)*base.width+x+dx)*4;
        const dr=base.data[p]-color[0], dg=base.data[p+1]-color[1], db=base.data[p+2]-color[2];
        if (Math.max(Math.abs(dr),Math.abs(dg),Math.abs(db))>22 ||
            Math.abs(dr-dg)>10 || Math.abs(dg-db)>10) continue;
        const w=1/(d*d);
        r+=dr*w; g+=dg*w; b+=db*w; sum+=w;
        closest=Math.min(closest,Math.sqrt(d));
      }
    }
    if (!sum) return;
    const scale=(1-closest/(radius+1))*.89/sum;
    color[0]+=r*scale; color[1]+=g*scale; color[2]+=b*scale;
  }

  // A wide stud can cover the entire underside of the lobe. At a steep
  // profile the two exposed boundaries are on different sides of the pin.
  // Locate these contacts by walking around the occluder itself. Require a
  // coherent skin arc above and dark hair below, not just a warm pixel.
  function profileRim(base,crop,pin,span,top) {
    if (!pin || span<20 || pin.y-top<span*.19 || pin.y-top>span*.7) return;
    const samples=[];
    for (let i=0;i<96;i++) {
      const u=Math.cos(i*Math.PI/48), v=Math.sin(i*Math.PI/48);
      let hit=null;
      for (let r=1;r<span*.76;r++) {
        const x=Math.floor(pin.x+r*u),y=Math.floor(pin.y+r*v);
        if (maskAt(crop,x,y)) continue;
        if (r<span*.16) break;
        const offset=Math.max(2,span*.035);
        const a=Math.floor(pin.x+(r+offset)*u),b=Math.floor(pin.y+(r+offset)*v);
        if (a<0 || a>=base.width || b<0 || b>=base.height || maskAt(crop,a,b)) break;
        const k=(a+b*base.width)*4,red=base.data[k],g=base.data[k+1],blue=base.data[k+2];
        hit={x:x+.5,y:y+.5,light:(2*red+g+blue)/4,skin:red>g+8 && red>blue+18};
        break;
      }
      samples.push(hit);
    }
    const above=samples.slice(65,80).filter(p=>p?.skin);
    const below=samples.slice(13,36).filter(p=>p && p.light<60);
    if (above.length<10 || below.length<14) return;
    const mean=group=>group.reduce((n,p)=>n+p.light,0)/group.length;
    const high=mean(above),low=mean(below);
    if (high<68 || low>high*.35) return;
    const isSkin=p=>p && p.skin && p.light>high*.56;
    function contact(direction) {
      let skin=0;
      for (let i=0;i<43;i++) {
        const pos=72+direction*i;
        const p=samples[(pos+96)%96];
        if (isSkin(p)) { skin++; continue; }
        if (skin<7 || !p || isSkin(samples[(pos+direction+96)%96])) continue;
        const next=samples[(pos+2*direction+96)%96];
        if (next && next.light<high*.48) return p;
      }
    }
    const a=contact(-1),b=contact(1);
    if (!a || !b || pin.x-a.x<span*.13 || b.x-pin.x<span*.13 ||
        Math.min(a.y,b.y)>pin.y-span*.18 || Math.max(a.y,b.y)<pin.y+span*.04 ||
        Math.abs(a.y-b.y)<(b.x-a.x)*.58) return;
    const depth=pin.y+Math.min(span*.11,(b.x-a.x)*.17);
    const center=pin.x+Math.sign(a.y-b.y)*(a.x-b.x)*.13;
    const curve=x=>{
      const end=x<center?a:b;
      const t=Math.min(1.35,Math.max(0,(x-center)/(end.x-center)));
      const rim=Math.min(pin.y+span*.07,end.y);
      // At the inner contact the boundary turns downward into the jaw.
      // Continue that surface instead of cutting a notch into the cheek.
      const turn=end.y>pin.y ? Math.max(0,t-.82) : 0;
      return depth+(rim-depth)*t*t+span*.89*turn*turn;
    };
    return {a:{high,low,blur:1.5},b:{high,low,blur:1.5},curve};
  }

  function restoreLobe(base,crop,pixels,left,right,top,pin) {
    const span=right-left+1;
    if (span<10 || span>320) return;
    const profile=profileRim(base,crop,pin,span,top);
    if (profile) {
      paintRim(base,crop,pixels,left,right,top,profile.a,profile.b,profile.curve,true);
      return;
    }
    const inset=Math.floor(span*.16);
    const a=edgeRun(base,crop,left+inset,-1,top,span);
    const b=edgeRun(base,crop,right-inset,1,top,span);
    if (!a || !b || Math.abs(a.y-b.y)>span*.85 || Math.abs(a.high-b.high)>70) return;
    const length=b.x-a.x;
    if (length<span*.65 || length>span*1.65) return;
    const slope=(b.y-a.y)/length;
    // Infer curvature from the two visible tangents. A verified piercing
    // on a hanging stud must have a little skin beneath its attachment.
    // Bound both the reach and the rounding by the occlusion itself.
    let sag=Math.max(-span*.06,Math.min(span*.15,(a.slope-b.slope)*length/8));
    let rounded=false;
    if (pin && pin.x>left+span*.2 && pin.x<right-span*.2) {
      const depth=pin.y-(a.y+slope*(pin.x-a.x));
      if (depth>sag && depth<span*.29) {
        sag=Math.min(span*.26,depth+span*.155);
        rounded=true;
      }
    }
    const curve=x=>{
      const t=(x-a.x)/length;
      const bump=4*t*(1-t);
      const arc=rounded ? bump*(.6+.4*Math.max(0,bump)) : bump;
      return a.y+(b.y-a.y)*t+arc*sag;
    };
    paintRim(base,crop,pixels,left,right,top,a,b,curve,rounded);
  }

  function paintRim(base,crop,pixels,left,right,top,a,b,curve,rounded) {
    const span=right-left+1;
    const middle=curve((left+right+1)*.5);
    if (middle<top+span*.04 || middle>top+span*1.12) return;
    // A pendant may be much wider than its stud, or a Restore stroke
    // may have exposed most of this boundary. Only reconnect a genuine
    // interruption. Otherwise keep the existing directional fill.
    let covered=0;
    for (let x=left;x<=right;x++) {
      if (maskAt(crop,x,Math.floor(curve(x+.5)))) covered++;
    }
    if (covered<span*.45) return;
    const src=base.data;
    const skin=[],hair=[];
    const pad=Math.ceil(span*.44);
    const first=Math.max(0,top-pad);
    const last=Math.min(base.height-1,Math.ceil(middle+span*.8));
    // Sample past the JPEG fringe. Use original pixels exclusively, never
    // the old earring, the new layer or an already interpolated region.
    const margin=Math.max(2,Math.round(span*.055));
    const step=Math.max(1,Math.floor(span/28));
    for (let x=left-pad;x<=right+pad;x+=step) {
      if (x<0 || x>=base.width) continue;
      const edge=curve(x+.5);
      for (let y=first;y<=last;y+=step) {
        const dy=y+.5-edge;
        if (Math.abs(dy)<margin || maskAt(crop,x,y) || maskAt(crop,x-margin,y) ||
            maskAt(crop,x+margin,y) || maskAt(crop,x,y-margin) || maskAt(crop,x,y+margin)) continue;
        const i=4*(y*base.width+x), r=src[i],g=src[i+1],b0=src[i+2];
        const v=(2*r+g+b0)*.25;
        const s={x:x+.5,y:y+.5,r,g,b:b0};
        if (dy<0 && r>g && r-b0>12 && v>Math.min(a.high,b.high)*.72 &&
            v<Math.max(a.high,b.high)*1.35) skin.push(s);
        if (dy>0 && v<Math.min((a.high+b.high)*.23,Math.max(a.low,b.low)+12)) hair.push(s);
      }
    }
    if (skin.length<8 || hair.length<8) return;
    // Interpolate each surface separately on a small grid, then combine
    // them only at the continuous subpixel boundary.
    const pitch=Math.max(2,Math.floor(span/10));
    const stride=Math.ceil(span/pitch)+1;
    const rows=Math.ceil(1.6*span/pitch)+1;
    function surface(donors) {
      const colors=new Float32Array(rows*stride*3);
      const floor=(span*.12)**2;
      for (let j=0,k=0;j<rows;j++) for (let i=0;i<stride;i++) {
        const x=left+.5+i*pitch,y=top+.5+j*pitch;
        let r=0,g=0,b=0,mass=0;
        for (const d of donors) {
          const q=(d.x-x)**2+(d.y-y)**2+floor;
          const weight=1/(q*q);
          r+=weight*d.r; g+=weight*d.g; b+=weight*d.b; mass+=weight;
        }
        colors[k++]=r/mass; colors[k++]=g/mass; colors[k++]=b/mass;
      }
      return colors;
    }
    const light=surface(skin), dark=surface(hair);
    const fade=Math.min(5,Math.max(1.5,(a.blur+b.blur)*(rounded ? 1.15 : .85)));
    const rgb=new Float32Array(3);
    for (let x=left;x<=right;x++) {
      const edge=curve(x+.5);
      const u=(x-left)/pitch, i=Math.floor(u), fx=u-i;
      const end=Math.min(crop.y+crop.height,top+1.55*span,edge+span*.55);
      for (let y=top;y<end;y++) {
        const p=(y-crop.y)*crop.width+x-crop.x;
        if (!crop.data[p]) continue;
        const v=(y-top)/pitch, j=Math.floor(v), fy=v-j;
        const alpha=Math.max(0,Math.min(1,.5+(edge-y-.5)/fade));
        const blend=Math.min(1,(edge+span*.55-y)/(span*.24));
        const sample=(grid,c)=>{
          const from=(j*stride+i)*3+c, to=from+stride*3;
          return (grid[from]*(1-fx)+grid[from+3]*fx)*(1-fy)+
            (grid[to]*(1-fx)+grid[to+3]*fx)*fy;
        };
        for (let c=0;c<3;c++) rgb[c]=sample(light,c);
        if (alpha>.5) matchSkin(base,crop,x,y,edge,span,rgb);
        // Ease the shading toward the curved underside, within the mask.
        const shade=rounded ? 1-.11*Math.exp(-Math.abs(edge-y-.5)/(span*.13)) : 1;
        for (let c=0;c<3;c++) {
          const color=rgb[c]*shade*alpha+sample(dark,c)*(1-alpha);
          pixels[4*p+c]+=(color-pixels[4*p+c])*blend;
        }
      }
    }
  }

  function restoreEdges(base,crop,pixels) {
    if (crop.repairedPixels<60 || crop.repairedPixels>700000) return;
    const {width,height,data}=crop;
    // Keep the two ears independent, even in one combined repair patch.
    let left=-1, top=height;
    for (let x=0;x<=width;x++) {
      let y=0;
      if (x<width) while (y<height && !data[y*width+x]) y++;
      if (x<width && y<height) {
        if (left<0) left=x;
        top=Math.min(top,y);
      } else if (left>=0) {
        const low=crop.x+left, high=crop.x+x-1;
        const pin=crop.pins.find(p=>p.x>=low && p.x<high+1 &&
          maskAt(crop,Math.floor(p.x),Math.floor(p.y)));
        restoreLobe(base,crop,pixels,low,high,crop.y+top,pin);
        if (pin && x-left>=22) restoreTexture(base,crop,pixels,left,x,top,pin);
        left=-1; top=height;
      }
    }
  }

  // Interpolation alone leaves a smooth arc across a textured background
  // or a flat shadow where a large pendant covered hair. Match small
  // translated patches against the original pixels just outside the hole.
  // Restrict broad repairs to dark strands, preserving the reconstructed
  // rim and skin. A poor match keeps the directional interpolation.
  function restoreTexture(base,crop,pixels,left,right,top,pin) {
    const span=right-left, {width:w,height:h,data}=crop;
    let end=top,count=0;
    for (let v=top;v<h;v++) for (let u=left;u<right;u++) {
      if (data[v*w+u]) { end=v;count++; }
    }
    if (end-top<span*.85 || count<650 || count>260000) return;
    const wire=count<span*(end-top)*.31;
    const step=Math.max(3,Math.round(span/(wire?29:10)),Math.ceil(Math.sqrt(count/440)));
    const src=base.data, radius=step*2, stride=base.width;
    const out=pixels.slice();
    const start=Math.max(top,Math.ceil(pin.y-crop.y+span*(wire ? .14 : .24)));
    const probes=[];
    for (let j=-2;j<=2;j++) for (let i=-2;i<=2;i++) probes.push([i*step,j*step]);
    for (let v=start;v<=end;v+=step) for (let u=left;u<right;u+=step) {
      const p=u+w*v, x=crop.x+u, y=crop.y+v;
      if (!data[p] || (!wire && pixels[4*p+1]>42)) continue;
      const points=[];
      for (const [i,j] of probes) {
        if (x+i<0 || y+j<0 || x+i>=stride || y+j>=base.height) continue;
        const k=i+j*stride;
        const inside=maskAt(crop,x+i,y+j);
        const a=inside ? pixels : src;
        const b=4*(inside ? p+i+j*w : x+y*stride+k);
        points.push({i,j,k:4*k,r:a[b],g:a[b+1],b:a[b+2],weight:inside ? .22:1});
      }
      let best=points.length*(wire?27:13),offset=0;
      const pitch=wire?step:Math.max(2,Math.floor(step*.72));
      for (let dy=-7*pitch;dy<=7*pitch;dy+=pitch) {
        const py=y+dy;
        if (py<radius || py>=base.height-radius) continue;
        for (let dx=-11*pitch;dx<=11*pitch;dx+=pitch) {
          const px=x+dx;
          if (px<radius || px>=stride-radius || maskAt(crop,px,py)) continue;
          const k=4*(px+py*stride);
          let cost=(Math.abs(dx)+Math.abs(dy))*.65;
          for (let i=0;i<points.length && cost<best;i++) {
            const {k:q,r,g,b,weight}=points[i];
            if (maskAt(crop,px+points[i].i,py+points[i].j)) { cost=Infinity;break; }
            cost+=weight*(Math.abs(r-src[k+q])+2*Math.abs(g-src[k+q+1])+Math.abs(b-src[k+q+2]))*.25;
          }
          if (cost<best) { best=cost;offset=dx+dy*stride; }
        }
      }
      if (!offset) continue;
      for (let j=-step;j<step;j++) for (let i=-step;i<step;i++) {
        if (v+j<top || v+j>end || u+i<left || u+i>=right) continue;
        const q=p+i+j*w;
        if (!data[q]) continue;
        const k=x+i+(y+j)*stride+offset,b=4*k;
        if (maskAt(crop,k%stride,Math.floor(k/stride))) continue;
        const delta=Math.abs(src[b]-pixels[q*4])+Math.abs(src[b+1]-pixels[q*4+1])+
          Math.abs(src[b+2]-pixels[q*4+2]);
        const weight=(1-Math.abs(i)/step)*(1-Math.abs(j)/step)*
          Math.max(0,1-(delta/(wire ? 195:105))**2)*(wire ? .64:1);
        for (let c=0;c<3;c++) out[q*4+c]+=weight*(src[b+c]-pixels[q*4+c]);
      }
    }
    pixels.set(out);
  }

  function inpaint(base, crop) {
    const { x, y, width, height, data } = crop;
    const out = new Uint8ClampedArray(width * height * 4);
    const weights = new Float32Array(width * height);
    interpolate(base, crop, out, weights, 1, 0);
    interpolate(base, crop, out, weights, 0, 1);
    interpolate(base, crop, out, weights, 1, 1);
    interpolate(base, crop, out, weights, -1, 1);
    softenRepair(crop,out);
    restoreEdges(base,crop,out);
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
    return registerPatch(base, crop, out);
  }

  function registerPatch(base, crop, data) {
    const { x, y, width, height, repairedPixels } = crop;
    const patch = { x, y, width, height, data, repairedPixels };
    // The editor treats the portrait and returned patch as immutable.
    // Keep our own copy of the mask so painting or undoing invalidates it.
    patches.set(patch, { source: base.data, stride: base.width, crop, data });
    return patch;
  }

  function repair(base, mask) {
    checkRaster(base, 4);
    checkMask(mask);
    const crop = cropMask(base, mask);
    return crop ? inpaint(base, crop) : null;
  }

  function registeredCrop(base, patch) {
    const memo = patches.get(patch);
    if (!memo || memo.source !== base.data || memo.stride !== base.width) return null;
    const { crop, data } = memo;
    if (patch.x !== crop.x || patch.y !== crop.y || patch.width !== crop.width ||
        patch.height !== crop.height || patch.repairedPixels !== crop.repairedPixels ||
        patch.data !== data || data.length !== crop.data.length * 4) return null;
    return crop;
  }

  function matchingPatch(base, crop, patch) {
    const previous = registeredCrop(base, patch);
    if (!previous || crop.x !== previous.x || crop.y !== previous.y ||
        crop.width !== previous.width || crop.height !== previous.height ||
        crop.pins.length !== previous.pins.length) return false;
    if (crop.pins.some((p, i) => p.x !== previous.pins[i].x || p.y !== previous.pins[i].y)) return false;
    for (let i = 0; i < crop.data.length; i++) {
      if (crop.data[i] !== previous.data[i]) return false;
    }
    return true;
  }

  // An inference tile includes context. Only the editor's original mask can
  // authorize changes, even if the model asked for a larger hole.
  function enhance(base, mask, previewPatch, tiles) {
    checkRaster(base, 4);
    checkMask(mask);
    const crop = cropMask(base, mask);
    if (!crop || !matchingPatch(base, crop, previewPatch)) {
      throw new Error('修补区域已变化，请重新修补。');
    }
    if (!Array.isArray(tiles) || !tiles.length || tiles.length > 2) {
      throw new Error('修补结果数量异常。');
    }
    for (const tile of tiles) {
      checkRaster(tile, 4);
      if (!Number.isSafeInteger(tile.x) || !Number.isSafeInteger(tile.y) ||
          tile.x < 0 || tile.y < 0 || tile.x > base.width - tile.width ||
          tile.y > base.height - tile.height || !byteArray(tile.blend) ||
          tile.blend.length !== tile.width * tile.height) {
        throw new Error('修补结果的范围或格式无效。');
      }
    }
    const out = new Uint8ClampedArray(previewPatch.data);
    let covered = false;
    for (let v = 0; v < crop.height; v++) {
      const y = crop.y + v;
      for (let u = 0; u < crop.width; u++) {
        const p = v * crop.width + u, i = 4 * p;
        const x = crop.x + u, j = 4 * (y * base.width + x);
        out[i + 3] = base.data[j + 3];
        if (!crop.data[p]) {
          for (let c = 0; c < 3; c++) out[i + c] = base.data[j + c];
          continue;
        }
        // Overlapping tiles compete on confidence, never accumulate opacity.
        let best, offset, weight = 0;
        for (const tile of tiles) {
          const tx = x - tile.x, ty = y - tile.y;
          if (tx < 0 || ty < 0 || tx >= tile.width || ty >= tile.height) continue;
          const q = ty * tile.width + tx;
          if (tile.blend[q] > weight) {
            best = tile.data;
            offset = q * 4;
            weight = tile.blend[q];
          }
        }
        if (!weight) continue;
        covered = true;
        // The preview already has mask coverage baked in. Apply the mask
        // to the model against the portrait once, then mix the two repairs.
        for (let c = 0; c < 3; c++) {
          const original = base.data[j + c];
          const target = original + (best[offset + c] - original) * crop.data[p] / 255;
          out[i + c] += (target - out[i + c]) * weight / 255;
        }
      }
    }
    if (!covered) throw new Error('未找到可增强的修补区域。');
    return registerPatch(base, crop, out);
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

  // A shared edge at 127.5 must not alternate between 127 and 128 because
  // of tiny roundoff differences in the inverse transform.
  const alphaByte = value => Math.round(value + 1e-8);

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

  // Area integration for a product reduced to a few dozen portrait pixels.
  // Weight each source texel by its actual footprint. A one-pixel wire should
  // contribute even if all the regular grid sample points miss it. Reuse the
  // same accumulator for every destination pixel, including empty interiors.
  function productFilter(image, brightness, warmth) {
    const {width, height, data} = image;
    const tint = gain => brightness === 1 && gain === 1 ? linear : Float64Array.from(linear,
      (_, i) => linear[Math.min(255, Math.round(i * brightness * gain))]);
    const r = tint(1 + warmth / 250), g = tint(1), b = tint(1 - warmth / 250);
    const sum = {red:0, green:0, blue:0, alpha:0};
    function add(i, weight) {
      const a = data[i + 3] * weight;
      sum.alpha += a;
      sum.red += a * r[data[i]];
      sum.green += a * g[data[i + 1]];
      sum.blue += a * b[data[i + 2]];
    }
    function area(u, v, du, dv) {
      const l = u - du / 2, t = v - dv / 2, right = u + du / 2, bottom = v + dv / 2;
      const left = Math.max(0, Math.floor(l)), top = Math.max(0, Math.floor(t));
      const endX = Math.min(width, Math.ceil(right)), endY = Math.min(height, Math.ceil(bottom));
      for (let j = top; j < endY; j++) {
        const row = (Math.min(bottom, j + 1) - Math.max(t, j)) / (du * dv);
        for (let i = left, k = (j * width + i) * 4; i < endX; i++, k += 4) {
          if (data[k + 3]) add(k, row * (Math.min(right, i + 1) - Math.max(l, i)));
        }
      }
    }
    return {sum, add, area};
  }

  // Under strong reduction a rotated source pixel is narrower than one
  // output pixel in both directions. Only the small fraction that straddle a
  // boundary need clipping, against at most one vertical and one horizontal
  // edge. A clipped quadrilateral has at most six vertices.
  function rotatedArea({width, height, data}, sx, sy, cos, sin, add) {
    const ax = sx * cos, ay = sx * sin, bx = -sy * sin, by = sy * cos;
    const ex = (Math.abs(ax) + Math.abs(bx)) / 2, ey = (Math.abs(ay) + Math.abs(by)) / 2;
    const du = (Math.abs(cos) + Math.abs(sin)) / (2 * Math.abs(sx));
    const dv = du * Math.abs(sx) / sy;
    const full = Math.abs(sx * sy);
    const polygon = new Float64Array(12), scratch = new Float64Array(12);
    function clip(input, n, output, axis, sign) {
      let count = 0, j = n - 2;
      for (let i = 0; i < n; j = i, i += 2) {
        const a = .5 - sign * input[j + axis], b = .5 - sign * input[i + axis];
        if ((a > 0) !== (b > 0)) {
          const t = a / (a - b);
          output[count++] = input[j] + t * (input[i] - input[j]);
          output[count++] = input[j + 1] + t * (input[i + 1] - input[j + 1]);
        }
        if (b > 0) {
          output[count++] = input[i];
          output[count++] = input[i + 1];
        }
      }
      return count;
    }
    function overlap(x, y) {
      const dx = Math.abs(x), dy = Math.abs(y);
      if (dx >= .5 + ex || dy >= .5 + ey) return 0;
      if (dx <= .5 - ex && dy <= .5 - ey) return full;
      polygon[0] = x - (ax + bx) / 2;
      polygon[1] = y - (ay + by) / 2;
      polygon[2] = polygon[0] + ax;
      polygon[3] = polygon[1] + ay;
      polygon[4] = polygon[2] + bx;
      polygon[5] = polygon[3] + by;
      polygon[6] = polygon[0] + bx;
      polygon[7] = polygon[1] + by;
      let n = clip(polygon, 8, scratch, 0, x < 0 ? -1 : 1);
      n = clip(scratch, n, polygon, 1, y < 0 ? -1 : 1);
      let twice = 0;
      for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
        twice += polygon[j] * polygon[i + 1] - polygon[i] * polygon[j + 1];
      }
      return Math.abs(twice) / 2;
    }
    return (u, v) => {
      const left = Math.max(0, Math.floor(u - du)), top = Math.max(0, Math.floor(v - dv));
      const endX = Math.min(width, Math.ceil(u + du)), endY = Math.min(height, Math.ceil(v + dv));
      for (let j = top; j < endY; j++) {
        const x = (j + .5 - v) * bx, y = (j + .5 - v) * by;
        for (let i = left, k = (j * width + i) * 4; i < endX; i++, k += 4) {
          if (!data[k + 3]) continue;
          const d = i + .5 - u;
          const a = overlap(x + d * ax, y + d * ay);
          if (a > 0) add(k, a);
        }
      }
    };
  }

  // Reuse a preview while dragging. Keep spare resolution for rotation and
  // zoom and only change the reduction bucket at powers of two. The caller
  // draws this raster onto the original product rectangle to preserve the pin.
  function previewStep({scale, widthScale = 1}) {
    const projected = scale * Math.max(1, widthScale);
    let step = 1;
    while (step < 2048 && step * projected <= .25) step *= 2;
    return step;
  }

  function preview(layer) {
    const {image, brightness = 1, warmth = 0} = layer;
    const step = previewStep(layer);
    if (step === 1) {
      if (brightness === 1 && !warmth) return image;
      const data = new Uint8ClampedArray(image.data);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.round(data[i] * brightness * (1 + warmth / 250));
        data[i + 1] = Math.round(data[i + 1] * brightness);
        data[i + 2] = Math.round(data[i + 2] * brightness * (1 - warmth / 250));
      }
      return {width:image.width, height:image.height, data};
    }
    const width = Math.ceil(image.width / step), height = Math.ceil(image.height / step);
    const du = image.width / width, dv = image.height / height;
    const {sum, area} = productFilter(image, brightness, warmth);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0, k = 0; y < height; y++) {
      for (let x = 0; x < width; x++, k += 4) {
        sum.red = sum.green = sum.blue = sum.alpha = 0;
        area((x + .5) * du, (y + .5) * dv, du, dv);
        const a = alphaByte(sum.alpha);
        if (!a) continue;
        data[k] = encode(sum.red / sum.alpha);
        data[k + 1] = encode(sum.green / sum.alpha);
        data[k + 2] = encode(sum.blue / sum.alpha);
        data[k + 3] = a;
      }
    }
    return {width, height, data};
  }

  // Export accumulates into a full-size destination. A single-piece preview
  // reads the clean portrait directly and writes a small, precomposited tile.
  function paintLayer(base, patch, hideMask, layer, destination) {
    const { image, x, y, anchorX, anchorY, scale, angle = 0, mirror = false,
      brightness = 1, warmth = 0, widthScale = 1 } = layer;
    checkRaster(image, 4);
    if (![x, y, anchorX, anchorY, scale, angle, brightness, warmth, widthScale].every(Number.isFinite) ||
        scale <= 0 || widthScale < .5 || widthScale > 1.5 || brightness < 0 || Math.abs(warmth) > 50) {
      throw new Error('耳饰的位置、大小或颜色参数无效。');
    }
    const sw = image.width, sh = image.height;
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
    if (right <= left || bottom <= top) return destination ? 0 : null;
    const pixels = (right - left) * (bottom - top);
    if (!destination && (pixels > 260000 || sw * sh > 500000)) return null;
    const {out, authorize, masks} = destination || {};
    const footprint = {
      x: left, y: top, width: right - left, height: bottom - top,
      data: destination ? new Uint8Array(pixels) : new Uint8ClampedArray(4 * pixels)
    };
    const box = { left: right, right: -1, top: bottom, bottom: -1 };
    const {add, area, sum} = productFilter(image, brightness, warmth);

    // Use exact area integration for downsampling and the original bilinear
    // reconstruction for enlargement or slight rotations near native size.
    const axisAligned = Math.abs(sin) < 1e-10 || Math.abs(cos) < 1e-10;
    const reduce = axisAligned && Math.max(scale, across) <= 1 ? area :
      Math.max(scale, across) <= .5 ? rotatedArea(image, across * flip, scale, cos, sin, add) : null;
    const samples = reduce ? 1 : Math.ceil(1 / Math.min(scale, across));
    const sampleScale = scale * samples;
    const horizontal = across * samples;
    const du = cos * flip / horizontal, dv = -sin / sampleScale;
    const edgeU = 0.5 / horizontal;
    const edge = 0.5 / sampleScale;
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
        sum.alpha = sum.red = sum.green = sum.blue = 0;
        if (reduce) {
          reduce(cornerU, cornerV, 1 / across, 1 / scale);
        } else {
          for (let row = 0; row < samples; row++) {
            let u = cornerU + row * sin * flip / horizontal;
            let v = cornerV + row * cos / sampleScale;
            for (let col = 0; col < samples; col++, u += du, v += dv) sample(u, v);
          }
        }
        const {alpha, red, green, blue} = sum;
        const coverage = alphaByte(alpha * visible / (samples * samples));
        if (!coverage) continue;
        const opacity = coverage / 255;
        const i = (py * base.width + px) * 4;
        const local = (py - top) * footprint.width + px - left;
        // This decision uses only coverage and the approved stroke mask.
        // A transparent gap remains protected even inside the bounding box.
        if (destination) {
          authorize(px, py);
          footprint.data[local] = coverage;
        }
        box.left = Math.min(box.left, px);
        box.top = Math.min(box.top, py);
        box.right = Math.max(box.right, px);
        box.bottom = Math.max(box.bottom, py);
        // Holes in a repair patch retain the original portrait RGB. Soft
        // repair strokes are already blended into the patch exactly once.
        let ref = base.data, j = i;
        if (patch && px >= patch.x && py >= patch.y &&
            px < patch.x + patch.width && py < patch.y + patch.height) {
          ref = patch.data;
          j = ((py - patch.y) * patch.width + px - patch.x) * 4;
        }
        const background = destination ? out : ref, k = destination ? i : j;
        const r = encode(linear[background[k]] * (1 - opacity) + red / alpha * opacity);
        const g = encode(linear[background[k + 1]] * (1 - opacity) + green / alpha * opacity);
        const b = encode(linear[background[k + 2]] * (1 - opacity) + blue / alpha * opacity);
        if (!destination) {
          // Coverage is already baked into RGB, so canvas must not blend it
          // again. Uncovered pixels stay transparent, including masked holes.
          const target = local * 4;
          footprint.data[target] = r;
          footprint.data[target + 1] = g;
          footprint.data[target + 2] = b;
          footprint.data[target + 3] = 255;
          continue;
        }
        // Account for overlapping layers exactly once, including cancellation.
        if (ref[j] !== out[i] || ref[j + 1] !== out[i + 1] || ref[j + 2] !== out[i + 2]) changes--;
        if (ref[j] !== r || ref[j + 1] !== g || ref[j + 2] !== b) changes++;
        out[i] = r;
        out[i + 1] = g;
        out[i + 2] = b;
      }
    }
    if (!destination) return box.right >= 0 ? footprint : null;
    if (box.right >= 0) {
      masks.footprints.push(footprint);
      masks.boxes.push(box);
    }
    return changes;
  }

  function proof(base, layer, patch, hideMask) {
    checkRaster(base, 4);
    checkMask(hideMask);
    if (patch && !registeredCrop(base, patch)) return null;
    return paintLayer(base, patch, hideMask, layer, null);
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
    const destination = {out:data, authorize, masks};
    for (const layer of layers) {
      changedOnJewelry += paintLayer(base, patch, hideMask, layer, destination);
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

  const api = Object.freeze({ render, repair, enhance, verify, preview, previewStep, proof });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TryEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
