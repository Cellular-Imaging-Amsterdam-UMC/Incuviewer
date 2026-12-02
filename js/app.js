/* IncuView main application: state, archive loading, plate + image tabs. */
const Core = IncuCore();
const $ = (id) => document.getElementById(id);
const clone = (o) => JSON.parse(JSON.stringify(o));

const S = {
  archive: null, vessel: null, pm: null,
  scan: 0, well: null, field: 1,
  disp: {
    Ph: { on: true, min: 40, max: 220, color: '#ffffff', gamma: 1 },
    C1: { on: true, min: 0, max: 20, color: '#22ff44', gamma: 1 },
    C2: { on: true, min: 0, max: 30, color: '#ff3030', gamma: 1 },
  },
  def: clone(Core.DEFAULT_DEFINITION),
  imageSet: [], results: null,
};
let pool = null;
const getPool = () => { if (!pool) { pool = new WorkerPool(Perf.get().threads); pool.pauseMs = Perf.get().pauseMs; } return pool; };

/* ------------------------------------------------------------- performance settings */
const CORES = navigator.hardwareConcurrency || 4;
const PERF_PRESETS = {
  gentle: { label: 'Gentle (work alongside)', threads: Math.max(1, Math.floor(CORES / 4)), pauseMs: 300, cache: 30, tileDelay: 150 },
  balanced: { label: 'Balanced', threads: Math.max(1, Math.ceil(CORES / 2)), pauseMs: 0, cache: 60, tileDelay: 0 },
  max: { label: 'Maximum speed', threads: Math.max(1, Math.min(16, CORES - 1)), pauseMs: 0, cache: 120, tileDelay: 0 },
};
const Perf = {
  _v: null,
  get() { if (!this._v) { this._v = Object.assign({ preset: 'balanced' }, PERF_PRESETS.balanced, store.get('perf', {})); delete this._v.label; } return this._v; },
  set(o) {
    Object.assign(this.get(), o);
    const v = this._v; v.threads = Math.max(1, Math.min(CORES, Math.round(v.threads)));
    store.set('perf', v); this.apply();
  },
  apply() {
    const v = this.get();
    if (pool) { pool.setSize(v.threads); pool.pauseMs = v.pauseMs; }
    ImageCache.max = v.cache;
    while (ImageCache.map.size > ImageCache.max) ImageCache.map.delete(ImageCache.map.keys().next().value);
    $('perfBtn').title = `Performance: ${v.threads} of ${CORES} threads${v.pauseMs ? `, ${v.pauseMs} ms pause` : ''}`;
    if ($('runPerf')) $('runPerf').innerHTML = `Using <b>${v.threads}</b> of ${CORES} CPU threads${v.pauseMs ? `, ${v.pauseMs} ms pause between images` : ''}${v.tileDelay ? `, Cellpose GPU throttle ${v.tileDelay} ms/tile` : ''} · <a href="#" onclick="PerfDialog.open();return false">change</a>`;
  },
};
const PerfDialog = {
  open() { this.render(); $('perfModal').classList.remove('hidden'); },
  close() { $('perfModal').classList.add('hidden'); },
  render() {
    const v = Perf.get();
    const ramPer = 250; // MB peak per analysis thread (decoded images + intermediate arrays)
    $('perfBody').innerHTML = `
      <div class="btn-row" style="margin-bottom:12px">${Object.entries(PERF_PRESETS).map(([k, p]) => `<button class="btn sm ${v.preset === k ? 'on' : ''}" data-preset="${k}">${p.label}</button>`).join('')}</div>
      <div class="field"><span>CPU threads for analysis <span class="unit">(this computer has ${CORES})</span></span>
        <span class="btn-row"><input type="range" id="pfThreads" min="1" max="${CORES}" step="1" value="${v.threads}" style="width:140px"><b id="pfThreadsV" class="mono">${v.threads}</b></span></div>
      <div class="note">Fewer threads = slower analysis, but your computer stays responsive. Each thread uses up to ≈ ${ramPer} MB of memory while working (now ≈ <span id="pfRam">${v.threads * ramPer}</span> MB peak).</div>
      <div class="field"><span>Pause after each image <span class="unit">(ms per thread)</span></span>
        <span class="btn-row"><input type="range" id="pfPause" min="0" max="2000" step="50" value="${v.pauseMs}" style="width:140px"><b id="pfPauseV" class="mono">${v.pauseMs}</b></span></div>
      <div class="field"><span>Images kept in memory <span class="unit">(viewer cache, ≈ 3 MB each)</span></span>
        <span class="btn-row"><input type="range" id="pfCache" min="10" max="200" step="10" value="${v.cache}" style="width:140px"><b id="pfCacheV" class="mono">${v.cache}</b></span></div>
      <div class="field"><span>Cellpose GPU throttle <span class="unit">(pause per tile, ms)</span></span>
        <span class="btn-row"><input type="range" id="pfTile" min="0" max="1000" step="25" value="${v.tileDelay}" style="width:140px"><b id="pfTileV" class="mono">${v.tileDelay}</b></span></div>
      <div class="note">Changes apply immediately, also to a running analysis (busy threads finish their current image first). Settings are remembered in this browser. Tip: <b>Pause</b> in the Run tab stops a run temporarily without losing progress.</div>`;
    $('perfBody').querySelectorAll('[data-preset]').forEach(b => b.onclick = () => { const p = PERF_PRESETS[b.dataset.preset]; Perf.set({ preset: b.dataset.preset, threads: p.threads, pauseMs: p.pauseMs, cache: p.cache, tileDelay: p.tileDelay }); this.render(); });
    const bind = (id, key) => {
      const el = $(id);
      el.oninput = () => { $(id + 'V').textContent = el.value; if (key === 'threads') $('pfRam').textContent = el.value * ramPer; };
      el.onchange = () => { Perf.set({ [key]: +el.value, preset: 'custom' }); this.render(); };
    };
    bind('pfThreads', 'threads'); bind('pfPause', 'pauseMs'); bind('pfCache', 'cache'); bind('pfTile', 'tileDelay');
  },
};

