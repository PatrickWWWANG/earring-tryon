// Look for a repeated pair inside one large, solid display card or tray.
// The returned rectangle only proposes a closer look for the existing model.
(function (root) {
  'use strict';

  const side = 96;
  const size = side * side;

  function locate(source, matte) {
    if (!source || !matte) return null;
    const { width, height, data } = source;
    if (!Number.isInteger(width) || !Number.isInteger(height) || Math.min(width,height)<side ||
        width!==matte.width || height!==matte.height || data?.length!==4*width*height ||
        matte.data?.length!==data.length) return null;

    // Work at a fixed resolution regardless of the original photo size.
    const mask = new Uint8Array(size);
    let x0=side, x1=0, y0=side, y1=0, count=0;
    for (let y=0,p=0; y<side; y++) {
      const row=Math.floor((y+.5)*height/side)*width;
      for (let x=0; x<side; x++,p++) {
        if (matte.data[4*(row+Math.floor((x+.5)*width/side))+3]<160) continue;
        mask[p]=1; count++;
        x0=Math.min(x,x0); x1=Math.max(x,x1);
        y0=Math.min(y,y0); y1=Math.max(y,y1);
      }
    }
    const w=x1-x0+1, h=y1-y0+1, center=(x0+x1)/2;
    if (count<size*.16 || count<w*h*.65 || w<32 || h<30) return null;
    // A gap between two separate pieces rules out a solid backing.
    for (let x=Math.round(center-w*.1); x<=center+w*.1; x++) {
      let filled=0;
      for (let y=y0; y<=y1; y++) filled+=mask[y*side+x];
      if (filled<h*.68) return null;
    }

    const red=new Uint8Array(size), green=new Uint8Array(size), blue=new Uint8Array(size);
    for (let y=y0; y<=y1; y++) {
      for (let x=x0,p=y*side+x; x<=x1; x++,p++) {
        let r=0, g=0, b=0;
        for (let dy=0; dy<4; dy++) {
          const row=Math.floor((y+(dy+.5)/4)*height/side)*width;
          for (let dx=0; dx<4; dx++) {
            const i=4*(row+Math.floor((x+(dx+.5)/4)*width/side));
            r+=data[i]; g+=data[i+1]; b+=data[i+2];
          }
        }
        red[p]=(r+8)>>4; green[p]=(g+8)>>4; blue[p]=(b+8)>>4;
      }
    }
    function delta(p,q) {
      return Math.max(Math.abs(red[p]-red[q]),Math.abs(green[p]-green[q]),Math.abs(blue[p]-blue[q]));
    }
    // Ignore the backing's own rim. Match interior edges that rise above
    // the local texture, including edges defined mostly by color.
    const strength=new Float32Array(size), hist=new Uint16Array(256);
    let n=0;
    for (let y=y0+3; y<=y1-3; y++) {
      for (let x=x0+3,p=y*side+x; x<=x1-3; x++,p++) {
        if (!mask[p] || !mask[p-3] || !mask[p+3] || !mask[p-3*side] || !mask[p+3*side] ||
            !mask[p-2*side-2] || !mask[p-2*side+2] || !mask[p+2*side-2] || !mask[p+2*side+2]) continue;
        const v=Math.max(delta(p-1,p+1),delta(p-side,p+side),delta(p,p+1),delta(p,p+side));
        strength[p]=v; hist[v]++; n++;
      }
    }
    if (n<128) return null;
    let median=0;
    for (let k=0; k+hist[median]<n*.5; median++) k+=hist[median];
    const threshold=Math.max(18,median*1.2);
    const gx=new Float32Array(size), gy=new Float32Array(size);
    const indices=new Uint16Array(size/2);
    let points=0;
    for (let p=0; p<size; p++) {
      if (strength[p]<=threshold) { strength[p]=0; continue; }
      strength[p]=Math.min(1,(strength[p]-threshold)/40);
      // Choose the highest-contrast channel for this edge. An enamel
      // pendant and its card can be close in luminance but differ in hue.
      let dx=red[p+1]-red[p-1], dy=red[p+side]-red[p-side];
      for (let c=1; c<=2; c++) {
        const plane=c===1 ? green : blue;
        const a=plane[p+1]-plane[p-1], b=plane[p+side]-plane[p-side];
        if (a*a+b*b>dx*dx+dy*dy) { dx=a; dy=b; }
      }
      const length=Math.sqrt(dx*dx+dy*dy+30);
      gx[p]=dx/length; gy[p]=dy/length;
      if (p%side<center) indices[points++]=p;
    }
    if (points<16) return null;

    // Search lateral translations, allowing a tilted card. An isolated peak
    // in agreement of color and edge direction is stronger than a repeating
    // pattern that gives many equally good offsets.
    function match(p,q) {
      const alignment=gx[p]*gx[q]+gy[p]*gy[q];
      if (alignment<=0) return 0;
      return Math.min(strength[p],strength[q])*alignment*Math.max(0,1-delta(p,q)/100);
    }
    const scores=new Float32Array(size);
    let best=0, dx=0, dy=0, total=0;
    for (let u=Math.round(.22*w); u<=.6*w; u++) {
      const tilt=Math.round(.36*u);
      for (let v=-tilt; v<=tilt; v++) {
        let score=0, mass=0;
        for (let j=0; j<points; j++) {
          const p=indices[j], x=p%side+u;
          if (x<=center || x>x1) continue;
          const q=p+u+v*side;
          mass+=strength[p];
          if (q>=0 && q<size && strength[q]) score+=match(p,q);
        }
        scores[(v+side/2)*side+u]=score;
        if (score>best) { best=score; dx=u; dy=v; total=mass; }
      }
    }
    if (best<12 || best<total*.13) return null;
    for (let i=0; i<size; i++) {
      if (scores[i]>best*.78 && (i%side-dx)**2+(Math.floor(i/side)-side/2-dy)**2>9) return null;
    }

    const cols=new Float32Array(side), rows=new Float32Array(side);
    let meanX=0, meanY=0;
    for (let j=0; j<points; j++) {
      const p=indices[j], x=p%side, y=Math.floor(p/side), q=p+dx+dy*side;
      if (x+dx<=center || x+dx>x1 || q<0 || q>=size || !strength[q]) continue;
      const vote=match(p,q);
      cols[x]+=vote; rows[y]+=vote;
      meanX+=vote*x; meanY+=vote*y;
    }
    if (Math.abs(meanX/best+dx/2-center)>.12*w || Math.abs((meanY/best+dy/2)-(y0+y1)/2)>.22*h) return null;
    function quantile(list,f) {
      let sum=0;
      for (let i=0; i<side; i++) if ((sum+=list[i])>=best*f) return i;
      return side-1;
    }
    const left=quantile(cols,.03), right=quantile(cols,.97);
    const top=quantile(rows,.06), bottom=quantile(rows,.94);
    const span=bottom-top+1;
    if (right-left<3 || span<h*.18 || span>h*.83 || right-left>dx*.94) return null;
    const xPad=Math.max(3,.27*dx), yPad=Math.max(3,.16*span);
    const x=Math.floor(Math.max(x0+1,left-xPad)*width/side);
    const y=Math.floor(Math.max(y0+1,top-yPad)*height/side);
    const endX=Math.ceil(Math.min(right+1+xPad,(right+1+left+dx)/2)*width/side);
    const endY=Math.ceil(Math.min(y1,bottom+1+yPad)*height/side);
    return {x,y,width:endX-x,height:endY-y};
  }

  const api={locate};
  if (typeof module==='object' && module.exports) module.exports=api;
  root.TryLocator=api;
})(globalThis);
