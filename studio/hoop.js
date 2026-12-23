/* Trace a thin metal hoop even when its inner arc disappears behind the jaw.
 * Search in face-relative coordinates, then rasterize just the visible wire. */
(function(root) {
  'use strict';
  const W=181,H=217,X=90,Y=21;
  const arc=Array.from({length:356},(_,i)=>{
    const t=i/64;
    return {u:Math.sin(t),v:1-Math.cos(t)};
  });

  function ridges(base,point,scale,side,compact) {
    const gray=new Float32Array(W*H),strength=new Float32Array(W*H);
    const {data,width,height}=base;
    for (let y=0;y<H;y++) for (let x=0;x<W;x++) {
      const px=point.x+side*(x-X)*scale,py=point.y+(y-Y)*scale;
      if (px<0 || py<0 || px>=width-1 || py>=height-1) continue;
      const i=Math.floor(px),j=Math.floor(py),a=px-i,b=py-j;
      const k=4*(i+j*width)+(compact?0:1),m=k+4*width;
      gray[x+y*W]=(1-b)*((1-a)*data[k]+a*data[k+4])+b*((1-a)*data[m]+a*data[m+4]);
    }
    // A bright reflection or a dark return must be bounded on both sides.
    // A single object boundary, such as a jawline, gives a weak response.
    const dirs=compact ? [6,6*W,4*W+4,4*W-4] : [4,4*W,3*W+3,3*W-3];
    // Small portraits spread a one-pixel wire over several samples.
    const contrast=Math.min(1,Math.max(.6,scale*1.25));
    let count=0;
    for (let y=6;y<(compact?137:H-6);y++) for (let x=6;x<W-6;x++) {
      const p=x+y*W;
      let best=0;
      for (const d of dirs) {
        const a=gray[p]-gray[p-d],b=gray[p]-gray[p+d];
        if (a*b>0 && (!compact || a>0)) best=Math.max(best,Math.min(Math.abs(a),Math.abs(b)));
      }
      strength[p]=Math.min(1,Math.max(0,(best/contrast-23)/58));
      if (best>56*contrast) count++;
    }
    return {strength,count,gray};
  }

  function expand(map) {
    const out=new Float32Array(map.length);
    for (let p=W+1;p<map.length-W-1;p++) {
      out[p]=Math.max(map[p],.88*Math.max(map[p-1],map[p+1],map[p-W],map[p+W]),
        .81*Math.max(map[p-W-1],map[p-W+1],map[p+W-1],map[p+W+1]));
    }
    return out;
  }

  function fit(strength,compact) {
    const near=expand(strength),wide=expand(near);
    let best=-1,shape;
    // Top center, radii, and lateral drift of the lower half. Leave the
    // potentially occluded quadrant out of the fit.
    function score(map,x,y,rx,ry,drift,step) {
      let sum=0;
      for (let i=compact?48:16;i<=(compact?296:264);i+=step) {
        const {u,v}=arc[i];
        const px=Math.round(x+rx*u+drift*v),py=Math.round(y+ry*v);
        if (px>=0 && px<W && py>=0 && py<H) sum+=map[px+py*W];
      }
      if (sum>best) {
        best=sum;
        shape=[x,y,rx,ry,drift];
      }
    }
    const grid=compact ? 4:5, maxDrift=2*grid;
    for (let x=X-3*grid;x<=X+3*grid;x+=grid) for (let y=Y-12;y<=Y+(compact?20:12);y+=4)
      for (let ry=compact?21:45;ry<=(compact?45:90);ry+=grid)
        for (let rx=compact?12:22;rx<=Math.min(ry,compact?32:62);rx+=grid)
          for (let drift=-maxDrift;drift<=maxDrift;drift+=grid) score(wide,x,y,rx,ry,drift,8);
    if (best<12) return null;
    for (const step of [2,1,.5]) {
      const [cx,cy,a,b,s]=shape;
      best=-1;
      for (let x=cx-2*step;x<=cx+2*step;x+=step)
        for (let y=cy-2*step;y<=cy+2*step;y+=step)
          for (let rx=a-2*step;rx<=a+2*step;rx+=step)
            for (let ry=b-2*step;ry<=b+2*step;ry+=step)
              for (let drift=s-2*step;drift<=s+2*step;drift+=step) score(near,x,y,rx,ry,drift,3);
    }
    return shape;
  }

  function trace(map,shape,compact,gray) {
    const [cx,cy,rx,ry,drift]=shape;
    if (rx<(compact?12:20) || rx>ry*1.05 || Math.abs(drift)>.26*ry || cy+2*ry>=H-3 ||
        Math.hypot(cx-X,cy-Y)>23) return null;
    const path=arc.map(({u,v})=>{
      const x=cx+rx*u+drift*v,y=cy+ry*v;
      const a=ry*u,b=rx*(v-1)-drift*u,norm=Math.hypot(a,b);
      const dx=a/norm,dy=b/norm;
      let peak=0,total=0,offset=0,clutter=0;
      for (let d=-10;d<=10;d++) {
        if (Math.abs(d)<6) continue;
        const i=Math.round(x+d*dx),j=Math.round(y+d*dy);
        if (i>=0 && i<W && j>=0 && j<H) clutter+=map[i+j*W]/10;
      }
      for (let d=-4;d<=4;d+=.5) {
        const i=Math.round(x+d*dx),j=Math.round(y+d*dy);
        if (i<1 || j<1 || i>=W-1 || j>=H-1) continue;
        const w=map[i+j*W]*(1-.045*d*d);
        peak=Math.max(peak,w);
        offset+=d*w; total+=w;
      }
      return {x,y,dx,dy,peak,clutter,shift:offset/Math.max(.1,total)};
    });
    const sectors=[];
    for (let start=compact?52:12;start<(compact?292:252);start+=40) {
      let sum=0;
      for (let i=start;i<start+40;i++) sum+=path[i].peak;
      sectors.push(sum/40);
    }
    const quality=sectors.reduce((a,b)=>a+b,0)/sectors.length;
    // A busy background may support many arbitrary arcs. Require a narrow
    // ridge with much less energy on either side of the proposed wire.
    const clutter=path.slice(12,252).reduce((a,p)=>a+p.clutter,0)/240;
    if (compact && (quality<.81 || Math.min(...sectors)<.58)) return null;
    if (quality<.71 || Math.min(...sectors)<.40 || clutter>.18) return null;
    let first=0,last=252;
    while (first<32 && path[first].peak<.28) first++;
    for (let i=252;i<(compact?348:309);i++) {
      if (path[i].peak>.31) last=i;
      if (i-last>4) break;
    }
    if (compact) {
      const mid=Math.round(cx+drift)+W*Math.round(cy+ry);
      if (last<290 || gray[mid]>70) return null;
      first=0;
    }
    if (first>26) return null;
    const line=path.slice(first,last+1).map((p,i,all)=>{
      let sum=0,n=0;
      for (let j=Math.max(0,i-3);j<=Math.min(all.length-1,i+3);j++) {
        sum+=all[j].shift;n++;
      }
      return [p.x+p.dx*sum/n,p.y+p.dy*sum/n];
    });
    // A nonreflective clasp can interrupt a few pixels of the top arc.
    // Bridge a short gap only with a corroborating landmark on its inside.
    const [x,y]=line[0];
    if (first>2 && x>X && Math.hypot(x-X,y-Y)<9) {
      for (let i=1;i<=8;i++) line.unshift([x+(X-x)*i/8,y+(Y-y)*i/8]);
    }
    return line;
  }

  // The reflective arc on a thick ring often stops short of the actual
  // piercing. A small contact shadow enclosed by skin can anchor its post.
  function clasp(base,line,side,s) {
    const [x,y]=line[0];
    const read=(u,v)=>{
      const i=Math.round(x-side*s*u),j=Math.round(y+s*v);
      if (i<0 || j<0 || i>=base.width || j>=base.height) return 0;
      return base.data[4*(j*base.width+i)+1];
    };
    for (let u=8;u>=-3;u--) {
      let sum=0,n=0;
      for (let v=-9;v<=4;v++) {
        const rim=Math.min(read(u+4,v),read(u,v-7),read(u,v+7));
        if (rim<65 || read(u,v)>rim*.61) continue;
        sum+=v; n++;
      }
      if (n<2) continue;
      const drop=sum/n;
      for (let i=0;i<72;i++) {
        const f=(1-i/72)**2;
        line[i][0]-=f*side*u*s;
        line[i][1]+=f*drop*s;
      }
      break;
    }
  }

  // The pin can bend upward through the lobe while the fitted ellipse is
  // already horizontal. Look for a short, narrow contact shadow flanked by
  // skin, then follow the metal's upper edge just where it exits the skin.
  // Keep these samples separate from the wire so they cannot move the pin.
  function post(base,line,side,s,compact) {
    const [x,y]=line[0],extra=[];
    const read=(u,v)=>{
      const i=Math.round(x+side*u*s),j=Math.round(y+v*s);
      if (i<0 || j<0 || i>=base.width || j>=base.height) return null;
      const k=4*(i+j*base.width);
      return {i,j,g:base.data[k+1],warm:base.data[k]-base.data[k+1]};
    };
    const skin=p=>p && p.warm>14 && p.g>40;
    if (!compact) {
      const seam=[];
      let prev=0;
      for (let v=-1;v>=-10;v--) {
        let best;
        for (let u=-2;u<=2;u++) {
          if (Math.abs(u-prev)>1) continue;
          const a=read(u-3,v),b=read(u+3,v),p=read(u,v);
          if (!skin(a) || !skin(b) || !p) continue;
          const rim=Math.min(a.g,b.g);
          if (p.g<rim*.81 && rim-p.g>17 && (!best || p.g<best.g)) best={...p,u};
        }
        if (best) { seam.push(best);prev=best.u; }
        else if (v<=-3) break;
      }
      // Reject a crease continuing up the ear, or isolated skin texture.
      if (seam.length<3 || seam[seam.length-1].j<=Math.round(y-10*s)) return extra;
      extra.push(...seam);
    }
    for (let u=0;u<=12;u+=.5) {
      for (let v=-4;v<=3;v++) {
        const above=read(u,v-4),p=read(u,v),below=read(u,v+3);
        if (!skin(above) || !p || !below) continue;
        const edge=compact
          ? above.g-p.g>24 && above.g-below.g>32
          : p.g-above.g>24 && p.g-below.g>32 && above.warm-p.warm>8;
        // Do not pick up an unrelated glint or shadow detached from the arc.
        if (!edge || !line.some(([a,b])=>(a-p.i)**2+(b-p.j)**2<=((compact?7:5)*s)**2)) continue;
        extra.push(p);
        break;
      }
    }
    return extra;
  }

  function find(base,point,faceWidth) {
    if (!point || Math.abs(point.side)!==1 || faceWidth<145 || !Number.isFinite(point.x+point.y) ||
        point.x<0 || point.y<0 || point.x>=base.width || point.y+faceWidth*.24>=base.height) return null;
    const scale=faceWidth/300,side=point.side;
    let compact=false,path;
    for (const small of [false,true]) {
      const {strength,count,gray}=ridges(base,point,scale,side,small);
      if (count<100) continue;
      const shape=fit(strength,small);
      path=shape && trace(strength,shape,small,gray);
      if (path) { compact=small;break; }
    }
    if (!path) return null;
    const line=path.map(([x,y])=>[point.x+side*(x-X)*scale,point.y+(y-Y)*scale]);
    if (compact) clasp(base,line,side,scale);
    const extra=post(base,line,side,scale,compact);
    const radius=Math.max(2,(compact?5.9:4.5)*scale);
    const left=Math.max(0,Math.floor(Math.min(...line.map(p=>p[0]))-radius));
    const top=Math.max(0,Math.floor(Math.min(...line.map(p=>p[1]),...extra.map(p=>p.j))-radius));
    const w=Math.min(base.width,Math.ceil(Math.max(...line.map(p=>p[0]))+radius+1))-left;
    const h=Math.min(base.height,Math.ceil(Math.max(...line.map(p=>p[1]))+radius+1))-top;
    const bits=new Uint8Array(w*h);
    function paint(x,y,r) {
      for (let j=Math.max(top,Math.ceil(y-r));j<=Math.min(top+h-1,y+r);j++)
        for (let i=Math.max(left,Math.ceil(x-r));i<=Math.min(left+w-1,x+r);i++)
          if ((i-x)**2+(j-y)**2<=r**2) bits[i-left+(j-top)*w]=1;
    }
    for (const [x,y] of line) {
      const d=Math.min(Math.hypot(x-line[0][0],y-line[0][1]),
        Math.hypot(x-line[line.length-1][0],y-line[line.length-1][1]));
      const r=Math.min(radius,(compact ? .87:.59)*radius+.18*d);
      paint(x,y,r);
    }
    for (const p of extra) paint(p.i,p.j,Math.max(1,1.8*scale));
    return {view:{x:left,y:top,w,h,step:1},bits,pin:{x:line[0][0],y:line[0][1]}};
  }
  if (typeof module==='object' && module.exports) module.exports={find};
  else root.TryHoop=Object.freeze({find});
})(globalThis);
