'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const hoop=require('../studio/hoop.js');
const removal=require('../studio/removal.js');
const engine=require('../studio/engine.js');
const fit=require('../studio/fit.js');

function raster(width,height,fn) {
  const data=new Uint8ClampedArray(width*height*4);
  for (let y=0,k=0;y<height;y++) for (let x=0;x<width;x++,k+=4) data.set(fn(x,y),k);
  return {width,height,data};
}
const skin=[142,86,65,255];
const gray=l=>[l,l,l,255];
const empty=[0,0,0,0];

function scene(side,scale,rx,ry,drift,end=4.4) {
  const size=Math.round(334*scale);
  const point={x:size/2,y:Math.round(95*scale),side};
  const center=[point.x-6*scale*side,point.y+3*scale];
  const path=Array.from({length:601},(_,i)=>{
    const t=end*i/600,dy=1-Math.cos(t);
    return [center[0]+side*scale*(rx*Math.sin(t)+dy*drift),center[1]+scale*ry*dy];
  });
  const base=raster(size,size,(x,y)=>x*side<side*point.x-6*scale && y<point.y+ry*scale*.78 ?
    skin:gray(92+14*Math.cos(x*.08)+4*Math.sin(y*.14)));
  for (const [x,y] of path) {
    const r=scale*1.65;
    for (let i=Math.ceil(x-r);i<=x+r;i++) for (let j=Math.ceil(y-r);j<=y+r;j++) {
      if (Math.hypot(x-i,y-j)<r) base.data.set(gray(247),4*(j*size+i));
    }
  }
  return {base,point,center,path};
}

test('Trace a tilted open wire up to the cheek at different face scales and orientations',()=>{
  for (const [side,scale,rx,ry,drift] of [[1,1,44,65,5],[-1,.68,33,58,-4],[-1,1.8,48,77,6]]) {
    const {base,point,center,path}=scene(side,scale,rx,ry,drift);
    const before=base.data.slice();
    const result=removal.detect(base,[point],scale*300);
    assert.ok(result);
    const {x,y,width,height,data}=result.mask;
    const marked=(u,v)=>{
      const i=Math.round(u)-x,j=Math.round(v)-y;
      return i>=0 && i<width && j>=0 && j<height && data[i+j*width];
    };
    assert.ok(path.filter(p=>marked(...p)).length>path.length*.96);
    assert.ok(!marked(center[0],center[1]+ry*scale),'center of the hoop stays open');
    assert.ok(!marked(center[0]-rx*.6*side*scale,center[1]+ry*.25*scale),'hidden arc stays unpainted');
    const output=engine.render(base,[],result.mask);
    assert.equal(engine.verify(base,output,output.allowed).changedOutside,0);
    assert.deepEqual(before,base.data);
  }
});

test('Short arcs, high-frequency texture, profile edges and cropped lobes are insufficient',()=>{
  const {base,point}=scene(1,1,45,70,3,2.4);
  assert.equal(hoop.find(base,point,300),null);
  const busy=raster(334,334,(x,y)=>gray((x*87+y*51+x*y)%241));
  const edge=raster(334,334,(x,y)=>x<y*.2+160?skin:gray(15));
  for (const image of [busy,edge]) assert.equal(hoop.find(image,point,300),null);
  assert.equal(hoop.find(base,{...point,y:318},300),null);
});

test('A short shadow above a bright hoop post is removed without following a skin fold',()=>{
  for (const [side,s,depth] of [[1,1,7],[-1,2,7],[1,1,15],[1,1,2]]) {
    const {base,point,center}=scene(side,s,44,65,5);
    const [cx,cy]=center;
    for (let j=-16*s;j<0;j++) for (let i=-8*s;i<=14*s;i++) {
      const u=i/s,v=j/s;
      let color=skin;
      if (Math.abs(u)<1 && v>=-depth && v<=-2) color=[101,47,39,255];
      if (u>0 && u<10 && Math.abs(v+3-.3*u)<.6) color=gray(192);
      if (u>=10 && v>=-1) color=gray(200);
      base.data.set(color,4*(cx+i*side+(cy+j)*base.width));
    }
    const {bits,view}=hoop.find(base,point,300*s);
    const active=(u,v)=>{
      const x=cx+side*u*s-view.x,y=cy+v*s-view.y;
      return y>=0 && y<view.h && !!bits[x+y*view.w];
    };
    assert.equal(active(0,-6),depth===7);
    assert.ok(active(3,-2));
    assert.ok(!active(4,-6) && !active(-4,-6) && !active(0,-10));
  }
});

