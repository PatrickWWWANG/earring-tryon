// Review a saliency matte before accepting it as jewelry. Run only on
// estimated alpha. A photographer's transparent input is already authoritative.
(function (root) {
  'use strict';

  // Estimate how nearly a single foreground fills its ellipse of inertia.
  // A disk scores 1, a rectangle ~.95, a ring well below 1. Unlike a tight
  // bounding box this tolerates rotation and isolated glints or strands.
  function profile({width:w,height:h,data}, rect) {
    const {x,y,width,height}=rect || {x:0,y:0,width:w,height:h};
    if (Math.min(width,height)<64) return null;
    const stride=Math.ceil(Math.max(width,height)/160);
    let n=0, sx=0, sy=0, xx=0, yy=0, xy=0, mass=0, top=height;
    for (let v=0; v<height; v+=stride) {
      for (let u=0; u<width; u+=stride) {
        n++;
        const a=data[4*((y+v)*w+x+u)+3]/255;
        if (a<.35) continue;
        mass+=a; sx+=u*a; sy+=v*a;
        xx+=u*u*a; yy+=v*v*a; xy+=u*v*a;
        top=Math.min(top,v);
      }
    }
    const fraction=mass/n;
    if (fraction<.16) return null;
    const cx=sx/mass, cy=sy/mass;
    const vx=xx/mass-cx*cx, vy=yy/mass-cy*cy, cross=xy/mass-cx*cy;
    const det=vx*vy-cross*cross;
    if (det<=0) return null;
    const fill=mass*stride*stride/(4*Math.PI*Math.sqrt(det));
    const tail=(cy-top)/Math.sqrt(vy);
    return {fraction,fill,tail};
  }

  // A very large, compact region with no protruding clasp is suspicious.
  // An almost perfect oval may be a close-up stud. In that case require
  // independent evidence of two matching items before rejecting it.
  function backing(shape) {
    return !!shape && shape.fill>.935 && shape.fill<.98 && shape.fraction>.28 &&
      shape.tail<2.38 && shape.fraction<.96;
  }

  function usable(cut, crop) {
    if (!cut?.bounds || cut.splitX) return false;
    const b=cut.bounds;
    const x=b.x-crop.x, y=b.y-crop.y;
    if (x<2 || y<2 || x+b.width>crop.width-2 || y+b.height>crop.height-2 ||
        b.height<crop.height*.29 || b.width<crop.width*.1 ||
        Math.abs((x+b.width/2)/crop.width-.5)>.27 ||
        Math.abs((y+b.height/2)/crop.height-.5)>.32) return false;
    const shape=profile(cut,crop);
    return !shape || (shape.fraction<.68 && !backing(shape));
  }

  // A saliency mask can span both the strands and the cloth between
  // them. Look for a consistent color cast outside, repeated changes
  // across the object, and a sizeable second population inside. Do
  // nothing on a plain white background, a sparse sample or one stone.
  function openings({width:w,height:h,data:src}, data, scratch) {
    if (Math.min(w,h)<128 || scratch.length<w*h) return false;
    const step=Math.max(1,Math.floor(Math.max(w,h)/224));
    let front=0, back=0, dark=0, white=0, neutral=0, bright=0, dim=0;
    const sum=[0,0,0];
    for (let y=0;y<h;y+=step) for (let x=0;x<w;x+=step) {
      const i=4*(y*w+x);
      const r=src[i], g=src[i+1], b=src[i+2];
      const high=Math.max(r,g,b), low=Math.min(r,g,b);
      if (data[i+3]<8) {
        back++;
        if (high<60) dim++;
        for (let j=0;j<3;j++) sum[j]+=src[i+j];
      } else if (data[i+3]>175) {
        front++;
        if (high<45) dark++;
        if (low>200) white++;
        if (high-low<20) neutral++;
        if (high>140 && high-low>50) bright++;
      }
    }
    if (back<256 || front<160) return false;
    const mean=(sum[0]+sum[1]+sum[2])/3;
    let axis=0;
    for (let j=1;j<3;j++) if (Math.abs(sum[j]-mean)>Math.abs(sum[axis]-mean)) axis=j;
    const tint=(sum[axis]-mean)*1.5/back;
    const cloth=dim>back*.72 && tint>12 && front<back*.2 &&
      dark>front*.22 && bright>front*.12;
    const casting=tint/(2*mean/back+40);
    if (!cloth) {
      if (Math.abs(casting)<.06 || white<front*.12 || neutral<front*.24) return false;
      const shape=profile({width:w,height:h,data});
      if (!shape || shape.fill<.78 || shape.tail<2.4) return false;
    }
    const u=(axis+1)%3, v=(axis+2)%3;
    const cutoff=Math.min(.15,Math.abs(casting));
    let strong=0;
    for (let y=0,p=0; y<h; y++) {
      let gap=0, spans=0, seen=false;
      for (let x=0;x<w;x++,p++) {
        const i=p*4;
        if (!data[i+3]) { scratch[p]=0; gap++; continue; }
        const a=src[i+axis], b=src[i+u], c=src[i+v];
        const peak=Math.max(b,c);
        // Low light needs a brightness floor. For silver against a
        // colored surface, use relative tint so shadows still match.
        const score=cloth ? Math.min((peak-14)/28,(peak-a+14)/17)
          : (.98-Math.sign(tint)*(a-(b+c)/2) /
            ((Math.max(a,peak)+Math.min(a,b,c)+40)*cutoff))/.36;
        scratch[p]=Math.round(255*Math.max(0,Math.min(1,score)));
        if (score>.65) {
          if (seen && gap>Math.max(2,w*.006)) spans++;
          gap=0;
          seen=true;
        } else gap++;
      }
      if (spans>=3) strong++;
    }
    if (strong<h*.09) return false;

    // Support a narrow dark reflection from opposite sides. Check the
    // amount that would be erased before changing a single alpha value.
    const radius=cloth ? 1 : Math.min(3,Math.max(1,Math.round(Math.min(w,h)/600)));
    let kept=0, total=0;
    for (let pass=0;pass<2;pass++) {
      for (let p=0,i=3;p<w*h;p++,i+=4) {
        if (!data[i]) continue;
        let a=scratch[p];
        if (a<255) {
          const x=p%w;
          for (let d=1;d<=radius;d++) {
            if (x>=d && x<w-d) a=Math.max(a,Math.min(scratch[p-d],scratch[p+d]));
            if (p>=w*d && p<w*(h-d)) a=Math.max(a,Math.min(scratch[p-w*d],scratch[p+w*d]));
          }
        }
        if (!pass) { kept+=data[i]*a/255; total+=data[i]; }
        else data[i]*=a/255;
      }
      if (kept<.38*total || kept>.92*total) return false;
    }
    return true;
  }

  const api={profile,backing,usable,openings};
  if (typeof module==='object' && module.exports) module.exports=api;
  root.TryQuality=api;
})(globalThis);
