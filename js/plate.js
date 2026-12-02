/* PlateView: microplate grid with plate-map colouring, selection and thumbnails. */
const PALETTE = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f', '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#bab0ac',
  '#1f77b4', '#aec7e8', '#ffbb78', '#98df8a', '#ff9896', '#c5b0d5', '#c49c94', '#f7b6d2', '#dbdb8d', '#9edae5'];

class PlateView {
  constructor(el, opts) {
    this.el = el; this.opts = Object.assign({ mode: 'single', labels: true }, opts || {});
    this.rows = 8; this.cols = 12; this.dataWells = new Set(); this.pm = null; this.colorBy = 'Compound';
    this.selection = new Set(); this.active = null; this.thumbs = {}; this.marks = new Set();
    el.classList.add('plate');
    el.addEventListener('contextmenu', e => e.preventDefault());
  }
  setData(o) { Object.assign(this, o); this.render(); }
  wellName(r, c) { return String.fromCharCode(65 + r) + (c + 1); }
  colors() {
    // returns {well: css color} and legend entries
    const out = {}, legend = [];
    if (!this.pm || this.colorBy === 'none') return { out, legend };
    if (this.colorBy === 'group') {
      const keys = {};
      Object.keys(this.pm.wells).sort(Archive.wellSort).forEach(w => {
        if (this.onlyData && !this.dataWells.has(w)) return;
        const k = Archive.groupKey(this.pm, w);
        if (!(k in keys)) { keys[k] = PALETTE[Object.keys(keys).length % PALETTE.length]; legend.push({ color: keys[k], label: k }); }
        out[w] = keys[k];
      });
      return { out, legend };
    }
    const type = this.colorBy;
    // concentration ranges per item name for shading
    const ranges = {};
    Object.values(this.pm.wells).forEach(w => w.items.forEach(it => {
      if (it.type !== type || it.conc === undefined || !(it.conc > 0)) return;
      const r = ranges[it.name] || (ranges[it.name] = { lo: Infinity, hi: -Infinity, color: it.color });
      r.lo = Math.min(r.lo, Math.log10(it.conc)); r.hi = Math.max(r.hi, Math.log10(it.conc));
    }));
    const seen = {};
    Object.values(this.pm.wells).forEach(w => {
      const it = w.items.find(i => i.type === type);
      if (!it) return;
      let col = it.color;
      if (it.conc !== undefined && ranges[it.name] && ranges[it.name].hi > ranges[it.name].lo) {
        const r = ranges[it.name], t = (Math.log10(it.conc) - r.lo) / (r.hi - r.lo);
        col = `color-mix(in srgb, ${it.color} ${Math.round(25 + 75 * t)}%, #0d1015)`;
      }
      out[w.name] = col;
      if (!seen[it.name]) { seen[it.name] = 1; legend.push({ color: it.color, label: it.name + (ranges[it.name] ? ` (${Archive.fmtConc(10 ** ranges[it.name].lo)}–${Archive.fmtConc(10 ** ranges[it.name].hi)} ${it.units})` : '') }); }
    });
    return { out, legend };
  }
  render() {
    const el = this.el; el.innerHTML = '';
    el.classList.toggle('squares', this.rows * this.cols >= 384);
    el.style.gridTemplateColumns = `18px repeat(${this.cols}, minmax(0, 1fr))`;
    const { out } = this.colors();
    el.appendChild(Object.assign(document.createElement('div'), { className: 'hdr', textContent: '' }));
    for (let c = 0; c < this.cols; c++) {
      const h = Object.assign(document.createElement('div'), { className: 'hdr', textContent: c + 1 });
      h.onclick = () => this._selectSet(Array.from({ length: this.rows }, (_, r) => this.wellName(r, c)));
      el.appendChild(h);
    }
    this.cells = {};
    for (let r = 0; r < this.rows; r++) {
      const h = Object.assign(document.createElement('div'), { className: 'hdr', textContent: String.fromCharCode(65 + r) });
      h.onclick = () => this._selectSet(Array.from({ length: this.cols }, (_, c) => this.wellName(r, c)));
      el.appendChild(h);
      for (let c = 0; c < this.cols; c++) {
        const name = this.wellName(r, c);
        const d = document.createElement('div');
        d.className = 'well' + (this.dataWells.has(name) ? ' has-data' : ' nodata');
        d.dataset.well = name;
        if (out[name]) d.style.background = out[name];
        if (this.thumbs[name]) d.appendChild(this.thumbs[name]);
        if (this.opts.labels) d.appendChild(Object.assign(document.createElement('span'), { className: 'wl', textContent: name }));
        if (this.marks.has(name)) d.appendChild(Object.assign(document.createElement('span'), { className: 'dot' }));
        d.title = name + (this.pm ? '\n' + Archive.wellLabel(this.pm, name).replace(/ · /g, '\n') : '') + (this.dataWells.has(name) ? '' : '\n(no images)');
        el.appendChild(d);
        this.cells[name] = d;
      }
    }
    this._applySel();
    this._bindDrag();
  }
  _selectSet(wells) {
    if (this.opts.mode !== 'multi') return;
    wells = wells.filter(w => this.dataWells.has(w));
    const allIn = wells.every(w => this.selection.has(w));
    wells.forEach(w => allIn ? this.selection.delete(w) : this.selection.add(w));
    this._applySel(); this.onSelect && this.onSelect(this.selection);
  }
  _bindDrag() {
    let start = null, base = null, adding = true;
    const wellAt = (e) => { const t = document.elementFromPoint(e.clientX, e.clientY); const d = t && t.closest && t.closest('.well'); return d && this.el.contains(d) ? d.dataset.well : null; };
    this.el.onpointerdown = (e) => {
      const w = wellAt(e); if (!w || !this.dataWells.has(w)) return;
      if (this.opts.mode !== 'multi') { this.active = w; this._applySel(); this.onClick && this.onClick(w, e); return; }
      start = w; base = new Set(this.selection); adding = !(this.selection.has(w) && !e.shiftKey);
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !this.selection.has(w)) base = new Set();
      this._rect(start, w, base, adding);
      this.el.setPointerCapture(e.pointerId);
    };
    this.el.onpointermove = (e) => { if (!start) return; const w = wellAt(e); if (w) this._rect(start, w, base, adding); };
    this.el.onpointerup = () => { if (start) { start = null; this.onSelect && this.onSelect(this.selection); } };
    this.el.ondblclick = (e) => { const w = wellAt(e); if (w && this.onDblClick) this.onDblClick(w); };
  }
  _rect(a, b, base, adding) {
    const pa = a.match(/^([A-Z])(\d+)$/), pb = b.match(/^([A-Z])(\d+)$/);
    const r0 = Math.min(pa[1].charCodeAt(0), pb[1].charCodeAt(0)) - 65, r1 = Math.max(pa[1].charCodeAt(0), pb[1].charCodeAt(0)) - 65;
    const c0 = Math.min(+pa[2], +pb[2]) - 1, c1 = Math.max(+pa[2], +pb[2]) - 1;
    const sel = new Set(base);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) { const w = this.wellName(r, c); if (!this.dataWells.has(w)) continue; adding ? sel.add(w) : sel.delete(w); }
    this.selection = sel; this._applySel();
  }
  setSelection(s) { this.selection = new Set(s); this._applySel(); }
  setActive(w) { this.active = w; this._applySel(); }
  _applySel() {
    if (!this.cells) return;
    for (const [w, d] of Object.entries(this.cells)) {
      d.classList.toggle('selected', this.selection.has(w));
      d.classList.toggle('active', this.active === w);
    }
  }
  setThumb(well, canvas) {
    if (canvas) this.thumbs[well] = canvas; else delete this.thumbs[well];
    const d = this.cells && this.cells[well]; if (!d) return;
    d.querySelectorAll('canvas').forEach(c => c.remove());
    if (canvas) d.insertBefore(canvas, d.firstChild);
  }
  clearThumbs() { Object.keys(this.thumbs).forEach(w => this.setThumb(w, null)); this.thumbs = {}; }
  legendHTML() {
    const { legend } = this.colors();
    return legend.map(l => `<div class="li"><span class="sw" style="background:${l.color}"></span><span>${esc(l.label)}</span></div>`).join('');
  }
}
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ----------------------------------------------------------- worker pool */
class WorkerPool {
  constructor(n) {
    const src = `${IncuCore.toString()}
const C = IncuCore();
self.onmessage = async (e) => {
  const { id, type, files, def, opt, samples } = e.data;
  try {
    if (type === 'train') {
      const S = [];
      for (const s of samples) {
        const img = await C.decodeTiff(await s.file.arrayBuffer());
        S.push({ img: C.toFloat(img.data), w: img.width, h: img.height, labels: s.labels });
      }
      const model = C.trainPixelClassifier(S, opt);
      self.postMessage({ id, ok: true, result: model });
      return;
    }
    const imgs = {};
    for (const k in files) if (files[k]) imgs[k] = await C.decodeTiff(await files[k].arrayBuffer());
    const r = C.analyzeImageSet(imgs, def, opt);
    const transfer = [];
    for (const k of ['phase', 'green', 'red', 'overlap']) if (r[k]) for (const kk of ['labels', 'mask', 'score']) if (r[k][kk]) transfer.push(r[k][kk].buffer);
    self.postMessage({ id, ok: true, result: r }, transfer);
  } catch (err) { self.postMessage({ id, ok: false, error: (err && err.message) || String(err) }); }
};`;
    this.url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    this.n = 0; this.pauseMs = 0; this.paused = false;
    this.workers = []; this.queue = []; this.pending = new Map(); this.seq = 0;
    this.setSize(n || Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)));
  }
  /** Change the number of worker threads; busy workers finish their current image first. */
  setSize(n) {
    n = Math.max(1, Math.round(n));
    this.n = n;
    this.workers = this.workers.filter(w => !w.retire);
    while (this.workers.length < n) this._spawn();
    let extra = this.workers.length - n;
    for (const w of this.workers.slice().reverse()) {
      if (extra <= 0) break;
      w.retire = true; extra--;
      if (!w.busy) w.terminate();
    }
    this.workers = this.workers.filter(w => !(w.retire && !w.busy));
    this._next();
  }
  setPaused(p) { this.paused = p; if (!p) this._next(); }
  _spawn() {
    const w = new Worker(this.url);
    w.busy = false;
    w.onmessage = (e) => {
      const { id, ok, result, error } = e.data; const p = this.pending.get(id); this.pending.delete(id);
      const release = () => {
        if (w.retire) { w.terminate(); this.workers = this.workers.filter(x => x !== w); }
        w.busy = false; this._next();
      };
      // optional breathing pause between images keeps the computer responsive
      if (this.pauseMs > 0) setTimeout(release, this.pauseMs); else release();
      if (p) ok ? p.resolve(result) : p.reject(new Error(error));
    };
    w.onerror = (e) => { console.error(e); };
    this.workers.push(w);
  }
  run(msg) {
    return new Promise((resolve, reject) => { const id = ++this.seq; this.queue.push({ id, msg, resolve, reject }); this._next(); });
  }
  _next() {
    if (this.paused) return;
    for (const w of this.workers) {
      if (w.busy || w.retire || !this.queue.length) continue;
      const job = this.queue.shift(); w.busy = true;
      this.pending.set(job.id, job);
      w.postMessage(Object.assign({ id: job.id }, job.msg));
    }
  }
  cancelQueued() { const q = this.queue; this.queue = []; q.forEach(j => j.reject(new Error('cancelled'))); }
}
