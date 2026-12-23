'use strict';
window.Studio = (() => {
  const byId = id => document.getElementById(id);
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  let timeout;
  function notify(text) {
    const box = byId('notice');
    (document.querySelector('dialog[open]') || document.body).appendChild(box);
    box.textContent = text;
    box.hidden = false;
    clearTimeout(timeout);
    timeout = setTimeout(() => { box.hidden = true; }, 3700);
  }

  function range(input) {
    const percent = (input.valueAsNumber - +input.min) / (+input.max - +input.min);
    input.style.setProperty('--fill', 100 * percent + '%');
  }

  function makeCanvas(image) {
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext('2d');
    if (!ctx) throw Error('无法创建画布，请关闭其他页面或换一张小图。');
    ctx.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    return c;
  }

  const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y);
  const center = (a, b) => ({x:(a.x+b.x)/2, y:(a.y+b.y)/2});

  // The zoom origin and pan are in CSS pixels. Editing callbacks always receive
  // coordinates in the unscaled source image, independent of device pixel ratio.
  class View {
    constructor(canvas, hooks) {
      this.canvas = canvas;
      this.hooks = hooks;
      this.width = this.height = 0;
      this.zoom = this.scale = 1;
      this.dx = this.dy = 0;
      this.pan = false;
      this.pointers = new Map();
      this.ctx = canvas.getContext('2d');
      if (typeof ResizeObserver !== 'undefined') {
        this.observer = new ResizeObserver(() => this.draw());
        this.observer.observe(canvas);
      } else window.addEventListener('resize', () => this.draw());
      const relative = event => {
        const r = canvas.getBoundingClientRect();
        return { x:event.clientX-r.left, y:event.clientY-r.top };
      };
      canvas.addEventListener('wheel', event => {
        if (!this.width) return;
        event.preventDefault();
        this.zoomBy(Math.exp(clamp(-event.deltaY * .002,-.4,.4)),relative(event));
      },{passive:false});
      // Choose the target once, on contact. A background drag never
      // becomes an object drag when it crosses the earring (or vice versa).
      const feedback = action => {
        canvas.classList.toggle('moving', Boolean(action));
        hooks.onGesture?.(action);
      };
      const cancelEdit = () => {
        if (this.action === 'pan' || this.action === 'pinch') return;
        if (hooks.onCancel) hooks.onCancel();
        else hooks.onEnd?.(this.imagePoint(this.last));
      };
      canvas.addEventListener('pointerdown', e => {
        if (!this.width || e.button > 0 || this.pointers.size >= 2) return;
        e.preventDefault();
        if (e.isTrusted && canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
        const p = relative(e);
        this.pointers.set(e.pointerId, p);
        if (this.pointers.size === 2) {
          cancelEdit();
          this.action = 'pinch';
          const [a,b] = this.pointers.values();
          this.pinch = { distance:Math.max(1,distance(a,b)), zoom:this.zoom,
            anchor:this.imagePoint(center(a,b)) };
          feedback('pinch');
          return;
        }
        this.last = this.origin = p;
        this.moved = false;
        this.slop = e.pointerType === 'touch' ? 5 : 2;
        this.action = this.pan || e.shiftKey ? 'pan'
          : hooks.onStart?.(this.imagePoint(p),e.pointerType) || 'edit';
        if (this.action === 'drag') feedback('drag');
      });
      const track = p => {
        if (this.action === 'edit') {
          hooks.onMove?.(this.imagePoint(p));
        } else {
          if (!this.moved && distance(this.origin,p) < this.slop) return;
          if (this.action === 'tap') {
            cancelEdit();
            this.action = 'pan';
          }
          if (this.action === 'drag') hooks.onMove?.(this.imagePoint(p));
          else if (this.action === 'pan') {
            if (!this.moved) feedback('pan');
            this.dx += p.x-this.last.x;
            this.dy += p.y-this.last.y;
            this.draw();
          }
          this.moved = true;
        }
        this.last = p;
      };
      canvas.addEventListener('pointermove', e => {
        const p = relative(e);
        if (!this.pointers.has(e.pointerId)) {
          if (e.pointerType === 'mouse') hooks.onHover?.(this.imagePoint(p));
          return;
        }
        this.pointers.set(e.pointerId,p);
        if (this.pointers.size === 2) {
          // Use the original midpoint and span so clamping at the minimum
          // zoom cannot cause drift when both fingers travel together.
          const [a,b] = this.pointers.values();
          const {anchor,zoom,distance:span} = this.pinch;
          const from = { x:this.left+anchor.x*this.scale, y:this.top+anchor.y*this.scale };
          this.zoomBy(zoom*distance(a,b)/(span*this.zoom),from,center(a,b));
        } else track(p);
      });
      canvas.addEventListener('pointerleave', () => hooks.onHover?.(null));
      const finish = e => {
        if (!this.pointers.delete(e.pointerId)) return;
        if (this.action !== 'pinch') {
          if (e.type !== 'pointerup') cancelEdit();
          else {
            const p = relative(e);
            if (this.action !== 'edit' && distance(this.last,p)>0) track(p);
            if (this.action !== 'pan') hooks.onEnd?.(this.imagePoint(p));
          }
        }
        // Once a second finger was involved, the remaining finger can
        // only pan until all contacts are lifted.
        this.pinch = null;
        this.action = this.pointers.size ? 'pan' : null;
        this.last = this.origin = this.pointers.values().next().value;
        this.moved = Boolean(this.action);
        feedback(this.action);
      };
      for (const type of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(type,finish);
    }
    fit(width=this.width, height=this.height) {
      this.width = width;
      this.height = height;
      this.zoom = 1;
      this.dx = this.dy = 0;
      this.pan = false;
      this.draw();
    }
    imagePoint(p) { return {x:(p.x-this.left)/this.scale,y:(p.y-this.top)/this.scale}; }
    zoomBy(factor, from, to) {
      if (!this.width) return;
      const mid = {x:this.canvas.clientWidth/2,y:this.canvas.clientHeight/2};
      from = from || mid;
      to = to || from;
      const zoom = clamp(this.zoom*factor,1,12);
      const changedMode = (zoom>1)!==(this.zoom>1);
      this.dx = to.x-mid.x + (mid.x+this.dx-from.x)*zoom/this.zoom;
      this.dy = to.y-mid.y + (mid.y+this.dy-from.y)*zoom/this.zoom;
      this.zoom = zoom;
      if (changedMode) this.hooks.onZoom?.();
      if (!this.hooks.freePan && this.zoom === 1 && this.pan) {
        this.pan = false;
        this.hooks.onPan?.(false);
      }
      this.draw();
    }
    bind(minus, plus, fit, pan) {
      this.controls = [minus,plus,fit,pan].map(byId);
      byId(minus).onclick = () => this.zoomBy(1/1.4);
      byId(plus).onclick = () => this.zoomBy(1.4);
      byId(fit).onclick = () => { this.fit(); this.hooks.onPan?.(false); };
      byId(pan).onclick = () => {
        this.pan = !this.pan;
        this.draw();
        this.hooks.onPan?.(this.pan);
      };
      this.draw();
    }
    draw() {
      const {canvas,ctx,width,height} = this;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h || !width || !height) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3, 2200/Math.max(w,h));
      const W = Math.round(w*dpr), H = Math.round(h*dpr);
      if (canvas.width !== W) canvas.width = W;
      if (canvas.height !== H) canvas.height = H;
      const s = this.scale = this.zoom*Math.min(w/width,h/height);
      // Keep most of the smaller span in sight even at fit zoom. The
      // separate cutout editor keeps its original, image-bound behavior.
      const limit = (box, image) => this.hooks.freePan
        ? (box+image)/2 - Math.min(image,box)*.6 : Math.max(0,(image-box)/2);
      const mx = limit(w,s*width), my = limit(h,s*height);
      this.dx = clamp(this.dx,-mx,mx);
      this.dy = clamp(this.dy,-my,my);
      this.left = (w-s*width)/2 + this.dx;
      this.top = (h-s*height)/2 + this.dy;
      ctx.setTransform(1,0,0,1,0,0);
      ctx.clearRect(0,0,W,H);
      ctx.save();
      ctx.setTransform(W/w*s,0,0,H/h*s,W/w*this.left,H/h*this.top);
      try { this.hooks.onDraw(ctx,this); } finally { ctx.restore(); }
      if (this.controls) {
        const [minus,plus,fit,hand] = this.controls;
        fit.textContent = Math.round(100*this.zoom)+'%';
        minus.disabled = this.zoom <= 1.0001;
        hand.disabled = !this.hooks.freePan && minus.disabled;
        plus.disabled = this.zoom >= 11.999;
        hand.setAttribute('aria-pressed',String(this.pan));
      }
      canvas.classList.toggle('pan',this.pan);
    }
  }
  return {notify, makeCanvas, range, View, clamp};
})();
