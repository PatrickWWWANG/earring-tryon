'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const { clamp, notify, makeCanvas, range } = Studio;
  const press = (button, value) => button.setAttribute('aria-pressed',String(value));
  const tick = () => new Promise(resolve => setTimeout(resolve, 18));
  const mobile = matchMedia('(max-width:760px)');
  const basePath = 'studio/assets/';
  const styles = [];
  const history = [], future = [];
  const overlay = document.createElement('canvas');
  const adjusted = new WeakMap();
  let base, preview, state, comparison = false, busy = false;
  let locating = null, segmenting = null;
  let retrying = null;
  let panel = 'styles', brush = 'repair', erasing = false;
  let applying = null, hover = null, pending = false, drag = null, slider = null;
  let paintCache = {}, prepared, covered, protectedArea, zone;
  let lamaJob = null, lamaCache = null, lamaError = '';
  let modelStorage = null, storageRequest = 0, clearingModel = false;
  let measuring = null, tapIntent = null, reposition = false, coverage = false;
  const brushes = {
    repair:'这里暂时隐藏新耳饰。涂抹旧饰进行修补，用「恢复」擦掉修补。打开「显示笔迹」查看自动和手动范围。',
    hide:'涂出挡在耳饰前的头发或耳垂。用「恢复」让耳饰重新露出。',
    protect:'涂出必须保留的区域。新耳饰或修补笔迹一旦与这里重叠，将无法导出。',
    zone:'如需限制试戴范围，请涂满耳饰和修补可以出现的区域。留空则只按耳饰轮廓和修补笔迹校验。'
  };
  const canvas = $('portrait');
  const selected = () => state.items[state.active];
  const inBounds = p => p.x >= 0 && p.x < base.width && p.y >= 0 && p.y < base.height;
  const restoring = () => panel === 'retouch' && brush === 'repair';

  async function task(label, fn) {
    if (busy) return;
    stopLama();
    busy = true;
    $('busy').hidden = false;
    $('busy').querySelector('span').textContent = label;
    document.querySelector('main').inert = document.querySelector('header').inert = true;
    $('export').disabled = true;
    try {
      await tick();
      await fn();
    } catch (error) {
      console.error(error);
      notify(/[\u4e00-\u9fff]/.test(error.message) ? error.message : '暂时无法完成操作，请重试或换一张小图。');
    } finally {
      busy = false;
      $('busy').hidden = true;
      document.querySelector('main').inert = document.querySelector('header').inert = false;
      if (base) sync();
    }
  }

  function imageAt(src) {
    return new Promise((resolve,reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(Error('无法读取图片，请尝试 JPG、PNG 或 WebP 格式。'));
      image.src = src;
    });
  }

  function canvasFor(width, height) {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d',{willReadFrequently:true,colorSpace:'srgb'});
    if (!ctx || c.width !== width || c.height !== height) throw Error('画布空间不足，请换一张小图。');
    return ctx;
  }

  // Portrait pixels are captured once at the browser's oriented, decoded size.
  // Only the product input and the interactive preview have a size cap.
  function readImage(image, isProduct) {
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h) throw Error('图片内容为空。');
    if (!isProduct && w*h > 25000000) throw Error('请选择不超过 2500 万像素的人像，原图不会自动缩小。');
    const factor = isProduct ? Math.min(1,1800/Math.max(w,h)) : 1;
    const width = Math.max(1,Math.round(w*factor)), height = Math.max(1,Math.round(h*factor));
    const ctx = canvasFor(width,height);
    try {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image,0,0,width,height);
      const pixels = ctx.getImageData(0,0,width,height);
      if (!isProduct) {
        for (let i=3;i<pixels.data.length;i+=4) {
          if (pixels.data[i] !== 255) throw Error('请选用无透明区域的人像，图片过大时可尝试较小的 JPG。');
        }
      }
      return pixels;
    } finally {
      ctx.canvas.width = ctx.canvas.height = 0;
    }
  }

  async function readFile(file, product) {
    if (file.type === 'image/svg+xml' || /\.svgz?$/i.test(file.name))
      throw Error('请使用 JPG、PNG 或 WebP 等格式的照片。');
    const url = URL.createObjectURL(file);
    try { return readImage(await imageAt(url),product); }
    finally { URL.revokeObjectURL(url); }
  }

  // Coordinates in the local collection atlas. Each pin is separate from the
  // visual center. The last number is the estimated length relative to a face.
  async function collection() {
    const sheet = await imageAt(basePath+'collection.webp');
    const specs = [
      ['珍珠水滴',161,6,214,499,269,101,.195],
      ['鎏金耳圈',603,42,316,414,760,115,.168],
      ['翡翠方坠',1136,31,255,456,1265,107,.19],
      ['单钻耳钉',131,628,275,267,270,761,.047],
      ['星芒流苏',688,504,158,510,766,571,.302],
      ['山茶花',1063,554,403,381,1264,761,.132]
    ];
    for (const [name,x,y,w,h,ax,ay,ratio] of specs) {
      const ctx = canvasFor(w,h);
      ctx.drawImage(sheet,x,y,w,h,0,0,w,h);
      // The hoop's fastening goes behind the lobe.
      if (name === '鎏金耳圈') ctx.clearRect(796-x,0,w,150-y);
      const design = {name,ratio,image:ctx.getImageData(0,0,w,h),anchorX:ax-x,anchorY:ay-y};
      const button = document.createElement('button');
      button.innerHTML = '<span>'+name+'</span>'+icon('check');
      button.prepend(ctx.canvas);
      button.onclick = () => choose(design);
      button.setAttribute('aria-pressed','false');
      design.button = button;
      styles.push(design);
      $('gallery').appendChild(button);
    }
  }

  function initialItem(design, point=null) {
    return {design,point,size:100,angle:0,light:100,warmth:0,mirror:false,perspective:100,autoFit:true};
  }

  function fitPiece(item) {
    if (!item.point || !item.autoFit || !window.TryFit) return;
    const point={...item.point,faceWidth:state.faceWidth,mirror:item.mirror};
    const fit=TryFit.estimate(base,point,item.design);
    item.finish=TryFit.finish(base,point,item.design,fit);
    item.light=fit.light;
    item.angle=fit.angle;
    item.warmth=fit.warmth;
    item.perspective=Math.round(fit.widthScale*100);
  }

  function portrait(pixels,demo=false) {
    stopLama();
    lamaCache=null;
    const {width,height} = pixels;
    const surface = makeCanvas(pixels);
    const factor = Math.min(1,2200/Math.max(width,height));
    let small = surface;
    if (factor < 1) {
      const ctx = canvasFor(Math.max(1,Math.round(width*factor)),Math.max(1,Math.round(height*factor)));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(surface,0,0,ctx.canvas.width,ctx.canvas.height);
      surface.width = surface.height = 0;
      small = ctx.canvas;
    }
    if (preview) preview.width = preview.height = 0;
    preview = small;
    proofs.length = 0;
    base = pixels;
    locating = null;
    const design = demo || !state ? styles[0] : currentStyle();
    const first = initialItem(design, demo ? {x:896,y:559} : null);
    state = {items:[first],active:0,repair:[],hide:[],protect:[],zone:[],linked:false,ppm:null,
      custom:state?.custom || null,unresolved:demo ? null : state?.unresolved || null,demo,
      faceWidth:null,oldMask:null,oldChecked:false,cleanOld:false};
    history.length = future.length = 0;
    pending = reposition = comparison = false;
    hover = applying = drag = slider = null;
    paintCache = {};
    prepared = covered = protectedArea = zone = null;
    coverage = false;
    measuring = tapIntent = null;
    TryBox.clear();
    $('showBrush').checked = false;
    panel = 'styles';
    view.fit(width,height);
    window.scrollTo(0,0);
    refreshModelStorage();
    if (!demo) autoPlace();
    else { stopCutout(); fitPiece(first); }
  }

  function snapshot() {
    return {...state,items:state.items.map(item=>({...item}))};
  }
  function remember(previous=snapshot()) {
    future.length = 0;
    history.push(previous);
    if (history.length > 45) history.shift();
    // Avoid retaining an unbounded number of large, previous product cutouts.
    const unique = new Set();
    for (let i=history.length-1;i>=0;i--) {
      history[i].items.forEach(item=>{if (item.design.source) unique.add(item.design.source);});
      if (history[i].unresolved) unique.add(history[i].unresolved);
      if (unique.size>3) {history.splice(0,i+1); break;}
    }
  }
  function recall(from,to) {
    if (!from.length || busy) return;
    stopLama();
    const next = from[from.length-1];
    locating=null;
    stopCutout();
    measuring = null;
    coverage = false;
    const changed = Object.keys(brushes).find(id => next[id] !== state[id]);
    if (changed) {
      brush = changed;
      panel = 'retouch';
    }
    to.push(snapshot());
    state = from.pop();
    pending = reposition = comparison = false;
    slider = applying = drag = null;
    sync();
  }

  function jewelry() {
    if (state.unresolved) return [];
    // The atlas was sized on the demo face, which spans 58.4% of that photo.
    const unit = state.faceWidth ? state.faceWidth/.584
      : Math.min(base.width,base.height)*(state.demo ? 1 : .72);
    return state.items.filter(item=>item.point).map(item => {
      const {image,anchorX,anchorY,ratio} = item.design;
      const length = ratio*unit;
      const factor = state.ppm && item.design.lengthMm
        ? state.ppm * item.design.lengthMm / Math.max(1,image.height-anchorY)
        : length / image.height;
      const layer={image:TryFit.appearance(image,item.finish),anchorX,anchorY,scale:factor*item.size/100,widthScale:item.perspective/100,warmth:item.warmth,
        x:item.point.x, y:item.point.y, angle:item.angle,mirror:item.mirror, brightness:item.light/100};
      if (item.autoFit && item.design.source) {
        layer.image=TryFit.hideBack(base,layer,item.point.side);
      }
      return layer;
    });
  }

  function sprite(layer) {
    const {image,brightness,warmth} = layer;
    const step = TryEngine.previewStep(layer);
    const last = adjusted.get(image);
    if (last && last.brightness === brightness && last.warmth === warmth && last.step === step)
      return last.surface;
    const surface = makeCanvas(TryEngine.preview(layer));
    adjusted.set(image,{surface,brightness,warmth,step});
    return surface;
  }

  // At rest, blend the small ear tiles in the same color space and on the
  // same source grid as export. Do not repeat the work during pan or zoom.
  // Keep a bounded cache independent of history and the number of products.
  const proofs = [];
  function proofTiles(pieces) {
    if (drag || applying || slider || coverage || !pieces.length) return null;
    const tiles = pieces.map((piece,i)=>{
      const last = proofs[i];
      if (last && last.base===base && last.prepared===prepared && last.covered===covered &&
          Object.keys(piece).every(k=>piece[k]===last.piece[k])) return last.tile;
      const pixels=TryEngine.proof(base,piece,prepared?.patch,covered?.mask);
      const tile=pixels ? {x:pixels.x,y:pixels.y,surface:makeCanvas(pixels)} : null;
      proofs[i]={piece,base,prepared,covered,tile};
      return tile;
    });
    proofs.length=pieces.length;
    if (tiles.some(tile=>!tile)) return null;
    const [a,b]=tiles;
    if (b && a.x+a.surface.width>b.x && b.x+b.surface.width>a.x &&
        a.y+a.surface.height>b.y && b.y+b.surface.height>a.y) return null;
    return tiles;
  }

  function path(ctx,stroke,color) {
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.lineWidth = stroke.radius*2;
    ctx.beginPath();
    const first = stroke.points[0];
    if (stroke.points.length === 1) {
      ctx.arc(first.x,first.y,stroke.radius,0,Math.PI*2);
      ctx.fill();
    } else {
      ctx.moveTo(first.x,first.y);
      for (let i=1;i<stroke.points.length;i++) ctx.lineTo(stroke.points[i].x,stroke.points[i].y);
      ctx.stroke();
    }
  }

  // Replay vector strokes into a local crop, so zoom never changes brush coverage.
  // Preview and export share the same masks and never infer one from the result.
  function buildMask(strokes,color='#efb13d',seed=null) {
    if (!strokes.length && !seed) return null;
    let x=base.width, y=base.height, right=0, bottom=0;
    if (seed) {
      x=seed.x;
      y=seed.y;
      right=x+seed.width;
      bottom=y+seed.height;
    }
    for (const {points,radius,erase} of strokes) {
      if (erase) continue;
      for (const p of points) {
        x = Math.min(x,Math.floor(p.x-radius-1));
        y = Math.min(y,Math.floor(p.y-radius-1));
        right = Math.max(right,Math.ceil(p.x+radius+1));
        bottom = Math.max(bottom,Math.ceil(p.y+radius+1));
      }
    }
    x=Math.max(x,0);
    y=Math.max(y,0);
    const width=Math.min(right,base.width)-x, height=Math.min(bottom,base.height)-y;
    if (width<=0 || height<=0) return null;
    const ctx=canvasFor(width,height);
    // The detected mask is the first repair layer. A Restore stroke can
    // subtract from it just like a manual stroke without touching the source.
    if (seed) {
      const layer=ctx.createImageData(seed.width,seed.height);
      for (let p=0,i=0;p<seed.data.length;p++,i+=4) {
        if (!seed.data[p]) continue;
        layer.data[i]=239;
        layer.data[i+1]=177;
        layer.data[i+2]=61;
        layer.data[i+3]=seed.data[p];
      }
      ctx.putImageData(layer,seed.x-x,seed.y-y);
    }
    ctx.translate(-x,-y);
    for (const stroke of strokes) {
      ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
      path(ctx,stroke,color);
    }
    const rgba = ctx.getImageData(0,0,width,height).data;
    const data = new Uint8Array(width*height);
    let used=0;
    for (let i=0;i<data.length;i++) {
      data[i]=rgba[i*4+3];
      if (data[i]) used++;
    }
    if (!used) return null;
    return {mask:{x,y,width,height,data,pins:seed?.pins},surface:ctx.canvas};
  }
  function refreshMasks() {
    const seed=state.cleanOld ? state.oldMask:null;
    if (paintCache.repair !== state.repair || paintCache.seed !== seed) {
      stopLama();
      lamaError='';
      const mask = buildMask(state.repair,'#efb13d',seed);
      const patch = mask && TryEngine.repair(base,mask.mask);
      const next = mask && {...mask,standard:patch,patch,canvas:makeCanvas(patch)};
      if (prepared) {
        prepared.canvas.width=prepared.surface.width=0;
      }
      prepared=next;
      paintCache.repair = state.repair;
      paintCache.seed = seed;
    }
    if (prepared) {
      const result=currentLama();
      const patch=result && state.lama===result.key ? result.patch:prepared.standard;
      if (prepared.patch!==patch) {
        // Reuse the canvas, but invalidate the jewelry proof by identity.
        const pixels=new ImageData(patch.data,patch.width,patch.height);
        prepared.canvas.getContext('2d').putImageData(pixels,0,0);
        prepared={...prepared,patch};
      }
    }
    if (paintCache.hide !== state.hide) {
      covered = buildMask(state.hide);
      paintCache.hide = state.hide;
    }
    if (paintCache.protect !== state.protect) {
      protectedArea = buildMask(state.protect,'#e3475f');
      paintCache.protect = state.protect;
    }
    if (paintCache.zone !== state.zone) {
      zone = buildMask(state.zone,'#2aa688');
      paintCache.zone = state.zone;
    }
  }

  // Keep one enhanced patch per portrait. History carries a small selection
  // key, never a second set of portrait pixels, model tiles or WASM buffers.
  function currentLama() {
    return lamaCache && lamaCache.strokes===state.repair && lamaCache.seed===paintCache.seed ? lamaCache:null;
  }

  function stopLama() {
    if (!lamaJob) return;
    const job=lamaJob;
    lamaJob=null;
    job.abort();
    refreshModelStorage();
  }

  function bytesLabel(bytes, estimate=false) {
    if (!bytes) return '0 MB';
    if (bytes<1000000) return Math.ceil(bytes/1000)+' KB';
    return (estimate ? Math.ceil(bytes/1000000) : (bytes/1000000).toFixed(1))+' MB';
  }

  function modelStatus() {
    if (clearingModel) return '正在清理模型缓存…';
    if (!modelStorage) return '正在查看本机缓存…';
    if (!modelStorage.available) return '本机暂时无法保存模型，增强可能需要重新下载。';
    if (!modelStorage.missing) return '模型已就绪';
    const amount=(modelStorage.count ? '还需下载约 ' : '需下载约 ')+bytesLabel(modelStorage.missing,true);
    return modelStorage.writable===false ? amount+'。暂时无法缓存，可临时加载。' : amount;
  }

  function setClearPrompt(open) {
    $('lamaClearPrompt').hidden=!open;
    $('lamaClear').hidden=open;
    $('lamaClear').setAttribute('aria-expanded',String(open));
    if (open) $('lamaClearCancel').focus();
  }

  function updateModelStorage() {
    const available=modelStorage?.available;
    const canClear=available && modelStorage.stored>0 && !clearingModel && !lamaJob;
    if (!canClear) setClearPrompt(false);
    $('lamaClear').disabled=!canClear;
    $('lamaStored').textContent=available ? '已缓存 '+bytesLabel(modelStorage.stored) : '';
    const partial=available && modelStorage.count && modelStorage.missing;
    $('lamaStorageStatus').textContent=lamaJob ? '正在增强，完成后更新用量。'
      : (partial ? '已保存 '+modelStorage.count+'/'+modelStorage.needed+' 个文件，' : '')+modelStatus();
  }

  // Query metadata only on lifecycle events, never during redraw or a gesture.
  // A suspended WebView may resolve an old request after a newer clear or run.
  async function refreshModelStorage() {
    const request=++storageRequest;
    if (clearingModel || lamaJob) { updateModelStorage(); return; }
    let info;
    try { info=await window.TryLama?.storage?.(base || null); }
    catch { /* Inference can still use the network when storage is denied. */ }
    if (request!==storageRequest) return;
    modelStorage=info || {available:false};
    updateModelStorage();
    updateLama();
  }

  $('lamaClear').onclick=()=>setClearPrompt(true);
  $('lamaClearCancel').onclick=()=>{ setClearPrompt(false); $('lamaClear').focus(); };
  $('guideBox').addEventListener('close',()=>setClearPrompt(false));
  $('lamaClearConfirm').onclick=async()=>{
    if (clearingModel || lamaJob || $('lamaClearPrompt').hidden || $('lamaClear').disabled) return;
    clearingModel=true;
    storageRequest++;
    updateModelStorage();
    updateLama();
    try {
      await TryLama.clearStorage();
      modelStorage=null;
      notify('已清理增强修补模型缓存。');
    } catch {
      notify('暂时无法清理模型缓存，请稍后重试。');
    } finally {
      clearingModel=false;
      updateLama();
      refreshModelStorage();
    }
  };

  function updateLama() {
    const tools=$('lamaTools');
    tools.hidden=!prepared || (!lamaJob && panel!=='styles' && !restoring());
    if (tools.hidden) return;
    const anchor=panel==='styles' ? $('oldStatus') : panel==='retouch' ? $('scanOld') : $('adjust').firstElementChild;
    if (tools.previousElementSibling!==anchor) anchor.after(tools);
    if (lamaJob) return;
    const result=currentLama();
    const available=typeof AbortController==='function' && window.TryLama?.available() && typeof TryEngine.enhance==='function';
    $('lamaRun').hidden=!!result || !available;
    $('lamaRun').disabled=!!segmenting || !!locating || busy || clearingModel;
    $('lamaRun').textContent=lamaError ? '重试增强':'增强修补';
    $('lamaCancel').hidden=true;
    $('lamaChoice').hidden=!result;
    if (result) {
      press($('lamaStandard'),state.lama!==result.key);
      press($('lamaEnhanced'),state.lama===result.key);
    }
    const compareHint=modelStorage?.available && !modelStorage.missing
      ? '模型已就绪 · 切换对比，保存当前效果'
      : modelStorage?.writable===false ? '已完成增强，模型未完整缓存，下次可能需要重新下载。'
      : '切换对比，保存当前效果';
    const message=result ? compareHint
      : !available ? '此设备暂不支持增强，已使用标准修补。'
      : segmenting || locating ? '正在处理照片，完成后可增强修补。'
      : lamaError+modelStatus();
    if ($('lamaStatus').textContent!==message) $('lamaStatus').textContent=message;
  }

  function selectRepair(key) {
    $('showBrush').checked=false;
    comparison=coverage=false;
    if (state.lama===key) sync();
    else change(()=>{ state.lama=key; });
  }
  $('lamaStandard').onclick=()=>selectRepair(null);
  $('lamaEnhanced').onclick=()=>{ if (currentLama()) selectRepair(lamaCache.key); };
  $('lamaCancel').onclick=()=>{ stopLama(); sync(); };
  window.addEventListener('pagehide',()=>{ if (lamaJob) { stopLama(); sync(); } });
  window.addEventListener('pageshow',event=>{ if (event.persisted) refreshModelStorage(); });
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) refreshModelStorage(); });
  $('lamaRun').onclick=async()=>{
    if (!prepared || lamaJob || clearingModel || currentLama() || busy || segmenting || locating ||
        document.querySelector('dialog[open]') || !window.TryLama?.available()) return;
    const job=lamaJob=new AbortController();
    storageRequest++;
    updateModelStorage();
    lamaError='';
    $('lamaRun').hidden=true;
    $('lamaCancel').hidden=false;
    $('lamaStatus').textContent='正在准备本机增强…';
    sync();
    try {
      const tiles=await TryLama.run(base,prepared.mask,{
        signal:job.signal,
        onProgress(message) { if (job===lamaJob) $('lamaStatus').textContent=message; }
      });
      if (job!==lamaJob) return;
      const patch=TryEngine.enhance(base,prepared.mask,prepared.standard,tiles);
      lamaCache={strokes:state.repair,seed:paintCache.seed,patch,key:{}};
      lamaJob=null;
      selectRepair(lamaCache.key);
    } catch (error) {
      if (job.signal.aborted) return;
      lamaJob=null;
      if (currentLama()) lamaCache=null;
      const detail=/[\u4e00-\u9fff]/.test(error?.message) ? error.message : '增强失败。';
      lamaError=detail+'已保留标准修补。';
      sync();
    } finally {
      if (!job.signal.aborted) refreshModelStorage();
    }
  };

  function draw(ctx, viewport, clean=false) {
    if (!base) return;
    const {width,height} = base;
    ctx.drawImage(preview,0,0,width,height);
    if (comparison && !clean) return;
    if (measuring && !clean) {
      if (measuring.first) {
        const {x,y}=measuring.first;
        ctx.beginPath();
        ctx.arc(x,y,5/viewport.scale,0,Math.PI*2);
        ctx.fillStyle='#ae6730';
        ctx.fill();
        ctx.strokeStyle='white';
        ctx.lineWidth=2/viewport.scale;
        ctx.stroke();
      }
      return;
    }
    ctx.beginPath();
    ctx.rect(0,0,width,height);
    ctx.clip();
    if (prepared) ctx.drawImage(prepared.canvas,prepared.patch.x,prepared.patch.y);
    if (!restoring() || clean) {
      if (overlay.width !== ctx.canvas.width) overlay.width=ctx.canvas.width;
      if (overlay.height !== ctx.canvas.height) overlay.height=ctx.canvas.height;
      const layer = overlay.getContext('2d');
      layer.setTransform(1,0,0,1,0,0);
      layer.clearRect(0,0,overlay.width,overlay.height);
      layer.save();
      layer.setTransform(ctx.getTransform());
      layer.imageSmoothingQuality='high';
      const pieces=jewelry();
      const tiles=proofTiles(pieces);
      if (tiles) {
        for (const t of tiles) layer.drawImage(t.surface,t.x,t.y);
      } else for (const piece of pieces) {
        layer.save();
        layer.translate(piece.x,piece.y);
        layer.rotate(piece.angle*Math.PI/180);
        layer.scale((piece.mirror ? -1:1)*piece.scale*piece.widthScale,piece.scale);
        layer.drawImage(sprite(piece),-piece.anchorX,-piece.anchorY,piece.image.width,piece.image.height);
        layer.restore();
      }
      if (covered && !tiles) {
        layer.globalCompositeOperation='destination-out';
        layer.drawImage(covered.surface,covered.mask.x,covered.mask.y);
      }
      if (coverage && !clean) {
        layer.globalCompositeOperation='source-in';
        layer.fillStyle='#ffb022';
        layer.fillRect(0,0,width,height);
      }
      layer.restore();
      ctx.save();
      ctx.setTransform(1,0,0,1,0,0);
      ctx.drawImage(overlay,0,0);
      ctx.restore();
    }
    if (clean) return;
    if (drag) {
      const {x,y}=selected().point;
      ctx.beginPath();
      ctx.arc(x,y,16/viewport.scale,0,Math.PI*2);
      ctx.strokeStyle='#28160370';
      ctx.lineWidth=3/viewport.scale;
      ctx.stroke();
      ctx.strokeStyle='white';
      ctx.lineWidth=1.5/viewport.scale;
      ctx.stroke();
    }
    if (coverage) {
      for (const part of [zone,prepared,protectedArea]) {
        if (!part) continue;
        ctx.globalAlpha = part===zone ? .27 : .76;
        ctx.drawImage(part.surface,part.mask.x,part.mask.y);
      }
      ctx.globalAlpha=1;
    }
    if (panel === 'retouch') {
      const marks = {repair:prepared,hide:covered,protect:protectedArea,zone}[brush];
      if (marks && ($('showBrush').checked || brush==='zone' || brush==='protect')) {
        ctx.save();
        ctx.globalAlpha=.58;
        ctx.drawImage(marks.surface,marks.mask.x,marks.mask.y);
        ctx.restore();
      }
      if (applying) path(ctx,applying,erasing ? '#54ccdfaa':'#f9b73ab0');
      if (hover && !viewport.pan) {
        ctx.beginPath();
        ctx.arc(hover.x,hover.y,Number($('diameter').value)/2/viewport.scale,0,Math.PI*2);
        ctx.lineWidth=2.5/viewport.scale;
        ctx.strokeStyle='#21191599';
        ctx.stroke();
        ctx.lineWidth=1.2/viewport.scale;
        ctx.strokeStyle='#fff';
        ctx.stroke();
      }
    }
  }

  function start(p,pointerType) {
    if (busy || comparison || !inBounds(p)) return 'pan';
    if (panel==='retouch') {
      applying = {points:[p],erase:erasing,radius:Number($('diameter').value)/2/view.scale};
      hover=p;
      view.draw();
      return 'edit';
    }
    // A tap only commits on release. A drag in any of these modes still
    // moves the viewport, and a pinch cannot leave a spurious placement.
    if (measuring || pending || reposition || !selected().point) {
      tapIntent=measuring ? 'measure':pending ? 'second':'place';
      return 'tap';
    }
    const hit=TryHit.pick(jewelry(),p,view.scale,covered?.mask,pointerType,state.active);
    if (hit<0) return 'pan';
    const before=snapshot();
    state.active=hit;
    drag={before,dx:selected().point.x-p.x,dy:selected().point.y-p.y};
    view.draw();
    return 'drag';
  }

  function move(p) {
    if (applying) {
      applying.points.push(p);
      hover=p;
    } else if (drag) {
      selected().point={...selected().point,x:clamp(p.x+drag.dx,0,base.width-1),y:clamp(p.y+drag.dy,0,base.height-1)};
    } else return;
    view.draw();
  }

  function end(p) {
    if (tapIntent) {
      const intent=tapIntent;
      tapIntent=null;
      if (!p || !inBounds(p)) return;
      if (intent==='measure') {
        if (measuring) measurePoint(p);
        return;
      }
      remember();
      locating=null;
      if (intent==='second' && pending) {
        const mate=selected().design.mate;
        state.items.push({...selected(),design:mate || selected().design,finish:null,
          mirror:mate ? false:!selected().mirror,point:p});
        state.active=1;
      } else {
        selected().point={...selected().point,...p};
      }
      pending=reposition=false;
      if (!state.demo && !state.oldChecked) findOld(false);
      fitPiece(selected());
      sync();
      return;
    }
    if (applying) {
      const last=applying.points[applying.points.length-1];
      if (p && Math.hypot(last.x-p.x,last.y-p.y)>.01) applying.points.push(p);
      const before=snapshot();
      state[brush]=state[brush].concat(applying);
      applying=hover=null;
      try {
        refreshMasks();
        remember(before);
      } catch (e) {
        state=before;
        notify(/[\u4e00-\u9fff]/.test(e.message) ? e.message : '精修失败，请缩小笔刷或换一张小图。');
      }
    } else if (drag) {
      const previous=drag.before.items[state.active].point;
      if (previous.x!==selected().point.x || previous.y!==selected().point.y) {
        remember(drag.before);
        fitPiece(selected());
      } else selected().point=previous;
      drag=null;
    }
    sync();
  }

  function cancel() {
    if (drag) {
      selected().point=drag.before.items[state.active].point;
      state.active=drag.before.active;
    }
    drag=applying=hover=tapIntent=null;
    sync();
  }

  const view = new Studio.View(canvas,{
    freePan:true,
    onGesture:action=>{
      const label=$('gesture');
      label.textContent=action==='pan' ? '移动画面':action==='pinch' ? '双指缩放':action==='drag' ? '移动耳饰':'';
      label.hidden=!label.textContent;
    },
    onDraw:draw,onStart:start,onMove:move,onEnd:end,onCancel:cancel,
    onHover:p=>{ if (panel==='retouch' && !busy) {hover=p;view.draw();} },
    onPan:()=>sync(), onZoom:()=>{ if (base) sync(); }
  });
  view.bind('minus','plus','fit','pan');

  function customButtons() {
    const box=$('custom');
    const design=state.custom;
    box.hidden = !design || !!state.unresolved;
    if (box.current !== design) {
      box.current=design;
      box.replaceChildren();
      if (design) {
        const chooseCustom = document.createElement('button');
        chooseCustom.append(makeCanvas(design.image),design.name);
        chooseCustom.onclick = () => choose(design);
        const edit=document.createElement('button');
        edit.className='plain';
        edit.innerHTML=icon('crop')+'编辑抠图';
        edit.onclick=()=> prepareProduct(design.source,design.editState,design);
        box.append(chooseCustom,edit);
      }
    }
    if (design) press(box.firstChild,currentStyle()===design);
  }

  function setControl(id,value,unit) {
    const input=$(id);
    input.value=String(value);
    input.nextElementSibling.value=Math.round(value)+unit;
    range(input);
  }

  function sync() {
    if (!base) return;
    refreshMasks();
    const item=selected(), paired=state.items.length===2;
    const painting=panel==='retouch';
    $('panel').dataset.panel=panel;
    canvas.classList.toggle('paint',!comparison && (painting || !item.point || pending || reposition || !!measuring));
    $('pan').hidden=!painting;
    $('recenter').hidden=painting;
    $('place').disabled=!item.point || pending || !!state.unresolved;
    press($('place'),reposition);
    $('place').textContent=reposition ? '取消定位':'点选位置';
    $('undo').disabled=history.length===0;
    $('redo').disabled=future.length===0;
    updateFlow();
    updateLama();
    $('export').disabled = busy || !!lamaJob || !item.point || pending || reposition || !!measuring || !!state.unresolved;
    $('focus').disabled=$('looks').disabled=$('coverage').disabled=!item.point || pending || !!state.unresolved;
    $('stopMeasure').hidden=!measuring;
    $('locate').hidden=!!locating || !!item.point || !!measuring || painting || view.pan || comparison;
    $('linkedWrap').hidden=!paired;
    $('measure').disabled=!!measuring || !!lamaJob;
    $('adjust').inert=!!measuring;
    $('styles').inert=!!measuring;
    $('linked').checked=state.linked;
    $('autoFit').checked=item.autoFit;
    $('calibrated').hidden=!(state.ppm && item.design.lengthMm);
    $('calibrated').textContent='校准后长度约 '+(item.design.lengthMm*item.size/100).toFixed(1)+' 毫米';
    press($('coverage'),coverage);
    $('focus').innerHTML=icon('target')+(view.zoom>1?'还原视图':'放大耳部');
    $('compare').disabled = !!measuring || !item.point && !prepared;
    $('compare').querySelector('span').textContent=comparison ? '返回试戴' : '原图';
    press($('compare'),comparison);
    press($('retouch'),painting);
    $('retouch').querySelector('span').textContent=painting?'完成':'精修';
    $('guide').lastElementChild.textContent = view.pan ? '拖动平移，点手形图标返回编辑'
      : comparison ? '正在查看原图' : painting
      ? '在照片上涂抹，放大后可精细操作' : item.point && !state.unresolved
      ? '拖照片移动画面，拖耳饰调整位置' : '两张照片即可试戴';
    const hint = comparison ? '正在查看原图'
      : view.pan ? '平移中，点手形图标返回编辑' : reposition ? '请点一下新的耳洞位置' : pending ? '请点另一侧耳垂放置第二只耳饰'
      : measuring ? (measuring.first ? '点参照物的另一端' : '请点参照物的一端')
      : coverage ? '金色为改动范围，红色为保护区，绿色为允许区'
      : painting || locating ? '' : !item.point ? '没有定位到耳垂，请点一下耳洞' : '';
    $('hint').textContent=hint;
    $('hint').hidden=!hint;
    document.querySelectorAll('[data-tab]').forEach(b=>press(b,b.dataset.tab===panel));
    for (const design of styles) press(design.button,!state.unresolved && item.design.button===design.button);
    customButtons();
    for (const [id,unit] of [['size','%'],['angle','°'],['light','%'],['warmth',''],['perspective','%']]) setControl(id,item[id],unit);
    press($('flip'),item.mirror);
    $('pair').hidden=!paired;
    press($('first'),state.active===0);
    press($('second'),state.active===1);
    $('addSide').disabled = !item.point;
    $('addSide').innerHTML=icon('pair')+(pending?'取消':paired?'切换':'加一只');
    $('addSide').title = paired ? '切换正在编辑的耳饰' : '加戴第二只耳饰';
    document.querySelectorAll('[data-brush]').forEach(b=>press(b,b.dataset.brush===brush));
    press($('paint'),!erasing);
    press($('restore'),erasing);
    $('clearMask').disabled=!state[brush].length && !(brush==='repair' && state.cleanOld);
    $('scanOld').hidden=brush!=='repair' || state.demo || !item.point;
    $('brushHelp').textContent = brushes[brush];
    $('showBrush').parentElement.hidden=brush==='protect' || brush==='zone';
    range($('diameter'));
    view.draw();
  }

  function showPanel(name) {
    measuring=tapIntent=null;
    reposition=false;
    coverage=false;
    panel=name;
    comparison=false;
    hover=null;
    if (name==='retouch') pending=false;
    view.pan=false;
    sync();
    if (mobile.matches && window.scrollY>0) window.scrollTo(0,0);
  }
  function currentStyle() {
    const design=selected().design;
    return design===state.custom?.mate ? state.custom : design;
  }

  function showPick(id,source,primary,secondary) {
    const control=$(id);
    control.classList.toggle('filled',!!source);
    if (control.photo!==source) {
      const slot=control.querySelector('.pick-icon');
      slot.querySelector('canvas')?.remove();
      if (source) {
        const pic=source===preview ? preview:makeCanvas(source);
        const scale=104/Math.max(pic.width,pic.height);
        const ctx=canvasFor(Math.max(1,Math.round(pic.width*scale)),Math.max(1,Math.round(pic.height*scale)));
        ctx.drawImage(pic,0,0,ctx.canvas.width,ctx.canvas.height);
        if (pic!==preview) pic.width=pic.height=0;
        slot.append(ctx.canvas);
      }
      control.photo=source;
    }
    control.setAttribute('aria-label',primary);
    control.querySelector('strong').textContent=primary;
    control.querySelector('small').textContent=secondary;
  }

  function updateFlow() {
    const design=currentStyle();
    const custom=design.source && !state.unresolved;
    const uploaded=!state.demo;
    const placed=!!selected().point;
    const unknown=!!state.unresolved;
    const processing=unknown && segmenting===state.unresolved;
    const review=custom && design.review;
    $('demoLabel').hidden=uploaded;
    showPick('uploadPhoto',uploaded ? preview:null,uploaded ? '更换人像':'上传人像',
      !uploaded ? '露出耳垂的照片':locating ? '正在定位…':placed ? '已定位耳垂':'请点耳洞');
    showPick('addProduct',custom ? design.image:null,custom || unknown ? '更换耳饰':'上传耳饰',
      processing ? 'AI 抠图中…':unknown ? '可更换商品图':custom
        ? design.editState?.aiMask ? '已用 AI 抠图':design.mate ? '已分离一对耳饰':'已提取耳饰'
        : '支持复杂背景');
    let phase, message;
    if (processing) {
      phase='segmenting';
      message=retrying ? '正在放大耳饰，重新提取细节…'
        : uploaded ? 'AI 抠图中，首次加载约 20 MB…':'AI 正在抠图，可继续上传人像';
    } else if (unknown) {
      phase='cutout';
      message='耳饰轮廓不清晰，可换图或';
    } else if (locating) {
      phase='locating';
      message=custom ? '正在定位耳垂并检查旧耳饰…':'正在定位耳垂，可继续上传耳饰';
    } else if (uploaded && !placed) {
      phase='manual';
      message='请在照片上点一下耳洞，即可继续试戴';
    } else if (review) {
      phase='review';
      message=design.localized ? '已从展示背景中提取一只，请检查边缘'
        : '已试戴，请检查耳饰细节与背景残留';
    } else if (uploaded && custom) {
      phase='ready';
      message='已试戴 · 拖照片移动画面，拖耳饰调整位置';
    } else if (uploaded) {
      phase='portrait';
      message='正在试戴示例款，上传耳饰即可替换';
    } else if (custom) {
      phase='product';
      message='已在示例人像上试戴，上传你的人像即可替换';
    } else {
      phase='demo';
      message='选好两张照片，自动抠图、定位并去除旧耳饰';
    }
    if ($('flow').dataset.phase!==phase) $('flow').dataset.phase=phase;
    if ($('progress').textContent!==message) $('progress').textContent=message;
    $('manualCutout').hidden=!unknown && phase!=='review';
    const label=phase==='review' ? '检查抠图' : '手动抠图';
    if ($('manualCutout').textContent!==label) $('manualCutout').textContent=label;
    $('oldStatus').hidden=!state.oldChecked || !uploaded;
    $('autoLabel').hidden=!state.oldMask;
    $('cleanOld').checked=state.cleanOld;
    $('noOld').hidden=!!state.oldMask;
    $('noOld').textContent=state.repair.length ? '已手动修补旧耳饰':'未识别到旧耳饰';
    $('reviewOld').textContent=prepared ? '查看修补':'手动修补';
  }

  // Order two distinct products by image side, independent of the face
  // detector's confidence ordering. Do not mirror an already distinct mate.
  function assignStyle(items,design) {
    const two=items.length===2;
    const right=two && items[0].point.x>items[1].point.x ? items[0]:items[1];
    const wasPair=two && items[0].design!==items[1].design;
    for (const item of items) {
      item.design=two && design.mate && item===right ? design.mate:design;
      if (two && design.mate) item.mirror=false;
      else if (wasPair) item.mirror=item===right;
      if (!item.autoFit) item.finish=null;
      fitPiece(item);
    }
  }
  function stopCutout() {
    if (segmenting) window.TrySegment?.cancel();
    segmenting=null;
    retrying=null;
  }
  function choose(design,automatic=false) {
    stopCutout();
    if (currentStyle()!==design || state.unresolved) {
      // The pending product already has a history entry. Undo should
      // restore the previous look, not an interrupted model download.
      if (!automatic) remember();
      state.unresolved=null;
      assignStyle(targets(),design);
    }
    if (design.source) state.custom=design;
    showPanel('styles');
  }

  function productDesign(product,source,name='自选耳饰') {
    const {width,height,data}=product.image;
    const shape=TryFit.shape(product);
    const aspect=height/width;
    const hole=!data[(Math.floor(height/2)*width+Math.floor(width/2))*4+3];
    // Without a physical measurement, scale a long drop more generously
    // than a compact stud. A hollow hoop can be wide as well as long.
    const ratio=shape.tassel ? shape.ratio : clamp(.047+.12*(aspect-1),hole && aspect>.72 ? .145:.043,.295);
    return {...product,source,name,ratio};
  }
  function useExtracted(source,pair) {
    const design=productDesign(pair.left,source);
    if (pair.localized) design.localized=true;
    if (pair.right) design.mate=productDesign(pair.right,source,'自选耳饰（右）');
    if (pair.review) {
      design.review=true;
      if (design.mate) design.mate.review=true;
    }
    choose(design,segmenting===source);
  }

  async function separate(source,fallback) {
    let pair=null;
    const current=()=>segmenting===source && state.unresolved===source;
    try {
      pair=await TryProduct.separate(source,current,reason=>{
        if (!current()) return;
        if (reason==='backing') fallback=null;
        retrying=reason;
        updateFlow();
      });
    } catch (error) {
      console.warn(error);
    }
    // A new product, manual style change or undo invalidates this cutout.
    // Changing portrait alone preserves it and the work still in progress.
    if (segmenting!==source || state.unresolved!==source) return;
    if (pair || fallback) useExtracted(source,pair || fallback);
    else { stopCutout(); sync(); }
  }

  function acceptPhoto(source) {
    stopCutout();
    pending=false;
    let pair;
    try { pair=TryProduct.automatic(source); }
    catch (error) { console.warn(error); }
    const needsModel=TryCutout.needsModel(source,!!pair);
    if (pair && !needsModel) return useExtracted(source,pair);
    remember();
    state.unresolved=source;
    if (needsModel) segmenting=source;
    showPanel('styles');
    if (needsModel) {
      // Keep a conservative fallback for WebViews without WASM. A wash
      // of semi-transparent background or a near-full canvas is not one.
      const clean=pair && [pair.left,pair.right].every(piece=>{
        if (!piece) return true;
        const {width,height,data}=piece.image;
        if (width*height>source.width*source.height*.7) return false;
        let solid=0,visible=0;
        for (let i=3;i<data.length;i+=4) {
          if (data[i]) visible++;
          if (data[i]>=192) solid++;
        }
        return solid>=visible*.7;
      });
      separate(source,clean ? pair : null);
    }
  }

  function prepareProduct(source,prior=null,previous=null) {
    if (lamaJob) { stopLama(); sync(); }
    TryProduct.open(source,product=>{
      const design=productDesign(product,source,previous?.name);
      if (previous?.mate && (product.editState.half==='left' || product.editState.keepMate)) design.mate=previous.mate;
      choose(design);
    },prior);
    if (previous?.lengthMm) $('cutLength').value=previous.lengthMm;
  }
  $('manualCutout').onclick=()=>{
    if (!state.unresolved) {
      const design=state.custom;
      if (design?.review) prepareProduct(design.source,design.editState,design);
      return;
    }
    stopCutout();
    sync();
    prepareProduct(state.unresolved);
  };
  function change(fn) {
    if (!base || busy) return;
    remember();
    comparison=false;
    fn(selected());
    sync();
  }

  $('undo').onclick=()=>recall(history,future);
  $('redo').onclick=()=>recall(future,history);
  // A quick tap toggles the original. A long press is momentary.
  function bindCompare() {
    const button=$('compare');
    let timer,held=false,original=false;
    button.onpointerdown=e=>{
      if (e.button>0 || button.disabled) return;
      if (e.isTrusted) button.setPointerCapture(e.pointerId);
      held=false;
      original=comparison;
      timer=setTimeout(()=>{ held=true; comparison=true; sync(); },220);
    };
    button.oncontextmenu=e=>e.preventDefault();
    button.onpointerup=button.onpointercancel=()=>{
      clearTimeout(timer);
      if (held) { comparison=original; sync(); }
    };
    button.onclick=e=>{
      if (!held || !e.detail) { comparison=!comparison; sync(); }
      held=false;
    };
  }
  bindCompare();

  $('closet').onclick=()=>TryBox.closet(state.unresolved ? null : selected().design,choose);
  $('looks').onclick=()=>{
    showPanel('adjust');
    TryBox.compare(snapshot,()=>{
      const scale=Math.min(1,720/Math.max(base.width,base.height));
      const ctx=canvasFor(Math.max(1,Math.round(base.width*scale)),Math.max(1,Math.round(base.height*scale)));
      ctx.scale(scale,scale);
      draw(ctx,view,true);
      return ctx.canvas;
    },look=>{
      remember();
      state={...look,items:look.items.map(item=>({...item}))};
      pending=false;
      view.fit();
      showPanel('adjust');
    });
  };
  $('coverage').onclick=()=>{
    coverage=!coverage;
    measuring=null;
    comparison=false;
    sync();
  };
  $('place').onclick=()=>{
    reposition=!reposition;
    comparison=view.pan=coverage=false;
    sync();
  };
  $('recenter').onclick=()=>$('fit').click();
  $('focus').onclick=()=>{
    const p=selected().point;
    if (view.zoom>1) view.fit();
    else if (p) {
      view.zoomBy(2.6,{x:view.left+p.x*view.scale,y:view.top+p.y*view.scale},
        {x:canvas.clientWidth*.5,y:canvas.clientHeight*.42});
    }
    sync();
  };
  function findOld(snap) {
    const points=state.items.map(item=>item.point).filter(Boolean);
    if (!points.length || state.demo) return;
    const width=state.faceWidth || Math.min(base.width,base.height)*.44;
    state.oldChecked=true;
    try {
      const result=TryRemoval.detect(base,points,width);
      if (!result?.mask) return;
      state.oldMask=result.mask;
      state.cleanOld=true;
      refreshMasks();
      if (snap) {
        for (const [i,point] of (result.pins || []).entries()) {
          if (point && state.items[i] && inBounds(point) &&
              Math.hypot(point.x-points[i].x,point.y-points[i].y)<=width*.13) state.items[i].point={...state.items[i].point,...point};
        }
      }
      return true;
    } catch (error) {
      state.oldMask=null;
      state.cleanOld=false;
      console.warn(error);
      notify('未能自动修补，可在「局部精修」中去除旧耳饰。');
    }
  }

  // Detection does not lock the page. Picking a product can finish before
  // the model loads, so always use the latest design and the same portrait.
  async function autoPlace() {
    const input=preview;
    const request={};
    locating=request;
    sync();
    let suggestions=[];
    try { suggestions=await TryPlacement.suggest(input); }
    catch { /* The manual placement hint is shown below. */ }
    if (locating!==request || preview!==input) return;
    locating=null;
    const pins=suggestions.slice(0,2).map(p=>({...p,x:p.x*base.width,y:p.y*base.height})).filter(inBounds);
    if (!pins.length || selected().point || drag) { sync();return; }
    const width=suggestions[0].faceWidth*base.width/input.width;
    const first=selected();
    const design=currentStyle();
    remember();
    state.faceWidth=Number.isFinite(width) && width>0 ? width:null;
    state.items=pins.map((point,i)=>({...first,point,mirror:i ? !first.mirror:first.mirror}));
    state.active=0;
    state.linked=pins.length===2;
    findOld(true);
    assignStyle(state.items,design);
    sync();
  }
  $('locate').onclick=autoPlace;
  $('cleanOld').onchange=()=>change(()=>{ state.cleanOld=$('cleanOld').checked; });
  $('reviewOld').onclick=()=>{
    brush='repair';
    erasing=false;
    $('showBrush').checked=!!prepared;
    showPanel('retouch');
  };
  $('scanOld').onclick=()=>{
    const before=snapshot();
    if (findOld(false)) {
      remember(before);
      $('showBrush').checked=true;
      notify('已标出旧耳饰，可用「恢复」修正范围。');
    } else notify('未识别到明确的旧耳饰，可直接涂抹需要去除的部分。');
    sync();
  };

  $('measure').onclick=()=>{
    const item=selected();
    $('realLength').value=item.design.lengthMm || '';
    $('unmeasure').disabled=!state.ppm;
    $('ratioInfo').textContent=state.ppm
      ? '当前比例约为每毫米 '+state.ppm.toFixed(2)+' 像素，适用于这张人像中标有长度的款式。'
      : '未校准前，耳饰大小仅供参考。';
    $('measureBox').showModal();
  };
  $('unmeasure').onclick=()=>{
    $('measureBox').close();
    change(()=>{state.ppm=null;});
  };
  $('calibrate').onclick=()=>{
    const real=$('realLength'),ref=$('refLength');
    if (!real.value || !ref.value || !real.checkValidity() || !ref.checkValidity()) {
      return notify('请输入有效尺寸。耳饰为 0.1 至 500 毫米，参照物为 0.1 至 1000 毫米。');
    }
    $('measureBox').close();
    showPanel('adjust');
    pending=false;
    measuring={length:real.valueAsNumber,ref:ref.valueAsNumber};
    sync();
  };
  $('stopMeasure').onclick=()=>{ measuring=tapIntent=null;sync(); };
  function measurePoint(p) {
    if (!measuring.first) {
      measuring.first=p;
      sync();
      return;
    }
    const {first,length,ref}=measuring;
    const span=Math.hypot(first.x-p.x,first.y-p.y);
    const ppm=span/ref;
    const design=selected().design;
    const fullHeight=length*ppm*design.image.height/Math.max(1,design.image.height-design.anchorY);
    if (span<2 || length*ppm<1 || fullHeight>Math.max(base.width,base.height)*1.5) {
      measuring.first=null;
      notify('比例不合适，请确认标注长度并重新点两端。');
      sync();
      return;
    }
    measuring=null;
    change(()=>{
      state.ppm=ppm;
      const revised={...design,lengthMm:length};
      for (const item of targets()) {
        if (item.design===design) {
          item.design=revised;
          item.size=100;
        }
      }
      if (state.custom===design) state.custom=revised;
    });
    notify('已按参照物估算尺寸。调整大小可以继续微调。');
  }
  $('retouch').onclick=()=>showPanel(panel==='retouch'?'styles':'retouch');
  $('done').onclick=()=>showPanel('styles');
  document.querySelectorAll('[data-tab]').forEach(b=> b.onclick=()=>showPanel(b.dataset.tab));
  document.querySelectorAll('[data-brush]').forEach(b=>b.onclick=()=>{
    brush=b.dataset.brush;
    view.pan=comparison=erasing=false;
    sync();
  });
  $('paint').onclick=()=>{view.pan=comparison=erasing=false;sync();};
  $('restore').onclick=()=>{view.pan=comparison=false;erasing=true;sync();};
  $('clearMask').onclick=()=>change(()=>{
    state[brush]=[];
    if (brush==='repair') state.cleanOld=false;
  });
  $('showBrush').onchange=()=>{comparison=false;sync();};
  $('diameter').oninput=()=>{
    document.querySelector('output[for="diameter"]').value=$('diameter').value+' 像素';
    range($('diameter'));
    hover=view.imagePoint({x:canvas.clientWidth/2,y:canvas.clientHeight/2});
    view.draw();
  };
  $('diameter').onchange=()=>{hover=null;view.draw();};

  $('first').onclick=()=>selectSide(0);
  $('second').onclick=()=>selectSide(1);
  function selectSide(index) {
    reposition=false;
    state.active=index;
    if (selected().design.source && selected().design!==state.custom?.mate) state.custom=selected().design;
    comparison=false;
    sync();
  }
  $('remove').onclick=()=>change(()=>{
    reposition=false;
    state.linked=false;
    state.items.splice(state.active,1);
    state.active=0;
  });
  $('addSide').onclick=()=>{
    coverage=false;
    if (state.items.length>1) return selectSide(1-state.active);
    reposition=false;
    pending=!pending;
    comparison=view.pan=false;
    sync();
  };
  $('autoFit').onchange=()=>change(()=>{
    for (const item of targets()) {
      item.autoFit=$('autoFit').checked;
      if (item.autoFit) fitPiece(item);
      else Object.assign(item,{finish:null,light:100,angle:0,warmth:0,perspective:100});
    }
  });
  $('flip').onclick=()=>change(item=>{
    item.mirror=!item.mirror;
    if (!item.autoFit && item.finish) item.finish={...item.finish,side:-item.finish.side};
    fitPiece(item);
  });
  const targets = () => state.linked ? state.items : [selected()];
  $('linked').onchange=()=>change(()=>{state.linked=$('linked').checked;});
  $('reset').onclick=()=>change(()=>targets().forEach(item=>{
    Object.assign(item,initialItem(item.design,item.point));
    fitPiece(item);
  }));
  $('shrink').onclick=()=>change(()=>targets().forEach(item=>{item.size=Math.max(5,item.size*2/3);}));
  for (const id of ['size','angle','light','warmth','perspective']) {
    const input=$(id);
    input.oninput=()=>{
      if (busy || !state) return;
      if (slider!==id) remember();
      slider=id;
      comparison=false;
      for (const item of targets()) {
        item[id]=input.valueAsNumber;
        // Freeze the current finish and the other sliders. A manual angle
        // change must not also change the color. The checkbox resets both.
        if (id!=='size') item.autoFit=false;
      }
      sync();
    };
    input.onchange=input.onblur=()=>{slider=null;view.draw();};
  }

  function loadDemo() {
    task('正在准备试戴…',async()=>{
      const [photo] = await Promise.all([
        imageAt(basePath+'portrait.webp'), styles.length ? null : collection()
      ]);
      portrait(readImage(photo,false),true);
    });
  }
  document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
  $('help').onclick=()=>{
    refreshModelStorage();
    $('guideBox').showModal();
    $('guideBox').scrollTop=0;
  };
  $('demo').onclick=()=>{ $('guideBox').close();loadDemo(); };
  const pick=(control,input,product)=>{
    $(control).onclick=()=>$(input).click();
    $(input).onchange=()=>{
      const file=$(input).files[0];
      $(input).value='';
      if (!file) return;
      task(product?'正在自动抠图…':'正在读取人像…',async()=>{
        const image=await readFile(file,product);
        if (product) acceptPhoto(image);
        else portrait(image);
      });
    };
  };
  pick('uploadPhoto','photoFile',false);
  pick('addProduct','productFile',true);
  $('export').onclick=()=>{
    if (!base || lamaJob || !selected().point || pending || reposition || measuring || state.unresolved) return;
    if (panel==='retouch' || comparison || coverage) showPanel('adjust');
    task('正在生成并逐像素校验…',()=>TryExport.run(base,jewelry(),prepared?.mask,covered?.mask,
      prepared?.patch,protectedArea?.mask,zone?.mask));
  };
  document.addEventListener('keydown',event=>{
    if (!state || busy || document.querySelector('dialog[open]')) return;
    if (event.key==='Escape') {
      comparison=pending=false;
      showPanel('styles');
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='z') {
      event.preventDefault();
      $(event.shiftKey?'redo':'undo').click();
    }
    if (measuring || document.activeElement!==canvas || !selected().point || panel==='retouch') return;
    const delta={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[event.key];
    if (!delta) return;
    event.preventDefault();
    const step=event.shiftKey ? 10 : 1;
    change(item=>{item.point={...item.point,x:clamp(item.point.x+delta[0]*step,0,base.width-1),
      y:clamp(item.point.y+delta[1]*step,0,base.height-1)};});
  });
  loadDemo();
})();
