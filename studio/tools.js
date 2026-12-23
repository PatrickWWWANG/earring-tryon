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
      canvas.addEventListener('pointerdown', e => {
        if (!this.width || e.button > 0 || this.pointers.size >= 2) return;
        e.preventDefault();
        if (e.isTrusted && canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
        const p = relative(e);
        this.pointers.set(e.pointerId, p);
        if (this.pointers.size === 2) {
          if (this.action === 'edit') {
            if (hooks.onCancel) hooks.onCancel();
            else hooks.onEnd?.(this.imagePoint(this.last));
          }
          this.action = 'pinch';
        } else {
          this.last = p;
          this.action = this.pan || e.shiftKey ? 'pan' : 'edit';
          if (this.action === 'edit') hooks.onStart?.(this.imagePoint(p));
        }
      });
      canvas.addEventListener('pointermove', e => {
        const p = relative(e);
        if (!this.pointers.has(e.pointerId)) {
          if (e.pointerType === 'mouse') hooks.onHover?.(this.imagePoint(p));
          return;
        }
        const old = this.pointers.get(e.pointerId);
        this.pointers.set(e.pointerId,p);
        if (this.pointers.size === 2) {
          const other = [...this.pointers].find(([id]) => id !== e.pointerId)[1];
          const before = center(other,old), after = center(other,p);
          this.zoomBy(distance(other,p)/Math.max(1,distance(other,old)), before, after);
        } else if (this.action === 'edit') hooks.onMove?.(this.imagePoint(p));
        else if (this.action) {
          this.dx += p.x-old.x;
          this.dy += p.y-old.y;
          this.draw();
        }
        this.last = p;
      });
      canvas.addEventListener('pointerleave', () => hooks.onHover?.(null));
      const finish = e => {
        if (!this.pointers.delete(e.pointerId)) return;
        if (this.action === 'edit') {
          if (e.type !== 'pointerup' && hooks.onCancel) hooks.onCancel();
          else hooks.onEnd?.(this.imagePoint(e.type === 'pointerup' ? relative(e) : this.last));
        }
        this.action = this.pointers.size ? 'pan' : null;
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
      if (this.zoom === 1 && this.pan) {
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
      const mx = Math.max(0, (s*width-w)/2);
      const my = Math.max(0, (s*height-h)/2);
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
        minus.disabled = hand.disabled = this.zoom <= 1.0001;
        plus.disabled = this.zoom >= 11.999;
        hand.setAttribute('aria-pressed',String(this.pan));
      }
      canvas.classList.toggle('pan',this.pan);
    }
  }
  return {notify, makeCanvas, range, View, clamp};
})();
