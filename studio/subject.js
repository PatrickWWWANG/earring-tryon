// Identify a single style or a matching pair before measuring and splitting it.
(function (root) {
  'use strict';

  function components({width: w, height: h, data}) {
    const n = w * h;
    // Ignore very faint bridges between the jewelry and the background.
    const labels = new Uint16Array(n);
    let visible = 0;
    for (let p = 0; p < n; p++) if (data[4*p+3] >= 48) visible++;
    const queue = new Uint32Array(visible);
    const parts = [];
    let tail = 0, id = 0;
    function visit(p) {
      if (labels[p] || data[4*p+3] < 48) return;
      labels[p] = id;
      queue[tail++] = p;
    }
    for (let seed = 0; seed < n; seed++) {
      if (labels[seed] || data[4*seed+3] < 48) continue;
      // Bound memory and comparison work on noisy or adversarial images.
      if (++id > 8192 || parts.length >= 256) return null;
      tail = 0;
      visit(seed);
      let x0=w, y0=h, x1=0, y1=0, mass=0;
      for (let j=0; j<tail; j++) {
        const p=queue[j], x=p%w, y=(p-x)/w;
        x0=Math.min(x0,x); x1=Math.max(x1,x+1);
        y0=Math.min(y0,y); y1=Math.max(y1,y+1);
        mass+=data[4*p+3];
        for (let row=p<w?p:p-w;row<=p+w && row<n;row+=w) {
          if (x) visit(row-1);
          if (row!==p) visit(row);
          if (x<w-1) visit(row+1);
        }
      }
      if (mass < 3*255) continue;
      const cx=(x0+x1)/2, cy=(y0+y1)/2;
      const rank=mass/(1+6*((cx/w-.5)**2+(cy/h-.5)**2));
      parts.push({id,x0,x1,y0,y1,cx,cy,width:x1-x0,height:y1-y0,mass,rank});
    }
    if (!parts.length) return null;
    parts.sort((a,b)=>b.rank-a.rank);
    return {labels,parts};
  }

  const ratio=(a,b)=>Math.min(a,b)/Math.max(a,b);
  function aligned(a,b) {
    return ratio(a.mass,b.mass)>.26 && ratio(a.height,b.height)>.58 &&
      ratio(a.width,b.width)>.33 && Math.abs(a.cy-b.cy)<.31*Math.max(a.height,b.height) &&
      Math.abs(a.cx-b.cx)>.72*Math.max(a.width,b.width);
  }

  // A third piece in a flat lay may outweigh either stud. Only suppress it
  // when the central two agree in size, position, fill and surface color.
  // Keep rejecting three plausible peers on a row.
  function distinctPair(anchors, other, labels, w, h, data) {
    if (anchors.length !== 2) return false;
    const [a,b] = anchors;
    if (ratio(a.width,b.width)<.77 || ratio(a.height,b.height)<.77 ||
        ratio(a.mass,b.mass)<.75 || Math.abs(a.cy-b.cy)>.16*Math.max(a.height,b.height) ||
        Math.abs((a.cx+b.cx)/2-w/2)>.14*w || Math.abs((a.cy+b.cy)/2-h/2)>.17*h ||
        Math.abs(other.cy-(a.cy+b.cy)/2)<.85*Math.max(a.height,b.height) ||
        Math.hypot(other.cx/w-.5,other.cy/h-.5)<.36) return false;
    function color(part) {
      let r=0,g=0,b=0,n=0;
      const step=Math.max(1, Math.floor(Math.min(part.width,part.height)/64));
      for (let y=part.y0;y<part.y1;y+=step) for (let x=part.x0;x<part.x1;x+=step) {
        const p=y*w+x;
        if (labels[p]!==part.id || data[4*p+3]<160) continue;
        r+=data[4*p]; g+=data[4*p+1]; b+=data[4*p+2]; n++;
      }
      return n>=16 ? [r/n,g/n,b/n] : null;
    }
    const u=color(a), v=color(b), t=color(other);
    if (!u || !v || !t) return false;
    const distance=(l,r)=>Math.hypot(l[0]-r[0],l[1]-r[1],l[2]-r[2]);
    return distance(u,v)<38 && Math.min(distance(u,t),distance(v,t))>65;
  }

  // Retain disconnected clasps, chain links and pendants. A vertical gap is
  // common, but a distant side prop should not change the mounting point.
  function attached(a,b,w,h) {
    const dx=Math.max(0,a.x0-b.x1,b.x0-a.x1);
    const dy=Math.max(0,a.y0-b.y1,b.y0-a.y1);
    return (dx<.035*w && dy<.055*h) || (dx<.012*w && dy<.22*h);
  }

  // Mutate only the working copy owned by isolate(). Record exclusions in
  // its compact editor format so reopening and undo replay the same pixels.
  function select(cut, inferred) {
    const {width:w,height:h,data}=cut;
    if (Math.min(w,h)<64) return null;
    const groups=components(cut);
    if (!groups) return {review:true};
    const {labels,parts}=groups;
    const main=parts[0], mates=parts.slice(1).filter(b=>aligned(main,b));
    // Multiple lines may hang from a common bar. Let the full silhouette
    // and split checks decide, without throwing any strands away.
    if (mates.length>1) return {review:true};
    const anchors=mates.length ? [main,mates[0]] : [main];
    const keep=new Set(anchors);
    const props=new Set();
    for (const b of parts) {
      if (!keep.has(b) && b.mass>.35*main.mass &&
          distinctPair(anchors,b,labels,w,h,data)) props.add(b);
    }
    // Tiny highlights inside the discarded object are often disconnected
    // from its rim. Do not let the loose-drop rule attach them to a stud.
    for (const prop of [...props]) {
      for (const b of parts) {
        if (!keep.has(b) && b.cx>=prop.x0 && b.cx<=prop.x1 &&
            b.cy>=prop.y0 && b.cy<=prop.y1) props.add(b);
      }
    }
    // On a mixed display, detached flecks of cast shadow can sit inside
    // a stud's bounds. Keep a repeated detail on both studs, any loose
    // pendant below the body and anything joined to the main contour.
    if (inferred && props.size && anchors.every(a=>ratio(a.width,a.height)>.75)) {
      for (const b of parts) {
        if (keep.has(b) || b.mass>main.mass*.008) continue;
        const a=anchors.find(s=>b.x0>=s.x0 && b.x1<=s.x1 && b.y0>=s.y0 && b.y1<=s.y1);
        if (!a) continue;
        const mate=a===main ? anchors[1] : main;
        const dx=b.cx-a.cx, dy=b.cy-a.cy;
        if (!parts.some(p=>!keep.has(p) && Math.abs(p.cx-mate.cx-dx)<.06*a.width &&
            Math.abs(p.cy-mate.cy-dy)<.06*a.height)) props.add(b);
      }
    }
    const clipped=b=>b.x0<=1 || b.x1>=w-1 || b.y0<=1 || b.y1>=h-1;
    let review=anchors.some(clipped);
    for (const a of keep) {
      for (const b of parts) {
        if (keep.has(b) || props.has(b) || (clipped(b) && b.mass>.035*main.mass)) continue;
        if (attached(a,b,w,h)) {
          if (b.mass>.01*main.mass && Math.max(a.y0-b.y1,b.y0-a.y1)>.07*h) review=true;
          keep.add(b);
        }
      }
    }
    let lost=0;
    for (const b of parts) {
      if (keep.has(b)) continue;
      // Comparable, detached objects with no safe pairing are ambiguous.
      if (b.mass>.35*main.mass && !clipped(b) && !props.has(b)) return {reject:true};
      lost+=b.mass;
    }
    if (lost>main.mass*.08) review=true;
    if (!inferred && !lost) return review ? {review} : null;
    const retained=new Uint8Array(parts.reduce((n,b)=>Math.max(n,b.id),0)+1);
    for (const b of keep) retained[b.id]=1;
    let mask=null, removed=0;
    for (let p=0;p<labels.length;p++) {
      if (!data[4*p+3] || retained[labels[p]]) continue;
      const x=p%w, y=(p-x)/w;
      // Preserve the soft fringe even when it lies below the core threshold.
      if (!labels[p]) {
        let near=false;
        for (let j=Math.max(0,y-3);!near && j<=Math.min(h-1,y+3);j++) {
          for (let k=Math.max(0,x-3);k<=Math.min(w-1,x+3);k++) {
            if (retained[labels[j*w+k]]) { near=true; break; }
          }
        }
        if (near) continue;
      }
      if (!mask) mask=new Uint8Array(Math.ceil(w*h/8));
      mask[p>>3]|=1<<(p&7);
      data[4*p+3]=0;
      removed++;
    }
    return {mask,removed,review};
  }

  // A centered drop whose top starts unusually low may be missing its stud.
  // Limit the second inference to a small region, with room above the mount.
  function retry(cut) {
    if (!cut || cut.splitX) return null;
    const {width:w,height:h,bounds:b}=cut;
    if (b.width>w*.62 || b.height>h*.62 || b.y<h*.28 || b.y<h-b.y-b.height ||
        Math.abs(b.x+b.width/2-w/2)>w*.18 || b.height<24) return null;
    const x=Math.max(0,Math.floor(b.x-.32*b.width)), y=Math.max(0,Math.floor(b.y-.58*b.height));
    const width=Math.min(w,Math.ceil(b.x+1.32*b.width))-x;
    const height=Math.min(h,Math.ceil(b.y+1.16*b.height))-y;
    return width*height<w*h*.65 ? {x,y,width,height} : null;
  }

  // Keep the original if the closer view loses an endpoint, captures a prop,
  // touches a crop border, or invents a second item.
  function improves(first,second,crop) {
    if (!second || second.splitX || second.review) return false;
    const a=first.bounds, b=second.bounds;
    if (b.y>=a.y-.08*a.height || b.y<=crop.y+1 || b.x<=crop.x+1 ||
        b.x+b.width>=crop.x+crop.width-1 || b.y+b.height>=crop.y+crop.height-1 ||
        b.width>1.18*a.width || Math.abs(a.y+a.height-b.y-b.height)>.05*a.height) return false;
    let mass=0, kept=0, added=0, sumX=0;
    for (let p=0;p<first.width*first.height;p++) {
      const old=first.data[4*p+3], next=second.data[4*p+3];
      mass+=old;
      kept+=Math.min(old,next);
      if (next && p<a.y*first.width) {
        added+=next;
        sumX+=next*(p%first.width);
      }
    }
    return kept>.89*mass && added>.025*mass && added<.8*mass &&
      Math.abs(sumX/added-a.x-a.width/2)<.23*a.width;
  }

  const api={select,retry,improves};
  if (typeof module==='object' && module.exports) module.exports=api;
  root.TrySubject=api;
})(globalThis);
