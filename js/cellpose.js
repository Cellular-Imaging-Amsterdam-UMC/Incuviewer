/* Cellpose-SAM engine: model download/cache (IndexedDB, resumable), ONNX Runtime Web (WebGPU) session in a
 * Blob worker (works from file://), segmentation calls with progress. */
const CELLPOSE_MODEL = {
  id: 'cpsam_fp16_v1',
  name: 'Cellpose-SAM (cpsam, FP16 ONNX)',
  url: 'https://huggingface.co/jax-image-tools/cellpose-sam-onnx/resolve/main/cpsam_fp16.onnx',
  size: 616901562,
  credit: 'Cellpose-SAM: Pachitariu, Rariden & Stringer 2025 (BSD-3). ONNX export: cellpose-js, The Jackson Laboratory (MIT).',
};
const ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.26.0/dist/';

function cellposeWorkerSource() {
  return `${CellposeCore.toString()}
const CP = CellposeCore();
const ORT_BASE = ${JSON.stringify(ORT_BASE)};
const CHUNK = 8 * 1024 * 1024;
let session = null, sessionEP = null, abortCtl = null;
const post = (m, t) => self.postMessage(m, t || []);

// ---------------- IndexedDB chunk store
// Falls back to an in-memory store when IndexedDB is blocked (e.g. Safari for file:// pages):
// the model then lives only until the tab is closed.
let persistent = true;
const mem = { chunks: new Map(), meta: new Map() };
const memDB = { mem: true };
let dbPromise = null;
function idb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((res) => {
    let r;
    try { r = indexedDB.open('incuview-models', 1); } catch (e) { persistent = false; res(memDB); return; }
    r.onupgradeneeded = () => { r.result.createObjectStore('chunks'); r.result.createObjectStore('meta'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { persistent = false; res(memDB); };
    r.onblocked = () => { persistent = false; res(memDB); };
  });
  return dbPromise;
}
function tx(db, store, mode, fn) {
  if (db.mem) { // minimal IDBObjectStore emulation
    const m = mem[store];
    const s = { get: (k) => ({ result: m.get(k) }), put: (v, k) => { m.set(k, v); return {}; }, delete: (k) => { m.delete(k); return {}; } };
    const out = fn(s); return Promise.resolve(out && 'result' in out ? out.result : undefined);
  }
  return new Promise((res, rej) => { const t = db.transaction(store, mode); const s = t.objectStore(store); const out = fn(s); t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('IndexedDB transaction aborted (disk full?)')); });
}
const getMeta = async (db, id) => tx(db, 'meta', 'readonly', s => s.get(id));
async function status(model) {
  const db = await idb();
  const meta = await getMeta(db, model.id);
  const have = meta ? meta.done.filter(Boolean).length : 0;
  const n = Math.ceil(model.size / CHUNK);
  let quota = null; try { if (navigator.storage && navigator.storage.estimate) quota = await navigator.storage.estimate(); } catch (e) {}
  return { cachedBytes: Math.min(model.size, have * CHUNK), total: model.size, complete: !!meta && have === n, quota, persistent };
}
async function probe(model) {
  const info = { webgpu: false, adapter: null, f16: false };
  try {
    if (self.navigator && navigator.gpu) {
      const ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (ad) {
        info.webgpu = true;
        info.f16 = ad.features.has('shader-f16');
        try { const i = ad.info || (ad.requestAdapterInfo ? await ad.requestAdapterInfo() : {}); info.adapter = [i.vendor, i.architecture, i.description].filter(Boolean).join(' ') || 'GPU'; } catch (e) { info.adapter = 'GPU'; }
        info.maxBuffer = ad.limits.maxBufferSize; info.maxStorage = ad.limits.maxStorageBufferBindingSize;
      }
    }
  } catch (e) { info.error = String(e); }
  Object.assign(info, await status(model));
  info.loaded = !!session; info.ep = sessionEP;
  return info;
}
async function storeChunk(db, model, i, bytes) {
  await tx(db, 'chunks', 'readwrite', s => s.put(bytes, model.id + ':' + i));
  const meta = (await getMeta(db, model.id)) || { id: model.id, total: model.size, chunk: CHUNK, done: [] };
  meta.done[i] = 1;
  await tx(db, 'meta', 'readwrite', s => s.put(meta, model.id));
}
async function download(model, file) {
  abortCtl = new AbortController();
  const db = await idb();
  const n = Math.ceil(model.size / CHUNK);
  const meta = (await getMeta(db, model.id)) || { done: [] };
  let loaded = meta.done.filter(Boolean).length * CHUNK;
  const t0 = performance.now(), base = loaded;
  let lastPost = 0;
  const progress = (force) => {
    const now = performance.now();
    if (!force && now - lastPost < 150) return; lastPost = now;
    const el = (now - t0) / 1000, speed = el > 0.3 ? (loaded - base) / el : 0;
    post({ type: 'progress', loaded: Math.min(loaded, model.size), total: model.size, speed, eta: speed > 0 ? (model.size - loaded) / speed : null });
  };
  if (file && file.size !== model.size) throw new Error('Selected file has ' + file.size + ' bytes, expected ' + model.size + ' (cpsam_fp16.onnx).');
  for (let i = 0; i < n; i++) {
    if (meta.done[i]) continue;
    if (abortCtl.signal.aborted) throw new Error('cancelled');
    const start = i * CHUNK, end = Math.min(model.size, start + CHUNK) - 1;
    let bytes;
    if (file) { bytes = new Uint8Array(await file.slice(start, end + 1).arrayBuffer()); loaded += bytes.length; }
    else {
      let attempt = 0;
      for (;;) {
        try {
          const r = await fetch(model.url, { headers: { Range: 'bytes=' + start + '-' + end }, signal: abortCtl.signal, cache: 'no-store' });
          if (r.status !== 206 && r.status !== 200) throw new Error('HTTP ' + r.status);
          const reader = r.body.getReader(); const parts = []; let got = 0;
          for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; loaded += value.length; progress(); }
          if (r.status === 200 && got !== end - start + 1) { // server ignored Range
            throw new Error('Server does not support ranged downloads');
          }
          bytes = new Uint8Array(got); let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
          if (bytes.length !== end - start + 1) { loaded -= bytes.length; throw new Error('short chunk'); }
          break;
        } catch (e) {
          if (abortCtl.signal.aborted) throw new Error('cancelled');
          if (++attempt > 4) throw e;
          post({ type: 'status', text: 'Network problem (' + e.message + '), retrying…' });
          await new Promise(r => setTimeout(r, 1500 * attempt));
        }
      }
    }
    await storeChunk(db, model, i, bytes);
    meta.done[i] = 1;
    progress(true);
  }
  return status(model);
}
async function removeModel(model) {
  session = null; sessionEP = null;
  const db = await idb();
  await tx(db, 'chunks', 'readwrite', s => { const n = Math.ceil(model.size / CHUNK); for (let i = 0; i < n; i++) s.delete(model.id + ':' + i); });
  await tx(db, 'meta', 'readwrite', s => s.delete(model.id));
  return status(model);
}
async function load(model, ep) {
  if (session && sessionEP === ep) return { ep };
  const st = await status(model);
  if (!st.complete) throw new Error('Model is not downloaded yet.');
  post({ type: 'status', text: 'Reading model from browser storage…' });
  const db = await idb();
  const n = Math.ceil(model.size / CHUNK);
  const bytes = new Uint8Array(model.size);
  for (let i = 0; i < n; i++) {
    const c = await tx(db, 'chunks', 'readonly', s => s.get(model.id + ':' + i));
    if (!c) throw new Error('Cached model is incomplete (chunk ' + i + ' missing). Delete and download again.');
    bytes.set(c instanceof Uint8Array ? c : new Uint8Array(c), i * CHUNK);
  }
  post({ type: 'status', text: 'Loading ONNX Runtime…' });
  if (typeof ort === 'undefined') importScripts(ORT_BASE + 'ort.webgpu.min.js');
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.proxy = false;
  post({ type: 'status', text: ep === 'webgpu' ? 'Compiling model for your GPU (one-time, ~10–60 s)…' : 'Creating CPU session (slow)…' });
  session = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
  sessionEP = ep;
  return { ep };
}
async function runTile(tile) {
  const input = new ort.Tensor('float16', CP.f32ToF16(tile), [1, 3, CP.BSIZE, CP.BSIZE]);
  const outName = session.outputNames.includes('flows_cellprob') ? 'flows_cellprob' : session.outputNames[0];
  const out = await session.run({ [session.inputNames[0]]: input }, [outName]);
  const t = out[outName];
  let d = t.data;
  if (t.type === 'float16') d = (d instanceof Uint16Array) ? CP.f16ToF32(d) : Float32Array.from(d);
  if (t.dispose) t.dispose();
  return d;
}
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'cancel') { if (abortCtl) abortCtl.abort(); return; }
    let result;
    if (m.type === 'probe') result = await probe(m.model);
    else if (m.type === 'download') result = await download(m.model, m.file);
    else if (m.type === 'remove') result = await removeModel(m.model);
    else if (m.type === 'load') result = await load(m.model, m.ep);
    else if (m.type === 'segment') {
      if (!session) throw new Error('Model not loaded');
      abortCtl = new AbortController();
      const r = await CP.segment(m.channels, m.w, m.h, Object.assign({}, m.opts, {
        signal: abortCtl.signal,
        onProgress: (d, n, stage) => post({ type: 'segprogress', id: m.id, done: d, total: n, stage }),
      }), runTile);
      post({ type: 'result', id: m.id, result: r }, [r.labels.buffer]);
      return;
    }
    post({ type: 'result', id: m.id, result });
  } catch (err) {
    post({ type: 'error', id: m.id, error: (err && err.message) || String(err) });
  }
};`;
}

