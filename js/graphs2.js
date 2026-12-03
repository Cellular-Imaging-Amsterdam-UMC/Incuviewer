/* Question tools for the Graphs tab:
 *  Q1 growth-rate inhibition (GR metrics, Hafner et al. 2016)
 *  Q2 potency (EC50) over time for several endpoints
 *  Q3 kinetics: onset time, time to half-max, max rate, AUC
 *  Q4 cell-by-cell object scatter, box/violin and histograms with caspase status
 */
const OBJ_FEATURES = {
  red: [['0', 'Nuclear area (µm²)'], ['1', 'Mean red intensity (RCU)'], ['2', 'Integrated red intensity'], ['3', 'Eccentricity'], ['4', 'Mean green in nucleus (GCU)'], ['5', 'Fraction of nucleus covered by green']],
  green: [['0', 'Area (µm²)'], ['1', 'Mean green intensity (GCU)'], ['2', 'Integrated green intensity'], ['3', 'Eccentricity'], ['4', 'Lies on a nucleus (0/1)']],
  phase: [['0', 'Cell area (µm²)'], ['3', 'Eccentricity']],
};
const HINTS = {
  time: 'Mean ± error of the selected metric over time, per replicate group.',
  bar: 'Group means at one scan; dots are individual wells.',
  plate: 'Every well as a mini time course, laid out like the plate.',
  cr: 'Response vs log concentration with a 4-parameter logistic fit (EC50/IC50).',
  gr: 'GR = 2^(log2(x/x₀) / log2(x_ctrl/x_ctrl₀)) − 1. GR = 1: no effect · 0 < GR < 1: slower growth · GR = 0: complete stasis · GR < 0: cells are lost (cytotoxic).',
  potency: 'An EC50 is fitted at every scan for each endpoint (top fixed to the control). Hollow markers = unreliable fit (EC50 outside the tested range or R² < 0.8).',
  kinetics: 'Left: group time courses with the onset threshold. Right: onset time (first crossing, linear interpolation between scans) vs concentration.',
  scatter: 'Each dot is one object (cell/nucleus) at the selected scan. Colour by caspase status to compare apoptotic and healthy nuclei.',
  box: 'Distribution of a per-object feature per group at the selected scan; split by caspase status to compare apoptotic and healthy nuclei within each dose.',
  hist: 'Distribution of a per-object feature, normalised to density, per group.',
};