function toast(msg, err) {
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), err ? 7000 : 3500);
  if (err) console.error(msg);
}
function download(name, data, type) {
  // UTF-8 BOM so Excel (Windows and Mac) shows µ, ², ± correctly
  if (typeof data === 'string' && /csv/.test(type || '')) data = '\uFEFF' + data;
  const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'text/plain' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const store = {
  get(k, d) { try { const v = localStorage.getItem('incuview.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('incuview.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
};

// ------------------------------------------------------------- tabs
const Tabs = {
  show(name) {
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + name));
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    S.tab = name;
    window.dispatchEvent(new CustomEvent('tabshown', { detail: name }));
  },
  enable() { document.querySelectorAll('#tabs button').forEach(b => b.disabled = false); },
};
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => Tabs.show(b.dataset.tab));
setTimeout(() => {
  $('perfBtn').onclick = () => PerfDialog.open();
  $('perfClose').onclick = () => PerfDialog.close();
  $('perfModal').onclick = (e) => { if (e.target.id === 'perfModal') PerfDialog.close(); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('perfModal').classList.contains('hidden')) PerfDialog.close(); });
  Perf.apply();
}, 0);

// ------------------------------------------------------------- image cache
const ImageCache = {
  map: new Map(), max: 60,
  key: (scan, well, field, ch, lvl) => `${scan}|${well}|${field}|${ch}|${lvl || 0}`,
  async get(scanKey, well, field, ch, maxSize) {
    const f = S.vessel.files.get(`${scanKey}|${well}|${field}|${ch}`);
    if (!f) return null;
    const k = this.key(scanKey, well, field, ch, maxSize);
    if (this.map.has(k)) { const v = this.map.get(k); this.map.delete(k); this.map.set(k, v); return v; }
    const p = f.arrayBuffer().then(buf => Core.decodeTiff(buf, maxSize ? { maxSize } : {}));
    this.map.set(k, p);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    try { return await p; } catch (e) { this.map.delete(k); throw e; }
  },
  async set(scanKey, well, field, maxSize) {
    const out = {};
    await Promise.all(S.vessel.channelList.map(async ch => { out[ch] = await this.get(scanKey, well, field, ch, maxSize); }));
    return out;
  },
};
function filesFor(scanKey, well, field) {
  const o = {};
  for (const ch of ['Ph', 'C1', 'C2']) o[ch] = S.vessel.files.get(`${scanKey}|${well}|${field}|${ch}`) || null;
  return o;
}