test('A thick warm loop on hair is supported by both flanks and a dark opening',()=>{
  const point={x:114,y:84,side:-1};
  const loop=raster(210,210,(x,y)=>{
    const u=(x-110)/19,v=(y-122)/27;
    if (Math.abs(Math.hypot(u,v)-1)<.14 && (x<110 || y>103)) return [171,83,51,255];
    return y<=102 ? skin:gray(15);
  });
  const hit=hoop.find(loop,point,300);
  assert.ok(hit);
  const active=(x,y)=>hit.bits[(y-hit.view.y)*hit.view.w+x-hit.view.x];
  assert.ok(active(91,122) && active(129,122) && active(110,149));
  assert.equal(active(110,121),0);
  // The dark upper lip of a copper clasp lies above the fitted highlight.
  for (let y=92;y<98;y++) for (let x=100;x<=106;x++) {
    loop.data.set([133,48,31,255],4*(x+y*loop.width));
  }
  const {view,bits}=hoop.find(loop,point,300);
  const covered=(x,y)=>bits[x-view.x+(y-view.y)*view.w];
  assert.equal(covered(101,92),1);
  assert.equal(covered(101,89),0);
  assert.equal(covered(110,121),0);
});

test('Only a verified free hook leg disappears from the posed copy',()=>{
  const image=raster(80,260,(x,y)=>{
    const back=x>=18 && x<=22 && y>=10 && y<92;
    const front=x>=57 && x<=62 && y>=10 && y<=114;
    return back || front || (y<=12 && x>=18 && x<=62) || y>114 ? gray(234):empty;
  });
  const base=raster(120,120,()=>skin);
  const layer={image,x:40,y:40,scale:.5,widthScale:1,angle:0,anchorX:40,anchorY:6};
  assert.ok(fit.shape(layer).hook);
  const posed=fit.hideBack(base,layer,-1);
  const back=4*(20+60*80)+3;
  assert.equal(posed.data[back],0);
  assert.equal(posed.data[back+4*40],255);
  assert.equal(image.data[back],255);
  assert.equal(fit.hideBack(base,{...layer,anchorY:66},1),image);
});

test('Hoop perspective and partial cheek coverage are specific to a pose and do not alter the cutout',()=>{
  const image=raster(100,100,(x,y)=>Math.abs(Math.hypot(x-50,y-50)-46)<4 ? gray(210):empty);
  const product={image,ratio:.145,anchorX:50,anchorY:4};
  const original=image.data.slice();
  const base=raster(300,300,(x,y)=>y<146 ? skin:gray(97));
  const point={x:150,y:100,faceWidth:200,side:1,yaw:0};
  const {widthScale}=fit.estimate(base,point,product);
  assert.ok(widthScale>=.60 && widthScale<.8);
  for (const mirror of [false,true]) {
    const layer={...product,x:150,y:100,angle:0,widthScale,scale:1,mirror};
    const posed=fit.hideBack(base,layer,1);
    assert.notEqual(posed,image);
    assert.equal(fit.hideBack(base,layer,1),posed);
    const inside=4*((mirror?90:10)+2600)+3, outside=4*((mirror?10:90)+2600)+3;
    assert.equal(image.data[inside],255);
    assert.equal(posed.data[inside],0);
    assert.equal(posed.data[outside],255);
    assert.equal(posed.data[inside+4800*4],255);
    assert.equal(fit.hideBack(base,{...layer,y:161},1),image);
    assert.equal(fit.hideBack(base,{...layer,anchorY:50},1),image);
  }
  assert.deepEqual(image.data,original);
});
