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
    if (!data[i+3]) return;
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

  const tone = s => s.tint / Math.max(1, s.neutral, s.mass * 0.14);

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
    // In mixed light, sparse bright amber or blue lights can be the only
    // color cue. Count these separately from the neutral reference. Ignore
    // the old drop, isolated glints and broad areas of colored clothing.
    let lamps = 0, balance = 0;
    const grid = 48;
    for (let j = 0; j < grid; j++) {
      const y = Math.floor((j + 0.5) * height / grid);
      for (let i = 0; i < grid; i++) {
        const x = Math.floor((i + 0.5) * width / grid);
        if (Math.abs(x-p.x) < face*.14 && y > p.y-face*.08 && y < p.y+face*.65) continue;
        const k = (y * width + x) * 4;
        measure(room, data, k, 1);
        const r = data[k], g = data[k+1], b = data[k+2];
        if (data[k+3] > 220 && Math.max(r,b) >= 244 && Math.abs(r-b) > 118 &&
            g > 115 && Math.abs(2*g-r-b) < Math.abs(r-b)*.55) {
          lamps++;
          balance += Math.sign(r-b);
        }
      }
    }
    const level = s => percentile(s, 0.6) * 0.72 + percentile(s, 0.82) * 0.28;
    const localWeight = local.mass ? 0.82 * clamp(local.mass / 180) : 0;
    const colorWeight = localWeight * clamp(local.neutral / Math.max(1, local.mass * 0.22));
    const fraction = lamps / Math.max(1, room.mass);
    const accent = 12 * balance / Math.max(1, lamps) *
      clamp((fraction-.002)/.01) * clamp((.075-fraction)/.05);
    return {
      level:localWeight * level(local) + (1 - localWeight) * (room.mass ? level(room) : 158),
      tint:colorWeight * tone(local) + (1 - colorWeight) * (tone(room) + accent)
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

  // A wide ornamental top and several independently suspended chains give
  // a different size cue from a solid drop or a hoop. Look for sustained
  // gaps, not individual bright/dark pixels or the color of a specific gem.
  // A fishhook has two thin legs above the pendant. Only one connects
  // to it. Verify the free end before tucking that leg behind the ear.
  function hook(image) {
    const {width:w,height:h,data}=image;
    if (h<w*2.2 || w<16) return null;
    let paired=0,mid=0;
    const sums=(y,split)=>{
      let a=0,b=0,left=w,right=0;
      for (let x=0;x<w;x++) {
        if (data[(y*w+x)*4+3]<90) continue;
        if (x<split) a++; else b++;
        left=Math.min(left,x);right=x;
      }
      return {a,b,left,right};
    };
    for (let y=Math.floor(h*.09);y<h*.29;y++) {
      const {a,b,left,right}=sums(y,w*.5);
      if (a && b && right-left>w*.34 && a+b<w*.28) {
        paired++;mid+=(left+right)*.5;
      }
    }
    if (paired<h*.145) return null;
    mid/=paired;
    let sign=0,run=0;
    for (let y=Math.ceil(h*.29);y<h*.46;y++) {
      const {a,b}=sums(y,mid);
      const dir=a && !b ? 1 : b && !a ? -1:0;
      run=dir && dir===sign ? run+1:0;
      sign=dir;
      if (run>=h*.022) return {mid,sign,end:y};
    }
    return null;
  }
  const shapes = new WeakMap();
  function shape(design) {
    const {image}=design;
    if (shapes.has(image)) return shapes.get(image);
    const {width:w,height:h,data}=image;
    let strands=0, mass=0, gold=0, chroma=0, level=0, openRows=0;
    for (let y=0,k=0;y<h;y++) {
      let runs=0, previous=-w, span=0, first=w, center=0;
      for (let x=0;x<w;x++,k+=4) {
        const a=data[k+3]/255;
        if (a<0.12) continue;
        const r=data[k],g=data[k+1],b=data[k+2];
        mass+=a;
        if (r>g+3 && g>b+12 && r-g<1.6*(g-b)+6 && g>65) {
          gold+=a;
          chroma+=a*(r-b);
          level+=a*g;
        }
        if (a<.3) continue;
        first=Math.min(first,x);
        if (Math.abs(x-w/2)<w*.18) center++;
        if (x-previous>Math.max(1,w*.055)) runs++;
        span+=a;
        previous=x;
      }
      if (y>=h*.36 && y<h*.77 && runs>=3 && span<w*.48) strands++;
      if (y>=h*.22 && y<h*.78 && runs===2 && first<w*.16 && previous>w*.84 && !center) openRows++;
    }
    const tassel=h>w*1.55 && strands>=h*.12;
    const hoop=w>.68*h && w<1.29*h && openRows>h*.405;
    const result={tassel,hoop,hook:tassel ? null:hook(image),ratio:clamp(.256+.018*(h/w-2),.25,.295),
      gold:gold/Math.max(1,mass),chroma:chroma/Math.max(1,gold),level:level/Math.max(1,gold)};
    shapes.set(image,result);
    return result;
  }

  // Infer how much of a bright studio finish to retain. Read the ambient
  // light on both sides of the drop, excluding the old jewelry. Reflections
  // change more gradually than the partly occluded background behind it.
  function finish(base,p,design,fit) {
    const info=shape(design);
    const unit=finite(p.faceWidth) || Math.min(base.width,base.height)*.44;
    const length=unit*clamp(finite(design.ratio)/.584,.08,.54);
    const sideLight=dir=>{
      const light=samples();
      for (let v=0;v<16;v++) for (let u=0;u<5;u++) {
        const x=Math.floor(p.x+dir*(.10+.014*u)*unit);
        const y=Math.floor(p.y+length*(v+.5)/16);
        if (x>=0 && x<base.width && y>=0 && y<base.height)
          measure(light,base.data,4*(y*base.width+x),1);
      }
      return light;
    };
    const a=sideLight(-1), b=sideLight(1);
    // Missing samples at a cropped edge are not evidence of a light source.
    const left=a.mass ? percentile(a,.60) : 128, right=b.mass ? percentile(b,.60) : 128;
    const side=clamp((right-left)/145,-1,1)*clamp(Math.min(a.mass,b.mass)/40)*(p.mirror ? -1:1);
    // Only a small part of the local reflected color reaches the hanging
    // end. Subtract the global temperature already applied by the renderer.
    const bounce=clamp(((tone(a)+tone(b))*.275-fit.warmth)/250,-.04,.04)*
      clamp((a.neutral+b.neutral)/35);
    const shade=clamp((105-fit.light)/30)*.67+.33*clamp((156-(left+right)/2)/135);
    const strength=clamp((info.gold-.16)/.32)*clamp((info.level-114)/60)*
      clamp((132-info.chroma)/57);
    if (strength<.02 && Math.abs(side)<.04 && !bounce && fit.light===100 && !fit.warmth) return null;
    return {shade,strength,side,bounce,light:fit.light/100,tint:fit.warmth/250,
      falloff:clamp((finite(design.ratio)-.08)/.18),
      pin:finite(design.anchorX/design.image.width,.5),anchor:finite(design.anchorY/design.image.height,.5)};
  }

  // Reserve room for specular detail before the engine applies its normal
  // brightness and temperature controls. One scale preserves hue.
  function highlightScale(peak) {
    if (peak<=235) return 1;
    const d=(peak-235)/20;
    return (235+20*d/Math.sqrt(1+d*d))/peak;
  }

  // Cache separately from the original cutout. Never recolor the jewelry
  // box, modify a portrait, change coverage or stack adjustments on edits.
  const finishes=new WeakMap();
  function appearance(image,profile) {
    if (!profile) return image;
    const memo=finishes.get(image);
    const last=memo?.find(entry=>entry.profile===profile);
    if (last) return last.result;
    const {width,height}=image, data=image.data.slice();
    const {shade,strength,side,falloff,anchor,pin,light,tint,bounce}=profile;
    const radius=clamp(.25*width/height,.045,.24);
    for (let y=0,k=0;y<height;y++) {
      const v=(y+.5)/height;
      const dy=(v-anchor)/radius;
      for (let x=0;x<width;x++,k+=4) {
        if (!data[k+3]) continue;
        const r=data[k],g=data[k+1],b=data[k+2];
        const u=(x+.5)/width, luma=.22*r+.7*g+.08*b;
        const peak=Math.max(r,g,b), chroma=(peak-Math.min(r,g,b))/Math.max(1,peak);
        const neutral=clamp((.48-chroma)/.36);
        // Soft contact at the fastening, lateral light in portrait space
        // and muted bounce on the lower part of neutral metal or pearls.
        const contact=.085*clamp(1-dy*dy-((u-pin)/.32)**2)**2;
        const directional=side*(u-.5)*(.08+.08*neutral);
        const shadow=contact+shade*(.045+.048*v*falloff)-directional;
        const reflection=bounce*falloff*v*neutral;
        const glint=neutral*clamp((luma-178)/72)**2*clamp((255-peak)/48);
        // Protect colored stones, enamel, near-white reflections and black
        // details. A bright pale alloy picks up more of its own body color.
        const metal=clamp((g-b+5)/21)*clamp((r-g+5)/13)*clamp((g-45)/54)*
          clamp((160-r+b)/65)*clamp((253-g)/30);
        const tone=metal*strength*(.38+.62*shade);
        const mid=clamp((243-luma)/36);
        const gain=1-shadow*mid*(.52+.48*Math.max(strength,neutral))-tone*.165*mid+
          glint*Math.max(0,1-light)*.5;
        const color=tone*clamp((133-r+b)/64);
        // Apply less of the slider's automatic cast to deeply colored
        // facets. Manual slider changes remain relative to this finish.
        const protect=tint*clamp((chroma-.5)/.34)*.8;
        const red=gain*r*(1+reflection-protect/(1+tint))+color*((r-luma)*.44+4);
        const green=gain*g+color*((g-luma)*.52-12);
        const blue=gain*b*(1-reflection+protect/(1-tint))+color*((b-luma)*.53-22);
        const scale=Math.min(255/Math.max(255,red,green,blue),
          highlightScale(light*Math.max(red*(1+tint),green,blue*(1-tint))));
        data[k]=scale*red;
        data[k+1]=scale*green;
        data[k+2]=scale*blue;
      }
    }
    const result={width,height,data};
    finishes.set(image,[{profile,result},...(memo||[]).slice(0,1)]);
    return result;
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
    // A front-facing portrait sees the side of an upright ring. Project
    // only round, open hoops with a clasp at the top.
    if (side && shape(design).hoop && design.anchorY<design.image.height*.21) {
      const opening=clamp(.67-.34*side*yaw,.60,.99);
      return {light,warmth,angle:Math.round(angle*.28-side*3),widthScale:opening};
    }
    // Multi-strand pieces hang freely even when the fastening is turned.
    if (shape(design).tassel) return {light,warmth,angle:Math.round(angle*.5),
      widthScale:side*yaw<=0 ? 1 : Math.round((1-(1-widthScale)*.32)*1000)/1000};
    return { light, warmth, angle, widthScale };
  }

  // Find where the back wire emerges from behind the cheek. Require a
  // continuous run of warm skin and a transition to a different material.
  // This temporary alpha belongs only to one pose, never to the saved cutout.
  const backArcs=new WeakMap();
  function hideBack(base,layer,side) {
    const {image,x,y,scale,widthScale,angle,mirror,anchorX,anchorY}=layer;
    const {data,width:w,height:h}=image;
    if (anchorY>=h*.21) return image;
    const {hoop,hook}=shape(layer);
    if (!hook && (!hoop || Math.abs(side)!==1)) return image;
    const sign=mirror?-1:1, inward=-side*sign;
    const key=[x,y,scale,widthScale,angle,sign,side,anchorX,anchorY].join(',');
    const last=backArcs.get(image);
    if (last?.base===base && last.key===key) return last.result;
    if (hook && anchorY<h*.095 && Math.abs(anchorX-hook.mid)<w*.15) {
      const copy=new Uint8ClampedArray(data);
      for (let v=0;v<hook.end;v++) for (let u=0;u<w;u++) {
        copy[(v*w+u)*4+3]*=clamp(.5-(u-anchorX)*hook.sign*scale);
      }
      const result={width:w,height:h,data:copy};
      backArcs.set(image,{base,key,result});
      return result;
    }
    if (!hoop) return image;
    const radians=angle*Math.PI/180, sin=Math.sin(radians),cos=Math.cos(radians);
    const skin=(u,v)=>{
      const dx=(u-anchorX)*scale*widthScale*sign, dy=(v-anchorY)*scale;
      const px=Math.floor(x+cos*dx-sin*dy),py=Math.floor(y+sin*dx+cos*dy);
      if (px<0 || py<0 || px>=base.width || py>=base.height) return false;
      const k=4*(px+py*base.width),r=base.data[k],g=base.data[k+1],b=base.data[k+2];
      return r>48 && r>b+12 && r>g+5 && g>b-6 && r<g*2.35;
    };
    let seen=0,miss=0,end=0;
    for (let i=0;i<48;i++) {
      const v=(i+1)*h/60;
      let u=inward>0?w-1:0;
      while ((u-anchorX)*inward>w*.04 && data[4*(Math.floor(v)*w+u)+3]<95) u-=inward;
      if ((u-anchorX)*inward<=w*.04) continue;
      if (skin(u,v) || skin(u-inward*w*.04,v)) { seen++;miss=0;end=v; }
      else if (++miss>=3 && seen>=4) break;
      if (i>11 && seen<4) break;
    }
    let result=image;
    if (seen>=5 && miss>=3 && end<h*.74) {
      const copy=new Uint8ClampedArray(data);
      const fade=Math.max(1,1.2/scale);
      for (let v=0;v<end+fade && v<h;v++) for (let u=0;u<w;u++) {
        const inner=clamp(((u-anchorX)*inward-.025*w)/fade);
        copy[(v*w+u)*4+3]*=1-inner*clamp(.5+(end-v)/fade);
      }
      result={width:w,height:h,data:copy};
    }
    backArcs.set(image,{base,key,result});
    return result;
  }
  const api = Object.freeze({ estimate, shape, finish, appearance, hideBack });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TryFit = api;
})(globalThis);
