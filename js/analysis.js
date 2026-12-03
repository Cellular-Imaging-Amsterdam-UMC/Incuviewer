/* Analysis definition (preview / training) and batch run. */
const FORM = {
  phase: {
    title: 'Phase — confluence', color: '#f5c542', fields: [
      ['method', 'Segmentation', 'select', [['phantast', 'Local contrast (PHANTAST)'], ['classifier', 'Trained pixel classifier (ilastik-like)'], ['cellpose', 'Cellpose-SAM deep learning (single cells)']]],
      ['cpDiameter', 'Typical cell diameter', 'num', 'µm', 5, 300, 1, d => d.method === 'cellpose'],
      ['cpChannels', 'Network input', 'select', [['ph', 'Phase only'], ['ph_red', 'Phase + red nuclei'], ['ph_red_green', 'Phase + red + green']], d => d.method === 'cellpose'],
      ['cpCellprob', 'Cell probability threshold', 'num', '−6…6', -6, 6, 0.5, d => d.method === 'cellpose'],
      ['sigma', 'Contrast window σ', 'num', 'px', 0.5, 10, 0.1, d => d.method === 'phantast'],
      ['epsilon', 'Contrast threshold ε', 'num', '', 0.005, 0.5, 0.005, d => d.method === 'phantast'],
      ['probThreshold', 'Cell probability threshold', 'num', '', 0.05, 0.95, 0.05, d => d.method === 'classifier'],
      '-Cleanup',
      ['closeRadius', 'Closing radius', 'num', 'px', 0, 10, 1, d => d.method !== 'cellpose'],
      ['holeFill', 'Hole fill', 'num', 'µm²', 0, 100000, 50, d => d.method !== 'cellpose'],
      ['adjustSize', 'Adjust size', 'num', 'px', -10, 10, 1, d => d.method !== 'cellpose'],
      '-Filters',
      ['minArea', 'Area min', 'num', 'µm²', 0, 100000, 50],
    ]
  },
  green: { title: 'Green fluorescence', color: '#22ff44' },
  red: { title: 'Red fluorescence', color: '#ff3030' },
  overlap: { title: 'Overlap (red + green)', color: '#ffffff', fields: [['minArea', 'Min overlap area', 'num', 'µm²', 0, 10000, 5]] },
  cbc: { title: 'Cell-by-cell: caspase+ nuclei', color: '#3ccf7a', fields: [
    ['threshold', 'Caspase+ if mean green in nucleus ≥', 'num', 'GCU', -5, 1000, 0.25],
    ['minFrac', '…and nucleus covered by green ≥', 'num', '0–1', 0, 1, 0.05]] },
};
const fluorFields = (unit) => [
  ['method', 'Segmentation', 'select', [['tophat', 'Top-Hat background'], ['adaptive', 'Adaptive (local background)'], ['fixed', 'Fixed threshold']]],
  ['radius', 'Radius', 'num', 'µm', 2, 200, 1, d => d.method !== 'fixed'],
  ['threshold', 'Threshold', 'num', unit, -5, 1000, 0.1],
  ['smoothing', 'Pre-smoothing σ', 'num', 'px', 0, 5, 0.25],
  ['edgeSplit', 'Edge split (separate touching)', 'check'],
  ['splitSens', 'Edge split sensitivity', 'num', '0–10', 0, 10, 1, d => d.edgeSplit],
  '-Cleanup',
  ['holeFill', 'Hole fill', 'num', 'µm²', 0, 10000, 5],
  ['adjustSize', 'Adjust size', 'num', 'px', -10, 10, 1],
  '-Filters',
  ['minArea', 'Area min', 'num', 'µm²', 0, 100000, 5],
  ['maxArea', 'Area max', 'num', 'µm²', 0, 1e7, 50],
  ['minMean', 'Mean intensity min', 'num', unit, -100, 1e6, 0.5],
  ['maxMean', 'Mean intensity max', 'num', unit, -100, 1e9, 1],
  ['maxEcc', 'Eccentricity max', 'num', '0–1', 0, 1, 0.01],
];
FORM.green.fields = fluorFields('GCU');
FORM.red.fields = fluorFields('RCU');

