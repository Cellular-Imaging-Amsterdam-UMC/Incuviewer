/* Graph metrics: time plots, microplate graph, concentration-response, histograms, exports. */
const Graphs = {
  plate: null,
  init() {
    if (!this.plate) {
      this.plate = new PlateView($('plateGraph'), { mode: 'multi', labels: false });
      this.plate.onSelect = () => this.draw();
      ['gType', 'gMetric', 'gNorm', 'gNormMode', 'gGroup', 'gErr', 'gTime', 'gScan', 'crCompound', 'crResp', 'crFilter', 'crTop', 'crBottom']
        .forEach(id => $(id).addEventListener('change', () => { this.controls(); this.draw(); }));
      $('gSelAll').onclick = () => { this.plate.setSelection(S.results.wells); this.draw(); };
      $('gSelNone').onclick = () => { this.plate.setSelection([]); this.draw(); };
      $('btnUserMetric').onclick = () => $('userMetricForm').classList.toggle('hidden');
      $('umCancel').onclick = () => $('userMetricForm').classList.add('hidden');
      $('umAdd').onclick = () => this.addUserMetric();
      $('expWide').onclick = () => this.exportWide();
      $('expTidy').onclick = () => this.exportTidy();
      $('expObjects').onclick = () => this.exportObjects();
      window.addEventListener('tabshown', (e) => { if (e.detail === 'graphs') { this.draw(); } });
      window.addEventListener('resize', () => { if (S.tab === 'graphs' && $('plot').data) Plotly.Plots.resize('plot'); });
    }
    const R = S.results;
    R.userMetrics = R.userMetrics || [];
    const wellsAll = R.wells;
    let rows = 8, cols = 12;
    wellsAll.forEach(w => { const m = w.match(/^([A-Z])(\d+)$/); if (m[1] > 'H' || +m[2] > 12) { rows = 16; cols = 24; } });
    this.plate.setData({ rows, cols, dataWells: new Set(wellsAll), pm: R.plateMap, colorBy: 'group', onlyData: true });
    this.plate.setSelection(wellsAll);
    this.fillMetrics();
    const scanOpts = R.scans.map((s, i) => `<option value="${i}">${i + 1}: ${s.elapsed.toFixed(1)} h</option>`).join('');
    $('gNorm').innerHTML = '<option value="">none</option>' + scanOpts;
    $('gScan').innerHTML = scanOpts; $('gScan').value = R.scans.length - 1;
    // compounds
    const comps = new Set(), others = new Set();
    if (R.plateMap) R.wells.forEach(w => (R.plateMap.wells[w] ? R.plateMap.wells[w].items : []).forEach(it => { if (it.conc !== undefined && it.type === 'Compound') comps.add(it.name); else others.add(Archive.itemLabel(it)); }));
    $('crCompound').innerHTML = [...comps].map(c => `<option>${esc(c)}</option>`).join('') || '<option value="">(no compound concentrations in plate map)</option>';
    $('crFilter').innerHTML = '<option value="">(all)</option>' + [...others].map(c => `<option>${esc(c)}</option>`).join('');
    this.initExtra();
    this.controls();
  },
  fillMetrics() {
    const R = S.results;
    const have = new Set(); Object.values(R.perImage).forEach(m => Object.keys(m).forEach(k => have.add(k)));
    const ms = Core.METRICS.filter(m => have.has(m.key));
    const groups = {};
    ms.forEach(m => (groups[m.ch] = groups[m.ch] || []).push(m));
    let html = Object.entries(groups).map(([g, list]) => `<optgroup label="${g}">${list.map(m => `<option value="${m.key}">${m.name} (${m.unit})</option>`).join('')}</optgroup>`).join('');
    if (R.userMetrics.length) html += `<optgroup label="User defined">${R.userMetrics.map((u, i) => `<option value="user:${i}">${esc(u.name)}</option>`).join('')}</optgroup>`;
    const cur = $('gMetric').value;
    $('gMetric').innerHTML = html;
    const pref = ['overlap_pct_red', 'red_count', 'phase_confluence'].find(k => have.has(k));
    $('gMetric').value = cur && [...$('gMetric').options].some(o => o.value === cur) ? cur : (have.has('red_count') ? 'red_count' : pref);
    const opts = ms.map(m => `<option value="${m.key}">${m.name}</option>`).join('');
    $('umNum').innerHTML = opts; $('umDen').innerHTML = '<option value="">(none — scale only)</option>' + opts;
    if (have.has('green_count')) $('umNum').value = 'green_count';
    if (have.has('red_count')) $('umDen').value = 'red_count';
  },
  addUserMetric() {
    const num = $('umNum').value, den = $('umDen').value, mul = +$('umMul').value || 1;
    const mn = (k) => (Core.METRICS.find(m => m.key === k) || { name: k }).name;
    const name = $('umName').value || `${mn(num)}${den ? ' / ' + mn(den) : ''}${mul !== 1 ? ' × ' + mul : ''}`;
    S.results.userMetrics.push({ num, den, mul, name });
    this.fillMetrics(); $('gMetric').value = 'user:' + (S.results.userMetrics.length - 1);
    $('userMetricForm').classList.add('hidden'); this.draw();
  },
  controls() {
    const t = $('gType').value;
    $('gCrOpts').classList.toggle('hidden', t !== 'cr');
    $('gHistOpts').classList.toggle('hidden', t !== 'hist');
    $('gScanRow').classList.toggle('hidden', !(t === 'hist' || t === 'bar' || (t === 'cr' && $('crResp').value === 'scan')));
    $('gMetric').disabled = t === 'hist';
  },
  metricInfo(key) {
    if (key.startsWith('user:')) { const u = S.results.userMetrics[+key.slice(5)]; return { name: u.name, unit: u.mul === 100 ? 'Percent' : '' }; }
    return Core.METRICS.find(m => m.key === key) || { name: key, unit: '' };
  },
  /** mean over fields of the metric for one well at scan i */
  rawWell(key, i, well) {
    const R = S.results, sk = R.scans[i].key;
    let s = 0, n = 0;
    for (const f of R.fields) { const m = R.perImage[`${sk}|${well}|${f}`]; if (m && m[key] !== undefined && m[key] !== null) { s += m[key]; n++; } }
    return n ? s / n : null;
  },
  wellValue(key, i, well) {
    if (key.startsWith('user:')) {
      const u = S.results.userMetrics[+key.slice(5)];
      const a = this.rawWell(u.num, i, well); if (a === null) return null;
      if (!u.den) return a * u.mul;
      const b = this.rawWell(u.den, i, well); return b ? a / b * u.mul : null;
    }
    return this.rawWell(key, i, well);
  },
  series(key, well) {
    const R = S.results, ys = R.scans.map((s, i) => this.wellValue(key, i, well));
    const ni = $('gNorm').value;
    if (ni !== '') {
      const y0 = ys[+ni], mode = $('gNormMode').value;
      return ys.map(y => y === null || y0 === null ? null : mode === 'diff' ? y - y0 : (y0 ? (mode === 'pct' ? 100 : 1) * y / y0 : null));
    }
    return ys;
  },
  selectedWells() { return [...this.plate.selection].filter(w => S.results.wells.includes(w)).sort(Archive.wellSort); },
  groups(wells) {
    const R = S.results, pm = R.plateMap;
    if ($('gGroup').value === 'well' || !pm) return wells.map(w => ({ label: w + (pm ? ' ' + Archive.wellLabel(pm, w, Archive.commonItems(pm, wells)) : ''), wells: [w] }));
    const common = Archive.commonItems(pm, wells);
    const map = new Map();
    wells.forEach(w => { const k = Archive.groupKey(pm, w); if (!map.has(k)) map.set(k, { label: Archive.wellLabel(pm, w, common) || k, wells: [] }); map.get(k).wells.push(w); });
    const out = [...map.values()];
    // sort by concentration descending when possible
    const conc = (g) => { const it = (pm.wells[g.wells[0]] || { items: [] }).items.find(i => i.conc !== undefined); return it ? it.conc : -1; };
    out.sort((a, b) => conc(b) - conc(a));
    out.forEach(g => g.label = g.label + ` (n=${g.wells.length})`);
    return out;
  },
  stats(vals) {
    const v = vals.filter(x => x !== null && isFinite(x)); const n = v.length;
    if (!n) return { mean: null, sd: null, sem: null, n: 0 };
    const mean = v.reduce((a, b) => a + b, 0) / n;
    const sd = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
    return { mean, sd, sem: sd / Math.sqrt(n), n };
  },
  xvals() {
    const u = $('gTime').value, R = S.results;
    return R.scans.map(s => u === 'd' ? s.elapsed / 24 : u === 'date' ? s.date : s.elapsed);
  },
  layout(extra) {
    const cs = getComputedStyle(document.documentElement);
    return Object.assign({
      paper_bgcolor: cs.getPropertyValue('--panel').trim(), plot_bgcolor: cs.getPropertyValue('--panel').trim(),
      font: { color: cs.getPropertyValue('--text').trim(), family: 'system-ui, sans-serif', size: 12 },
      margin: { l: 70, r: 20, t: 40, b: 60 }, legend: { orientation: 'v', x: 1.02, y: 1, font: { size: 11 } },
      xaxis: { gridcolor: '#2a323d', zerolinecolor: '#3a4450' }, yaxis: { gridcolor: '#2a323d', zerolinecolor: '#3a4450' },
      colorway: PALETTE,
    }, extra || {});
  },
  draw() {
    if (!S.results || S.tab !== 'graphs') return;
    const t = $('gType').value;
    $('microplate').classList.toggle('hidden', t !== 'plate');
    $('plot').classList.toggle('hidden', t === 'plate');
    $('fitBox').classList.add('hidden');
    const wells = this.selectedWells();
    if (!wells.length) { Plotly.purge('plot'); $('gTable').innerHTML = '<tr><td class="muted">Select wells in the plate on the left.</td></tr>'; return; }
    try {
      if (t === 'time') this.timePlot(wells);
      else if (t === 'plate') this.microplate(wells);
      else if (t === 'cr') this.crPlot(wells);
      else if (t === 'hist') this.histPlot(wells);
      else if (t === 'bar') this.barPlot(wells);
    } catch (e) { console.error(e); toast('Graph error: ' + e.message, true); }
  },
  yTitle(key) {
    const mi = this.metricInfo(key); const ni = $('gNorm').value;
    if (ni !== '') return `${mi.name} — ${$('gNormMode').value === 'diff' ? 'Δ' : $('gNormMode').value === 'pct' ? '% of' : 'normalised to'} scan ${+ni + 1}`;
    return `${mi.name}${mi.unit ? ' (' + mi.unit + ')' : ''}`;
  },
  timePlot(wells) {
    const key = $('gMetric').value, xs = this.xvals(), err = $('gErr').value;
    const groups = this.groups(wells);
    const traces = [], table = [];
    groups.forEach(g => {
      const ser = g.wells.map(w => this.series(key, w));
      const st = xs.map((x, i) => this.stats(ser.map(s => s[i])));
      traces.push({
        x: xs, y: st.map(s => s.mean), name: g.label, mode: 'lines+markers', type: 'scatter', marker: { size: 6 },
        error_y: err === 'none' || g.wells.length < 2 ? undefined : { type: 'data', array: st.map(s => s[err]), visible: true, thickness: 1 },
        hovertemplate: `%{y:.3g}<extra>${esc(g.label)}</extra>`,
      });
      table.push({ label: g.label, st });
    });
    const tu = $('gTime').value;
    Plotly.react('plot', traces, this.layout({
      title: { text: this.yTitle(key), font: { size: 14 } },
      xaxis: { title: tu === 'date' ? 'Date' : `Elapsed (${tu === 'd' ? 'days' : 'hours'})`, gridcolor: '#2a323d' },
      yaxis: { title: this.metricInfo(key).unit || '', gridcolor: '#2a323d', rangemode: 'tozero' },
    }), { responsive: true, displaylogo: false, toImageButtonOptions: { format: 'png', scale: 2, filename: key } });
    this._table = { head: ['Elapsed (h)', ...table.map(t => t.label)], rows: S.results.scans.map((s, i) => [s.elapsed.toFixed(2), ...table.map(t => t.st[i].mean === null ? '' : fmt(t.st[i].mean) + (t.st[i].n > 1 ? ` ± ${fmt(t.st[i][err === 'none' ? 'sem' : err])}` : ''))]) };
    this.renderTable();
  },
  barPlot(wells) {
    const key = $('gMetric').value, i = +$('gScan').value, err = $('gErr').value;
    const groups = this.groups(wells);
    const st = groups.map(g => this.stats(g.wells.map(w => this.series(key, w)[i])));
    Plotly.react('plot', [{
      type: 'bar', x: groups.map(g => g.label), y: st.map(s => s.mean), marker: { color: groups.map((g, k) => PALETTE[k % PALETTE.length]) },
      error_y: err === 'none' ? undefined : { type: 'data', array: st.map(s => s[err]), visible: true },
    }, {
      type: 'scatter', mode: 'markers', showlegend: false, marker: { color: '#fff', size: 5, opacity: 0.7 },
      x: groups.flatMap(g => g.wells.map(() => g.label)), y: groups.flatMap(g => g.wells.map(w => this.series(key, w)[i])), text: groups.flatMap(g => g.wells), hovertemplate: '%{text}: %{y:.3g}<extra></extra>',
    }], this.layout({ title: { text: `${this.yTitle(key)} at ${S.results.scans[i].elapsed.toFixed(1)} h`, font: { size: 14 } }, showlegend: false, xaxis: { automargin: true, tickangle: -30 }, yaxis: { title: this.metricInfo(key).unit, gridcolor: '#2a323d' } }), { responsive: true, displaylogo: false });
    this._table = { head: ['Group', 'Mean', 'SD', 'SEM', 'n', 'Wells'], rows: groups.map((g, k) => [g.label, fmt(st[k].mean), fmt(st[k].sd), fmt(st[k].sem), st[k].n, g.wells.join(' ')]) };
    this.renderTable();
  },
  microplate(wells) {
    const key = $('gMetric').value, R = S.results;
    const rows = this.plate.rows, cols = this.plate.cols;
    const xs = R.scans.map(s => s.elapsed);
    const all = {}; let lo = Infinity, hi = -Infinity;
    wells.forEach(w => { all[w] = this.series(key, w); all[w].forEach(v => { if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }); });
    lo = Math.min(lo, 0); if (hi <= lo) hi = lo + 1;
    const xmax = Math.max(...xs) || 1;
    const el = $('microplate'); el.style.gridTemplateColumns = `20px repeat(${cols}, minmax(0,1fr))`;
    let html = '<div></div>' + Array.from({ length: cols }, (_, c) => `<div class="muted small" style="text-align:center">${c + 1}</div>`).join('');
    const colors = this.plate.colors().out;
    for (let r = 0; r < rows; r++) {
      html += `<div class="muted small" style="display:flex;align-items:center">${String.fromCharCode(65 + r)}</div>`;
      for (let c = 0; c < cols; c++) {
        const w = String.fromCharCode(65 + r) + (c + 1);
        if (!all[w]) { html += `<div class="mp" style="opacity:.25"></div>`; continue; }
        const pts = all[w].map((v, i) => v === null ? null : `${(xs[i] / xmax * 96 + 2).toFixed(1)},${(98 - (v - lo) / (hi - lo) * 90).toFixed(1)}`).filter(Boolean).join(' ');
        html += `<div class="mp" title="${w}: ${esc(R.plateMap ? Archive.wellLabel(R.plateMap, w) : '')}\nlast = ${fmt(all[w][all[w].length - 1])}"><span class="wl">${w}</span><svg viewBox="0 0 100 100" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${colors[w] || '#3ba7ff'}" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg></div>`;
      }
    }
    el.innerHTML = html + `<div style="grid-column:1/-1" class="small muted">${esc(this.yTitle(key))} · common y-axis ${fmt(lo)} – ${fmt(hi)} · x: 0 – ${xmax.toFixed(0)} h · line colour = replicate group</div>`;
    this._table = { head: ['Well', ...R.scans.map(s => s.elapsed.toFixed(1) + ' h')], rows: wells.map(w => [w, ...all[w].map(fmt)]) };
    this.renderTable();
  },
  crPlot(wells) {
    const R = S.results, pm = R.plateMap, key = $('gMetric').value, comp = $('crCompound').value, filt = $('crFilter').value, resp = $('crResp').value;
    if (!pm || !comp) { Plotly.purge('plot'); toast('A plate map with compound concentrations is needed for concentration–response', true); return; }
    const xs = R.scans.map(s => s.elapsed), si = +$('gScan').value;
    const response = (w) => {
      const y = this.series(key, w);
      if (resp === 'scan') return y[si];
      if (resp === 'max') return Math.max(...y.filter(v => v !== null));
      let a = 0; for (let i = 1; i < y.length; i++) if (y[i] !== null && y[i - 1] !== null) a += (y[i] + y[i - 1]) / 2 * (xs[i] - xs[i - 1]); return a;
    };
    const pts = [], ctrl = [];
    wells.forEach(w => {
      const items = pm.wells[w] ? pm.wells[w].items : [];
      if (filt && !items.some(it => Archive.itemLabel(it) === filt)) return;
      const it = items.find(i => i.name === comp && i.conc !== undefined);
      const y = response(w); if (y === null || !isFinite(y)) return;
      if (it && it.conc > 0) pts.push({ w, x: Math.log10(it.conc), conc: it.conc, units: it.units, y });
      else if (!items.some(i => i.type === 'Compound' && i.conc !== undefined)) ctrl.push({ w, y });
    });
    if (pts.length < 2) { Plotly.purge('plot'); $('gTable').innerHTML = '<tr><td class="muted">Not enough wells with this compound in the selection.</td></tr>'; return; }
    const units = pts[0].units;
    const byC = {}; pts.forEach(p => (byC[p.x] = byC[p.x] || []).push(p.y));
    const cx = Object.keys(byC).map(Number).sort((a, b) => a - b);
    const err = $('gErr').value;
    const st = cx.map(x => this.stats(byC[x]));
    const ctrlMean = ctrl.length ? this.stats(ctrl.map(c => c.y)).mean : null;
    const cons = { top: $('crTop').value === 'ctrl' && ctrlMean !== null ? ctrlMean : undefined, bottom: $('crBottom').value === 'zero' ? 0 : undefined };
    const fit = Core.fit4PL(pts.map(p => p.x), pts.map(p => p.y), cons);
    const traces = [
      { x: pts.map(p => 10 ** p.x), y: pts.map(p => p.y), mode: 'markers', name: 'wells', marker: { size: 6, color: '#8fb8ff', opacity: 0.6 }, text: pts.map(p => p.w), hovertemplate: '%{text}: %{y:.3g}<extra></extra>' },
      { x: cx.map(x => 10 ** x), y: st.map(s => s.mean), mode: 'markers', name: 'mean', marker: { size: 10, color: '#3ba7ff', symbol: 'square' }, error_y: err === 'none' ? undefined : { type: 'data', array: st.map(s => s[err]), visible: true } },
    ];
    if (fit) {
      const lo = cx[0] - 0.5, hi = cx[cx.length - 1] + 0.5, fx = [], fy = [];
      for (let k = 0; k <= 100; k++) { const x = lo + (hi - lo) * k / 100; fx.push(10 ** x); fy.push(fit.f(x)); }
      traces.push({ x: fx, y: fy, mode: 'lines', name: '4PL fit', line: { color: '#f5c542', width: 2 } });
    }
    const shapes = [];
    if (ctrl.length) {
      const cs = this.stats(ctrl.map(c => c.y));
      traces.push({ x: [10 ** (cx[0] - 0.5), 10 ** (cx[cx.length - 1] + 0.5)], y: [cs.mean, cs.mean], mode: 'lines', name: `control (no compound), n=${ctrl.length}: ${fmt(cs.mean)}`, line: { color: '#3ccf7a', dash: 'dash' } });
    }
    const rl = resp === 'scan' ? `at ${R.scans[si].elapsed.toFixed(1)} h` : resp === 'auc' ? '— area under curve' : '— max over time';
    Plotly.react('plot', traces, this.layout({
      title: { text: `${this.metricInfo(key).name} ${rl}`, font: { size: 14 } },
      xaxis: { type: 'log', title: `${comp} concentration (${units})`, gridcolor: '#2a323d' },
      yaxis: { title: this.yTitle(key), gridcolor: '#2a323d' }, shapes,
    }), { responsive: true, displaylogo: false });
    const fb = $('fitBox');
    fb.classList.remove('hidden');
    fb.innerHTML = fit ? `<b>4-parameter logistic fit</b> &nbsp; y = Bottom + (Top − Bottom) / (1 + 10^((logEC50 − x)·Hill))<br>EC50/IC50 = <b>${fmt(fit.EC50)} ${esc(units)}</b> (log = ${fit.logEC50.toFixed(3)}) · Hill slope = ${fit.hill.toFixed(2)} · Top = ${fmt(fit.top)} · Bottom = ${fmt(fit.bottom)} · R² = ${fit.r2.toFixed(3)} · n = ${pts.length} wells${cons.top !== undefined ? ' · Top fixed to control mean' : ''}${cons.bottom !== undefined ? ' · Bottom fixed to 0' : ''}` +
      (fit.logEC50 < cx[0] || fit.logEC50 > cx[cx.length - 1] ? '<br><span style="color:var(--warn)">EC50 lies outside the tested range: treat as an extrapolation.</span>' : '') : 'Fit needs ≥ 4 points.';
    this._table = { head: [`${comp} (${units})`, 'Mean', 'SD', 'SEM', 'n'], rows: cx.map((x, k) => [Archive.fmtConc(10 ** x), fmt(st[k].mean), fmt(st[k].sd), fmt(st[k].sem), st[k].n]).concat(ctrl.length ? [['control', fmt(this.stats(ctrl.map(c => c.y)).mean), fmt(this.stats(ctrl.map(c => c.y)).sd), fmt(this.stats(ctrl.map(c => c.y)).sem), ctrl.length]] : []) };
    this.renderTable();
  },
  histPlot(wells) {
    const R = S.results, si = +$('gScan').value, ch = $('hCh').value, feat = +$('hFeat').value, bins = +$('hBins').value || 40;
    if (!R.objects || !Object.keys(R.objects).length) { Plotly.purge('plot'); toast('No per-object data in these results (enable “Keep per-object measurements” when running).', true); return; }
    const fname = ['Area (µm²)', 'Mean intensity', 'Integrated intensity', 'Eccentricity'][feat];
    const traces = [];
    const sk = R.scans[si].key;
    const rows = [];
    this.groups(wells).forEach(g => {
      const vals = [];
      g.wells.forEach(w => R.fields.forEach(f => { const o = R.objects[`${sk}|${w}|${f}`]; if (o && o[ch]) o[ch].forEach(a => vals.push(a[feat])); }));
      if (!vals.length) return;
      traces.push({ type: 'histogram', x: vals, name: g.label, opacity: 0.6, nbinsx: bins, histnorm: 'probability density' });
      const s = this.stats(vals); const sorted = vals.slice().sort((a, b) => a - b);
      rows.push([g.label, vals.length, fmt(s.mean), fmt(sorted[Math.floor(sorted.length / 2)]), fmt(s.sd)]);
    });
    Plotly.react('plot', traces, this.layout({ barmode: 'overlay', title: { text: `${ch === 'red' ? 'Red' : 'Green'} objects — ${fname} at ${R.scans[si].elapsed.toFixed(1)} h`, font: { size: 14 } }, xaxis: { title: fname, gridcolor: '#2a323d' }, yaxis: { title: 'density', gridcolor: '#2a323d' } }), { responsive: true, displaylogo: false });
    this._table = { head: ['Group', 'Objects', 'Mean', 'Median', 'SD'], rows };
    this.renderTable();
  },
  renderTable() {
    const t = this._table; if (!t) return;
    $('gTable').innerHTML = `<tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>` + t.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  },
  // ---------------------------------------------------------------- exports
  csv(rows) { return rows.map(r => r.map(c => { c = c === null || c === undefined ? '' : String(c); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(',')).join('\r\n'); },
  exportWide() {
    const R = S.results, key = $('gMetric').value, wells = this.selectedWells(), mi = this.metricInfo(key);
    const groups = this.groups(wells), byWell = $('gGroup').value === 'well';
    const head = ['Date Time', 'Elapsed'];
    groups.forEach(g => { head.push(g.label); if (!byWell) head.push(g.label + ' (Std Err)'); });
    const rows = [[`Vessel: ${R.vessel}`], [`Metric: ${this.yTitle(key)}`], [`Analysis definition: ${R.def.name || ''}`], [`Archive: ${R.archive}`], [], head];
    R.scans.forEach((s, i) => {
      const r = [localISO(s.date), s.elapsed.toFixed(3)];
      groups.forEach(g => { const st = this.stats(g.wells.map(w => this.series(key, w)[i])); r.push(st.mean); if (!byWell) r.push(st.sem); });
      rows.push(r);
    });
    download(`${mi.name.replace(/[^\w]+/g, '_')}.csv`, this.csv(rows), 'text/csv');
  },
  exportTidy() {
    const R = S.results, pm = R.plateMap;
    const keys = Core.METRICS.map(m => m.key).filter(k => Object.values(R.perImage).some(m => m[k] !== undefined));
    const types = new Set(); if (pm) Object.values(pm.wells).forEach(w => w.items.forEach(it => types.add(it.type)));
    const tcols = []; [...types].forEach(t => { tcols.push(t, t + '_conc', t + '_units'); });
    const rows = [['scan', 'date_time', 'elapsed_h', 'well', 'row', 'column', 'image', 'group', ...tcols, ...keys]];
    for (const [k, m] of Object.entries(R.perImage)) {
      const [sk, w, f] = k.split('|'); const si = R.scans.findIndex(s => s.key === sk);
      const items = pm && pm.wells[w] ? pm.wells[w].items : [];
      const tv = []; [...types].forEach(t => { const its = items.filter(i => i.type === t); tv.push(its.map(i => i.name).join(' + '), its.map(i => i.conc ?? '').join(' + '), its.map(i => i.units ?? '').join(' + ')); });
      rows.push([si + 1, localISO(R.scans[si].date), R.scans[si].elapsed.toFixed(3), w, w[0], w.slice(1), f, pm ? Archive.groupKey(pm, w) : '', ...tv, ...keys.map(kk => typeof m[kk] === 'number' && isFinite(m[kk]) ? +m[kk].toPrecision(6) : '')]);
    }
    rows.sort((a, b) => a[0] === b[0] ? Archive.wellSort(a[3], b[3]) || a[6] - b[6] : a[0] - b[0]);
    download(`incuview_tidy_vessel${R.vessel}.csv`, this.csv(rows), 'text/csv');
  },
  exportObjects() {
    const R = S.results; if (!R.objects || !Object.keys(R.objects).length) { toast('No per-object data in these results', true); return; }
    const rows = [['scan', 'elapsed_h', 'well', 'image', 'channel', 'object', 'area_um2', 'mean_intensity', 'integrated_intensity', 'eccentricity']];
    const wells = new Set(this.selectedWells());
    for (const [k, o] of Object.entries(R.objects)) {
      const [sk, w, f] = k.split('|'); if (!wells.has(w)) continue;
      const si = R.scans.findIndex(s => s.key === sk);
      ['red', 'green'].forEach(ch => (o[ch] || []).forEach((a, i) => rows.push([si + 1, R.scans[si].elapsed.toFixed(3), w, f, ch, i + 1, ...a])));
    }
    download(`incuview_objects_vessel${R.vessel}.csv`, this.csv(rows), 'text/csv');
  },
};
window.addEventListener('results', () => Graphs.init());

function localISO(d) { d = new Date(d); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; }
