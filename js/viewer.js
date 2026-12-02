/* ImageView: zoomable / pannable multi-channel composite viewer with mask overlays and scribbles. */
class ImageView {
  constructor(container, opts) {
    this.opts = opts || {};
    this.el = container;
    this.el.classList.add('imageview');
    this.canvas = document.createElement('canvas');
    this.el.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.full = document.createElement('canvas');
    this.ov = document.createElement('canvas');
    this.sc = document.createElement('canvas');
    this.imgs = null; this.w = 0; this.h = 0;
    this.zoom = 1; this.ox = 0; this.oy = 0; this.fitted = true;
    this.overlay = null; this.showOverlay = true;
    this.scribble = null; this.scribbleMode = 0; this.brush = 6; this.showScribbles = true;
    this.placeholder = this.opts.placeholder || '';
    this._bind();
    new ResizeObserver(() => this._resize()).observe(this.el);
    this._resize();
  }
  _resize() {
    const r = this.el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.canvas.style.width = r.width + 'px'; this.canvas.style.height = r.height + 'px';
    if (this.fitted) this.fit(); else this.draw();
  }
  fit() {
    if (!this.w) { this.draw(); return; }
    const cw = this.canvas.width, ch = this.canvas.height;
    this.zoom = Math.min(cw / this.w, ch / this.h);
    this.ox = (cw - this.w * this.zoom) / 2; this.oy = (ch - this.h * this.zoom) / 2;
    this.fitted = true; this.draw();
  }
  toImage(ev) {
    const r = this.canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const cx = (ev.clientX - r.left) * dpr, cy = (ev.clientY - r.top) * dpr;
    return { x: (cx - this.ox) / this.zoom, y: (cy - this.oy) / this.zoom, cx, cy };
  }
  _bind() {
    const c = this.canvas;
    const zoomAt = (cx, cy, f) => {
      const x = (cx - this.ox) / this.zoom, y = (cy - this.oy) / this.zoom;
      const nz = Math.max(0.05, Math.min(40, this.zoom * f));
      this.ox = cx - x * nz; this.oy = cy - y * nz; this.zoom = nz; this.fitted = false; this.draw();
    };
    this.zoomBy = (f) => zoomAt(this.canvas.width / 2, this.canvas.height / 2, f);
    c.addEventListener('wheel', (e) => {
      if (!this.w) return;
      e.preventDefault();
      const p = this.toImage(e);
      // pinch on a trackpad arrives as ctrl+wheel (Chrome, Firefox, Edge)
      if (e.ctrlKey) { zoomAt(p.cx, p.cy, Math.exp(-e.deltaY * 0.01)); return; }
      // two-finger scroll on a trackpad pans; a mouse wheel zooms
      const touchpad = e.wheelDeltaY !== undefined && e.wheelDeltaY !== 0 ? Math.abs(e.wheelDeltaY) !== 120 && e.wheelDeltaY % 120 !== 0 && (e.wheelDeltaY === -3 * e.deltaY || Math.abs(e.deltaY) < 50) : (e.deltaMode === 0 && (e.deltaX !== 0 || !Number.isInteger(e.deltaY)));
      if (touchpad) {
        const dpr = window.devicePixelRatio || 1;
        this.ox -= e.deltaX * dpr; this.oy -= e.deltaY * dpr; this.fitted = false; this.draw();
      } else zoomAt(p.cx, p.cy, Math.exp(-(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY) * 0.0015));
    }, { passive: false });
    // Safari pinch (GestureEvent)
    let gScale = 1;
    c.addEventListener('gesturestart', (e) => { e.preventDefault(); gScale = 1; });
    c.addEventListener('gesturechange', (e) => {
      e.preventDefault(); if (!this.w) return;
      const p = this.toImage(e); zoomAt(p.cx, p.cy, e.scale / gScale); gScale = e.scale;
    });
    c.addEventListener('gestureend', (e) => e.preventDefault());
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      if (!this.w) return;
      c.setPointerCapture(e.pointerId);
      if (this.scribbleMode && e.button === 0 && !e.shiftKey) { drag = { paint: true }; this._paint(e); return; }
      drag = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy };
      c.style.cursor = 'grabbing';
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.toImage(e);
      if (drag && drag.paint) { this._paint(e); }
      else if (drag) {
        const dpr = window.devicePixelRatio || 1;
        this.ox = drag.ox + (e.clientX - drag.x) * dpr; this.oy = drag.oy + (e.clientY - drag.y) * dpr; this.fitted = false; this.draw();
      }
      if (this.onHover && this.w) {
        const x = Math.floor(p.x), y = Math.floor(p.y);
        this.onHover(x >= 0 && y >= 0 && x < this.w && y < this.h ? { x, y } : null, e);
      }
      if (this.scribbleMode) { this._cursor = p; this.draw(); }
    });
    const end = (e) => { if (drag && drag.paint && this.onScribble) this.onScribble(); drag = null; c.style.cursor = this.scribbleMode ? 'crosshair' : 'grab'; };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => { this._cursor = null; if (this.onHover) this.onHover(null); this.draw(); });
    c.addEventListener('dblclick', () => this.fit());
    c.style.cursor = 'grab';
  }
  setScribbleMode(mode) { this.scribbleMode = mode; this.canvas.style.cursor = mode ? 'crosshair' : 'grab'; this.draw(); }
  setScribbles(arr) {
    this.scribble = arr;
    this.sc.width = this.w; this.sc.height = this.h;
    const ctx = this.sc.getContext('2d');
    ctx.clearRect(0, 0, this.w, this.h);
    if (arr) {
      const id = ctx.createImageData(this.w, this.h);
      for (let i = 0; i < arr.length; i++) {
        if (!arr[i]) continue;
        const c = arr[i] === 1 ? [255, 210, 0] : [0, 170, 255];
        id.data[i * 4] = c[0]; id.data[i * 4 + 1] = c[1]; id.data[i * 4 + 2] = c[2]; id.data[i * 4 + 3] = 170;
      }
      ctx.putImageData(id, 0, 0);
    }
    this.draw();
  }
  _paint(e) {
    if (!this.scribble) return;
    const p = this.toImage(e);
    const r = this.brush, cls = e.buttons === 2 || e.altKey ? 0 : this.scribbleMode; // alt = erase
    const ctx = this.sc.getContext('2d');
    const x0 = Math.max(0, Math.floor(p.x - r)), x1 = Math.min(this.w - 1, Math.ceil(p.x + r));
    const y0 = Math.max(0, Math.floor(p.y - r)), y1 = Math.min(this.h - 1, Math.ceil(p.y + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if ((x - p.x) ** 2 + (y - p.y) ** 2 <= r * r) this.scribble[y * this.w + x] = cls;
    }
    if (cls === 0) { ctx.save(); ctx.globalCompositeOperation = 'destination-out'; }
    else ctx.fillStyle = cls === 1 ? 'rgba(255,210,0,0.67)' : 'rgba(0,170,255,0.67)';
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
    if (cls === 0) ctx.restore();
    this.draw();
  }

  /** imgs: {Ph?, C1?, C2?} decoded tiff objects (same size). disp: {Ph:{on,min,max,color}, ...}; unmix {redInGreen, greenInRed} %. */
  setImages(imgs, disp, unmix) {
    this.imgs = imgs;
    const any = imgs && (imgs.Ph || imgs.C1 || imgs.C2 || Object.values(imgs).find(Boolean));
    const nw = any ? any.width : 0, nh = any ? any.height : 0;
    const sizeChanged = nw !== this.w || nh !== this.h;
    this.w = nw; this.h = nh;
    if (sizeChanged) { this.full.width = nw; this.full.height = nh; this.ov.width = nw; this.ov.height = nh; this.sc.width = nw; this.sc.height = nh; this.overlay = null; }
    this.render(disp, unmix);
    if (sizeChanged || this.fitted) this.fit(); else this.draw();
  }
  render(disp, unmix) {
    if (disp) this.disp = disp; if (unmix) this.unmix = unmix;
    if (!this.imgs || !this.w) { this.draw(); return; }
    compositeInto(this.full, this.imgs, this.disp, this.unmix);
    this.draw();
  }
  /** layers: [{type:'mask'|'labels', data, color:'#rrggbb', fill:bool, alpha}] */
  setOverlay(layers) {
    this.overlay = layers;
    const ctx = this.ov.getContext('2d');
    ctx.clearRect(0, 0, this.w, this.h);
    if (!layers || !layers.length || !this.w) { this.draw(); return; }
    const w = this.w, h = this.h;
    const id = ctx.createImageData(w, h); const px = id.data;
    for (const L of layers) {
      if (!L || !L.data || L.hidden || L.data.length !== w * h) continue;
      const c = hexToRgb(L.color), d = L.data;
      const A = Math.round(255 * (L.alpha !== undefined ? L.alpha : 1));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, v = d[i]; if (!v) continue;
        const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 || d[i - 1] !== v || d[i + 1] !== v || d[i - w] !== v || d[i + w] !== v;
        if (edge || L.fill) {
          const a = edge ? 255 : A;
          px[i * 4] = c[0]; px[i * 4 + 1] = c[1]; px[i * 4 + 2] = c[2]; px[i * 4 + 3] = Math.max(px[i * 4 + 3], a);
        }
      }
    }
    ctx.putImageData(id, 0, 0);
    this.draw();
  }
  draw() {
    const ctx = this.ctx, cw = this.canvas.width, ch = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = getComputedStyle(this.el).getPropertyValue('--viewer-bg') || '#000';
    ctx.fillRect(0, 0, cw, ch);
    if (!this.w) {
      if (this.placeholder) { ctx.fillStyle = '#8892a0'; ctx.font = `${14 * (window.devicePixelRatio || 1)}px system-ui`; ctx.textAlign = 'center'; ctx.fillText(this.placeholder, cw / 2, ch / 2); }
      return;
    }
    ctx.imageSmoothingEnabled = this.zoom < 1.5;
    ctx.setTransform(this.zoom, 0, 0, this.zoom, this.ox, this.oy);
    ctx.drawImage(this.full, 0, 0);
    if (this.overlay && this.showOverlay) ctx.drawImage(this.ov, 0, 0);
    if (this.scribble && this.showScribbles) ctx.drawImage(this.sc, 0, 0);
    if (this.scribbleMode && this._cursor) {
      ctx.strokeStyle = this.scribbleMode === 1 ? '#ffd200' : '#00aaff'; ctx.lineWidth = 1.5 / this.zoom;
      ctx.beginPath(); ctx.arc(this._cursor.x, this._cursor.y, this.brush, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // scale bar
    const px = this.pixelSize || 0;
    if (px) {
      const dpr = window.devicePixelRatio || 1;
      const targetPx = 120 * dpr; const um = targetPx / this.zoom * px;
      const nice = [10, 20, 50, 100, 200, 500, 1000].find(v => v >= um * 0.5) || 1000;
      const len = nice / px * this.zoom;
      ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(cw - len - 30 * dpr, ch - 34 * dpr, len + 20 * dpr, 26 * dpr);
      ctx.fillStyle = '#fff'; ctx.fillRect(cw - len - 20 * dpr, ch - 16 * dpr, len, 3 * dpr);
      ctx.font = `${11 * dpr}px system-ui`; ctx.textAlign = 'center'; ctx.fillText(nice + ' µm', cw - len / 2 - 20 * dpr, ch - 20 * dpr);
    }
  }
  /** Export the current composite (+ overlay) at native resolution as PNG blob. */
  exportPNG(withOverlay) {
    const c = document.createElement('canvas'); c.width = this.w; c.height = this.h;
    const ctx = c.getContext('2d'); ctx.drawImage(this.full, 0, 0);
    if (withOverlay && this.overlay) ctx.drawImage(this.ov, 0, 0);
    return new Promise(res => c.toBlob(res, 'image/png'));
  }
}
function hexToRgb(h) {
  h = (h || '#ffffff').replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Draw a multi-channel composite of decoded images into a canvas (sized to the images). */
function compositeInto(canvas, imgs, disp, unmix) {
  unmix = unmix || { redInGreen: 0, greenInRed: 0 };
  const any = Object.values(imgs).find(Boolean); if (!any) return;
  const w = any.width, h = any.height, n = w * h;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  const id = ctx.createImageData(w, h);
  const acc = new Float32Array(n * 3);
  const G = imgs.C1, R = imgs.C2;
  const a = (unmix.redInGreen || 0) / 100, b = (unmix.greenInRed || 0) / 100;
  for (const ch of Object.keys(imgs)) {
    const im = imgs[ch]; const d = disp[ch];
    if (!im || !d || !d.on) continue;
    const col = hexToRgb(d.color);
    const s = im.meta && im.meta.scale ? im.meta.scale : 1, bias = im.meta && im.meta.bias || 0;
    const lo = d.min, span = Math.max(1e-6, d.max - d.min), gam = d.gamma || 1;
    const data = im.data;
    const other = ch === 'C1' && R && a ? R : (ch === 'C2' && G && b ? G : null);
    const os = other && other.meta ? other.meta.scale : 1, ob = other && other.meta ? (other.meta.bias || 0) : 0, k = ch === 'C1' ? a : b;
    for (let i = 0; i < n; i++) {
      let v = data[i] / s - bias;
      if (other) v -= k * (other.data[i] / os - ob);
      let t = (v - lo) / span; t = t < 0 ? 0 : (t > 1 ? 1 : t);
      if (gam !== 1) t = Math.pow(t, gam);
      acc[i * 3] += t * col[0]; acc[i * 3 + 1] += t * col[1]; acc[i * 3 + 2] += t * col[2];
    }
  }
  const px = id.data;
  for (let i = 0; i < n; i++) { px[i * 4] = acc[i * 3]; px[i * 4 + 1] = acc[i * 3 + 1]; px[i * 4 + 2] = acc[i * 3 + 2]; px[i * 4 + 3] = 255; }
  ctx.putImageData(id, 0, 0);
}