const Cellpose = {
  worker: null, seq: 0, pending: new Map(), info: null, state: 'unknown', progress: null, statusText: '', listeners: new Set(), busy: false,
  model: CELLPOSE_MODEL,
  _ensure() {
    if (this.worker) return;
    const url = URL.createObjectURL(new Blob([cellposeWorkerSource()], { type: 'text/javascript' }));
    this.worker = new Worker(url);
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { this.progress = m; this._emit(); return; }
      if (m.type === 'status') { this.statusText = m.text; this._emit(); return; }
      const p = this.pending.get(m.id);
      if (m.type === 'segprogress') { if (p && p.onProgress) p.onProgress(m.done, m.total, m.stage); return; }
      if (!p) return; this.pending.delete(m.id);
      m.type === 'error' ? p.reject(new Error(m.error)) : p.resolve(m.result);
    };
    this.worker.onerror = (e) => { this.state = 'error'; this.statusText = 'Worker error: ' + (e.message || e); this._emit(); };
  },
  _call(msg, onProgress, transfer) {
    this._ensure();
    return new Promise((resolve, reject) => { const id = ++this.seq; this.pending.set(id, { resolve, reject, onProgress }); this.worker.postMessage(Object.assign({ id, model: this.model }, msg), transfer || []); });
  },
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  _emit() { this.listeners.forEach(fn => { try { fn(this); } catch (e) { console.error(e); } }); },
  async probe() {
    try {
      this.info = await this._call({ type: 'probe' });
      this.state = this.info.loaded ? 'ready' : this.info.complete ? 'downloaded' : this.info.cachedBytes > 0 ? 'partial' : 'absent';
    } catch (e) { this.state = 'error'; this.statusText = e.message; }
    this._emit(); return this.info;
  },
  async download(file) {
    if (this.state === 'downloading') return;
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* optional */ }
    this.state = 'downloading'; this.statusText = file ? 'Importing model file…' : 'Downloading…'; this.progress = null; this._emit();
    try {
      await this._call({ type: 'download', file: file || null });
      this.statusText = ''; await this.probe();
      if (this.state === 'downloaded') await this.load();
    } catch (e) {
      this.statusText = e.message === 'cancelled' ? 'Download paused: press Download to resume.' : 'Download failed: ' + e.message + ' (press Download to resume)';
      await this.probe();
    }
  },
  cancel() { if (this.worker) this.worker.postMessage({ type: 'cancel' }); },
  async remove() { await this._call({ type: 'remove' }); this.statusText = 'Cached model deleted.'; await this.probe(); },
  gpuOK() { return !!(this.info && this.info.webgpu && this.info.f16); },
  async load(ep) {
    ep = ep || (this.gpuOK() ? 'webgpu' : 'wasm');
    this.state = 'loading'; this._emit();
    try {
      const t0 = performance.now();
      try { await this._call({ type: 'load', ep }); }
      catch (e) {
        if (ep !== 'webgpu') throw e;
        console.warn('WebGPU session failed, falling back to CPU:', e);
        this.statusText = 'GPU could not run the model (' + e.message.slice(0, 120) + '). Falling back to CPU…'; this._emit();
        ep = 'wasm'; await this._call({ type: 'load', ep });
      }
      this.statusText = `Model ready on ${ep === 'webgpu' ? 'GPU (WebGPU' + (this.info && this.info.adapter ? ': ' + this.info.adapter : '') + ')' : 'CPU (WebAssembly; slow)'} — loaded in ${((performance.now() - t0) / 1000).toFixed(0)} s.`;
      this.state = 'ready'; this.ep = ep;
    } catch (e) {
      this.statusText = 'Could not start the model: ' + e.message;
      this.state = 'downloaded';
    }
    this._emit();
    return this.state === 'ready';
  },
  /** channels: array of Float32Array (W×H). opts: {diameter (px), cellprob, minSize (px)}. */
  async segment(channels, w, h, opts, onProgress) {
    if (this.state !== 'ready') throw new Error('Cellpose model not loaded');
    this.busy = true;
    opts = Object.assign({ tileDelay: Perf.get().tileDelay }, opts);
    try { return await this._call({ type: 'segment', channels, w, h, opts }, onProgress, channels.map(c => c.buffer)); }
    finally { this.busy = false; }
  },
  /** Build network input planes from decoded images according to the channel choice. */
  planes(imgs, choice) {
    const conv = (im) => { if (!im) return null; const s = im.meta && im.meta.scale || 1; const f = new Float32Array(im.data.length); for (let i = 0; i < f.length; i++) f[i] = im.data[i] / s; return f; };
    const out = [conv(imgs.Ph)];
    if (choice === 'ph_red' || choice === 'ph_red_green') out.push(conv(imgs.C2) || new Float32Array(out[0].length));
    if (choice === 'ph_red_green') out.push(conv(imgs.C1) || new Float32Array(out[0].length));
    return out;
  },
  estimateTiles(w, h, diamPx) {
    const s = 30 / diamPx, W = Math.round(w * s), H = Math.round(h * s);
    const n = (L) => L <= 256 ? 1 : Math.ceil(1.2 * L / 256);
    return n(W) * n(H);
  },
};