const Analysis = {
  view: null, idx: -1, previews: {}, busy: false, again: false, scribTool: 0,
  init() {
    if (this.view) return;
    this.view = new ImageView($('viewAnalysis'), { placeholder: 'Add images to the image set (left), e.g. from the Images tab' });
    this.view.onHover = (p) => this.hover(p);
    this.view.onScribble = () => { const it = this.cur(); if (it) it.dirtyScrib = true; this.updateTrainStatus(); };
    $('btnAddCurrent').onclick = () => this.addImage(S.scan, S.well, S.field);
    $('btnAddSuggested').onclick = () => this.suggested();
    $('anPrev').onclick = () => this.select(this.idx - 1);
    $('anNext').onclick = () => this.select(this.idx + 1);
    $('btnPreview').onclick = () => this.preview();
    $('btnPreviewAll').onclick = () => this.previewAll();
    ['lyPhase', 'lyGreen', 'lyRed', 'lyOverlap', 'lyCasp', 'lyFill'].forEach(id => $(id).onchange = () => this.overlay());
    ['anShowPh', 'anShowG', 'anShowR'].forEach(id => $(id).onchange = () => this.display());
    $('defName').oninput = () => { S.def.name = $('defName').value; this.saveLocal(); };
    $('btnSaveDef').onclick = () => download((S.def.name || 'analysis').replace(/[^\w.-]+/g, '_') + '.definition.json', JSON.stringify(S.def, null, 1), 'application/json');
    $('loadDef').onchange = async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try { const d = JSON.parse(await f.text()); S.def = Object.assign(clone(Core.DEFAULT_DEFINITION), d); this.buildForm(); this.changed(); toast('Definition loaded: ' + (S.def.name || f.name)); }
      catch (err) { toast('Invalid definition file: ' + err.message, true); }
    };
    $('btnResetDef').onclick = () => { const um = S.def.unmix; S.def = clone(Core.DEFAULT_DEFINITION); S.def.unmix = um; this.buildForm(); this.changed(); };
    // scribbles
    $('scCell').onclick = () => this.setTool(1); $('scBg').onclick = () => this.setTool(2); $('scPan').onclick = () => this.setTool(0);
    $('scBrush').oninput = (e) => { this.view.brush = +e.target.value; };
    $('scShow').onchange = (e) => { this.view.showScribbles = e.target.checked; this.view.draw(); };
    $('scClear').onclick = () => { const it = this.cur(); if (it && it.scrib) { it.scrib.fill(0); this.view.setScribbles(it.scrib); this.updateTrainStatus(); } };
    $('btnTrain').onclick = () => this.train();
    document.addEventListener('keydown', (e) => {
      if (S.tab !== 'analysis' || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
      if (e.key === '1' && S.def.phase.method === 'classifier') this.setTool(1);
      else if (e.key === '2' && S.def.phase.method === 'classifier') this.setTool(2);
      else if (e.key === 'Escape') this.setTool(0);
      else if (e.key === 'f' || e.key === 'F' || e.key === '0') this.view.fit();
      else if (e.key === '+' || e.key === '=') this.view.zoomBy(1.25);
      else if (e.key === '-' || e.key === '_') this.view.zoomBy(0.8);
    });
    window.addEventListener('tabshown', (e) => { if (e.detail === 'analysis') { this.view._resize(); this.renderList(); if (this.idx < 0 && S.imageSet.length) this.select(0); } });
    window.addEventListener('defchanged', () => this.changed());
    window.addEventListener('vesselchanged', () => { S.imageSet = []; this.previews = {}; this.idx = -1; this.renderList(); this.view.setImages(null); });
    const saved = store.get('def', null);
    if (saved) { const um = S.def.unmix; S.def = Object.assign(clone(Core.DEFAULT_DEFINITION), saved); if (!saved.unmix) S.def.unmix = um; }
    this.buildForm();
    this.renderList();
  },
  saveLocal() { store.set('def', S.def); },
  setTool(t) {
    this.scribTool = t;
    this.view.setScribbleMode(t);
    $('scCell').classList.toggle('on', t === 1); $('scBg').classList.toggle('on', t === 2); $('scPan').classList.toggle('on', t === 0);
  },
  buildForm() {
    $('defName').value = S.def.name || '';
    const html = [];
    for (const [sec, cfg] of Object.entries(FORM)) {
      const d = S.def[sec];
      if (!S.def[sec]) S.def[sec] = clone(Core.DEFAULT_DEFINITION[sec]);
      const hasCh = sec === 'phase' ? S.vessel && S.vessel.channels.has('Ph') : sec === 'green' ? S.vessel && S.vessel.channels.has('C1') : sec === 'red' ? S.vessel && S.vessel.channels.has('C2') : sec === 'cbc' ? S.vessel && S.vessel.channels.has('C1') && S.vessel.channels.has('C2') : true;
      html.push(`<details class="fsec" data-sec="${sec}" ${sec !== 'overlap' && sec !== 'cbc' ? 'open' : ''}><summary><input type="checkbox" data-k="enabled" ${d.enabled && hasCh ? 'checked' : ''} ${hasCh ? '' : 'disabled'}><span class="sw" style="background:${cfg.color}"></span>${cfg.title}</summary><div class="body">`);
      for (const f of cfg.fields) {
        if (typeof f === 'string') { html.push(`<div class="subhead">${f.slice(1)}</div>`); continue; }
        const [k, label, type, a, mn, mx, st] = f;
        html.push(`<div class="field" data-field="${k}"><span>${label}${type === 'num' && a ? ` <span class="unit">(${a})</span>` : ''}</span>`);
        if (type === 'select') html.push(`<select data-k="${k}">${a.map(([v, t]) => `<option value="${v}" ${d[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`);
        else if (type === 'check') html.push(`<input type="checkbox" data-k="${k}" ${d[k] ? 'checked' : ''} style="justify-self:start">`);
        else html.push(`<input type="number" data-k="${k}" value="${d[k]}" min="${mn}" max="${mx}" step="${st}">`);
        html.push('</div>');
      }
      if (sec === 'phase') html.push(`<div class="note" id="clfNote"></div><div class="cp-panel hidden" id="cpPanel"></div><div class="note hidden" id="cpNote"></div>`);
      html.push('</div></details>');
    }
    $('defForm').innerHTML = html.join('');
    $('defForm').querySelectorAll('[data-k]').forEach(inp => {
      inp.addEventListener('click', e => e.stopPropagation());
      inp.onchange = () => {
        const sec = inp.closest('[data-sec]').dataset.sec, k = inp.dataset.k;
        S.def[sec][k] = inp.type === 'checkbox' ? inp.checked : inp.tagName === 'SELECT' ? inp.value : +inp.value;
        this.formVisibility(); this.changed();
      };
    });
    this.formVisibility();
  },
  formVisibility() {
    for (const [sec, cfg] of Object.entries(FORM)) {
      const box = $('defForm').querySelector(`[data-sec="${sec}"]`); if (!box) continue;
      cfg.fields.forEach(f => { if (typeof f === 'string' || !f[7]) return; const el = box.querySelector(`[data-field="${f[0]}"]`); if (el) el.classList.toggle('hidden', !f[7](S.def[sec])); });
      box.querySelectorAll('.subhead').forEach(h => { let el = h.nextElementSibling, any = false; while (el && el.classList.contains('field')) { if (!el.classList.contains('hidden')) any = true; el = el.nextElementSibling; } h.classList.toggle('hidden', !any); });
    }
    const clf = S.def.phase.method === 'classifier';
    $('scribbleBar').classList.toggle('hidden', !clf);
    if (!clf) this.setTool(0);
    const note = $('clfNote');
    if (note) {
      note.classList.toggle('hidden', !clf);
      note.innerHTML = clf ? (S.def.phase.classifier ? `Classifier trained: ${S.def.phase.classifier.trees.length} trees, ${S.def.phase.classifier.nFeat} features. Paint more and retrain to improve.` : '<b>Not trained yet.</b> Paint cells (1) and background (2) on one or more images of the set, then press <b>Train classifier</b>.') : '';
    }
    const cp = S.def.phase.method === 'cellpose';
    if ($('cpPanel')) {
      $('cpPanel').classList.toggle('hidden', !cp); $('cpNote').classList.toggle('hidden', !cp);
      if (cp) {
        if (!this._cpBound) { this._cpBound = true; Cellpose.onChange(() => { if ($('cpPanel')) renderCellposePanel($('cpPanel')); Run.summary && $('runDefSummary') && Run.summary(); if (Cellpose.state === 'ready' && !this._cpWasReady) { this._cpWasReady = true; this.preview(); } }); Cellpose.probe(); }
        renderCellposePanel($('cpPanel'));
        const m = S.vessel && S.vessel.meta, pxs = m && m.pixelSize || 1.244, W = m && m.fullWidth || 1408, H = m && m.fullHeight || 1040;
        const dpx = S.def.phase.cpDiameter / pxs, nt = Cellpose.estimateTiles(W, H, dpx);
        $('cpNote').innerHTML = `Cellpose rescales each image so cells are ~30 px wide: ${S.def.phase.cpDiameter} µm = ${dpx.toFixed(0)} px → <b>${nt} network tiles per image</b> (≈ ${Math.max(1, Math.round(nt * 0.35))}–${Math.round(nt * 1.5)} s on a GPU). Smaller diameters give more tiles and are slower. It outputs individual cells, so you get a real phase cell count and cell areas.`;
      }
    }
    this.updateTrainStatus();
    this.view && this.view.draw();
  },
  changed() {
    this.saveLocal();
    this.previews = {};
    $('runDefSummary') && Run.summary();
    if (this.cur()) this.preview();
  },
  cur() { return S.imageSet[this.idx]; },
  itemKey(it) { return `${it.scan}|${it.well}|${it.field}`; },
  itemLabel(it) { return `${it.well}-${it.field} · ${S.vessel.scanList[it.scan].elapsed.toFixed(1)} h`; },
  addImage(scan, well, field) {
    if (!well) return;
    if (!S.imageSet.find(it => it.scan === scan && it.well === well && it.field === field)) S.imageSet.push({ scan, well, field, scrib: null });
    toast(`Images from ${well}-${field} (${S.vessel.scanList[scan].elapsed.toFixed(1)} h) added to the image set`);
    this.idx = S.imageSet.findIndex(it => it.scan === scan && it.well === well && it.field === field);
    this.renderList();
    if (S.tab === 'analysis') this.select(this.idx);
  },
  suggested() {
    const v = S.vessel, last = v.scanList.length - 1;
    let hi = null, ctrl = null, hiC = -1;
    for (const w of v.wellList) {
      const items = S.pm && S.pm.wells[w] ? S.pm.wells[w].items : [];
      const comp = items.find(i => i.type === 'Compound' && i.conc !== undefined);
      if (comp && comp.conc > hiC) { hiC = comp.conc; hi = w; }
      if (!comp && !ctrl) ctrl = w;
    }
    hi = hi || v.wellList[0]; ctrl = ctrl || v.wellList[v.wellList.length - 1];
    [[0, ctrl], [last, ctrl], [last, hi], [Math.floor(last / 2), hi]].forEach(([s, w]) => { if (!S.imageSet.find(it => it.scan === s && it.well === w && it.field === v.fieldList[0])) S.imageSet.push({ scan: s, well: w, field: v.fieldList[0], scrib: null }); });
    this.renderList(); this.select(0);
  },
  renderList() {
    if (!S.vessel) return;
    $('imgSetList').innerHTML = S.imageSet.length ? S.imageSet.map((it, i) => {
      const lbl = S.pm ? Archive.wellLabel(S.pm, it.well, Archive.commonItems(S.pm, S.vessel.wellList)) : '';
      const sc = it.scrib && it.scrib.some(v => v) ? ' <span class="tag">painted</span>' : '';
      return `<div class="it ${i === this.idx ? 'active' : ''}" data-i="${i}"><b>${i + 1}</b> ${this.itemLabel(it)}${sc}<span class="muted small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(lbl)}</span><span class="x" data-x="${i}" title="Remove">✕</span></div>`;
    }).join('') : '<div class="muted small">Empty. Use “+ current image”, “+ suggested set”, or the button in the Images tab.</div>';
    $('imgSetList').querySelectorAll('.it').forEach(el => el.onclick = (e) => {
      if (e.target.dataset.x !== undefined) { S.imageSet.splice(+e.target.dataset.x, 1); if (this.idx >= S.imageSet.length) this.idx = S.imageSet.length - 1; this.renderList(); this.select(this.idx); return; }
      this.select(+el.dataset.i);
    });
  },
  async select(i) {
    if (!S.imageSet.length) { this.idx = -1; $('anTitle').textContent = 'No image selected'; this.view.setImages(null); return; }
    this.idx = (i + S.imageSet.length) % S.imageSet.length;
    this.renderList();
    const it = this.cur();
    $('anTitle').textContent = `${this.idx + 1}/${S.imageSet.length} · ${this.itemLabel(it)}`;
    const imgs = await ImageCache.set(S.vessel.scanList[it.scan].key, it.well, it.field);
    this.imgs = imgs;
    const any = Object.values(imgs).find(Boolean);
    this.view.pixelSize = any.meta.pixelSize;
    this.display();
    if (!it.scrib) it.scrib = new Uint8Array(any.width * any.height);
    this.view.setScribbles(it.scrib);
    const pv = this.previews[this.itemKey(it)];
    if (pv) this.showPreview(pv); else { this.view.setOverlay(null); this.preview(); }
  },
  display() {
    if (!this.imgs) return;
    const disp = clone(S.disp);
    if (disp.Ph) disp.Ph.on = $('anShowPh').checked;
    if (disp.C1) disp.C1.on = $('anShowG').checked;
    if (disp.C2) disp.C2.on = $('anShowR').checked;
    if (disp.Ph && (disp.C1 && disp.C1.on || disp.C2 && disp.C2.on)) { disp.Ph.max = disp.Ph.max + (disp.Ph.max - disp.Ph.min) * 0.6; }
    this.view.setImages(this.imgs, disp, S.def.unmix);
  },
  async preview() {
    const it = this.cur(); if (!it) return;
    if (this.busy) { this.again = true; return; }
    if (S.def.phase.enabled && S.def.phase.method === 'classifier' && !S.def.phase.classifier) { $('anInfo').textContent = 'Phase classifier not trained yet — paint examples and press "Train classifier" (phase skipped).'; }
    if (S.def.phase.enabled && S.def.phase.method === 'cellpose' && Cellpose.state !== 'ready') { $('anInfo').textContent = 'Cellpose model not loaded — download/start it in the Phase panel (phase skipped).'; }
    this.busy = true; $('anLoading').classList.remove('hidden');
    const t0 = performance.now();
    try {
      const def = this.effectiveDef();
      const phaseLabels = await this.cellposeLabels(it, def);
      const r = await getPool().run({ type: 'analyze', files: filesFor(S.vessel.scanList[it.scan].key, it.well, it.field), def, opt: { keepMasks: true, phaseLabels } });
      r.ms = performance.now() - t0;
      this.previews[this.itemKey(it)] = r;
      if (this.cur() === it) this.showPreview(r);
      this.allTable();
    } catch (e) { toast('Preview failed: ' + e.message, true); }
    finally {
      this.busy = false; $('anLoading').classList.add('hidden');
      if (this.again) { this.again = false; this.preview(); }
    }
  },
  effectiveDef() {
    const def = clone(S.def);
    if (def.phase.method === 'classifier' && !def.phase.classifier) def.phase.enabled = false;
    if (def.phase.method === 'cellpose' && Cellpose.state !== 'ready') def.phase.enabled = false;
    return def;
  },
  cpCache: new Map(),
  _cpChain: Promise.resolve(),
  /** Run Cellpose for an image-set item (cached per parameters); returns Int32Array labels or undefined. */
  cellposeLabels(it, def) {
    if (!def.phase.enabled || def.phase.method !== 'cellpose') return Promise.resolve(undefined);
    const p = def.phase, key = `${this.itemKey(it)}|${p.cpDiameter}|${p.cpChannels}|${p.cpCellprob}`;
    if (this.cpCache.has(key)) return Promise.resolve(Int32Array.from(this.cpCache.get(key)));
    // serialise GPU work
    const job = this._cpChain.then(async () => {
      if (this.cpCache.has(key)) return Int32Array.from(this.cpCache.get(key));
      const imgs = await ImageCache.set(S.vessel.scanList[it.scan].key, it.well, it.field);
      const ph = imgs.Ph;
      const res = await Cellpose.segment(Cellpose.planes(imgs, p.cpChannels), ph.width, ph.height,
        { diameter: p.cpDiameter / ph.meta.pixelSize, cellprob: p.cpCellprob, minSize: 15 },
        (d, n, stage) => { $('anLoading').textContent = stage === 'network' ? `Cellpose: tile ${d}/${n}` : 'Cellpose: following flows…'; });
      $('anLoading').textContent = 'processing…';
      this.cpCache.set(key, res.labels);
      if (this.cpCache.size > 12) this.cpCache.delete(this.cpCache.keys().next().value);
      return Int32Array.from(res.labels);
    });
    this._cpChain = job.catch(() => {});
    return job;
  },
  async previewAll() {
    $('anLoading').classList.remove('hidden');
    const def = this.effectiveDef();
    try {
      await Promise.all(S.imageSet.map(async it => {
        const phaseLabels = await this.cellposeLabels(it, def);
        const r = await getPool().run({ type: 'analyze', files: filesFor(S.vessel.scanList[it.scan].key, it.well, it.field), def, opt: { keepMasks: true, phaseLabels } });
        this.previews[this.itemKey(it)] = r;
        if (this.cur() === it) this.showPreview(r);
      }));
      this.allTable();
    } catch (e) { toast('Preview failed: ' + e.message, true); }
    $('anLoading').classList.add('hidden');
  },
  showPreview(r) {
    this.pv = r;
    this.overlay();
    const M = r.metrics;
    const rows = Core.METRICS.filter(m => M[m.key] !== undefined && !/_mm2|avg_int_int|phase_area/.test(m.key) && !(m.key === 'phase_count' && M.phase_avg_area === undefined));
    $('anMetrics').innerHTML = `<table class="data">${rows.map(m => `<tr><td>${m.name}</td><td class="mono">${fmt(M[m.key])}</td><td class="muted">${m.unit}</td></tr>`).join('')}</table><div class="small muted" style="margin-top:4px">computed in ${(r.ms / 1000 || 0).toFixed(1)} s</div>`;
    const offs = ['phase', 'green', 'red'].filter(k => S.def[k] && !S.def[k].enabled).map(k => k[0].toUpperCase() + k.slice(1));
    $('anInfo').textContent = `Phase confluence ${fmt(M.phase_confluence)} % · green objects ${M.green_count ?? '–'} · red objects ${M.red_count ?? '–'} · overlap ${M.overlap_count ?? '–'}${offs.length ? `   ⚠ switched off: ${offs.join(', ')} (tick in the section header)` : '   (hover objects for details; double-click to fit)'}`;
  },
  overlay() {
    const r = this.pv; if (!r) { this.view.setOverlay(null); return; }
    const fill = $('lyFill').checked;
    this.view.setOverlay([
      r.phase && $('lyPhase').checked ? { data: S.def.phase.method === 'cellpose' && r.metrics.phase_avg_area !== undefined ? r.phase.labels : r.phase.mask, color: '#f5c542', fill: true, alpha: fill ? 0.45 : 0.18 } : null,
      r.green && $('lyGreen').checked ? { data: r.green.labels, color: '#b4ff3a', fill, alpha: 0.45 } : null,
      r.red && $('lyRed').checked ? { data: r.red.labels, color: '#ff4fd8', fill, alpha: 0.45 } : null,
      r.overlap && $('lyOverlap').checked ? { data: r.overlap.labels, color: '#ffffff', fill: true, alpha: 0.7 } : null,
      r.cbc && $('lyCasp').checked ? { data: r.cbc.labels, color: '#3ccf7a', fill: true, alpha: 0.55 } : null,
    ].filter(Boolean));
  },
  hover(p) {
    const r = this.pv;
    if (!p || !r) { $('anObj').innerHTML = '—'; return; }
    const i = p.y * r.w + p.x;
    const out = [['Pixel', `${p.x}, ${p.y}`]];
    if (r.phase) out.push(['Phase mask', r.phase.mask[i] ? (S.def.phase.method === 'cellpose' && r.phase.labels[i] ? 'cell #' + r.phase.labels[i] : 'cell') : 'background']);
    if (r.phase && r.phase.score) out.push(['Phase score', r.phase.score[i].toFixed(3)]);
    for (const [k, nm, u] of [['red', 'Red', 'RCU'], ['green', 'Green', 'GCU']]) {
      if (!r[k]) continue;
      const l = r[k].labels[i];
      if (l) {
        const o = r[k].objects[l - 1]; out.push([`<b>${nm} object</b>`, '#' + l], ['area', o.areaUm.toFixed(0) + ' µm²'], ['mean int.', o.mean.toFixed(2) + ' ' + u], ['integrated', o.intInt.toFixed(0)], ['eccentricity', o.ecc.toFixed(2)]);
        if (k === 'red' && o.gmean !== undefined) out.push(['green in nucleus', o.gmean.toFixed(2) + ' GCU'], ['green coverage', (100 * o.gfrac).toFixed(0) + ' %'], ['status', o.casp ? '<span style="color:var(--ok)">caspase+</span>' : 'caspase−']);
        if (k === 'green' && o.hasNuc !== undefined) out.push(['on a nucleus', o.hasNuc ? 'yes' : '<span style="color:var(--warn)">no</span>']);
      }
    }
    $('anObj').innerHTML = out.map(([a, b]) => `<div>${a}</div><div class="mono">${b}</div>`).join('');
    $('anObj').classList.remove('muted');
  },
  allTable() {
    const keys = ['phase_confluence', 'red_count', 'green_count', 'cbc_pct', 'overlap_pct_red'];
    const names = { phase_confluence: 'Conf. %', red_count: 'Red #', green_count: 'Green #', cbc_pct: 'Casp+ %', overlap_pct_red: 'R+G % of R' };
    const rows = S.imageSet.map(it => [it, this.previews[this.itemKey(it)]]).filter(x => x[1]);
    if (!rows.length) { $('anAllMetrics').innerHTML = '—'; return; }
    $('anAllMetrics').innerHTML = `<table class="data"><tr><th>Image</th>${keys.map(k => `<th>${names[k]}</th>`).join('')}</tr>${rows.map(([it, r]) => `<tr><td>${it.well}-${it.field} ${S.vessel.scanList[it.scan].elapsed.toFixed(0)}h</td>${keys.map(k => `<td class="mono">${fmt(r.metrics[k])}</td>`).join('')}</tr>`).join('')}</table>`;
  },
  updateTrainStatus() {
    const n = S.imageSet.filter(it => it.scrib && it.scrib.some(v => v)).length;
    let c1 = 0, c2 = 0; S.imageSet.forEach(it => { if (it.scrib) for (let i = 0; i < it.scrib.length; i++) { if (it.scrib[i] === 1) c1++; else if (it.scrib[i] === 2) c2++; } });
    $('trainStatus').textContent = `${n} painted image(s) · ${c1} cell px · ${c2} background px`;
  },
  async train() {
    const samples = S.imageSet.filter(it => it.scrib && it.scrib.some(v => v)).map(it => ({ file: S.vessel.files.get(`${S.vessel.scanList[it.scan].key}|${it.well}|${it.field}|Ph`), labels: it.scrib }));
    if (!samples.length) { toast('Paint some cells (1) and background (2) first.', true); return; }
    $('trainStatus').textContent = 'training…'; $('btnTrain').disabled = true;
    try {
      const t0 = performance.now();
      const model = await getPool().run({ type: 'train', samples, opt: { trees: 25, depth: 12 } });
      S.def.phase.classifier = model;
      this.formVisibility();
      toast(`Classifier trained in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      this.renderList(); this.changed();
    } catch (e) { toast('Training failed: ' + e.message, true); this.updateTrainStatus(); }
    finally { $('btnTrain').disabled = false; }
  },
};
function fmt(v) {
  if (v === undefined || v === null || isNaN(v)) return '–';
  const a = Math.abs(v);
  if (a >= 10000) return v.toExponential(3);
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

/* ------------------------------------------------------------------ RUN TAB */
const Run = {
  plate: null, running: false,
  init() {
    const v = S.vessel;
    if (!this.plate) {
      this.plate = new PlateView($('plateRun'), { mode: 'multi' });
      this.plate.onSelect = () => this.count();
      $('runSelAll').onclick = () => { this.plate.setSelection(S.vessel.wells); this.count(); };
      $('runSelNone').onclick = () => { this.plate.setSelection([]); this.count(); };
      $('scanAll').onclick = () => { $('scanList').querySelectorAll('input').forEach(i => i.checked = true); this.count(); };
      $('scanNone').onclick = () => { $('scanList').querySelectorAll('input').forEach(i => i.checked = false); this.count(); };
      $('btnRun').onclick = () => this.run();
      $('btnCancel').onclick = () => { this.cancelled = true; this.setPaused(false); getPool().cancelQueued(); if (Cellpose.busy) Cellpose.cancel(); };
      $('btnPause').onclick = () => this.setPaused(!this.paused);
      $('btnSaveResults').onclick = () => this.save();
      $('loadResults').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) this.load(f); };
      window.addEventListener('tabshown', (e) => { if (e.detail === 'run') this.summary(); });
    }
    this.plate.setData({ rows: v.rows, cols: v.cols, dataWells: v.wells, pm: S.pm, colorBy: 'Compound' });
    this.plate.setSelection(v.wells);
    $('scanList').innerHTML = v.scanList.map((s, i) => `<label><input type="checkbox" data-i="${i}" checked>${scanLabel(i)}</label>`).join('');
    $('scanList').querySelectorAll('input').forEach(i => i.onchange = () => this.count());
    $('runFields').innerHTML = v.fieldList.map(f => `<label class="inline"><input type="checkbox" data-f="${f}" checked>image ${f}</label>`).join('');
    $('runFields').querySelectorAll('input').forEach(i => i.onchange = () => this.count());
    this.count(); this.summary();
  },
  jobs() {
    const v = S.vessel;
    const scans = [...$('scanList').querySelectorAll('input:checked')].map(i => +i.dataset.i);
    const fields = [...$('runFields').querySelectorAll('input:checked')].map(i => +i.dataset.f);
    const wells = [...this.plate.selection].sort(Archive.wellSort);
    const jobs = [];
    for (const s of scans) for (const w of wells) for (const f of fields) jobs.push({ scan: s, well: w, field: f });
    return jobs;
  },
  count() { const j = this.jobs(); $('runCount').textContent = `${this.plate.selection.size} wells · ${j.length} image sets`; },
  summary() {
    const d = S.def, parts = [];
    if (d.phase.enabled) parts.push(`Phase: ${d.phase.method === 'classifier' ? (d.phase.classifier ? 'pixel classifier' : '<span style="color:var(--warn)">classifier not trained → skipped</span>') : d.phase.method === 'cellpose' ? (Cellpose.state === 'ready' ? `Cellpose-SAM, ${d.phase.cpDiameter} µm, ${d.phase.cpChannels}` : '<span style="color:var(--warn)">Cellpose model not loaded → phase skipped</span>') : `PHANTAST σ=${d.phase.sigma}, ε=${d.phase.epsilon}`}`);
    ['green', 'red'].forEach(k => { if (d[k].enabled) parts.push(`${k[0].toUpperCase() + k.slice(1)}: ${d[k].method} r=${d[k].radius} µm, thr=${d[k].threshold}${d[k].edgeSplit ? ', edge split' : ''}`); });
    if (d.overlap.enabled) parts.push('Overlap');
    parts.push(`Unmixing: ${d.unmix.redInGreen}% R→G, ${d.unmix.greenInRed}% G→R`);
    $('runDefSummary').innerHTML = `<b>${esc(d.name || 'Unnamed definition')}</b> — ${parts.join(' · ')} <a href="#" onclick="Tabs.show('analysis');return false">edit</a>`;
  },
  async run() {
    if (this.running) return;
    const jobs = this.jobs();
    if (!jobs.length) { toast('Nothing selected', true); return; }
    if (S.def.phase.enabled && S.def.phase.method === 'cellpose' && Cellpose.state !== 'ready') { toast('Cellpose is selected for phase but the model is not loaded. Start it in the Analysis tab (Phase panel) or choose another phase method.', true); return; }
    const v = S.vessel, def = Analysis.effectiveDef(), keepObjects = $('keepObjects').checked;
    const res = {
      app: 'IncuView', version: 1, created: new Date().toISOString(), archive: S.archive.root, vessel: v.id,
      def, plateMap: S.pm, pixelSize: v.meta && v.meta.pixelSize,
      scans: v.scanList.map(s => ({ key: s.key, date: s.date.toISOString(), elapsed: s.elapsed })),
      wells: [], fields: v.fieldList, perImage: {}, objects: {},
    };
    this.running = true; this.cancelled = false; this.pausedMs = 0; this.setPaused(false);
    $('btnRun').disabled = true; $('btnCancel').disabled = false; $('btnPause').disabled = false; $('runLog').textContent = '';
    const t0 = performance.now(); let done = 0, failed = 0;
    const active = () => (performance.now() - t0 - this.pausedMs - (this.paused ? performance.now() - this.pauseStart : 0)) / 1000;
    const log = (m) => { $('runLog').textContent += m + '\n'; $('runLog').scrollTop = 1e9; };
    const useCP = def.phase.enabled && def.phase.method === 'cellpose';
    log(`Running ${jobs.length} image sets on ${getPool().n} worker threads${useCP ? ' + Cellpose on the ' + (Cellpose.ep === 'webgpu' ? 'GPU' : 'CPU') + ' (sequential)' : ''}…`);
    const submit = (j, phaseLabels) => getPool().run({ type: 'analyze', files: filesFor(v.scanList[j.scan].key, j.well, j.field), def, opt: { keepObjects, phaseLabels } })
      .then(r => {
        const key = `${v.scanList[j.scan].key}|${j.well}|${j.field}`;
        res.perImage[key] = r.metrics;
        if (keepObjects) res.objects[key] = { red: r.redObjects, green: r.greenObjects, phase: r.phaseObjects };
      });
    const promises = [];
    if (useCP) {
      const p = def.phase;
      for (const j of jobs) {
        while (this.paused && !this.cancelled) await new Promise(r => setTimeout(r, 200));
        if (this.cancelled) break;
        try {
          const imgs = {};
          for (const ch of ['Ph', 'C1', 'C2']) { const f = v.files.get(`${v.scanList[j.scan].key}|${j.well}|${j.field}|${ch}`); if (f && (ch === 'Ph' || p.cpChannels !== 'ph')) imgs[ch] = await Core.decodeTiff(await f.arrayBuffer()); }
          const cp = await Cellpose.segment(Cellpose.planes(imgs, p.cpChannels), imgs.Ph.width, imgs.Ph.height, { diameter: p.cpDiameter / imgs.Ph.meta.pixelSize, cellprob: p.cpCellprob, minSize: 15 },
            (d, n) => { $('runStatus').dataset.cp = ` · Cellpose tile ${d}/${n}`; });
          promises.push(wrap(j, submit(j, cp.labels)));
        } catch (e) { if (!this.cancelled) { failed++; done++; log(`✗ ${j.well}-${j.field} scan ${j.scan + 1}: ${e.message}`); } }
      }
    } else for (const j of jobs) promises.push(wrap(j, submit(j)));
    await Promise.all(promises);
    function wrap(j, pr) { return pr
      .catch(e => { if (!Run.cancelled) { failed++; log(`✗ ${j.well}-${j.field} scan ${j.scan + 1}: ${e.message}`); } })
      .finally(() => {
        done++;
        const el = active(), eta = el / done * (jobs.length - done);
        $('runBar').style.width = (100 * done / jobs.length) + '%';
        $('runStatus').textContent = `${done}/${jobs.length} · ${fmtEta(el)} elapsed · ~${fmtEta(eta)} left${$('runStatus').dataset.cp || ''}${Run.paused ? ' · paused' : ''}`;
      }); }
    res.wells = [...new Set(Object.keys(res.perImage).map(k => k.split('|')[1]))].sort(Archive.wellSort);
    this.running = false; this.setPaused(false); $('btnRun').disabled = false; $('btnCancel').disabled = true; $('btnPause').disabled = true;
    const n = Object.keys(res.perImage).length;
    log(`${this.cancelled ? 'Cancelled' : 'Done'}: ${n} image sets analyzed${failed ? `, ${failed} failed` : ''} in ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
    if (n) { this.setResults(res); toast('Analysis finished — see Graphs & export'); }
  },
  setPaused(p) {
    if (p === !!this.paused) return;
    this.paused = p;
    if (p) this.pauseStart = performance.now(); else if (this.pauseStart) { this.pausedMs = (this.pausedMs || 0) + performance.now() - this.pauseStart; this.pauseStart = 0; }
    getPool().setPaused(p);
    $('btnPause').textContent = p ? 'Resume' : 'Pause';
    $('btnPause').classList.toggle('on', p);
    if (p) $('runStatus').textContent += ' · paused (images in progress will finish)';
  },
  setResults(res) {
    S.results = res;
    $('btnSaveResults').disabled = false;
    $('resultsInfo').textContent = `Current results: ${Object.keys(res.perImage).length} image sets, ${res.wells.length} wells, definition “${res.def.name || ''}” (${new Date(res.created).toLocaleString()})`;
    document.querySelector('#tabs [data-tab=graphs]').disabled = false;
    window.dispatchEvent(new CustomEvent('results'));
  },
  save() {
    if (!S.results) return;
    S.results.report = { figures: Report.figures, notes: Report.notes, student: Report.student };
    download(`${(S.results.def.name || 'results').replace(/[^\w.-]+/g, '_')}_vessel${S.results.vessel}.results.json`, JSON.stringify(S.results), 'application/json');
  },
  async load(f) {
    try {
      const r = JSON.parse(await f.text());
      if (!r.perImage || !r.scans) throw new Error('not an IncuView results file');
      if (S.vessel && r.vessel !== S.vessel.id) toast(`Note: results are from vessel ${r.vessel}, the open archive is vessel ${S.vessel.id}.`);
      if (r.report && (r.report.figures || []).length + Object.keys(r.report.notes || {}).length > 0) {
        if (!Report.figures.length && !Object.values(Report.notes).some(v => v && v.trim())) { Report.figures = r.report.figures || []; Report.notes = r.report.notes || {}; Report.student = r.report.student || Report.student; Report.save(); toast('Report (answers and figures) restored from the results file.'); }
        else toast('This results file contains a report, but you already have one in this browser, so yours was kept. Clear it in tab 6 to load the file’s report.');
      }
      this.setResults(r);
      Tabs.show('graphs');
    } catch (e) { toast('Could not load results: ' + e.message, true); }
  },
};
window.addEventListener('vesselchanged', () => { Analysis.init(); Analysis.buildForm(); Run.init(); });
$('loadResults2').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) Run.load(f); };