// ------------------------------------------------------------- loading
async function openFiles(files) {
  const st = $('loadStatus');
  try {
    st.textContent = `Indexing ${files.length} files…`;
    const arch = Archive.index(files);
    if (!arch.vessels.length) {
      st.innerHTML = `<span style="color:var(--err)">No Incucyte images found.</span> Expected paths like <code>EssenFiles/ScanData/YYMM/DD/HHMM/&lt;vessel&gt;/A1-1-Ph.tif</code>. Did you select the archive folder?`;
      return;
    }
    S.archive = arch;
    $('vesselSel').innerHTML = arch.vessels.map(v => `<option value="${v.id}">Vessel ${v.id} (${v.wellList.length} wells, ${v.scanList.length} scans)</option>`).join('');
    $('plateMapSel').innerHTML = '<option value="">(none)</option>' + arch.plateMaps.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
    if (arch.plateMaps.length) $('plateMapSel').value = '0';
    await selectVessel(arch.vessels[0].id);
    Tabs.enable();
    Tabs.show('plate');
  } catch (e) { st.textContent = 'Error: ' + e.message; toast(e.message, true); }
}
['folderInput', 'folderInput2'].forEach(id => $(id).addEventListener('change', (e) => { if (e.target.files.length) openFiles([...e.target.files]); e.target.value = ''; }));
const dz = $('dropzone');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'dragleave' && e.relatedTarget) return; dz.classList.remove('drag'); }));
document.addEventListener('drop', async (e) => {
  if (!e.dataTransfer || !e.dataTransfer.items || !e.dataTransfer.items.length) return;
  $('loadStatus').textContent = 'Reading dropped folder…';
  try { const files = await Archive.filesFromDrop(e.dataTransfer); if (files.length) openFiles(files); }
  catch (err) { toast('Could not read dropped folder: ' + err.message, true); }
});

async function selectVessel(id) {
  S.vessel = S.archive.vessels.find(v => v.id === id);
  ImageCache.map.clear();
  const v = S.vessel;
  const pmi = $('plateMapSel').value;
  S.pm = pmi !== '' ? await Archive.parsePlateMap(S.archive.plateMaps[+pmi].file).catch(e => { toast('Plate map: ' + e.message, true); return null; }) : null;
  S.scan = 0; S.field = v.fieldList[0]; S.well = v.wellList[0];
  // read metadata of first image
  const firstKey = [...v.files.keys()][0].split('|');
  const im = await ImageCache.get(firstKey[0], firstKey[1], +firstKey[2], firstKey[3]);
  v.meta = im.meta;
  v.chMeta = {};
  for (const ch of v.channelList) { try { v.chMeta[ch] = (await ImageCache.get(firstKey[0], firstKey[1], +firstKey[2], ch)).meta; } catch (e) { /* channel missing for this image */ } }
  $('archiveInfo').textContent = `${S.archive.root} · vessel ${v.id} · ${v.wellList.length} wells × ${v.fieldList.length} images × ${v.channelList.length} channels · ${v.scanList.length} scans`;
  ['plateScan', 'scanSlider'].forEach(id => { $(id).max = v.scanList.length - 1; $(id).value = 0; });
  // initial display ranges from first image of each channel
  await autoScaleAll(true);
  const um = store.get('unmix', null);
  if (um) S.def.unmix = um;
  $('unmixRG').value = S.def.unmix.redInGreen; $('unmixGR').value = S.def.unmix.greenInRed;
  Plate.init(); Images.init();
  window.dispatchEvent(new CustomEvent('vesselchanged'));
}
$('vesselSel').onchange = (e) => selectVessel(e.target.value);
$('plateMapSel').onchange = () => selectVessel(S.vessel.id);

