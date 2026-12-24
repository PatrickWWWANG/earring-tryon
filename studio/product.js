(function () {
  'use strict';

  const byId = id => document.getElementById(id);
  const dialog = byId('productBox');
  const surface = byId('cutSurface');
  const preview = byId('cutCanvas');
  const range = byId('cutStrength');
  const remove = byId('removeBG');
  const length = byId('cutLength');
  const tools = dialog.querySelectorAll('[data-cut]');
  const halves = dialog.querySelectorAll('[data-half]');
  const press = (button, value) => button.setAttribute('aria-pressed', String(value));
  const clamp = (x, max) => Math.max(0, Math.min(x, max));
  const brush = () => session.tool === 'erase' || session.tool === 'restore';
  const smart = () => session.tool === 'dropRegion' || session.tool === 'keepRegion';
  const hints = {
    anchor: '点击耳针与耳垂接触的位置，调整佩戴点。',
    crop: '框选一只耳饰，四周留白，再点「AI 抠图」可只处理框内。',
    sample: '点击背景，去掉整张图中相近的颜色。',
    erase: '涂抹擦除多余部分，放大后可细修边缘。',
    restore: '涂抹找回原图中被擦掉的细节。',
    dropRegion: '点击要去掉的背景，只删除相连的近似颜色。镂空处可单独点选。',
    keepRegion: '原图已淡显。点击要保留的细节，恢复相连的近似颜色。'
  };
  let session = null;
  const view = new Studio.View(preview, {
    onDraw: draw, onStart: start, onMove: move, onEnd: end, onCancel: cancel,
    onHover: point => {
      if (!session || !brush()) return;
      session.hover = point;
      view.draw();
    }
  });
  view.bind('cutOut', 'cutIn', 'cutFit', 'cutPan');

  // Edits live in source coordinates. Changing halves or zoom does not
  // resample the product. Undo stores vector strokes and compact selections.
  function region(state = session.state) {
    const { crop, split, half } = state;
    if (!split || half === 'all') return crop;
    if (half === 'left') return { ...crop, width: split - crop.x };
    return { ...crop, x: split, width: crop.x + crop.width - split };
  }

  function slice(image, rect) {
    const { x, y, width, height } = rect;
    if (!x && !y && width === image.width && height === image.height) {
      return { width, height, data: image.data };
    }
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      const begin = ((row + y) * image.width + x) * 4;
      data.set(image.data.subarray(begin, begin + width * 4), row * width * 4);
    }
    return { width, height, data };
  }

  function anchor(state = session.state, analysis = session.analysis) {
    const r = region(state);
    return state.anchor
      ? { x: state.anchor.x - r.x, y: state.anchor.y - r.y }
      : { x: analysis.anchorX, y: analysis.anchorY };
  }

  function initialState(cut) {
    return {
      remove: cut.removed, strength: 32, sample: null,
      crop: { x: 0, y: 0, width: cut.width, height: cut.height }, split: cut.splitX,
      half: cut.splitX ? 'left' : 'all', anchor: null,
      excluded: cut.excluded, strokes: []
    };
  }

  // Keep automatic and manually edited cutouts in the same coordinate system.
  // The preview is tightly cropped. The editable state refers to the source.
  function productFrom(work, state, analysis, lengthMm = null) {
    const { bounds } = analysis;
    if (!bounds) return null;
    const r = region(state);
    const a = anchor(state, analysis);
    const anchorX = a.x - bounds.x, anchorY = a.y - bounds.y;
    const i = ((r.y + Math.floor(a.y)) * work.width + r.x + Math.floor(a.x)) * 4;
    if (anchorX < 0 || anchorY < 0 || anchorX >= bounds.width || anchorY >= bounds.height ||
        !work.data[i + 3]) return null;
    const image = slice(work, { ...bounds, x: r.x + bounds.x, y: r.y + bounds.y });
    return { image, anchorX, anchorY, lengthMm, editState: { ...state, lengthMm } };
  }

  function alphaFrom(cut) {
    const alpha=new Uint8ClampedArray(cut.width*cut.height);
    for (let i=0;i<alpha.length;i++) alpha[i]=cut.data[4*i+3];
    return alpha;
  }

  function candidate(source, matte=null) {
    if (matte && (matte.width!==source.width || matte.height!==source.height)) return null;
    const cut = TryCutout.isolate(matte || source, !!matte, TrySubject.select);
    if (!cut) return null;
    // A flat background can key out cleanly while leaving the entire
    // display card. Sending it through the model is safer than fitting it.
    if (!matte && cut.removed) {
      const shape=TryQuality.profile(cut);
      if (TryQuality.backing(shape) || (shape && shape.fill>.86 && TryLocator.locate(source,cut))) return null;
    }
    const state = initialState(cut);
    if (matte) {
      if (matte.review) cut.review=true;
      state.aiMask=alphaFrom(matte);
      state.remove=true;
      globalThis.TryFringe?.restore(source,cut.data);
    }
    function piece(settings) {
      const analysis = settings.split ? TryCutout.analyze(slice(cut, region(settings))) : cut;
      if (analysis.splitX) return null;
      return productFrom(cut, settings, analysis);
    }
    const left = piece(state);
    if (!left) return null;
    const right = state.split ? piece({ ...state, half: 'right' }) : null;
    if (state.split && (!right || Math.min(left.image.height, right.image.height) <
        0.4 * Math.max(left.image.height, right.image.height))) return null;
    return { cut, pair: { left, right, review: !!cut.review } };
  }

  function automatic(source, matte=null) {
    return candidate(source, matte)?.pair || null;
  }

  // Run inference on the product, not the large border around a catalog
  // screenshot. Keep the full coordinate system for Restore, halves and Undo.
  async function modelMatte(source, crop) {
    if (!crop) return TrySegment.segment(source);
    const part = await TrySegment.segment(slice(source, crop));
    if (!part || part.width !== crop.width || part.height !== crop.height) return null;
    const { width, height } = source;
    const data = new Uint8ClampedArray(source.data);
    for (let i = 3; i < data.length; i += 4) data[i] = 0;
    for (let y = 0; y < crop.height; y++) {
      const start = ((crop.y + y) * width + crop.x) * 4;
      for (let x = 0; x < crop.width; x++) {
        data[start + 4*x + 3] = part.data[(y*crop.width + x)*4 + 3];
      }
    }
    return { width, height, data, review: part.review };
  }

  // A weak full-frame prediction sometimes consists of disconnected
  // small pieces. Give the model one closer look when its high-confidence
  // support is localized, leaving a margin for chains and missing clasps.
  function focusRegion(matte) {
    const {width, height, data} = matte;
    let x0=width, y0=height, x1=0, y1=0, count=0;
    for (let y=0, i=3; y<height; y++) for (let x=0; x<width; x++, i+=4) {
      if (data[i]<192) continue;
      count++;
      x0=Math.min(x0,x);
      x1=Math.max(x1,x+1);
      y0=Math.min(y0,y);
      y1=Math.max(y1,y+1);
    }
    if (count<48 || x1-x0<5 || y1-y0<5) return null;
    const pad=Math.ceil(Math.max(16,Math.max(x1-x0,y1-y0)*.33));
    const x=Math.max(0,x0-pad), y=Math.max(0,y0-pad);
    const w=Math.min(width,x1+pad)-x, h=Math.min(height,y1+pad)-y;
    return w*h<width*height*.64 ? {x,y,width:w,height:h} : null;
  }

  async function separate(source, current, onRetry) {
    const frame=TryCutout.insetPhoto(source);
    let matte=await modelMatte(source,frame);
    if (!current() || !matte || matte.width!==source.width || matte.height!==source.height) return null;
    const shape=TryQuality.profile(matte,frame);
    const suspect=TryQuality.backing(shape);
    const crop=shape && shape.fill>.86 ? TryLocator.locate(source,matte) : null;
    if (crop || suspect) {
      // Never create a full-resolution product or a fallback from the
      // rejected backing. Release it before the second WASM heap starts.
      matte=null;
      onRetry?.('backing');
      if (!crop || !current()) return null;
      const closer=await modelMatte(source,crop);
      if (!current() || !closer) return null;
      const localized=candidate(source,closer);
      if (!localized || !TryQuality.usable(localized.cut,crop)) return null;
      const piece=localized.pair.left;
      piece.editState.crop=crop;
      return {...localized.pair, review:true, localized:true};
    }
    const first=candidate(source,matte);
    const fallback=first?.pair || null;
    if (frame) return fallback;
    const focus=first ? TrySubject.retry(first.cut) : focusRegion(matte);
    if (!focus) return fallback;
    matte=null;
    onRetry?.('focus');
    // Never run two WASM workers concurrently. A failed optional retry must
    // not discard a usable first result or revive an obsolete upload.
    let closer;
    try { closer=await modelMatte(source,focus); }
    catch { return current() ? fallback : null; }
    if (!current()) return null;
    if (!closer) return fallback;
    const second=candidate(source,closer);
    if (!second || (!first && TryQuality.backing(TryQuality.profile(second.cut,focus)))) return fallback;
    return !first || TrySubject.improves(first.cut,second.cut,focus) ? second.pair : fallback;
  }

  function remember() {
    const { history, state } = session;
    history.push(state);
    if (history.length > 40) history.shift();
    // Sliders and strokes share a mask. Repeated inference creates a new
    // plane of up to 3.24 MB each time, so cap those independently.
    const masks = new Set();
    for (let i=history.length-1; i>=0; i--) {
      if (history[i].aiMask) masks.add(history[i].aiMask);
      if (masks.size>3) { history.splice(0,i+1); break; }
    }
    byId('cutUndo').disabled = false;
  }

  function controls() {
    const { tool, state, analysis } = session;
    tools.forEach(el => press(el, el.dataset.cut === tool));
    halves.forEach(el => press(el, el.dataset.half === state.half));
    byId('halves').hidden = !state.split;
    byId('cutUndo').disabled = !session.history.length;
    byId('useProduct').disabled = !analysis.bounds;
    byId('removeLabel').hidden = brush() || smart();
    byId('cutDiameter').hidden = !brush() && !smart();
    remove.checked = state.remove;
    range.min = brush() ? 2 : 0;
    range.max = brush() ? 80 : 100;
    range.value = brush() ? session.diameter : smart() ? session.tolerance : state.strength;
    range.disabled = !brush() && !smart() && !state.remove;
    range.setAttribute('aria-label', brush() ? '笔刷大小' : smart() ? '选区容差' : '去背景强度');
    updateLabel();
    Studio.range(range);
    let hint = hints[tool];
    if (smart() && session.tuning) {
      const message = tool === 'dropRegion' ? '已删除选区' : '已保留选区';
      hint = message + '。拖动滑块调整刚才的范围，也可继续点选。';
    }
    if (!analysis.bounds && !brush() && tool !== 'keepRegion') {
      hint = '耳环已不可见。可减小滑块数值、点选保留或撤销。';
    }
    byId('cutHint').textContent = hint;
  }

  function updateLabel() {
    if (smart()) byId('cutDiameter').textContent = '选区容差 ' + session.tolerance;
    if (brush()) byId('cutDiameter').textContent = '笔刷大小 ' + session.diameter;
  }

  function refresh(fit = false, detectPair = false) {
    const s = session;
    let r = region();
    s.analysis = TryCutout.analyze(slice(s.work, r));
    if (detectPair && !s.state.split && s.analysis.splitX) {
      s.state = { ...s.state, split: r.x + s.analysis.splitX, half: 'left', keepMate: false, anchor: null };
      r = region();
      s.analysis = TryCutout.analyze(slice(s.work, r));
      fit = true;
    }
    controls();
    if (fit) {
      s.hover = null;
      view.fit(r.width, r.height);
    } else view.draw();
  }

  // Rebuild only for keying changes or undo. Restore paints back the raw
  // RGBA values, including any original alpha, without touching the source.
  function rebuild(fit = false, detectPair = false, initial = null) {
    const s = session;
    const { remove, strength, sample, strokes, aiMask } = s.state;
    // Reusing the last base matte keeps local selection tuning independent of
    // the cost of removing the background from the entire product.
    const reuse = s.matte && strength === s.matte.strength && sample === s.matte.sample;
    const useAI = aiMask && remove && !sample;
    const pixels = remove && !useAI ? initial || (reuse ? s.matte.pixels
      : TryCutout.extract(s.source, { mode: 'remove', strength, sample })) : s.source;
    s.matte = remove && !useAI ? { strength, sample, pixels } : null;
    s.work.data.set(pixels.data);
    if (useAI) {
      // Tune the mask before unmixing the original source colors.
      const exponent = 2 ** ((strength-32)/35);
      for (let p=0,i=3;p<aiMask.length;p++,i+=4) {
        const alpha=aiMask[p];
        if (alpha===255) continue;
        s.work.data[i]=Math.min(s.source.data[i],alpha && strength!==32
          ? 255*(alpha/255)**exponent : alpha);
      }
    }
    // Match the automatic cut, including the initial prop exclusions.
    // Later brush operations (especially Restore) still use raw RGBA.
    if (s.state.excluded) TryCutout.applyRegion(s.source,s.work,s.state.excluded,false);
    if (useAI) globalThis.TryFringe?.restore(s.source,s.work.data);
    if (!s.pendingAI) byId('aiHint').textContent=useAI
      ? '已应用 AI 抠图，可继续修边':'适合有纹理或多色背景的商品图';
    for (const stroke of strokes) {
      if (stroke.selection) {
        TryCutout.applyRegion(s.source, s.work, stroke.selection, stroke.restore);
        continue;
      }
      for (let i = 0; i < stroke.points.length; i++) {
        segment(stroke, stroke.points[Math.max(0, i - 1)], stroke.points[i], false);
      }
    }
    s.ctx.putImageData(s.work, 0, 0);
    refresh(fit, detectPair);
  }

  // Paint round, continuous capsules even when touch events arrive far apart.
  function segment(stroke, a, b, live) {
    const { radius, area, restore } = stroke;
    const { work, source, ctx } = session;
    const out = work.data, src = source.data;
    const x0 = Math.max(area.x, Math.floor(Math.min(a.x, b.x) - radius - 1));
    const y0 = Math.max(area.y, Math.floor(Math.min(a.y, b.y) - radius - 1));
    const x1 = Math.min(area.x + area.width, Math.ceil(Math.max(a.x, b.x) + radius + 1));
    const y1 = Math.min(area.y + area.height, Math.ceil(Math.max(a.y, b.y) + radius + 1));
    const dx = b.x - a.x, dy = b.y - a.y;
    const length2 = dx * dx + dy * dy || 1;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const px = x + 0.5 - a.x, py = y + 0.5 - a.y;
        const t = clamp((px * dx + py * dy) / length2, 1);
        const coverage = clamp(radius + 0.5 - Math.hypot(px - t * dx, py - t * dy), 1);
        if (coverage <= 0) continue;
        const i = (y * source.width + x) * 4;
        const keep = out[i + 3] * (1 - coverage);
        const add = restore ? src[i + 3] * coverage : 0;
        if (add) {
          for (let c = i; c < i + 3; c++) out[c] = (out[c] * keep + src[c] * add) / (keep + add);
        }
        out[i + 3] = keep + add;
      }
    }
    if (live) ctx.putImageData(work, 0, 0, x0, y0, x1 - x0, y1 - y0);
  }

  function draw(ctx, viewport) {
    const s = session;
    if (!s || !s.analysis) return;
    const r = region();
    const pixel = 1 / viewport.scale;
    ctx.save();
    ctx.imageSmoothingEnabled = viewport.scale < 4;
    if (s.tool === 'keepRegion') {
      if (!s.reference) s.reference = Studio.makeCanvas(s.source);
      ctx.save();
      ctx.globalAlpha = 0.24;
      ctx.drawImage(s.reference, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
      ctx.restore();
    }
    ctx.drawImage(s.canvas, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
    const gesture = s.gesture;
    if (smart() && (gesture || s.tuning)) {
      const p = gesture ? gesture.last : { x: s.tuning.x - r.x, y: s.tuning.y - r.y };
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5 * pixel, 0, Math.PI * 2);
      ctx.fillStyle = s.tool === 'dropRegion' ? '#a54a3e' : '#36765c';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5 * pixel;
      ctx.stroke();
    } else if (s.tool === 'crop' && gesture) {
      const { x, y, width, height } = selection(gesture);
      ctx.fillStyle = 'rgba(29,23,22,.46)';
      ctx.beginPath();
      ctx.rect(0, 0, r.width, r.height);
      ctx.rect(x, y, width, height);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5 * pixel;
      ctx.strokeRect(x, y, width, height);
      ctx.setLineDash([4 * pixel, 4 * pixel]);
      ctx.strokeStyle = '#302722';
      ctx.strokeRect(x, y, width, height);
    } else if ((s.tool === 'anchor' && s.analysis.bounds) ||
        (brush() && (gesture || (s.hover && !viewport.pan)))) {
      const p = gesture ? gesture.last : brush() ? s.hover : anchor();
      const radius = brush() ? Math.max(0.75, s.diameter * pixel / 2) : 9 * pixel;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      if (!brush()) {
        ctx.moveTo(p.x - 4 * pixel, p.y);
        ctx.lineTo(p.x + 4 * pixel, p.y);
        ctx.moveTo(p.x, p.y - 4 * pixel);
        ctx.lineTo(p.x, p.y + 4 * pixel);
      }
      ctx.strokeStyle = '#35241f';
      ctx.lineWidth = 3 * pixel;
      ctx.stroke();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5 * pixel;
      ctx.stroke();
    }
    ctx.restore();
  }

  function selection({ first, last }) {
    const x = Math.floor(Math.min(first.x, last.x));
    const y = Math.floor(Math.min(first.y, last.y));
    return {
      x, y,
      width: Math.ceil(Math.max(first.x, last.x)) - x,
      height: Math.ceil(Math.max(first.y, last.y)) - y
    };
  }

  function point(p, r) {
    return { x: clamp(p.x, r.width - 0.001), y: clamp(p.y, r.height - 0.001) };
  }

  function addPoint(stroke, p) {
    const at = { x: stroke.area.x + p.x, y: stroke.area.y + p.y };
    const prev = stroke.points[stroke.points.length - 1];
    if (prev && at.x === prev.x && at.y === prev.y) return;
    stroke.points.push(at);
    segment(stroke, prev || at, at, true);
  }

  function start(p) {
    if (!session) return;
    flush();
    const area = region();
    if (session.tool === 'crop') p = point(p, area);
    else if (p.x < 0 || p.x >= area.width || p.y < 0 || p.y >= area.height) return;
    const g = session.gesture = { first: p, last: p };
    if (brush()) {
      g.stroke = {
        area,
        radius: Math.max(0.75, session.diameter / (2 * view.scale)),
        restore: session.tool === 'restore',
        points: []
      };
      addPoint(g.stroke, p);
    }
    view.draw();
  }

  function move(p) {
    if (!session || !session.gesture) return;
    const g = session.gesture;
    g.last = point(p, region());
    if (g.stroke) addPoint(g.stroke, g.last);
    view.draw();
  }

  function cancel() {
    if (!session || !session.gesture) return;
    const stroke = session.gesture.stroke;
    session.gesture = null;
    // Starting a pinch must not leave a stray brush dot or move the stud.
    if (stroke) rebuild();
    else view.draw();
  }

  function refine(at, area) {
    const s = session;
    const selection = TryCutout.selectRegion(s.source, { ...at, area, tolerance: s.tolerance });
    if (!selection) {
      view.draw();
      byId('cutHint').textContent = '这里在原图中已透明，请点选有颜色的位置。';
      return;
    }
    const stroke = { ...at, area, restore: s.tool === 'keepRegion', selection };
    remember();
    s.state = { ...s.state, strokes: s.state.strokes.concat(stroke) };
    s.tuning = stroke;
    const changed = TryCutout.applyRegion(s.source, s.work, selection, stroke.restore);
    s.ctx.putImageData(s.work, 0, 0, area.x, area.y, area.width, area.height);
    refresh();
    if (!changed) {
      byId('cutHint').textContent = stroke.restore
        ? '此处已保留。可调大容差或点选淡显的细节。'
        : '此处已透明。可调大容差或点选残留背景。';
    }
  }

  // The slider replaces the last connected selection, always using the
  // original source. Shrinking a selection must bring back the old pixels.
  function updateRange() {
    const s = session;
    if (smart() && s.tuning) {
      const selection = TryCutout.selectRegion(s.source, { ...s.tuning, tolerance: s.tolerance });
      const strokes = s.state.strokes.slice(0, -1);
      s.tuning = { ...s.tuning, selection };
      strokes.push(s.tuning);
      s.state = { ...s.state, strokes };
    }
    rebuild();
  }

  function end(p) {
    const s = session;
    if (!s || !s.gesture) return;
    const g = s.gesture;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) move(p);
    s.gesture = null;
    const r = region();
    const at = { x: r.x + g.last.x, y: r.y + g.last.y };
    if (g.stroke) {
      remember();
      s.state = { ...s.state, strokes: s.state.strokes.concat(g.stroke) };
      refresh();
    } else if (smart()) {
      refine(at, r);
    } else if (s.tool === 'crop') {
      const rect = selection(g);
      if (rect.width < 2 || rect.height < 2) {
        byId('cutHint').textContent = '裁剪范围太小，请拖动框选更大的区域。';
        view.draw();
        return;
      }
      remember();
      const crop = { ...rect, x: r.x + rect.x, y: r.y + rect.y };
      s.state = { ...s.state, crop, half: 'all', split: null, keepMate: false, anchor: null };
      s.tool = 'anchor';
      refresh(true);
    } else if (s.tool === 'sample') {
      const i = (Math.floor(at.y) * s.source.width + Math.floor(at.x)) * 4;
      if (!s.source.data[i + 3]) {
        byId('cutHint').textContent = '这里已透明，请点选有颜色的背景。';
        return;
      }
      remember();
      const sample = Array.from(s.source.data.subarray(i, i + 3));
      s.state = { ...s.state, sample, remove: true };
      s.tool = 'anchor';
      rebuild(false, true);
    } else {
      remember();
      s.state = { ...s.state, anchor: at };
      controls();
      view.draw();
    }
  }

  function flush() {
    if (!session) return;
    session.sliding = false;
    if (session.frame) {
      cancelAnimationFrame(session.frame);
      session.frame = null;
      updateRange();
    }
  }

  function chooseTool(tool) {
    flush();
    cancel();
    if (session.tool !== tool) session.tuning = null;
    session.tool = tool;
    session.hover = null;
    view.pan = false;
    press(byId('cutPan'), false);
    controls();
    view.draw();
  }

  tools.forEach(el => el.onclick = () => chooseTool(el.dataset.cut));
  halves.forEach(el => el.onclick = () => {
    flush();
    const half = el.dataset.half;
    if (session.state.half === half) return;
    remember();
    session.tuning = null;
    session.state = { ...session.state, half, anchor: null };
    session.tool = 'anchor';
    refresh(true);
  });
  byId('backdrop').onclick = () => press(byId('backdrop'), surface.classList.toggle('dark'));
  remove.onchange = () => {
    const checked = remove.checked;
    flush();
    remember();
    session.state = { ...session.state, remove: checked };
    rebuild(false, checked);
  };
  range.oninput = () => {
    const s = session;
    Studio.range(range);
    const value = Number(range.value);
    if (brush()) {
      s.diameter = value;
      updateLabel();
      s.hover = view.imagePoint({ x: preview.clientWidth / 2, y: preview.clientHeight / 2 });
      view.draw();
      return;
    }
    if (smart()) {
      s.tolerance = value;
      updateLabel();
      if (!s.tuning) return;
    } else {
      if (!s.sliding) remember();
      s.sliding = true;
      s.state = { ...s.state, strength: value };
    }
    if (!s.frame) s.frame = requestAnimationFrame(() => {
      s.frame = null;
      if (session === s) updateRange();
    });
  };
  range.onchange = () => {
    flush();
    if (session && brush()) {
      session.hover = null;
      view.draw();
    }
  };
  byId('aiCut').onclick = async () => {
    const s=session;
    if (!s || s.pendingAI) return;
    flush();
    const prior=s.state;
    s.pendingAI=true;
    byId('aiCut').disabled=true;
    byId('aiHint').textContent='首次需加载模型，正在本机抠图…';
    try {
      const rect=region(prior);
      const crop=rect.width<s.source.width || rect.height<s.source.height ? rect : TryCutout.insetPhoto(s.source);
      const matte=await modelMatte(s.source,crop);
      if (s!==session) return;
      if (s.state!==prior) {
        byId('aiHint').textContent='已保留手动修改，可重新尝试 AI 抠图。';
        return;
      }
      if (!matte || !TryCutout.analyze(matte).bounds) {
        byId('aiHint').textContent='没有分离出清晰主体，请手动修边。';
        return;
      }
      remember();
      const initial=initialState(TryCutout.isolate(matte,true,TrySubject.select) || TryCutout.extract(matte));
      s.state={...initial, remove:true, aiMask:alphaFrom(matte)};
      if (crop) s.state.crop=crop;
      // A retry sees only the selected half. Keep the other product even
      // when the refined crop is now a single unsplit image.
      if (!initial.split && (prior.half==='left' || prior.keepMate)) s.state.keepMate=true;
      s.tuning=null;
      s.tool='anchor';
      s.pendingAI=false;
      rebuild(true);
    } catch {
      if (s===session) byId('aiHint').textContent='模型暂不可用，请手动修边或稍后再试。';
    } finally {
      s.pendingAI=false;
      if (s===session) byId('aiCut').disabled=false;
    }
  };
  byId('cutUndo').onclick = () => {
    flush();
    const s = session;
    if (!s.history.length) return;
    const previous = s.history.pop();
    s.tuning = null;
    const fit = previous.crop !== s.state.crop || previous.half !== s.state.half;
    s.state = previous;
    rebuild(fit);
  };
  byId('cutReset').onclick = () => {
    flush();
    remember();
    session.state = session.initial;
    session.tuning = null;
    session.tolerance = 32;
    session.diameter = 18;
    session.tool = 'anchor';
    rebuild(true);
  };
  byId('useProduct').onclick = () => {
    flush();
    const s = session;
    const bounds = s.analysis.bounds;
    if (!bounds) return Studio.notify('耳环已不可见，请先恢复耳环。');
    const lengthMm = length.value === '' ? null : Number(length.value);
    if (length.validity.badInput ||
        (lengthMm !== null && !(lengthMm >= 0.1 && lengthMm <= 500))) {
      length.focus();
      byId('cutHint').textContent = '请输入 0.1 至 500 毫米之间的长度，不知道可留空。';
      return;
    }
    const product = productFrom(s.work, s.state, s.analysis, lengthMm);
    if (!product) {
      chooseTool('anchor');
      byId('cutHint').textContent = '佩戴点落在空白处，请点击耳环上的耳针位置。';
      return;
    }
    dialog.close();
    s.onApply(product);
  };
  dialog.addEventListener('close', () => {
    if (!session || dialog.open) return;
    if (session.pendingAI) window.TrySegment?.cancel();
    if (session.frame) cancelAnimationFrame(session.frame);
    session.canvas.width = session.canvas.height = 1;
    if (session.reference) session.reference.width = session.reference.height = 1;
    preview.width = preview.height = 1;
    session = null;
  });

  function open(source, onApply, prior = null) {
    const { width, height } = source;
    const cut = TryCutout.extract(source);
    const initial = initialState(cut);
    const canvas = Studio.makeCanvas(cut);
    const ctx = canvas.getContext('2d');
    session = {
      source, onApply, initial, state: prior || initial,
      canvas, ctx, work: ctx.createImageData(width, height),
      history: [], tool: 'anchor', diameter: 18, tolerance: 32
    };
    length.value = prior?.lengthMm ?? '';
    byId('aiCut').disabled=false;
    surface.classList.remove('dark');
    press(byId('backdrop'), false);
    dialog.showModal();
    view.pan = false;
    press(byId('cutPan'), false);
    const sameBase = !prior || (prior.remove === cut.removed && !prior.sample && prior.strength === 32);
    rebuild(true, false, sameBase ? cut : null);
  }

  globalThis.TryProduct = { open, automatic, separate };
})();