Object.assign(Graphs, {
  initExtra() {
    if (!this._extraBound) {
      this._extraBound = true;
      ['oCh', 'oFeat', 'oX', 'oY', 'oSplit', 'oThr', 'oBins', 'oMax', 'oStyle', 'oLog', 'grT0', 'grView', 'kMode', 'kThr']
        .forEach(id => $(id).addEventListener('change', () => { if (id === 'oCh') this.fillObjFeatures(); this.controls(); this.draw(); }));
      $('potMetrics').addEventListener('change', () => this.draw());
      $('btnPin').onclick = () => Report.pinGraph();
    }
    const R = S.results;
    const scanOpts = R.scans.map((s, i) => `<option value="${i}">${i + 1}: ${s.elapsed.toFixed(1)} h</option>`).join('');
    $('grT0').innerHTML = scanOpts; $('grT0').value = 0;
    const have = new Set(); Object.values(R.perImage).forEach(m => Object.keys(m).forEach(k => have.add(k)));
    const defaults = ['red_count', 'cbc_pct', 'overlap_pct_red', 'phase_confluence'];
    $('potMetrics').innerHTML = Core.METRICS.filter(m => have.has(m.key)).map(m => `<label class="inline"><input type="checkbox" value="${m.key}" ${defaults.slice(0, 3).includes(m.key) ? 'checked' : ''}>${esc(m.name)}</label>`).join('');
    if (R.def && R.def.cbc) $('oThr').value = R.def.cbc.threshold;
    this.fillObjFeatures();
    Report.fillQuestionSelect($('pinQ'));
  },
  fillObjFeatures() {
    const f = OBJ_FEATURES[$('oCh').value] || OBJ_FEATURES.red;
    const opts = f.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
    ['oFeat', 'oX', 'oY'].forEach(id => { const cur = $(id).value; $(id).innerHTML = opts; if (f.some(x => x[0] === cur)) $(id).value = cur; });
    if ($('oCh').value === 'red' && !this._featInit) { this._featInit = true; $('oX').value = '0'; $('oY').value = '1'; $('oFeat').value = '0'; }
    if ($('oCh').value === 'phase') $('oY').value = '3';
  },
  controls() {
    const t = $('gType').value;
    const show = (id, on) => $(id).classList.toggle('hidden', !on);
    const obj = ['hist', 'scatter', 'box'].includes(t);
    show('gObjOpts', obj);
    show('oFeatRow', t === 'hist' || t === 'box'); show('oXRow', t === 'scatter'); show('oYRow', t === 'scatter');
    show('oBinsRow', t === 'hist'); show('oMaxRow', t === 'scatter'); show('oStyleRow', t === 'box'); show('oLogRow', t === 'scatter');
    const red = $('oCh').value === 'red';
    show('oSplitRow', obj); show('oThrRow', obj && red && $('oSplit').value === 'status');
    show('gGrOpts', t === 'gr');
    show('gPotOpts', t === 'potency');
    show('gKinOpts', t === 'kinetics');
    show('gCompOpts', ['cr', 'gr', 'potency', 'kinetics'].includes(t));
    show('gCrOpts', t === 'cr' || t === 'potency');
    show('crRespRow', t === 'cr');
    show('gScanRow', ['hist', 'bar', 'scatter', 'box'].includes(t) || (t === 'cr' && $('crResp').value === 'scan') || (t === 'gr' && $('grView').value === 'dose'));
    $('gMetric').disabled = obj || t === 'potency';
    $('gHint').textContent = HINTS[t] || '';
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
      ({ time: this.timePlot, plate: this.microplate, cr: this.crPlot, hist: this.histPlot, bar: this.barPlot,
        gr: this.grPlot, potency: this.potencyPlot, kinetics: this.kineticsPlot, scatter: this.scatterPlot, box: this.boxPlot })[t].call(this, wells);
    } catch (e) { console.error(e); toast('Graph error: ' + e.message, true); }
  },
  plotConfig(name) { return { responsive: true, displaylogo: false, toImageButtonOptions: { format: 'png', scale: 2, filename: name || 'incuview' } }; },
  showFit(html) { const fb = $('fitBox'); fb.classList.remove('hidden'); fb.innerHTML = html; },

  // ---------------------------------------------------------------- compound helpers
  compoundInfo(w) {
    const pm = S.results.plateMap, comp = $('crCompound').value, filt = $('crFilter').value;
    const items = pm && pm.wells[w] ? pm.wells[w].items : [];
    if (filt && !items.some(it => Archive.itemLabel(it) === filt)) return null;
    const it = items.find(i => i.name === comp && i.conc !== undefined);
    if (it && it.conc > 0) return { conc: it.conc, units: it.units, ctrl: false };
    if (!items.some(i => i.type === 'Compound' && i.conc !== undefined)) return { conc: 0, units: '', ctrl: true };
    return null;
  },
  splitWells(wells) {
    const dosed = [], ctrl = [];
    wells.forEach(w => { const c = this.compoundInfo(w); if (!c) return; (c.ctrl ? ctrl : dosed).push(Object.assign({ w }, c)); });
    return { dosed, ctrl };
  },
  byConc(dosed) {
    const m = new Map(); dosed.forEach(d => { if (!m.has(d.conc)) m.set(d.conc, []); m.get(d.conc).push(d.w); });
    return [...m.entries()].sort((a, b) => a[0] - b[0]);
  },
  crossX(xs, ys, level) { // first x where y crosses level (upwards or downwards from start), linear interpolation
    if (ys[0] === null) return null;
    const up = level > ys[0];
    for (let i = 1; i < ys.length; i++) {
      if (ys[i] === null || ys[i - 1] === null) continue;
      if ((up && ys[i] >= level && ys[i - 1] < level) || (!up && ys[i] <= level && ys[i - 1] > level)) return xs[i - 1] + (level - ys[i - 1]) / (ys[i] - ys[i - 1]) * (xs[i] - xs[i - 1]);
    }
    return null;
  },

  // ---------------------------------------------------------------- Q1: GR
  grValues(wells, key) {
    const R = S.results, t0 = +$('grT0').value;
    const { dosed, ctrl } = this.splitWells(wells);
    if (!ctrl.length) throw new Error('GR needs control wells without compound (e.g. DMSO) in the selection.');
    const raw = (w, i) => this.wellValue(key, i, w);
    // control fold-change per scan (mean of per-well ratios)
    const ctrlFold = R.scans.map((s, i) => this.stats(ctrl.map(c => { const a = raw(c.w, i), b = raw(c.w, t0); return a !== null && b ? a / b : null; })).mean);
    const gr = (w, i) => {
      const x = raw(w, i), x0 = raw(w, t0), cf = ctrlFold[i];
      if (x === null || !x0 || !cf || i === t0) return null;
      const lc = Math.log2(cf); if (Math.abs(lc) < 0.05) return null; // control did not grow → undefined
      return Math.pow(2, Math.log2(Math.max(x, 1e-9) / x0) / lc) - 1;
    };
    // time-resolved GR: each scan interval (i-1 → i) on its own
    const ctrlInt = R.scans.map((s, i) => i === 0 ? null : this.stats(ctrl.map(c => { const a = raw(c.w, i), b = raw(c.w, i - 1); return a !== null && b ? a / b : null; })).mean);
    const grInt = (w, i) => {
      if (i === 0) return null;
      const x = raw(w, i), x0 = raw(w, i - 1), cf = ctrlInt[i];
      if (x === null || !x0 || !cf) return null;
      const lc = Math.log2(cf); if (Math.abs(lc) < 0.05) return null;
      return Math.pow(2, Math.log2(Math.max(x, 1e-9) / x0) / lc) - 1;
    };
    return { dosed, ctrl, ctrlFold, gr, t0, ctrlInt, grInt };
  },
  grPlot(wells) {
    const R = S.results, key = $('gMetric').value, view = $('grView').value;
    const { dosed, ctrl, ctrlFold, gr, t0, ctrlInt, grInt } = this.grValues(wells, key);
    if (!dosed.length) throw new Error('No wells with the selected compound.');
    const units = dosed[0].units, comp = $('crCompound').value, err = $('gErr').value;
    const groups = this.byConc(dosed);
    const zones = [
      { type: 'rect', xref: 'paper', x0: 0, x1: 1, y0: -1, y1: 0, fillcolor: 'rgba(255,93,93,0.10)', line: { width: 0 }, layer: 'below' },
      { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 0, y1: 0, line: { color: '#ff8080', dash: 'dot', width: 1 } },
      { type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 1, y1: 1, line: { color: '#3ccf7a', dash: 'dot', width: 1 } },
    ];
    const ann = [{ xref: 'paper', yref: 'y', x: 0.01, y: -0.5, text: 'cytotoxic: cell number falls', showarrow: false, font: { color: '#ff9a9a', size: 11 }, xanchor: 'left' },
      { xref: 'paper', yref: 'y', x: 0.01, y: 0.5, text: 'cytostatic: slower growth', showarrow: false, font: { color: '#c9d1dc', size: 11 }, xanchor: 'left' },
      { xref: 'paper', yref: 'y', x: 0.01, y: 1.05, text: 'no effect (= control growth)', showarrow: false, font: { color: '#7fe0a8', size: 11 }, xanchor: 'left' }];
    if (view === 'interval') {
      const idx = R.scans.map((s, i) => i).slice(1);
      const mid = idx.map(i => (R.scans[i - 1].elapsed + R.scans[i].elapsed) / 2);
      const lab = idx.map(i => `${R.scans[i - 1].elapsed.toFixed(0)}–${R.scans[i].elapsed.toFixed(0)} h`);
      const traces = groups.slice().reverse().map(([c, ws]) => {
        const st = idx.map(i => this.stats(ws.map(w => grInt(w, i))));
        return { x: mid, y: st.map(s => s.mean), text: lab, hovertemplate: '%{text}: GR %{y:.2f}<extra>' + `${Archive.fmtConc(c)} ${units}` + '</extra>', name: `${Archive.fmtConc(c)} ${units}`, mode: 'lines+markers', error_y: err === 'none' ? undefined : { type: 'data', array: st.map(s => s[err]), visible: true, thickness: 1 } };
      });
      Plotly.react('plot', traces, this.layout({ title: { text: `Time-resolved GR: growth in each scan interval (${this.metricInfo(key).name})`, font: { size: 14 } },
        xaxis: { title: 'Scan interval (hours)', gridcolor: '#2a323d', tickvals: mid, ticktext: lab }, yaxis: { title: 'GR value in interval', gridcolor: '#2a323d', range: [-1.05, 1.25] }, shapes: zones, annotations: ann }), this.plotConfig('GR_interval'));
      this._table = { head: ['Concentration', ...lab], rows: groups.map(([c, ws]) => [`${Archive.fmtConc(c)} ${units}`, ...idx.map(i => fmt(this.stats(ws.map(w => grInt(w, i))).mean))]).concat([['control fold change in interval', ...idx.map(i => fmt(ctrlInt[i]))]]) };
      this.renderTable();
      const ex = Math.min(2, R.scans.length - 1);
      this.showFit(`Each point compares growth <b>within one scan interval</b> with the controls' growth in the same interval. Cumulative GR (view “GR over time”) averages everything since t₀; the time-resolved view shows <b>when</b> the response changes: a dose can first stop growth (GR ≈ 0), then cause cell loss (GR &lt; 0), or later recover (GR rising again).` +
        this.grExplain(key, ex, ex - 1, groups, ctrlInt, grInt, { group: groups.length - 1 }));
      return;
    }
    if (view === 'time') {
      const xs = R.scans.map(s => s.elapsed);
      const traces = groups.slice().reverse().map(([c, ws]) => {
        const st = xs.map((x, i) => this.stats(ws.map(w => gr(w, i))));
        return { x: xs, y: st.map(s => s.mean), name: `${Archive.fmtConc(c)} ${units}`, mode: 'lines+markers', error_y: err === 'none' ? undefined : { type: 'data', array: st.map(s => s[err]), visible: true, thickness: 1 } };
      });
      Plotly.react('plot', traces, this.layout({ title: { text: `GR value over time (${this.metricInfo(key).name}, t₀ = ${R.scans[t0].elapsed.toFixed(1)} h)`, font: { size: 14 } },
        xaxis: { title: 'Elapsed (hours)', gridcolor: '#2a323d' }, yaxis: { title: 'GR value', gridcolor: '#2a323d', range: [-1.05, 1.25] }, shapes: zones, annotations: ann }), this.plotConfig('GR_time'));
      this._table = { head: ['Concentration', ...xs.map(x => x.toFixed(1) + ' h')], rows: groups.map(([c, ws]) => [`${Archive.fmtConc(c)} ${units}`, ...xs.map((x, i) => fmt(this.stats(ws.map(w => gr(w, i))).mean))]).concat([['control fold change', ...ctrlFold.map(fmt)]]) };
      this.renderTable();
      this.showFit(`Control wells (n=${ctrl.length}) grew ${fmt(ctrlFold[ctrlFold.length - 1])}× from t₀ to the last scan. Where GR < 0, treated wells contain fewer cells than at t₀, i.e. cells are being lost (cytotoxic).` + this.grExplain(key, R.scans.length - 1, t0, groups, ctrlFold, gr));
      return;
    }
    const si = +$('gScan').value;
    if (si === t0) throw new Error('Choose a scan later than t₀.');
    const pts = dosed.map(d => ({ w: d.w, x: Math.log10(d.conc), c: d.conc, y: gr(d.w, si) })).filter(p => p.y !== null && isFinite(p.y));
    const cx = groups.map(g => Math.log10(g[0]));
    const st = groups.map(([c, ws]) => this.stats(ws.map(w => gr(w, si))));
    const fit = Core.fit4PL(pts.map(p => p.x), pts.map(p => p.y), { top: 1 });
    const traces = [
      { x: pts.map(p => p.c), y: pts.map(p => p.y), mode: 'markers', name: 'wells', marker: { size: 6, color: '#8fb8ff', opacity: 0.6 }, text: pts.map(p => p.w), hovertemplate: '%{text}: GR %{y:.2f}<extra></extra>' },
      { x: groups.map(g => g[0]), y: st.map(s => s.mean), mode: 'markers', name: 'mean', marker: { size: 10, color: '#3ba7ff', symbol: 'square' }, error_y: err === 'none' ? undefined : { type: 'data', array: st.map(s => s[err]), visible: true } },
    ];
    let gr50 = null;
    if (fit) {
      const lo = cx[0] - 0.7, hi = cx[cx.length - 1] + 0.7, fx = [], fy = [];
      for (let k = 0; k <= 120; k++) { const x = lo + (hi - lo) * k / 120; fx.push(10 ** x); fy.push(fit.f(x)); }
      traces.push({ x: fx, y: fy, mode: 'lines', name: 'GR curve fit', line: { color: '#f5c542', width: 2 } });
      gr50 = this.crossX(fx.map(Math.log10), fy, 0.5); if (gr50 !== null) gr50 = 10 ** gr50;
    }
    const grMax = st[st.length - 1].mean;
    Plotly.react('plot', traces, this.layout({ title: { text: `GR dose–response at ${R.scans[si].elapsed.toFixed(1)} h (${this.metricInfo(key).name})`, font: { size: 14 } },
      xaxis: { type: 'log', title: `${comp} concentration (${units})`, gridcolor: '#2a323d' }, yaxis: { title: 'GR value', gridcolor: '#2a323d', range: [-1.05, 1.25] }, shapes: zones, annotations: ann }), this.plotConfig('GR_dose'));
    const kNet = (w) => { const x = this.wellValue(key, si, w), x0 = this.wellValue(key, t0, w); return x && x0 ? Math.log(x / x0) / (R.scans[si].elapsed - R.scans[t0].elapsed) : null; };
    this._table = { head: ['Concentration', 'GR mean', 'SD', 'n', 'Net growth rate (1/h)', 'Doubling time (h)'], rows: groups.map(([c, ws], k) => { const kn = this.stats(ws.map(kNet)).mean; return [`${Archive.fmtConc(c)} ${units}`, fmt(st[k].mean), fmt(st[k].sd), st[k].n, kn === null ? '' : kn.toFixed(4), kn === null ? '' : Math.abs(kn) < 0.002 ? 'no net growth' : kn > 0 ? (Math.LN2 / kn).toFixed(1) : 'cells lost']; })
      .concat([['control', '1 (by definition)', '', ctrl.length, (() => { const kn = this.stats(ctrl.map(c => kNet(c.w))).mean; return kn === null ? '' : kn.toFixed(4); })(), (() => { const kn = this.stats(ctrl.map(c => kNet(c.w))).mean; return kn > 0 ? (Math.LN2 / kn).toFixed(1) : ''; })()]]) };
    this.renderTable();
    this.showFit(`<b>GR metrics</b> (Hafner et al., Nat. Methods 2016) · GR50 = <b>${gr50 === null ? 'not reached' : fmt(gr50) + ' ' + esc(units)}</b> · GRmax (highest dose) = <b>${fmt(grMax)}</b> · GR∞ (fit) = ${fit ? fmt(fit.bottom) : '–'} · GEC50 = ${fit ? fmt(fit.EC50) + ' ' + esc(units) : '–'} · Hill = ${fit ? fit.hill.toFixed(2) : '–'} · R² = ${fit ? fit.r2.toFixed(3) : '–'}<br>` +
      `Interpretation: GRmax ${grMax < 0 ? '< 0 → at the highest dose the number of cells <b>decreases</b> (cytotoxic).' : grMax < 0.1 ? '≈ 0 → growth is fully arrested (cytostatic).' : '> 0 → cells still grow, only more slowly (partial cytostasis).'}` + this.grExplain(key, si, t0, groups, ctrlFold, gr));
  },

  /** Explanation of the GR calculation with a worked example taken from the current data. */
  grExplain(key, si, t0, groups, ctrlFold, gr, opt) {
    const R = S.results, mi = this.metricInfo(key), dt = R.scans[si].elapsed - R.scans[t0].elapsed;
    // worked example: a mid-range dose (most instructive) unless another is requested, first well of that group
    const g = groups[opt && opt.group !== undefined ? opt.group : Math.floor(groups.length / 2)] || groups[0];
    let ex = '';
    if (g) {
      const w = g[1][0], x0 = this.wellValue(key, t0, w), x = this.wellValue(key, si, w), cf = ctrlFold[si];
      const val = gr(w, si);
      if (x0 && x !== null && cf && val !== null) {
        const a = Math.log2(x / x0), c = Math.log2(cf);
        ex = `<div class="grx-ex"><b>Worked example</b>: well ${esc(w)} (${Archive.fmtConc(g[0])} ${esc(this.compoundInfo(w) ? this.compoundInfo(w).units : '')}), from ${R.scans[t0].elapsed.toFixed(1)} h to ${R.scans[si].elapsed.toFixed(1)} h (Δt = ${dt.toFixed(1)} h)
          <table><tr><td>treated well</td><td>x₀ = ${fmt(x0)}</td><td>x = ${fmt(x)}</td><td>x / x₀ = ${fmt(x / x0)}</td><td>log₂ = ${a.toFixed(3)}</td></tr>
          <tr><td>controls (mean of wells)</td><td colspan="2"></td><td>x_ctrl / x_ctrl₀ = ${fmt(cf)}</td><td>log₂ = ${c.toFixed(3)}</td></tr></table>
          GR = 2^(${a.toFixed(3)} / ${c.toFixed(3)}) − 1 = 2^${(a / c).toFixed(3)} − 1 = <b>${val.toFixed(2)}</b>.
          In words: the controls went through ${c.toFixed(2)} doublings, the treated well through ${a.toFixed(2)}${a < 0 ? ' (negative: it lost cells)' : ''}, i.e. ${(100 * a / c).toFixed(0)} % of the control growth rate.</div>`;
      }
    }
    return `<div class="grx"><b>How GR is calculated</b> (Hafner, Niepel, Chung &amp; Sorger, <i>Nat. Methods</i> 13:521, 2016)
      <div class="grx-f">GR(c, t) = 2<sup>k(c) / k(0)</sup> − 1 &nbsp;&nbsp; with &nbsp;&nbsp; k(c) = log₂( x(c, t) / x(c, t₀) )</div>
      <ul>
        <li><b>x(c, t)</b>: the cell number (here: ${esc(mi.name)}) in a well treated with concentration c at time t; <b>x(c, t₀)</b>: the same well at the reference scan t₀. Using the well's own t₀ value corrects for differences in seeding.</li>
        <li><b>k(c)</b> = log₂ fold change = the number of population doublings during the interval (negative if cells are lost). <b>k(0)</b> is the same for the control wells (no compound), averaged over the control wells.</li>
        <li>The ratio k(c)/k(0) is the treated growth rate relative to the control growth rate. 2<sup>…</sup> − 1 maps it onto a scale from −1 to 1.</li>
      </ul>
      <table class="grx-scale"><tr><th>GR</th><th>meaning</th></tr>
        <tr><td>1</td><td>grows like the control: no effect</td></tr>
        <tr><td>0 … 1</td><td>grows more slowly: partial cytostatic effect</td></tr>
        <tr><td>0</td><td>no net growth: complete cytostasis</td></tr>
        <tr><td>−1 … 0</td><td>cell number falls below the starting number: cytotoxic (−1 = all cells gone)</td></tr></table>
      <div>Why not “% of control”? Relative cell count (x / x_ctrl) depends on how fast the controls grew and on the assay duration. A drug that only slows division and one that kills cells can give the same % of control. GR is independent of the control's division rate and separates the two. From the GR dose–response: <b>GR50</b> = concentration where GR = 0.5, <b>GRmax</b> = GR at the highest tested dose, <b>GR∞</b> = fitted GR at infinite dose. Here the controls doubled ${Math.log2(ctrlFold[si] || 1).toFixed(2)} times in ${dt.toFixed(1)} h${ctrlFold[si] > 1 ? ` (doubling time ≈ ${(dt / Math.log2(ctrlFold[si])).toFixed(1)} h)` : ''}.</div>
      ${ex}
    </div>`;
  },

  // ---------------------------------------------------------------- Q2: potency over time
  potencyPlot(wells) {
    const R = S.results, keys = [...$('potMetrics').querySelectorAll('input:checked')].map(i => i.value);
    if (!keys.length) throw new Error('Tick at least one endpoint on the left.');
    const { dosed, ctrl } = this.splitWells(wells);
    if (dosed.length < 4) throw new Error('Not enough wells with the selected compound.');
    const units = dosed[0].units, cx = this.byConc(dosed).map(g => Math.log10(g[0]));
    const lo = cx[0], hi = cx[cx.length - 1];
    const traces = [], rows = [];
    keys.forEach((key, ki) => {
      const xs = [], ys = [], ok = [], txt = [];
      R.scans.forEach((s, i) => {
        if (i === 0) return;
        const pts = dosed.map(d => ({ x: Math.log10(d.conc), y: this.series(key, d.w)[i] })).filter(p => p.y !== null && isFinite(p.y));
        if (pts.length < 4) return;
        const cm = ctrl.length ? this.stats(ctrl.map(c => this.series(key, c.w)[i])).mean : null;
        const cons = { top: $('crTop').value === 'ctrl' && cm !== null ? cm : undefined, bottom: $('crBottom').value === 'zero' ? 0 : undefined };
        const fit = Core.fit4PL(pts.map(p => p.x), pts.map(p => p.y), cons);
        if (!fit) return;
        const valid = fit.r2 >= 0.8 && fit.logEC50 >= lo - 0.3 && fit.logEC50 <= hi + 0.3 && Math.abs(fit.top - fit.bottom) > 0.1 * Math.max(Math.abs(fit.top), Math.abs(fit.bottom), 1e-9);
        xs.push(s.elapsed); ys.push(fit.EC50); ok.push(valid); txt.push(`R² ${fit.r2.toFixed(2)}, Hill ${fit.hill.toFixed(2)}${valid ? '' : ' (unreliable)'}`);
        rows.push([this.metricInfo(key).name, s.elapsed.toFixed(1), fmt(fit.EC50), fit.hill.toFixed(2), fit.r2.toFixed(3), valid ? 'yes' : 'no']);
      });
      const col = PALETTE[ki % PALETTE.length];
      traces.push({ x: xs, y: ys, name: this.metricInfo(key).name, mode: 'lines+markers', line: { color: col }, text: txt, hovertemplate: 'EC50 %{y:.3g} ' + units + '<br>%{text}<extra>' + esc(this.metricInfo(key).name) + '</extra>',
        marker: { size: 10, color: ok.map(v => v ? col : 'rgba(0,0,0,0)'), line: { color: col, width: 2 } } });
    });
    Plotly.react('plot', traces, this.layout({ title: { text: `Potency over time: EC50/IC50 of ${$('crCompound').value} per endpoint`, font: { size: 14 } },
      xaxis: { title: 'Elapsed (hours)', gridcolor: '#2a323d' }, yaxis: { type: 'log', title: `EC50 (${units})`, gridcolor: '#2a323d' },
      shapes: [{ type: 'rect', xref: 'paper', x0: 0, x1: 1, y0: 10 ** lo, y1: 10 ** hi, fillcolor: 'rgba(59,167,255,0.06)', line: { width: 0 }, layer: 'below' }] }), this.plotConfig('potency_over_time'));
    this._table = { head: ['Endpoint', 'Time (h)', `EC50 (${units})`, 'Hill', 'R²', 'Reliable'], rows };
    this.renderTable();
    this.showFit(`Shaded band = tested concentration range (${Archive.fmtConc(10 ** lo)}–${Archive.fmtConc(10 ** hi)} ${esc(units)}). EC50 values outside it are extrapolations. Filled markers = reliable fits.`);
  },

  // ---------------------------------------------------------------- Q3: kinetics
  kineticsPlot(wells) {
    const R = S.results, key = $('gMetric').value, mode = $('kMode').value, thrV = +$('kThr').value, err = $('gErr').value;
    const xs = R.scans.map(s => s.elapsed);
    const groups = this.groups(wells);
    const traces = [], rows = [], onsetPts = [];
    const pm = R.plateMap;
    groups.forEach((g, k) => {
      const ser = g.wells.map(w => this.series(key, w));
      const st = xs.map((x, i) => this.stats(ser.map(s => s[i])));
      const ys = st.map(s => s.mean);
      const valid = ys.filter(v => v !== null), ymax = Math.max(...valid), y0 = ys[0];
      const level = mode === 'pctmax' ? y0 + (ymax - y0) * thrV / 100 : thrV;
      const onset = this.crossX(xs, ys, level);
      const t50 = this.crossX(xs, ys, y0 + (ymax - y0) / 2);
      let maxRate = null, tRate = null;
      for (let i = 1; i < ys.length; i++) if (ys[i] !== null && ys[i - 1] !== null) { const r = (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]); if (maxRate === null || r > maxRate) { maxRate = r; tRate = (xs[i] + xs[i - 1]) / 2; } }
      let auc = 0; for (let i = 1; i < ys.length; i++) if (ys[i] !== null && ys[i - 1] !== null) auc += (ys[i] + ys[i - 1]) / 2 * (xs[i] - xs[i - 1]);
      const col = PALETTE[k % PALETTE.length];
      traces.push({ x: xs, y: ys, name: g.label, mode: 'lines+markers', line: { color: col }, legendgroup: g.label, error_y: err === 'none' || g.wells.length < 2 ? undefined : { type: 'data', array: st.map(s => s[err]), visible: true, thickness: 1 } });
      const it = pm && pm.wells[g.wells[0]] ? pm.wells[g.wells[0]].items.find(i => i.name === $('crCompound').value && i.conc !== undefined) : null;
      if (it && onset !== null) onsetPts.push({ c: it.conc, units: it.units, t: onset, col, label: g.label });
      rows.push([g.label, onset === null ? 'not reached' : onset.toFixed(1), t50 === null ? '–' : t50.toFixed(1), fmt(ymax), xs[ys.indexOf(ymax)].toFixed(1), maxRate === null ? '' : fmt(maxRate), tRate === null ? '' : tRate.toFixed(1), fmt(auc)]);
    });
    const thrLine = mode === 'abs' ? [{ type: 'line', xref: 'x', yref: 'y', x0: xs[0], x1: xs[xs.length - 1], y0: thrV, y1: thrV, line: { color: '#f5c542', dash: 'dash', width: 1.5 } }] : [];
    traces.push({ x: onsetPts.map(p => p.c), y: onsetPts.map(p => p.t), xaxis: 'x2', yaxis: 'y2', mode: 'lines+markers', name: 'onset time', showlegend: false, marker: { size: 11, color: onsetPts.map(p => p.col) }, line: { color: '#888', dash: 'dot' }, text: onsetPts.map(p => p.label), hovertemplate: '%{text}<br>onset %{y:.1f} h<extra></extra>' });
    const u = onsetPts[0] ? onsetPts[0].units : '';
    Plotly.react('plot', traces, this.layout({
      title: { text: `Kinetics of ${this.metricInfo(key).name}: onset = ${mode === 'abs' ? 'crossing ' + thrV : thrV + ' % of the group maximum'}`, font: { size: 14 } },
      grid: { rows: 1, columns: 2, pattern: 'independent' },
      xaxis: { title: 'Elapsed (hours)', gridcolor: '#2a323d', domain: [0, 0.55] }, yaxis: { title: this.yTitle(key), gridcolor: '#2a323d' },
      xaxis2: { type: 'log', title: `${$('crCompound').value} (${u})`, gridcolor: '#2a323d', domain: [0.68, 1] }, yaxis2: { title: 'Onset time (h)', gridcolor: '#2a323d', anchor: 'x2', rangemode: 'tozero' },
      shapes: thrLine, legend: { orientation: 'h', x: 0, y: -0.22, font: { size: 10 } }, margin: { l: 70, r: 20, t: 40, b: 110 },
    }), this.plotConfig('kinetics'));
    this._table = { head: ['Group', 'Onset (h)', 'Time to half-max (h)', 'Max', 'Time of max (h)', 'Max rate (per h)', 'at (h)', 'AUC'], rows };
    this.renderTable();
    const step = xs.length > 1 ? (xs[xs.length - 1] - xs[0]) / (xs.length - 1) : 0;
    this.showFit(`Time resolution: ${xs.length} scans, about every ${step.toFixed(1)} h. Onset times are interpolated between scans, so differences smaller than about ${(step / 2).toFixed(0)} h are not meaningful. Groups that never cross the threshold are listed as “not reached”.`);
  },

  // ---------------------------------------------------------------- Q4: objects
  objectRows(wells, ch) {
    const R = S.results, si = +$('gScan').value, sk = R.scans[si].key;
    if (!R.objects || !Object.keys(R.objects).length) throw new Error('No per-object data in these results: rerun with “Keep per-object measurements”.');
    const out = [];
    this.groups(wells).forEach(g => {
      const rows = [];
      g.wells.forEach(w => R.fields.forEach(f => { const o = R.objects[`${sk}|${w}|${f}`]; if (o && o[ch]) o[ch].forEach(a => rows.push(a)); }));
      out.push({ g, rows });
    });
    if (!out.some(o => o.rows.length)) throw new Error(`No ${ch} objects at this scan for the selected wells.`);
    return out;
  },
  isPos(a) { return a[4] !== undefined && a[4] >= +$('oThr').value; },
  featName(ch, f) { const x = (OBJ_FEATURES[ch] || []).find(o => +o[0] === +f); return x ? x[1] : 'feature ' + f; },
  subsample(arr, n) { if (arr.length <= n) return arr; let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); },
  statusOK(ch) { if ($('oSplit').value === 'status' && ch !== 'red') throw new Error('Caspase status is defined for red nuclei only.'); return $('oSplit').value === 'status'; },
  scatterPlot(wells) {
    const ch = $('oCh').value, fx = +$('oX').value, fy = +$('oY').value, N = +$('oMax').value || 2000, byStatus = this.statusOK(ch), si = +$('gScan').value;
    const data = this.objectRows(wells, ch);
    if (byStatus && data.some(d => d.rows.length && d.rows[0][4] === undefined)) throw new Error('These results have no green-in-nucleus values: rerun the analysis with this version.');
    const traces = [], rows = [];
    if (byStatus) {
      const all = data.flatMap(d => d.rows);
      [['caspase−', false, '#4ea3ff'], ['caspase+', true, '#3ccf7a']].forEach(([nm, pos, col]) => {
        const r = this.subsample(all.filter(a => this.isPos(a) === pos), N * 2);
        traces.push({ type: 'scattergl', mode: 'markers', name: `${nm} (n=${all.filter(a => this.isPos(a) === pos).length})`, x: r.map(a => a[fx]), y: r.map(a => a[fy]), marker: { size: 4, color: col, opacity: 0.55 } });
      });
      data.forEach(d => { const p = d.rows.filter(a => this.isPos(a)), n = d.rows.filter(a => !this.isPos(a)); rows.push([d.g.label, d.rows.length, p.length, d.rows.length ? (100 * p.length / d.rows.length).toFixed(1) : '', fmt(this.stats(p.map(a => a[fx])).mean), fmt(this.stats(n.map(a => a[fx])).mean), fmt(this.stats(p.map(a => a[fy])).mean), fmt(this.stats(n.map(a => a[fy])).mean)]); });
      this._table = { head: ['Group', 'Nuclei', 'Casp+', 'Casp+ %', `${this.featName(ch, fx)} casp+`, 'casp−', `${this.featName(ch, fy)} casp+`, 'casp−'], rows };
    } else {
      data.forEach((d, k) => { const r = this.subsample(d.rows, N); traces.push({ type: 'scattergl', mode: 'markers', name: d.g.label, x: r.map(a => a[fx]), y: r.map(a => a[fy]), marker: { size: 4, color: PALETTE[k % PALETTE.length], opacity: 0.55 } }); rows.push([d.g.label, d.rows.length, fmt(this.stats(d.rows.map(a => a[fx])).mean), fmt(this.stats(d.rows.map(a => a[fy])).mean)]); });
      this._table = { head: ['Group', 'Objects', `Mean ${this.featName(ch, fx)}`, `Mean ${this.featName(ch, fy)}`], rows };
    }
    const lg = $('oLog').checked ? 'log' : 'linear';
    Plotly.react('plot', traces, this.layout({ title: { text: `${ch === 'red' ? 'Nuclei' : ch === 'green' ? 'Green objects' : 'Phase cells'} at ${S.results.scans[si].elapsed.toFixed(1)} h${byStatus ? ' · coloured by caspase status (threshold ' + $('oThr').value + ' GCU)' : ''}`, font: { size: 14 } },
      xaxis: { title: this.featName(ch, fx), type: lg, gridcolor: '#2a323d' }, yaxis: { title: this.featName(ch, fy), type: lg, gridcolor: '#2a323d' } }), this.plotConfig('objects_scatter'));
    this.renderTable();
    if (byStatus) this.showFit('Tip: plot “Mean green in nucleus” on one axis to check where the caspase threshold falls. Apoptotic nuclei that condense (pyknosis) appear as smaller, sometimes brighter nuclei.');
  },
  boxPlot(wells) {
    const ch = $('oCh').value, f = +$('oFeat').value, byStatus = this.statusOK(ch), style = $('oStyle').value, si = +$('gScan').value;
    const data = this.objectRows(wells, ch);
    const traces = [], rows = [];
    const mk = (name, xs, ys, col, offset) => style === 'violin'
      ? { type: 'violin', name, x: xs, y: ys, box: { visible: true }, meanline: { visible: true }, points: false, line: { color: col }, fillcolor: col + '55', offsetgroup: offset, scalemode: 'width', spanmode: 'hard' }
      : { type: 'box', name, x: xs, y: ys, boxmean: true, marker: { color: col }, offsetgroup: offset, boxpoints: false };
    if (byStatus) {
      [['caspase−', false, '#4ea3ff'], ['caspase+', true, '#3ccf7a']].forEach(([nm, pos, col]) => {
        const xs = [], ys = [];
        data.forEach(d => d.rows.forEach(a => { if (this.isPos(a) === pos) { xs.push(d.g.label); ys.push(a[f]); } }));
        traces.push(mk(nm, xs, ys, col, nm));
      });
      data.forEach(d => {
        const p = d.rows.filter(a => this.isPos(a)).map(a => a[f]), n = d.rows.filter(a => !this.isPos(a)).map(a => a[f]);
        const sp = this.stats(p), sn = this.stats(n);
        const pooled = Math.sqrt(((sp.n - 1) * (sp.sd || 0) ** 2 + (sn.n - 1) * (sn.sd || 0) ** 2) / Math.max(1, sp.n + sn.n - 2));
        const dEff = sp.n > 1 && sn.n > 1 && pooled > 0 ? (sp.mean - sn.mean) / pooled : null;
        rows.push([d.g.label, sn.n, fmt(sn.mean), fmt(median(n)), sp.n, fmt(sp.mean), fmt(median(p)), dEff === null ? '' : dEff.toFixed(2)]);
      });
      this._table = { head: ['Group', 'n casp−', 'mean', 'median', 'n casp+', 'mean', 'median', "Cohen's d (+ vs −)"], rows };
    } else {
      data.forEach((d, k) => {
        traces.push(Object.assign(mk(d.g.label, d.rows.map(() => d.g.label), d.rows.map(a => a[f]), PALETTE[k % PALETTE.length]), { showlegend: false }));
        const v = d.rows.map(a => a[f]); const s = this.stats(v); rows.push([d.g.label, s.n, fmt(s.mean), fmt(median(v)), fmt(s.sd)]);
      });
      this._table = { head: ['Group', 'Objects', 'Mean', 'Median', 'SD'], rows };
    }
    Plotly.react('plot', traces, this.layout({ title: { text: `${this.featName(ch, f)} per group at ${S.results.scans[si].elapsed.toFixed(1)} h${byStatus ? ' · caspase− vs caspase+' : ''}`, font: { size: 14 } },
      boxmode: 'group', violinmode: 'group', xaxis: { automargin: true, tickangle: -25, gridcolor: '#2a323d' }, yaxis: { title: this.featName(ch, f), gridcolor: '#2a323d' } }), this.plotConfig('objects_box'));
    this.renderTable();
    if (byStatus) this.showFit("Cohen's d = (mean casp+ − mean casp−) / pooled SD. |d| ≈ 0.2 small, 0.5 medium, ≥ 0.8 large effect. With thousands of cells almost any difference is “significant”, so judge the effect size instead.");
  },
  histPlot(wells) {
    const ch = $('oCh').value, f = +$('oFeat').value, bins = +$('oBins').value || 40, byStatus = this.statusOK(ch), si = +$('gScan').value;
    const data = this.objectRows(wells, ch);
    const traces = [], rows = [];
    if (byStatus) {
      [['caspase−', false, '#4ea3ff'], ['caspase+', true, '#3ccf7a']].forEach(([nm, pos, col]) => {
        const v = data.flatMap(d => d.rows.filter(a => this.isPos(a) === pos).map(a => a[f]));
        traces.push({ type: 'histogram', x: v, name: `${nm} (n=${v.length})`, opacity: 0.6, nbinsx: bins, histnorm: 'probability density', marker: { color: col } });
        const s = this.stats(v); rows.push([nm, v.length, fmt(s.mean), fmt(median(v)), fmt(s.sd)]);
      });
    } else {
      data.forEach(d => { const v = d.rows.map(a => a[f]); if (!v.length) return; traces.push({ type: 'histogram', x: v, name: d.g.label, opacity: 0.6, nbinsx: bins, histnorm: 'probability density' }); const s = this.stats(v); rows.push([d.g.label, v.length, fmt(s.mean), fmt(median(v)), fmt(s.sd)]); });
    }
    Plotly.react('plot', traces, this.layout({ barmode: 'overlay', title: { text: `${this.featName(ch, f)} at ${S.results.scans[si].elapsed.toFixed(1)} h`, font: { size: 14 } }, xaxis: { title: this.featName(ch, f), gridcolor: '#2a323d' }, yaxis: { title: 'density', gridcolor: '#2a323d' } }), this.plotConfig('objects_hist'));
    this._table = { head: [byStatus ? 'Status' : 'Group', 'Objects', 'Mean', 'Median', 'SD'], rows };
    this.renderTable();
  },
  exportObjects() {
    const R = S.results; if (!R.objects || !Object.keys(R.objects).length) { toast('No per-object data in these results', true); return; }
    const rows = [['scan', 'elapsed_h', 'well', 'image', 'channel', 'object', 'area_um2', 'mean_intensity', 'integrated_intensity', 'eccentricity', 'green_in_nucleus_GCU / on_nucleus', 'green_fraction']];
    const wells = new Set(this.selectedWells());
    for (const [k, o] of Object.entries(R.objects)) {
      const [sk, w, f] = k.split('|'); if (!wells.has(w)) continue;
      const si = R.scans.findIndex(s => s.key === sk);
      ['red', 'green', 'phase'].forEach(ch => (o[ch] || []).forEach((a, i) => rows.push([si + 1, R.scans[si].elapsed.toFixed(3), w, f, ch, i + 1, ...a])));
    }
    download(`incuview_objects_vessel${R.vessel}.csv`, this.csv(rows), 'text/csv');
  },
  /** Configure the Graphs tab from a question step. */
  preset(p) {
    if (!S.results) { toast('Run the analysis first (tab 4 Run), or load a results file.', true); return false; }
    Tabs.show('graphs');
    const setSel = (id, v) => { if (v === undefined || !$(id)) return; const el = $(id); if ([...el.options].some(o => o.value === String(v))) el.value = String(v); };
    setSel('gType', p.type);
    if (p.metric) { if (![...$('gMetric').options].some(o => o.value === p.metric)) toast(`Metric ${p.metric} is not in these results (rerun the analysis with the current version).`, true); setSel('gMetric', p.metric); }
    setSel('gNorm', p.norm === undefined ? '' : p.norm); setSel('gNormMode', p.normMode || 'ratio');
    setSel('gGroup', p.group || 'rep');
    setSel('gScan', p.scan === 'last' ? S.results.scans.length - 1 : p.scan);
    setSel('grView', p.grView); setSel('crResp', p.crResp); setSel('kMode', p.kMode); if (p.kThr !== undefined) $('kThr').value = p.kThr;
    if (p.obj) { setSel('oCh', p.obj.ch); this.fillObjFeatures(); setSel('oFeat', p.obj.feat); setSel('oX', p.obj.x); setSel('oY', p.obj.y); setSel('oSplit', p.obj.split); setSel('oStyle', p.obj.style); if (p.obj.log !== undefined) $('oLog').checked = p.obj.log; }
    if (p.potency) $('potMetrics').querySelectorAll('input').forEach(i => i.checked = p.potency.includes(i.value));
    if (p.wells) this.plate.setSelection(p.wells === 'all' ? S.results.wells : S.results.wells.filter(w => p.wells.includes(w)));
    if (p.q) $('pinQ').value = p.q;
    this.controls(); this.draw();
    return true;
  },
});
function median(v) { if (!v.length) return null; const s = v.slice().sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