function scanLabel(i) {
  const s = S.vessel.scanList[i]; if (!s) return '';
  const d = s.date;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} · ${s.elapsed.toFixed(1)} h`;
}

function percentiles(data, scale, bias, ps) {
  const n = data.length, step = Math.max(1, Math.floor(n / 200000));
  const arr = []; for (let i = 0; i < n; i += step) arr.push(data[i] / scale - bias);
  arr.sort((a, b) => a - b);
  return ps.map(p => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))]);
}
function autoRange(im, ch) {
  if (!im) return null;
  const s = im.meta.scale || 1, b = im.meta.bias || 0;
  if (ch === 'Ph' || im.bits === 8) { const [lo, hi] = percentiles(im.data, 1, 0, [0.002, 0.998]); return [lo, hi]; }
  const [lo, hi] = percentiles(im.data, s, b, [0.5, 0.9995]);
  return [Math.max(0, lo), hi + (hi - lo) * 0.1];
}
async function autoScaleAll(initial) {
  const v = S.vessel;
  const scanKey = v.scanList[initial ? v.scanList.length - 1 : S.scan].key;
  const imgs = await ImageCache.set(scanKey, S.well || v.wellList[0], S.field || v.fieldList[0]);
  for (const ch of v.channelList) {
    const r = autoRange(imgs[ch], ch); if (!r || !S.disp[ch]) continue;
    S.disp[ch].min = +r[0].toFixed(2); S.disp[ch].max = +r[1].toFixed(2);
  }
}

// ------------------------------------------------------------- PLATE TAB
const Plate = {
  view: null, thumbToken: 0,
  init() {
    const v = S.vessel;
    if (!this.view) {
      this.view = new PlateView($('plateBig'));
      this.view.onClick = (w) => this.showWell(w);
      this.view.onDblClick = (w) => { S.well = w; Tabs.show('images'); Images.load(); };
      $('colorBySel').onchange = () => { this.view.setData({ colorBy: $('colorBySel').value }); this.legend(); this.thumbs(); };
      $('thumbSel').onchange = () => this.thumbs();
      $('plateScan').oninput = () => { $('plateScanLabel').textContent = scanLabel(+$('plateScan').value); };
      $('plateScan').onchange = () => { S.scan = +$('plateScan').value; this.thumbs(); };
    }
    this.view.thumbs = {};
    this.view.setData({ rows: v.rows, cols: v.cols, dataWells: v.wells, pm: S.pm, colorBy: $('colorBySel').value, active: S.well });
    $('plateScan').value = S.scan; $('plateScanLabel').textContent = scanLabel(S.scan);
    this.legend(); this.vesselInfo(); this.showWell(S.well);
    $('plateNotes').textContent = S.pm ? (S.pm.notes || '—') : 'No plate map loaded.';
  },
  legend() { $('plateLegend').innerHTML = this.view.legendHTML() || '<span class="muted small">—</span>'; },
  vesselInfo() {
    const v = S.vessel, m = v.meta || {};
    const kv = [['Instrument', m.HardwareName], ['Vessel ID', v.id], ['Labware', m.Labware], ['Objective', m.ObjectiveMagnification ? m.ObjectiveMagnification + '×' : ''],
      ['Pixel size', m.FullResPixelSpacing], ['Image size', m.fullWidth ? `${m.fullWidth} × ${m.fullHeight} px` : ''],
      ['Filter module', m.FilterModule], ['Channels', v.channelList.map(c => Archive.chInfo(c).name).join(', ')],
      ['Images / well', v.fieldList.length], ['Scans', v.scanList.length], ['First scan', scanLabel(0)], ['Last scan', scanLabel(v.scanList.length - 1)],
      ['Wells imaged', v.wellList.join(' ')]];
    $('vesselInfo').innerHTML = kv.filter(x => x[1] !== undefined && x[1] !== '').map(([k, x]) => `<div>${k}</div><div>${esc(x)}</div>`).join('');
  },
  showWell(w) {
    if (!w) return;
    this.view.setActive(w);
    $('plateWellInfo').innerHTML = wellInfoHTML(w);
  },
  async thumbs() {
    const mode = $('thumbSel').value, token = ++this.thumbToken;
    this.view.clearThumbs();
    if (mode === 'none') { $('thumbStatus').textContent = ''; return; }
    const v = S.vessel, scanKey = v.scanList[S.scan].key;
    let done = 0;
    const chans = mode === 'composite' ? v.channelList : [mode];
    const work = v.wellList.map(w => async () => {
      if (token !== this.thumbToken) return;
      const imgs = {};
      for (const ch of chans) imgs[ch] = await ImageCache.get(scanKey, w, v.fieldList[0], ch, 300).catch(() => null);
      if (token !== this.thumbToken) return;
      const c = renderThumb(imgs, chans);
      if (c) this.view.setThumb(w, c);
      $('thumbStatus').textContent = `${++done}/${v.wellList.length} thumbnails · ${scanLabel(S.scan)}`;
    });
    const runners = Array.from({ length: Math.min(4, Perf.get().threads) }, async () => { while (work.length) await work.shift()(); });
    await Promise.all(runners);
  },
};
function renderThumb(imgs, chans) {
  const sel = {}; chans.forEach(ch => { if (imgs[ch]) sel[ch] = imgs[ch]; });
  if (!Object.keys(sel).length) return null;
  const disp = clone(S.disp); for (const ch of Object.keys(disp)) disp[ch].on = chans.includes(ch);
  const c = document.createElement('canvas');
  compositeInto(c, sel, disp, S.def.unmix);
  c.style.objectFit = 'cover';
  return c;
}
function wellInfoHTML(w) {
  const v = S.vessel;
  let h = `<div style="font-size:15px;font-weight:600;color:var(--text);margin-bottom:4px">${w}</div>`;
  if (S.pm && S.pm.wells[w]) {
    h += S.pm.wells[w].items.map(it => `<div class="item"><span class="tag">${esc(it.type)}</span><b style="color:var(--text)">${esc(it.name)}</b>${it.conc !== undefined ? ` <span class="mono">${Archive.fmtConc(it.conc)} ${esc(it.units)}</span>` : ''}${it.density ? ` <span class="muted small">${esc(it.density)} ${esc(it.densityUnits || '')}, passage ${esc(it.passage || '?')}</span>` : ''}</div>`).join('');
  } else h += '<div class="muted">No plate-map entry.</div>';
  h += `<div class="small muted" style="margin-top:6px">${v.wells.has(w) ? `${v.fieldList.length} image(s) × ${v.scanList.length} scans` : 'not imaged'}</div>`;
  return h;
}

// ------------------------------------------------------------- IMAGES TAB
const Images = {
  view: null, nav: null, playing: null, loadToken: 0, lastImgs: null,
  init() {
    const v = S.vessel;
    if (!this.view) {
      this.view = new ImageView($('viewMain'), { placeholder: 'Select a well' });
      this.view.onHover = (p) => this.hover(p);
      this.nav = new PlateView($('plateNav'), { labels: false });
      this.nav.onClick = (w) => { S.well = w; this.load(); };
      $('scanSlider').oninput = () => { S.scan = +$('scanSlider').value; this.load(); };
      $('btnPrev').onclick = () => this.step(-1);
      $('btnNext').onclick = () => this.step(1);
      $('btnPlay').onclick = () => this.togglePlay();
      $('btnFit').onclick = () => this.view.fit();
      $('btn11').onclick = () => { const vv = this.view; vv.zoom = window.devicePixelRatio || 1; vv.ox = (vv.canvas.width - vv.w * vv.zoom) / 2; vv.oy = (vv.canvas.height - vv.h * vv.zoom) / 2; vv.fitted = false; vv.draw(); };
      $('btnExportImg').onclick = async () => download(`${S.well}-${S.field}_${S.vessel.scanList[S.scan].key.replace(/\//g, '')}.png`, await this.view.exportPNG(false));
      $('btnAddSet').onclick = () => { Analysis.addImage(S.scan, S.well, S.field); };
      $('btnAutoAll').onclick = () => { this.autoscale(); };
      ['unmixRG', 'unmixGR'].forEach(id => $(id).onchange = () => {
        S.def.unmix.redInGreen = +$('unmixRG').value || 0; S.def.unmix.greenInRed = +$('unmixGR').value || 0;
        store.set('unmix', S.def.unmix); this.view.render(S.disp, S.def.unmix); window.dispatchEvent(new CustomEvent('defchanged'));
      });
      document.addEventListener('keydown', (e) => {
        if (S.tab !== 'images' || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
        if (e.key === 'ArrowRight') { this.step(1); e.preventDefault(); }
        else if (e.key === 'ArrowLeft') { this.step(-1); e.preventDefault(); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const l = S.vessel.wellList, i = l.indexOf(S.well); S.well = l[(i + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length]; this.load(); e.preventDefault(); }
        else if (e.key === ' ') { this.togglePlay(); e.preventDefault(); }
        else if (e.key === 'f' || e.key === 'F' || e.key === '0') this.view.fit();
        else if (e.key === '+' || e.key === '=') this.view.zoomBy(1.25);
        else if (e.key === '-' || e.key === '_') this.view.zoomBy(0.8);
      });
      window.addEventListener('tabshown', (e) => { if (e.detail === 'images') { this.view._resize(); if (!this.lastImgs) this.load(); } });
    }
    this.nav.setData({ rows: v.rows, cols: v.cols, dataWells: v.wells, pm: S.pm, colorBy: 'Compound', active: S.well });
    $('fieldBtns').innerHTML = v.fieldList.map(f => `<button class="btn sm" data-f="${f}">Image ${f}</button>`).join('');
    $('fieldBtns').querySelectorAll('button').forEach(b => b.onclick = () => { S.field = +b.dataset.f; this.load(); });
    this.channelPanel();
    this.lastImgs = null;
  },
  channelPanel() {
    const v = S.vessel;
    $('channelPanel').innerHTML = v.channelList.map(ch => {
      const d = S.disp[ch] || (S.disp[ch] = { on: true, min: 0, max: 255, color: Archive.chInfo(ch).color, gamma: 1 });
      const info = Archive.chInfo(ch);
      const step = ch === 'Ph' ? 1 : 0.1;
      return `<div class="chan" data-ch="${ch}">
        <div class="head"><input type="checkbox" class="on" ${d.on ? 'checked' : ''}><span class="name">${info.name} <span class="muted small">(${ch}${info.unit ? ', ' + info.unit : ''})</span></span>
        <input type="color" class="col" value="${d.color}"><button class="btn sm auto" title="Auto-scale">auto</button></div>
        <canvas class="histo" width="260" height="36"></canvas>
        <div class="row"><span>min</span><input type="range" class="rmin" step="${step}"><input type="number" class="nmin" step="${step}"></div>
        <div class="row"><span>max</span><input type="range" class="rmax" step="${step}"><input type="number" class="nmax" step="${step}"></div>
        <div class="row"><span>γ</span><input type="range" class="rg" min="0.3" max="3" step="0.05" value="${d.gamma}"><span class="gv mono">${d.gamma}</span></div>
      </div>`;
    }).join('');
    $('channelPanel').querySelectorAll('.chan').forEach(el => {
      const ch = el.dataset.ch, d = S.disp[ch];
      const upd = () => { this.syncChan(el); this.view.render(S.disp, S.def.unmix); };
      el.querySelector('.on').onchange = (e) => { d.on = e.target.checked; upd(); };
      el.querySelector('.col').oninput = (e) => { d.color = e.target.value; upd(); };
      el.querySelector('.auto').onclick = () => { const r = autoRange(this.lastImgs && this.lastImgs[ch], ch); if (r) { d.min = +r[0].toFixed(2); d.max = +r[1].toFixed(2); upd(); } };
      el.querySelector('.rmin').oninput = (e) => { d.min = +e.target.value; upd(); };
      el.querySelector('.rmax').oninput = (e) => { d.max = +e.target.value; upd(); };
      el.querySelector('.nmin').onchange = (e) => { d.min = +e.target.value; upd(); };
      el.querySelector('.nmax').onchange = (e) => { d.max = +e.target.value; upd(); };
      el.querySelector('.rg').oninput = (e) => { d.gamma = +e.target.value; upd(); };
      this.syncChan(el);
    });
  },
  syncChan(el) {
    const ch = el.dataset.ch, d = S.disp[ch];
    const lim = ch === 'Ph' ? 255 : Math.max(50, Math.ceil(d.max * 2));
    ['rmin', 'rmax'].forEach(c => { el.querySelector('.' + c).min = ch === 'Ph' ? 0 : -5; el.querySelector('.' + c).max = lim; });
    el.querySelector('.rmin').value = d.min; el.querySelector('.rmax').value = d.max;
    el.querySelector('.nmin').value = d.min; el.querySelector('.nmax').value = d.max;
    el.querySelector('.gv').textContent = d.gamma;
    this.histo(el);
  },
  histo(el) {
    const ch = el.dataset.ch, im = this.lastImgs && this.lastImgs[ch], cv = el.querySelector('.histo'), ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!im) return;
    const d = S.disp[ch];
    const s = im.meta.scale || 1, b = im.meta.bias || 0;
    const lo = ch === 'Ph' ? 0 : -5, hi = ch === 'Ph' ? 255 : Math.max(50, Math.ceil(d.max * 2));
    const bins = new Float64Array(cv.width);
    const step = Math.max(1, Math.floor(im.data.length / 150000));
    for (let i = 0; i < im.data.length; i += step) { const v = im.data[i] / s - b; const k = Math.floor((v - lo) / (hi - lo) * cv.width); if (k >= 0 && k < cv.width) bins[k]++; }
    const mx = Math.log1p(Math.max(...bins));
    ctx.fillStyle = d.color + '99';
    for (let x = 0; x < cv.width; x++) { const hh = Math.log1p(bins[x]) / mx * cv.height; ctx.fillRect(x, cv.height - hh, 1, hh); }
    ctx.fillStyle = '#fff';
    const xm = (d.min - lo) / (hi - lo) * cv.width, xM = (d.max - lo) / (hi - lo) * cv.width;
    ctx.fillRect(xm, 0, 1, cv.height); ctx.fillRect(xM, 0, 1, cv.height);
  },
  autoscale() {
    for (const ch of S.vessel.channelList) { const r = autoRange(this.lastImgs && this.lastImgs[ch], ch); if (r && S.disp[ch]) { S.disp[ch].min = +r[0].toFixed(2); S.disp[ch].max = +r[1].toFixed(2); } }
    $('channelPanel').querySelectorAll('.chan').forEach(el => this.syncChan(el));
    this.view.render(S.disp, S.def.unmix);
  },
  step(d) {
    const n = S.vessel.scanList.length;
    S.scan = (S.scan + d + n) % n; this.load();
  },
  togglePlay() {
    if (this.playing) { clearInterval(this.playing); this.playing = null; $('btnPlay').textContent = '▶'; return; }
    $('btnPlay').textContent = '❚❚';
    // prefetch all scans for current well
    S.vessel.scanList.forEach(s => ImageCache.set(s.key, S.well, S.field));
    this.playing = setInterval(() => { if (!this._busy) this.step(1); }, 450);
  },
  async load() {
    const v = S.vessel; if (!S.well) return;
    const token = ++this.loadToken;
    $('scanSlider').value = S.scan; $('scanLabel').textContent = `${S.scan + 1}/${v.scanList.length} · ${scanLabel(S.scan)}`;
    $('imgTitle').textContent = `${S.well} · image ${S.field}` + (S.pm ? ' — ' + Archive.wellLabel(S.pm, S.well) : '');
    this.nav.setActive(S.well);
    $('fieldBtns').querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.f === S.field));
    $('imgWellInfo').innerHTML = wellInfoHTML(S.well);
    $('imgLoading').classList.remove('hidden'); this._busy = true;
    try {
      const imgs = await ImageCache.set(v.scanList[S.scan].key, S.well, S.field);
      if (token !== this.loadToken) return;
      this.lastImgs = imgs;
      const any = Object.values(imgs).find(Boolean);
      this.view.pixelSize = any ? any.meta.pixelSize : 0;
      if ($('autoEach').checked) { for (const ch of v.channelList) { const r = autoRange(imgs[ch], ch); if (r) { S.disp[ch].min = +r[0].toFixed(2); S.disp[ch].max = +r[1].toFixed(2); } } }
      this.view.setImages(imgs, S.disp, S.def.unmix);
      $('channelPanel').querySelectorAll('.chan').forEach(el => this.syncChan(el));
      this.meta(imgs);
      // prefetch neighbours
      const n = v.scanList.length;
      [1, -1].forEach(d => ImageCache.set(v.scanList[(S.scan + d + n) % n].key, S.well, S.field));
    } catch (e) { toast('Could not load image: ' + e.message, true); }
    finally { if (token === this.loadToken) { $('imgLoading').classList.add('hidden'); this._busy = false; } }
  },
  meta(imgs) {
    const rows = [];
    for (const ch of S.vessel.channelList) {
      const m = imgs[ch] && imgs[ch].meta; if (!m) continue;
      rows.push([`<b>${Archive.chInfo(ch).name}</b>`, '']);
      [['Type', m.ImageType], ['Timestamp', m.TimeStamp], ['Exposure', m.AcqTime || m.ExpTime], ['Strategy', m.AcqStrategy], ['Scale', m.ConversionScale ? `${m.ConversionScale} counts/${Archive.chInfo(ch).unit}` : ''],
        ['Focus', m.FocusPosition], ['Temp.', m.Temperature], ['Bits', m.EffectiveBitsPerPixel ? `${m.EffectiveBitsPerPixel} of ${m.BitsPerPixel}` : '']]
        .forEach(([k, x]) => { if (x) rows.push([k, esc(x)]); });
    }
    $('imgMeta').innerHTML = rows.map(([k, x]) => `<div>${k}</div><div>${x}</div>`).join('');
  },
  hover(p) {
    if (!p || !this.lastImgs) { $('pixInfo').textContent = 'Move the cursor over the image to read pixel values.'; return; }
    const i = p.y * this.view.w + p.x;
    const parts = [`x ${p.x} y ${p.y}`];
    const G = this.lastImgs.C1, R = this.lastImgs.C2, um = S.def.unmix;
    for (const ch of S.vessel.channelList) {
      const im = this.lastImgs[ch]; if (!im) continue;
      const info = Archive.chInfo(ch);
      if (ch === 'Ph') parts.push(`Phase ${im.data[i]}`);
      else {
        let cal = im.data[i] / im.meta.scale - (im.meta.bias || 0);
        if (ch === 'C1' && R) cal -= um.redInGreen / 100 * (R.data[i] / R.meta.scale);
        if (ch === 'C2' && G) cal -= um.greenInRed / 100 * (G.data[i] / G.meta.scale);
        parts.push(`${info.name} ${im.data[i]} raw = ${cal.toFixed(2)} ${info.unit}`);
      }
    }
    $('pixInfo').textContent = parts.join('   ·   ');
  },
};
