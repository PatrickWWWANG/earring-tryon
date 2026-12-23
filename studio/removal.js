/* Conservative local proposals for existing jewelry. Only a small window
 * around each estimated lobe is analyzed. No portrait pixels are modified. */
(function (root) {
  'use strict';

  function windowAt(base, point, faceWidth) {
    const step = Math.max(1, Math.ceil(faceWidth / 920));
    const x = Math.max(0, Math.floor(point.x - faceWidth * 0.19));
    const y = Math.max(0, Math.floor(point.y - faceWidth * 0.165));
    const right = Math.min(base.width, Math.ceil(point.x + faceWidth * 0.19));
    const bottom = Math.min(base.height, Math.ceil(point.y + faceWidth * 0.82));
    const w = Math.floor((right-x)/step), h = Math.floor((bottom-y)/step);
    const data = new Uint8Array(w*h*3);
    for (let j=0, k=0; j<h; j++) {
      for (let i=0; i<w; i++) {
        let r=0, g=0, b=0;
        for (let v=0; v<step; v++) {
          let p = ((y+j*step+v)*base.width+x+i*step)*4;
          for (let u=0; u<step; u++,p+=4) {
            r+=base.data[p]; g+=base.data[p+1]; b+=base.data[p+2];
          }
        }
        const area=step*step;
        data[k++]=r/area; data[k++]=g/area; data[k++]=b/area;
      }
    }
    return { x,y,w,h,data,step, unit:faceWidth/step, px:(point.x-x)/step, py:(point.y-y)/step };
  }

  // Measure the prevailing warm hue in a ring around the lobe. Gold usually
  // has more green relative to red and blue than nearby skin under the same light.
  function material({w,h,data,unit,px,py}) {
    const hue = [];
    for (let y=0; y<h && y<py+unit*0.15; y+=2) {
      for (let x=0; x<w; x+=2) {
        const d=(x-px)**2+(y-py)**2;
        if (d<(unit*0.085)**2 || d>(unit*0.15)**2) continue;
        const k=3*(x+w*y), r=data[k], g=data[k+1], b=data[k+2];
        if (r>g+8 && g>b+5 && g>45) hue.push(2*g-r-b);
      }
    }
    hue.sort((a,b)=>a-b);
    const warm = hue.length>=12 ? hue[Math.floor(hue.length/2)] : -6;
    const weak = new Uint8Array(w*h), strong = new Uint8Array(w*h);
    for (let p=0, k=0; p<w*h; p++,k+=3) {
      const r=data[k], g=data[k+1], b=data[k+2];
      const rg=r-g, gb=g-b, yellow=gb-rg, cool=Math.max(g-r,b-g,b-r);
      const gold = r>=85 && gb>19 && yellow>Math.max(5,warm+9);
      const silver = g>=76 && b>=61 && rg<g*0.16 && gb<g*0.19 && r-b<g*0.24;
      const color = cool>14 && Math.max(g,b)>41 || rg>56 && gb<8 && r>115;
      if (gold || silver || color) {
        weak[p]=1;
        if ((gold && yellow>Math.max(14,warm+18) && gb>29 && r>128) ||
            (silver && g>131 && r-b<g*0.16 && rg<g*0.12) ||
            (color && (cool>30 && Math.max(g,b)>65 || rg>86 && gb<4))) strong[p]=1;
      }
    }
    return {weak,strong};
  }

  // Separable square morphology. The border is deliberately left intact
  // so a white background touching the edge cannot become a closed object.
  function morph(src,w,h,radius,dilate) {
    const mid=new Uint8Array(w*h), out=new Uint8Array(w*h);
    function pass(input,output,stride,length,count,offset) {
      for (let line=0; line<count; line++) {
        const first=line*offset;
        let sum=0;
        for (let i=0; i<radius; i++) sum+=input[first+i*stride];
        for (let i=0; i<length; i++) {
          if (i+radius<length) sum+=input[first+(i+radius)*stride];
          if (i>radius) sum-=input[first+(i-radius-1)*stride];
          const span=1+Math.min(i,radius)+Math.min(length-1-i,radius);
          output[first+i*stride]=dilate ? +(sum>0) : +(sum===span);
        }
      }
    }
    pass(src,mid,1,w,h,w);
    pass(mid,out,w,h,w,1);
    return out;
  }

  // Components are measured in face-relative units. Small enclosed shadows
  // can be filled, while the opening of a hoop should remain untouched.
  function visit(bits,w,h,value,callback) {
    const seen=new Uint8Array(bits.length), queue=new Int32Array(bits.length);
    const offsets=[1,-1,w,-w];
    for (let i=0; i<bits.length; i++) {
      if (seen[i] || bits[i]!==value) continue;
      let n=1,left=w,right=-1,top=h,bottom=-1;
      queue[0]=i;
      seen[i]=1;
      for (let j=0; j<n; j++) {
        const p=queue[j], x=p%w, y=(p-x)/w;
        left=Math.min(left,x); right=Math.max(right,x);
        top=Math.min(top,y); bottom=Math.max(bottom,y);
        for (const d of offsets) {
          if (d===1 && x===w-1 || d===-1 && x===0) continue;
          const q=p+d;
          if (bits[q]===value && !seen[q]) {
            seen[q]=1; queue[n++]=q;
          }
        }
      }
      if (!left || !top || right===w-1 || bottom===h-1) continue;
      callback(queue.subarray(0,n),left,top,right,bottom);
    }
  }

  function candidates(view,{weak,strong},bridge=0) {
    const {w,h,data,unit,px,py}=view;
    const close=Math.max(1, Math.round(unit*0.0035));
    let bits=weak;
    if (!bridge) {
      bits=morph(morph(weak,w,h,close,true),w,h,close,false);
      visit(bits,w,h,0,pixels=>{
        if (pixels.length<=unit*unit*0.0017) {
          for (const p of pixels) bits[p]=1;
        }
      });
    }
    const pieces=[];
    const edge=Math.max(1, Math.round(unit*0.004));
    const groups=bridge ? morph(bits,w,h,bridge,true) : bits;
    visit(groups,w,h,1,(pixels,left,top,right,bottom)=>{
      // Group disjoint arcs without painting their gaps or treating the
      // artificial bridge as edge evidence.
      if (bridge) {
        pixels=pixels.filter(p=>bits[p]);
        left+=bridge; top+=bridge; right-=bridge; bottom-=bridge;
      }
      const width=right-left+1, height=bottom-top+1, n=pixels.length;
      if (n<Math.max(9,unit*unit*0.00015) || n>unit*unit*0.063 ||
          width>unit*0.287 || height>unit*0.59 || width<unit*0.01 || height<unit*0.01 ||
          width>height*2.6 || height>width*9 || n<width*height*0.075) return;
      let evidence=0, count=0, contrast=0, sharp=0;
      for (const p of pixels) {
        evidence+=strong[p];
        const x=p%w, y=(p-x)/w;
        if (x<edge || y<edge || x>=w-edge || y>=h-edge) continue;
        for (const d of [1,-1,w,-w]) {
          if (bits[p+d]) continue;
          const a=(p-d*(edge-1))*3,b=(p+d*edge)*3;
          const delta=Math.max(Math.abs(data[a]-data[b]),Math.abs(data[a+1]-data[b+1]),
            Math.abs(data[a+2]-data[b+2]));
          count++;
          contrast+=delta;
          if (delta>=32) sharp++;
        }
      }
      if (evidence<Math.max(5,n*0.16) || !count || sharp/count<0.34 || contrast/count<31) return;
      const dx=Math.max(left-px,px-right,0),dy=Math.max(top-py,py-bottom,0);
      const distance=Math.hypot(dx,dy)/unit;
      // A single curved highlight can occupy a wide bounding box even
      // though every scan line is one hair wide.
      if (height>width*3) {
        const rows=new Uint16Array(height);
        for (const p of pixels) rows[Math.floor(p/w)-top]++;
        if (Math.max(...rows)<Math.max(3,unit*.017)) return;
      }
      const seed=!bridge && n>=width*height*.15 && distance<0.078 && top>py-unit*0.144 && top<py+unit*0.065 &&
        n>=Math.max(25,unit*unit*0.00055) && width>=unit*0.017 && height>=unit*0.016 &&
        (height<width*2.1 ? n>width*height*0.34 : width>=unit*0.035) &&
        !(height>width*3 && n>width*height*0.72);
      const score=Math.min(1,evidence/(unit*unit*0.002))+sharp/count-distance*12;
      pieces.push({pixels:pixels.slice(),left,top,right,bottom,width,height,seed,score,
        strength:evidence/n});
    });
    return pieces;
  }

  // Two aligned bright crescents on either side of a pupil are ambiguous.
  // Do not turn either of them into a repair or an attachment point.
  function pairedHighlights(first,pieces,unit) {
    if (first.width<first.height || first.height>unit*.08) return false;
    return pieces.some(other=>other!==first &&
      Math.abs(other.width-first.width)<first.width*.45 &&
      Math.abs(other.height-first.height)<first.height*.45 &&
      Math.abs(other.top-first.top)<first.height*.4 &&
      Math.abs(other.left-first.left)>first.width &&
      Math.abs(other.left-first.left)<first.width*3);
  }

  // A thin chain can break into fragments too small to classify
  // independently. Follow the material between the two endpoints.
  // Reject long empty gaps and wide bands of background color.
  function chainPixels({w,unit},weak,upper,lower,minSupport=.5) {
    const gap=lower.top-upper.bottom-1;
    const tip=(part,row)=>{
      let x=0,n=0;
      for (const p of part.pixels) if (Math.floor(p/w)===row) {x+=p%w;n++;}
      return x/n;
    };
    const from=tip(upper,upper.bottom), to=tip(lower,lower.top);
    const radius=Math.max(1,Math.round(.007*unit)), link=[];
    let hits=0;
    for (let j=1;j<=gap;j++) {
      const center=Math.round(from+(to-from)*j/(gap+1))+(upper.bottom+j)*w;
      if (center%w<radius || center%w>=w-radius) continue;
      const start=link.length;
      for (let p=center-radius;p<=center+radius;p++) if (weak[p]) link.push(p);
      if (link.length-start>2*radius) link.length=start;
      if (link.length>start) hits++;
    }
    if (hits>=gap*minSupport) return link;
    return gap>unit*.04 ? null : [];
  }

  // For imperfect lobe estimates require a distinctive outline in addition
  // to the material and boundary evidence already checked by candidates().
  // Only reuse measured components, never fill a hoop or a gap in a chain.
  function shapedJewelry(view,pieces,first,weak) {
    const {w,unit,px,py}=view;
    const found=[];
    function add(parts,x,y) {
      if (Math.hypot(x-px,y-py)>unit*.10 || first && !parts.includes(first)) return;
      found.push({parts,pin:{x:view.x+x*view.step,y:view.y+y*view.step}});
    }
    for (const piece of pieces) {
      const {pixels,width,height,left,top,bottom,strength}=piece;
      if (strength<.40 || top>py+unit*.10 || top<py-unit*.14 ||
          Math.abs(left+width/2-px)>unit*.14) continue;
      const cx=left+width/2, cy=top+height/2;
      const fill=pixels.length/(height*width);
      if (width>=unit*.065 && height>=unit*.078 && height<=unit*.33 &&
          width<height*1.25 && height<width*2.5 && fill<.32) {
        // A hoop must trace an arc all the way around an empty center.
        let rim=0, sectors=0, inside=0, x=0, n=0;
        for (const p of pixels) {
          const u=(p%w+.5-cx)*2/width, v=(Math.floor(p/w)+.5-cy)*2/height;
          const r=u*u+v*v;
          if (r<.34) inside++;
          if (r<.48 || r>1.42) continue;
          rim++;
          const sector=Math.floor((Math.atan2(v,u)/Math.PI+1)*6)%12;
          sectors|=1<<sector;
          if (v<-.80) {x+=p%w+.5; n++;}
        }
        if (sectors===0xfff && rim>pixels.length*.91 && inside<pixels.length*.025 && n) {
          add([piece],x/n,top+height*.04);
        }
        continue;
      }
      // A compact, well isolated stud can refine a larger initial offset.
      // Allow a pixel of boundary quantization in its dimensions and area.
      if (piece.seed && strength>.72 && width>=unit*.028 && width<=unit*.095 &&
          height>=width*.75-1 && width>=height*.75-1 && fill>.63 && pixels.length<width*height*.9+1 &&
          !pairedHighlights(piece,pieces,unit)) {
        add([piece],cx,cy);
      }
      // Recover a small stud above a much larger colored pendant. A
      // narrow run of chain must connect the two, allowing missing links.
      if (width<unit*.018 || width>unit*.17) continue;
      const parts=[piece];
      if (height<unit*.12) {
        const below=pieces.filter(part=>part.top>bottom && part.top-bottom-1<=unit*.10 &&
          part.height>unit*.1 && part.width<unit*.17 && part.strength>.38 &&
          part.left<=cx+unit*.02 && part.right>=cx-unit*.02);
        if (below.length!==1) continue;
        const lower=below[0];
        const link=chainPixels(view,weak,piece,lower);
        if (!link) continue;
        if (link.length) parts.push({pixels:link,connector:true});
        parts.push(lower);
      }
      const length=parts[parts.length-1].bottom-top+1;
      if (length<unit*.13 || length>unit*.53 || length<width*1.8) continue;
      const rows=new Uint16Array(length);
      for (const part of parts) for (const p of part.pixels) rows[Math.floor(p/w)-top]++;
      let peak=0, neck=0;
      for (let j=0;j<length*.4;j++) {
        peak=Math.max(peak,rows[j]);
        if (j>=unit*.016 && peak>=unit*.018 && rows[j]<peak*.52) {
          neck=j;
          break;
        }
      }
      if (neck<peak*.55 || neck>peak*1.6 || Math.max(...rows.subarray(neck))<unit*.026) continue;
      let narrow=0, broad=0;
      for (let j=neck;j<length;j++) {
        if (rows[j]>0 && rows[j]<peak*.55) narrow++;
        if (rows[j]>=unit*.023) broad++;
      }
      if (narrow<unit*.035 || broad<unit*.035) continue;
      let x=0,y=0,n=0;
      for (const p of pixels) {
        if (Math.floor(p/w)>=top+neck) continue;
        x+=p%w+.5; y+=Math.floor(p/w)+.5; n++;
      }
      if (n>peak*neck*.55) add(parts,x/n,y/n);
    }
    // A separate round stud can also be the top of a verified chain.
    const distinct=found.filter(a=>!found.some(b=>a!==b && b.parts.length>1 &&
      a.parts.length===1 && b.parts.includes(a.parts[0])));
    return distinct.length===1 ? distinct[0] : null;
  }

  // A short rounded stud or a distinct top section separated by a neck is
  // a useful anchor. Defer to the estimated lobe on hooks and irregular shapes.
  function fastening(piece,view) {
    const {left,top,width,height,pixels}=piece;
    const {w,unit,px,py}=view;
    const rows=new Int32Array(height);
    for (const p of pixels) rows[Math.floor(p/w)-top]++;
    let end=height, peak=0;
    for (let j=0; j<height; j++) {
      peak=Math.max(peak,rows[j]);
      if (j>unit*0.014 && rows[j]<peak*0.48) {
        end=j;
        break;
      }
    }
    if (end>peak*1.4 || end<peak*0.55 || peak<unit*0.017) return null;
    let x=0,y=0,n=0,min=left+width,max=left;
    for (const p of pixels) {
      const col=p%w,row=(p-col)/w;
      if (row>=top+end) continue;
      min=Math.min(min,col); max=Math.max(max,col);
      x+=col+0.5; y+=row+0.5; n++;
    }
    x/=n; y/=n;
    if (max-min+1>peak*1.35 || n<end*(max-min+1)*0.54 ||
        Math.hypot(x-px,y-py)>Math.min(unit*0.066,Math.max(unit*0.044,peak*0.65))) return null;
    return {x:view.x+x*view.step,y:view.y+y*view.step};
  }

  // Build compact low-light proposals separately from the material detector.
  // This threshold only locates outlines. Each outline must also pass the
  // trained classifier, with enough contrast on all sides to isolate it.
  function darkObjects(view) {
    const {w,h,unit,px,py,data}=view;
    const levels=[];
    const bits=new Uint8Array(w*h);
    const luma=i=>(data[3*i]+2*data[3*i+1]+data[3*i+2])/4;
    const limit=Math.min(h,Math.ceil(py+0.17*unit));
    for (let y=0; y<limit; y+=2) {
      for (let x=0; x<w; x+=2) {
        const r=(x-px)**2+(y-py)**2;
        if (r>(0.076*unit)**2 && r<(0.15*unit)**2) levels.push(luma(y*w+x));
      }
    }
    if (levels.length<12) return [];
    levels.sort((a,b)=>a-b);
    const threshold=Math.min(150,levels[Math.floor(levels.length*0.68)]*0.75);
    if (threshold<24) return [];
    for (let p=0; p<limit*w; p++) bits[p]=+(luma(p)<threshold);
    const region=bits.subarray(0,limit*w);
    // Bridge tiny gaps from a reflection without swallowing open space.
    visit(region,w,limit,0,pixels=>{
      if (pixels.length<unit*unit*0.0011) for (const p of pixels) bits[p]=1;
    });
    const proposals=[];
    const edge=Math.max(1,Math.round(unit*0.005));
    const directions=[1,-1,w,-w];
    visit(region,w,limit,1,(pixels,left,top,right,bottom)=>{
      const width=right-left+1, height=bottom-top+1, n=pixels.length;
      if (n<Math.max(19,unit*unit*0.00045) || Math.min(width,height)<unit*0.021 ||
          Math.max(width,height)>unit*0.155 || width>height*1.9 || height>width*1.9 ||
          n<width*height*0.49 || left<edge || top<edge || right>=w-edge || bottom>=limit-edge ||
          Math.hypot((left+right+1)/2-px,(top+bottom+1)/2-py)>unit*0.071) return;
      let m=0,hi=0,sq=0,rg=0,gb=0,outer=0,outerSq=0,outerRG=0,outerGB=0;
      let count=0,sharp=0,gradient=0;
      let coreCount=0,coreSum=0,corePeak=0;
      const inset=Math.max(1,Math.round(Math.min(width,height)*0.14));
      for (const p of pixels) {
        const tone=luma(p);
        if (bits[p-inset] && bits[p+inset] && bits[p-inset*w] && bits[p+inset*w]) {
          coreCount++;
          coreSum+=tone;
          corePeak=Math.max(corePeak,tone);
        }
        m+=tone; sq+=tone*tone;
        hi=Math.max(hi,tone);
        rg+=data[p*3]-data[p*3+1];
        gb+=data[p*3+1]-data[p*3+2];
        for (const d of directions) {
          if (bits[p+d]) continue;
          const q=p+d*edge;
          const surround=luma(q);
          outer+=surround; outerSq+=surround*surround;
          outerRG+=data[q*3]-data[q*3+1];
          outerGB+=data[q*3+1]-data[q*3+2];
          const delta=surround-tone;
          count++;
          gradient+=delta;
          if (delta>25) sharp++;
        }
      }
      m/=n; rg/=n; gb/=n;
      outer/=count; outerRG/=count; outerGB/=count;
      if (outer-m<32 || gradient/count<18 || sharp/count<0.33) return;
      const features=[
        Math.sqrt(n)/unit, Math.min(width,height)/Math.max(width,height), n/(width*height),
        count/Math.sqrt(n), m, rg, gb, hi-m, Math.sqrt(Math.max(0,sq/n-m*m)),
        outer-m, outerRG-rg, outerGB-gb, Math.sqrt(Math.max(0,outerSq/count-outer*outer)),
        gradient/count, sharp/count, Math.hypot(rg,gb)/(m+10)
      ];
      // A flat warm spot can be natural pigmentation. Require evidence of
      // a reflection inside the outline or a distinctly cool stone as well.
      const reflective=coreCount>0 && corePeak-coreSum/coreCount>=28;
      const cool=Math.max(-rg,-gb,-rg-gb)>=13;
      proposals.push({pixels:pixels.slice(),left,top,right,bottom,width,height,features,
        distinctive:reflective || cool});
    });
    return proposals;
  }

  function confidence(features,model) {
    const {center,scale,hidden,bias,output,offset}=model;
    let z=offset;
    for (let j=0; j<hidden.length; j++) {
      let a=bias[j];
      for (let i=0; i<features.length; i++) {
        const v=(features[i]-center[i])/scale[i];
        a+=hidden[j][i]*Math.max(-4,Math.min(4,v));
      }
      z+=output[j]*Math.tanh(a);
    }
    return 1/(1+Math.exp(-z));
  }

  function classifyStud(view,model) {
    if (!model) return null;
    const accepted=darkObjects(view).filter(p=>p.distinctive && confidence(p.features,model)>=model.threshold);
    // Multiple plausible objects are too ambiguous for automatic removal.
    return accepted.length===1 ? accepted[0] : null;
  }

  // The contact shadow around a verified metal stud can remain on skin
  // and become an interpolation donor. A few dark JPEG pixels then leave
  // a deep notch through the lobe. Look outwards from the original edge
  // towards intact skin. Never grow from the new pixels or into black hair.
  function studFringe({w,h,data,unit},bits,top,joint,left,right) {
    const radius=Math.min(5,Math.round(Math.min(unit*.008,joint*.12)));
    if (radius<2) return;
    const reach=radius*2+1, directions=[-1,1,-w,-w-1,-w+1];
    const extend=[];
    const lo=Math.max(reach,left-radius-2), hi=Math.min(w-reach-1,right+radius+2);
    const first=Math.max(reach,top-radius*2-2), last=Math.min(h-reach-1,top+Math.ceil(joint*.69));
    for (let y=first;y<=last;y++) for (let x=lo;x<=hi;x++) {
      const p=y*w+x;
      if (bits[p]) continue;
      const i=p*3, r=data[i], g=data[i+1], b=data[i+2];
      // Close single-pixel slits in the stud so a dark tip cannot cut
      // into the lobe. Across rows require a warm highlight as well.
      const warm=g-b>18 && g-b>(r-g)*.58;
      if ((bits[p-1] && bits[p+1]) || (warm &&
          ((bits[p-w] && bits[p+w]) || (bits[p-w-1] && bits[p+w+1]) ||
           (bits[p-w+1] && bits[p+w-1])))) {
        extend.push(p);
        continue;
      }
      if (r<39 || g<8 || r-g<12 || g-b<5) continue;
      // Near the hairline a shadow alone is ambiguous. Require a trace
      // of the metal's yellow chroma before editing a dark boundary.
      if (y>=top+joint*.3 && g-b<16) continue;
      for (const d of directions) {
        let k=1;
        while (k<=radius && !bits[p-k*d]) k++;
        if (k>radius) continue;
        let n=1;
        while (n<=reach && !bits[p+n*d]) n++;
        if (n<=reach) continue;
        const a=(p+d*(reach-2))*3, j=(p+d*reach)*3;
        const red=data[j], green=data[j+1], blue=data[j+2];
        if (green<42 || red-green<15 || green-blue<6 || Math.abs(red-green-r+g)>14 ||
            Math.abs(data[a+1]-green)>14 || Math.abs(data[a]-red)>17) continue;
        const shadow=green-g>=14 && red-r>=10 && blue-b>=10;
        const metal=g-green>=13 && r-red>=16 && g-b>=green-blue+6;
        if (!shadow && !metal) continue;
        extend.push(p);
        break;
      }
    }
    for (const p of extend) bits[p]=1;
  }

  // A matte gold core excludes bright reflections, shaded clasps and JPEG
  // edges. Recover these only in the immediate vicinity of a verified drop.
  // Work from the unbridged pixels so genuine openings keep their hair color.
  function outlineDrop(view,piece,joint) {
    const {data,w,h,unit}=view;
    const bits=new Uint8Array(w*h);
    const {pixels,top}=piece;
    for (const p of pixels) bits[p]=1;
    const directions=[1,-1,w,-w,1+w,1-w,w-1,-w-1];
    const reaches=Math.max(2,Math.min(8,Math.round(.017*unit)));
    // Warm skin may satisfy the weak gold test, especially in direct
    // sunlight. Reject growth into a color that continues beyond the
    // maximum reach on two sides of the stud. Never trim a metal seed.
    function continuousSkin(p,r,g,b) {
      if (r-g<10 || g-b<4 || g-b>42) return false;
      const row=Math.floor(p/w), col=p%w;
      let matches=0;
      for (const [dx,dy] of [[-1,0],[1,0],[0,-1],[-1,-1],[1,-1]]) {
        const x=col+dx*(reaches+2), y=row+dy*(reaches+2);
        if (x<0 || x>=w || y<0) continue;
        const q=y*w+x, k=q*3;
        if (bits[q]) continue;
        if (Math.abs(data[k]-r)<=12 && Math.abs(data[k+1]-g)<=12 &&
            Math.abs(data[k+2]-b)<=12 && ++matches>=2) return true;
      }
      return false;
    }
    const queue=pixels.slice();
    let start=0;
    for (let pass=0;pass<reaches && start<queue.length;pass++) {
      const end=queue.length;
      for (;start<end;start++) {
        const p=queue[start];
        for (const d of directions) {
          const q=p+d;
          if (q<w || q>=bits.length-w || bits[q] || q%w===0 || q%w===w-1) continue;
          const k=q*3,r=data[k],g=data[k+1],b=data[k+2];
          const lower=Math.floor(q/w)>=top+joint-1;
          const reflection=g>85 && r>=g-6 && r-g<32 && b>g*.38;
          if (!lower && !reflection && pass>=Math.max(1,Math.round(unit*.009))) continue;
          const gold=g>78 && r>110 && r>b+29 && g-b>Math.max(15,(r-g)*.57);
          const glint=g>134 && r>=g-10 && b<g+14 && (lower || r-g<35);
          const shaded=lower && g>48 && r>=g && r>b+15 && g>b+6;
          if (!gold && !glint && !shaded && !reflection) continue;
          // Past the first blended pixel, do not grow a pendant across a
          // warm cheek or neck with a redder hue than the metal.
          if (lower && pass>=1 && r-g>18 && g-b<Math.min(r-g+3,39)) continue;
          if (!lower && continuousSkin(q,r,g,b)) continue;
          bits[q]=1;
          queue.push(q);
        }
      }
    }
    // Recover the final blended fringe without adding a constant halo.
    // A sharp silhouette against plain skin already has a clean boundary.
    for (let pass=0;pass<3;pass++) {
      const end=queue.length;
      for (let i=0;i<end;i++) {
        const p=queue[i];
        const col=p%w;
        if (col<2 || col>=w-2 || p<2*w || p>=bits.length-2*w) continue;
        for (const d of directions) {
          const q=p+d,t=q+d;
          if (bits[q] || bits[t]) continue;
          const delta=data[3*q+1]-data[3*t+1];
          const red=data[3*q]-data[3*t];
          const lower=Math.floor(q/w)>=top+joint;
          // Chroma bleed can leave red in the black hair even when the
          // green channel has already fallen to zero.
          const bleed=data[3*q+1]<28 && data[3*q+2]<19 && red>10 && data[3*t]<18;
          if (bleed || delta>=(lower ? 8:16) || red>=(lower ? 14:22) && delta>=2) {
            bits[q]=1;
            queue.push(q);
          }
        }
      }
    }
    studFringe(view,bits,top,joint,piece.left,piece.right);
    // Remove tiny gaps inside a reflective top or clasp. Deliberately
    // leave larger negative space in the pendant intact.
    visit(bits,w,h,0,hole=>{
      if (hole.length<=Math.max(4,unit*unit*.00024)) {
        for (const p of hole) bits[p]=1;
      }
    });

    // JPEG subsampling can leave a nearly pure red trace after the green
    // and blue channels clip to black. A bright rim may also end one pixel
    // past the last pass. Only inspect the pendant and base of the clasp.
    // Work after hole filling so these additions cannot seal an opening.
    const fringe=[];
    const samples=[4,9,14], margin=samples[2]+2;
    const lower=(top+joint-Math.min(4,Math.floor(joint*.15)))*w;
    for (const p of queue) {
      if (p<lower || p<margin*w || p>=bits.length-margin*w ||
          p%w<margin || p%w>=w-margin) continue;
      for (const d of directions) {
        for (let i=1;i<=2;i++) {
          const q=p+i*d;
          if (bits[q] || q<lower) break;
          const k=3*q,r=data[k],g=data[k+1],b=data[k+2];
          const red=g<10 && b<9 && r<=55 && r>=Math.max(g,b)+11;
          const j=3*(q+d);
          const rim=i===1 && data[3*p+1]>g+35 && r>=28 && r<=90 && g<55 &&
            g>=12 && r>g+8 && Math.abs(b-g)<=7 && !bits[q+d] && data[j]<18 && data[j+1]<9;
          if (!red && !rim) break;
          // Compare to separate dark samples. Reject uniform warm hair,
          // and veto growth near visible skin on either side of the edge.
          let dark=0, skin=0;
          for (const dir of directions) for (const step of samples) {
            const at=q+dir*step, off=3*at;
            if (bits[at]) continue;
            if (data[off]<Math.min(18,r-4) && data[off+1]<10 && data[off+2]<12) dark++;
            if (step===4 && data[off]>50 && data[off+1]>21) skin++;
          }
          if (dark<2 || skin>=2) break;
          fringe.push(q);
        }
      }
    }
    for (const p of fringe) bits[p]=1;
    return bits;
  }

  // Large openwork pendants are outside the compact drop model's scale.
  // Require a compact stud, saturated metal and repeated pairs of bright
  // rails separated by real dark openings, not just a long warm patch.
  function openwork(view,piece,joint,core) {
    const {w,unit,data}=view;
    const {pixels,left,right,top,bottom}=piece;
    const height=bottom-top+1;
    if (height<unit*.28 || right-left<unit*.06) return false;
    let first=w,last=0,count=0,yellow=0;
    for (const p of pixels) {
      if (2*data[p*3+1]-data[p*3]-data[p*3+2]>12) yellow++;
      if (p>=(top+joint)*w) continue;
      first=Math.min(first,p%w);
      last=Math.max(last,p%w);
      count++;
    }
    const diameter=last-first+1;
    if (yellow<pixels.length*.48 || diameter<joint*.6 || diameter>joint*1.65 ||
        count<diameter*joint*.4) return false;
    let open=0;
    for (let y=top+joint;y<=bottom;y++) {
      let prev=-1;
      for (let p=y*w+left;p<=y*w+right;p++) {
        if (!core[p]) continue;
        if (prev>=0 && p-prev>=Math.max(3,unit*.012)) {
          const mid=Math.round((p+prev)/2);
          if (Math.min(data[p*3+1],data[prev*3+1])-data[mid*3+1]>55) {
            open++;
            break;
          }
        }
        prev=p;
      }
    }
    return open>=height*.22;
  }

  // The strongest gold patch can be the pendant, several centimeters
  // below the stud. Form proposals from the whole silhouette before
  // deciding if it belongs at the lobe. A bridge is for grouping only.
  function hangingGold(view,model,compressed=false) {
    if (!model) return null;
    const {unit,w,h,data,px,py}=view;
    const core=new Uint8Array(w*h);
    for (let i=0,k=0;i<core.length;i++,k+=3) {
      const r=data[k],g=data[k+1],b=data[k+2];
      // JPEG subsampling removes much of the yellow from very thin
      // objects. On a small face also try a brighter, less saturated core.
      if (compressed ? r>129 && g>96 && r>g && g-b>=Math.max(18,(r-g)*.72)
        : r>=120 && g>=83 && r-g>3 && g-b>=Math.max(40,(r-g)*.80)) core[i]=1;
    }
    const bridge=compressed ? Math.max(2,Math.round(unit*.018)) : Math.max(1,Math.round(unit*.011));
    const groups=morph(core,w,h,bridge,true);
    const accepted=[];
    visit(groups,w,h,1,(pixels,l,t,r,b)=>{
      const left=l+bridge,top=t+bridge,right=r-bridge,bottom=b-bridge;
      const width=right-left+1,height=bottom-top+1;
      if (width<unit*.027 || width>unit*.25 || height<unit*.13 || height>unit*.80 ||
          height<width*1.45 || height>width*10 ||
          Math.abs((left+right+1)/2-px)>unit*.135 ||
          top<py-unit*.14 || top>py+unit*.105) return;
      const rows=new Uint16Array(height), points=[];
      for (const p of pixels) {
        if (!core[p]) continue;
        points.push(p);
        rows[Math.floor(p/w)-top]++;
      }
      if (points.length<width*height*.13 || points.length<unit*unit*.0014) return;
      // Find a narrow joint between a substantial upper fastening and a
      // lower pendant. This also rejects a single highlight or lock of hair.
      let joint=0, best=0;
      const start=Math.max(3,Math.round(.032*unit));
      const end=Math.min(height*.52,unit*.155);
      for (let j=start;j<end;j++) {
        const upper=Math.max(...rows.subarray(0,j));
        const lower=Math.max(...rows.subarray(j+1));
        const neck=(rows[j-1]+2*rows[j]+rows[j+1])/4;
        const score=Math.min(upper,lower)-neck*1.65;
        if (upper<unit*.022 || lower<unit*.024 || score<=best || neck>upper*.5) continue;
        best=score;
        joint=j;
      }
      if (!joint) return;
      let x=0,y=0,n=0;
      for (const p of points) {
        const row=Math.floor(p/w);
        if (row>=top+joint) continue;
        x+=p%w+.5; y+=row+.5; n++;
      }
      if (n<unit*unit*.00045 || Math.hypot(x/n-px,y/n-py)>unit*.13) return;
      const piece={pixels:points,left,top,right,bottom};
      const known=width<=unit*.21 && height<=unit*.55 && model.score(view,piece)>=model.threshold;
      if (!known && (compressed || !openwork(view,piece,joint,core))) return;
      const pin={x:view.x+x/n*view.step,y:view.y+y/n*view.step};
      accepted.push({view,bits:outlineDrop(view,piece,joint),pin});
    });
    return accepted.length===1 ? accepted[0] : null;
  }

  // A tiny clasp can be too small to justify removal by itself. Only use
  // it to search for a second, independently verified object below.
  function claspCandidate({w,h,unit,px,py},{weak,strong}) {
    const found=[];
    visit(weak,w,h,1,(pixels,left,top,right,bottom)=>{
      const width=right-left+1,height=bottom-top+1;
      if (width<unit*.017 || width>unit*.06 || height<width*.7 || height>width*1.5 ||
          pixels.length<Math.max(9,width*height*.58) ||
          Math.hypot(left+width/2-px,top+height/2-py)>unit*.07) return;
      let count=0;
      for (const p of pixels) count+=strong[p];
      if (count>=Math.max(4,pixels.length*.4)) {
        found.push({left,top,bottom,width,height,pixels:pixels.slice()});
      }
    });
    return found.length===1 ? found[0] : null;
  }

  // A pearl under warm light can have a white center but a beige rim.
  // Retest below the clasp or at the end of an already detected drop.
  // The more permissive rim still needs a bright core and its own closed
  // high-contrast boundary. It cannot trigger a repair alone.
  function pearlBelow(view,first,evidence) {
    const {w,h,unit,data,px,py}=view;
    first=first || claspCandidate(view,evidence);
    if (!first) return null;
    const {left,top,width,height,bottom,pixels}=first;
    const integrated=height>unit*.13 && height>width*1.8 && width<unit*.16;
    let cx=left+width/2,cy=top+height/2;
    if (integrated) {
      // Pin the replacement to the narrow hook, above the main stone.
      let lo=w,hi=0;
      for (const p of pixels) if (Math.floor(p/w)<top+unit*.025) {
        lo=Math.min(lo,p%w);
        hi=Math.max(hi,p%w);
      }
      if (hi-lo+1>width*.55 || Math.abs((lo+hi+1)/2-cx)>width*.32) return null;
      cx=(lo+hi+1)/2;
      cy=top+unit*.012;
    } else if (height>unit*.08 || width>unit*.08 || height>width*1.5 ||
               width>height*1.5 || pixels.length<width*height*.52) return null;
    if (Math.hypot(px-cx,py-cy)>unit*.1) return null;
    const weak=new Uint8Array(w*h);
    for (let p=0;p<weak.length;p++) {
      const r=data[p*3],g=data[p*3+1],b=data[p*3+2];
      if (g>=90 && Math.abs(r-g)<=g*.24 && Math.abs(g-b)<=g*.24 && r-b<g*.40) weak[p]=1;
    }
    const pearls=candidates(view,{weak,strong:evidence.strong}).filter(part=>
      (integrated ? part.top>top+unit*.07 && part.top<=bottom+unit*.02 && part.bottom>=bottom-unit*.02
        : part.top>bottom && part.top-bottom<=unit*.045 && part.width>=width) &&
      Math.abs(part.left+part.width/2-cx)<Math.min(width*.75,unit*.035) &&
      part.width>=unit*.03 && part.width<=unit*.11 && part.height<=unit*.13 &&
      part.height>=part.width*.75 && part.height<part.width*2 &&
      part.strength>=.2 && part.pixels.length>=part.width*part.height*.55);
    if (pearls.length!==1) return null;
    const pearl=pearls[0];
    const link=pearl.top<=bottom ? [] : chainPixels(view,evidence.weak,first,pearl,.3);
    if (!link || !link.length && pearl.top-bottom-1>unit*.035) return null;
    return {pearl:true,parts:[first,{pixels:link,connector:true},pearl],
      pin:{x:view.x+cx*view.step,y:view.y+cy*view.step}};
  }

  // In compressed portraits the casting can leave a thin, darker arc on
  // skin outside a colored stud. Follow only a rising edge back to skin
  // from a compact, already verified stud. Never grow across the silhouette.
  function contactShadow(view, bits, stud) {
    const {data, w, h, unit} = view;
    const {width, height, pixels} = stud;
    if (!width || !height || Math.max(width, height) > unit * .105 ||
        pixels.length < width * height * .48 || Math.max(width, height) > Math.min(width, height) * 1.6) return;
    const radius = Math.min(3, Math.round(Math.min(width, height) * .13));
    const marked = [];
    for (const p of pixels) {
      const col = p % w, row = (p-col) / w;
      if (Math.min(col, row, w-1-col, h-1-row) < radius + 3) continue;
      for (const step of [1,-1,w,-w,w+1,w-1,1-w,-1-w]) {
        if (bits[p + step] && bits[p + step*2]) continue;
        for (let k=1; k<=radius+1; k++) {
          const q=p+k*step, a=q*3, b=a+3*step, c=b+3*step;
          if (bits[q]) continue;
          const g=data[a+1], next=data[b+1], skin=data[c+1];
          if (bits[q+step] || bits[q+step*2] || skin<60 || data[c]-skin<10 || skin-data[c+2]<4 ||
              next-g<9 || skin<next-5 || skin-g<14 || g<skin*.33 || data[a]<g+4) break;
          marked.push(q);
        }
      }
    }
    for (const p of marked) bits[p]=1;
  }

  function inspect(view,model,drops) {
    const pendant=hangingGold(view,drops);
    if (pendant) return pendant;
    const {w,h,unit}=view;
    const evidence=material(view);
    const pieces=candidates(view,evidence).sort((a,b)=>b.score-a.score);
    const first=pieces.find(piece=>piece.seed) || classifyStud(view,model);
    if (first && pairedHighlights(first,pieces,unit)) return null;
    const pin=first && fastening(first,view);
    let shaped=model && (!pin || pieces.length>1) && shapedJewelry(view,pieces,first,evidence.weak);
    if (model && (!shaped || shaped.parts.length===1)) {
      shaped=pearlBelow(view,first,evidence) || shaped;
    }
    if (unit<285 && !shaped?.pearl) {
      const compressed=hangingGold(view,drops,true);
      if (compressed) return compressed;
    }
    // A fine wire can occupy less than two pixels. Retry grouping only
    // after the normal pass has failed. Require a complete rim or a
    // clasp, chain and pendant before accepting disconnected fragments.
    const retry=model && !first && !shaped && unit*.008<2;
    if (retry) {
      shaped=shapedJewelry(view,candidates(view,evidence,2),null,evidence.weak);
    }
    if (!first && !shaped) return null;
    const accepted=shaped ? shaped.parts : [first];
    // Allow a short gap at a clasp. Require independent material and edge
    // evidence for every additional part of a hanging earring.
    for (const part of retry || shaped?.pearl ? [] : pieces.sort((a,b)=>a.top-b.top)) {
      if (accepted.includes(part) || part.top<=accepted[0].top || part.width>unit*0.20 ||
          part.pixels.length<part.width*part.height*.15) continue;
      if (accepted.some(prev=>!prev.connector && part.top>=prev.bottom-unit*0.01 &&
        part.top-prev.bottom<unit*0.021 && part.left<=prev.right && part.right>=prev.left)) {
        accepted.push(part);
      }
    }
    const cells=new Uint8Array(w*h);
    for (const part of accepted) for (const p of part.pixels) cells[p]=1;
    // Extend into blended edge pixels only where the color still changes
    // toward the outside. A crisp stud on flat skin needs no extra halo.
    let bits=cells;
    const rgb=view.data;
    const directions=[1,-1,w,-w,1+w,1-w,w-1,-w-1];
    // A mixed-light pearl can roll off to skin color over several pixels,
    // leaving a narrow bright ring and pinholes inside the shaded clasp.
    const passes=shaped?.pearl ? Math.min(3,Math.max(1,Math.round(unit*.01))) : 1;
    for (let pass=0;pass<passes;pass++) {
      const from=bits;
      bits=from.slice();
      for (let p=w+1; p<from.length-w-1; p++) {
        if (!from[p]) continue;
        for (const d of directions) {
          const q=p+d, out=q+d;
          if (bits[q] || q%w===0 || q%w===w-1 || from[out] || out<0 || out>=from.length) continue;
          if (Math.max(Math.abs(rgb[q*3]-rgb[out*3]),Math.abs(rgb[q*3+1]-rgb[out*3+1]),
              Math.abs(rgb[q*3+2]-rgb[out*3+2]))>8) bits[q]=1;
        }
      }
    }
    if (shaped?.pearl) visit(bits,w,h,0,hole=>{
      if (hole.length<=passes*passes) for (const p of hole) bits[p]=1;
    });
    if (pin && accepted.length===1 && accepted[0]===first) contactShadow(view,bits,first);
    // Never anchor to a lower stone when the clasp was recovered above it.
    const attachment=(accepted[0]===first && pin) || shaped?.pin || null;
    return {view,bits,pin:attachment};
  }

  function run(base,points,faceWidth,model,drops) {
    if (!base || !base.data || base.data.length!==base.width*base.height*4 ||
        !Array.isArray(points) || !points.length || points.length>2 ||
        !Number.isFinite(faceWidth) || faceWidth<72 || faceWidth>Math.max(base.width,base.height)*1.3) return null;
    const parts=points.map(point=>{
      if (!point || !(point.x>=0 && point.x<base.width && point.y>=0 && point.y<base.height)) return null;
      const view=windowAt(base,point,faceWidth);
      return view.w>=5 && view.h>=5 ? inspect(view,model,drops) : null;
    });
    // A narrow hoop can extend far outside the usual pendant window.
    if (model && hoops) {
      for (let i=0;i<points.length;i++) {
        if (!parts[i]) parts[i]=hoops.find(base,points[i],faceWidth);
      }
    }
    if (!parts.some(Boolean)) return null;
    let x=base.width,y=base.height,right=0,bottom=0;
    for (const part of parts) {
      if (!part) continue;
      const {bits,view}=part, {step,w}=view;
      for (let p=0; p<bits.length; p++) {
        if (!bits[p]) continue;
        const col=view.x+p%w*step, row=view.y+Math.floor(p/w)*step;
        x=Math.min(x,col); y=Math.min(y,row);
        right=Math.max(right,col+step); bottom=Math.max(bottom,row+step);
      }
    }
    const width=right-x,height=bottom-y,data=new Uint8Array(width*height);
    for (const part of parts) {
      if (!part) continue;
      const {bits,view}=part, {step,w}=view;
      for (let p=0; p<bits.length; p++) {
        if (!bits[p]) continue;
        const col=view.x+p%w*step-x, row=view.y+Math.floor(p/w)*step-y;
        for (let j=0; j<step; j++) {
          const i=col+(row+j)*width;
          data.fill(255,i,i+step);
        }
      }
    }
    const pins=parts.map(part=>part?.pin || null);
    return {mask:{x,y,width,height,data,pins},pins};
  }

  let network=root.TryOldModel,dropModel=root.TryDropModel,hoops=root.TryHoop;
  const detect=(base,points,faceWidth)=>run(base,points,faceWidth,network,dropModel);
  if (typeof module==='object' && module.exports) {
    dropModel=require('./drop-model.js');
    hoops=require('./hoop.js');
    // The training tool uses the exact production feature extractor.
    if (require('node:fs').existsSync(__dirname+'/old-model.js')) network=require('./old-model.js');
    module.exports={detect, baseline:(base,points,width)=>run(base,points,width,null),
      training(base,point,width) {
        const view=windowAt(base,point,width);
        return {view,objects:darkObjects(view)};
      }
    };
  } else root.TryRemoval=Object.freeze({ detect });
})(globalThis);