/** Model manager panel (status, progress bar, buttons). Renders into `el`. */
function renderCellposePanel(el) {
  const C = Cellpose, i = C.info || {};
  const mb = (b) => (b / 1048576).toFixed(0);
  const pct = C.progress ? 100 * C.progress.loaded / C.progress.total : (i.total ? 100 * (i.cachedBytes || 0) / i.total : 0);
  let gpu = i.webgpu && i.f16 ? `<span style="color:var(--ok)">● WebGPU available</span> <span class="muted">${esc(i.adapter || '')}</span>` :
    i.webgpu ? `<span style="color:var(--warn)">● This GPU (${esc(i.adapter || '')}) has no 16-bit float support in WebGPU, so Cellpose will run on the CPU (very slow).</span>` : `<span style="color:var(--warn)">● No WebGPU: Cellpose would run on the CPU and be very slow (minutes per image). Use a recent Chrome or Edge.</span>`;
  if (C.state === 'unknown') gpu = 'Checking…';
  let body = '';
  const st = C.state;
  if (st === 'downloading') {
    const p = C.progress;
    body = `<div class="progress" style="height:10px;margin:6px 0"><div style="width:${pct.toFixed(1)}%"></div></div>
      <div class="mono small">${p ? `${mb(p.loaded)} / ${mb(p.total)} MB · ${pct.toFixed(1)} % · ${(p.speed / 1048576).toFixed(1)} MB/s · ${p.eta != null ? fmtEta(p.eta) + ' left' : ''}` : 'starting…'}</div>
      <div class="btn-row" style="margin-top:6px"><button class="btn sm" data-cp="cancel">Pause</button></div>`;
  } else if (st === 'absent' || st === 'partial') {
    body = `<div class="small">The model has to be downloaded once (<b>${mb(C.model.size)} MB</b>). It is then kept in this browser's storage and works offline.</div>
      ${st === 'partial' ? `<div class="progress" style="height:10px;margin:6px 0"><div style="width:${pct.toFixed(1)}%"></div></div><div class="small muted">${mb(i.cachedBytes)} of ${mb(i.total)} MB downloaded — resume:</div>` : ''}
      ${i.quota && i.quota.quota && i.quota.quota - i.quota.usage < C.model.size * 1.1 ? '<div class="small" style="color:var(--err)">Not enough free browser storage for the model.</div>' : ''}
      ${i.persistent === false ? '<div class="small" style="color:var(--warn)">This browser does not allow local pages to store data, so the model is kept only until this tab is closed. Use “Load from file…” to avoid repeated downloads, or use Chrome/Edge, which can cache it.</div>' : ''}
      <div class="btn-row" style="margin-top:6px"><button class="btn sm primary" data-cp="download">${st === 'partial' ? 'Resume download' : `Download model (${mb(C.model.size)} MB)`}</button>
      <label class="btn sm" title="Use a copy of cpsam_fp16.onnx from a USB stick or network drive">Load from file…<input type="file" accept=".onnx" data-cp="file" hidden></label></div>`;
  } else if (st === 'downloaded') {
    body = `<div class="btn-row" style="margin-top:6px"><button class="btn sm primary" data-cp="load">Start model${C.gpuOK() ? ' (GPU)' : ' (CPU, slow)'}</button><button class="btn sm" data-cp="remove">Delete cached model</button></div>`;
  } else if (st === 'loading') {
    body = `<div class="progress" style="height:6px;margin:6px 0"><div class="indet" style="width:35%"></div></div>`;
  } else if (st === 'ready') {
    body = `<div class="btn-row" style="margin-top:6px"><button class="btn sm" data-cp="remove">Delete cached model</button></div>`;
  }
  el.innerHTML = `<div class="small"><b>Cellpose-SAM model</b> · ${gpu}</div>${body}
    <div class="small muted" style="margin-top:4px">${esc(C.statusText || '')}</div>
    <div class="small muted" style="margin-top:4px;font-size:10px">${esc(C.model.credit)}</div>`;
  el.querySelectorAll('[data-cp]').forEach(b => {
    const a = b.dataset.cp;
    if (a === 'file') b.onchange = (e) => { const f = e.target.files[0]; if (f) C.download(f); };
    else b.onclick = (e) => { e.preventDefault(); if (a === 'download') C.download(); else if (a === 'cancel') C.cancel(); else if (a === 'load') C.load(); else if (a === 'remove') { if (confirmInline(b)) C.remove(); } };
  });
}
function confirmInline(btn) { if (btn.dataset.armed) return true; btn.dataset.armed = 1; btn.textContent = 'Click again to delete'; setTimeout(() => { delete btn.dataset.armed; btn.textContent = 'Delete cached model'; }, 3000); return false; }
function fmtEta(s) { if (!isFinite(s)) return ''; if (s < 60) return Math.ceil(s) + ' s'; if (s < 3600) return Math.floor(s / 60) + ' min ' + Math.ceil(s % 60) + ' s'; return (s / 3600).toFixed(1) + ' h'; }
