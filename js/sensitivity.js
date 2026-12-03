/* Sensitivity analysis: vary one analysis parameter over a range, re-analyse the image set, plot metrics vs parameter. */
const SENS_PARAMS = [
  { k: 'unmix.redInGreen', label: 'Red → green spectral unmixing (%)', from: 0, to: 16, steps: 9 },
  { k: 'cbc.threshold', label: 'Caspase+ threshold: green in nucleus (GCU)', from: 0.5, to: 8, steps: 9 },
  { k: 'green.threshold', label: 'Green segmentation threshold (GCU)', from: 0.5, to: 6, steps: 8 },
  { k: 'red.threshold', label: 'Red segmentation threshold (RCU)', from: 0.5, to: 6, steps: 8 },
  { k: 'red.splitSens', label: 'Red edge-split sensitivity', from: 0, to: 10, steps: 6 },
  { k: 'red.radius', label: 'Red top-hat radius (µm)', from: 8, to: 60, steps: 7 },
  { k: 'green.radius', label: 'Green top-hat radius (µm)', from: 8, to: 60, steps: 7 },
  { k: 'overlap.minArea', label: 'Minimum overlap area (µm²)', from: 0, to: 100, steps: 6 },
  { k: 'phase.epsilon', label: 'Phase contrast threshold ε (PHANTAST)', from: 0.02, to: 0.1, steps: 9 },
];
const SENS_METRICS = ['cbc_pct', 'overlap_pct_red', 'green_no_nuc_pct', 'red_count', 'green_count', 'phase_confluence', 'cbc_pos_area', 'red_avg_area'];

const Sensitivity = {
  running: false,
  ensureModal() {
    if ($('sensModal')) return;
    const d = document.createElement('div');
    d.className = 'modal-bg hidden'; d.id = 'sensModal';
    d.innerHTML = `<div class="modal" style="width:min(1100px,96vw)" role="dialog" aria-label="Sensitivity analysis">
      <div class="modal-head"><b>Sensitivity analysis: how much do analysis choices change the result?</b><button class="btn sm" id="sensClose">Close</button></div>
      <div style="display:grid;grid-template-columns:300px minmax(0,1fr);gap:14px">
        <div>
          <div class="field"><span>Parameter</span><select id="sensParam" style="width:170px">${SENS_PARAMS.map(p => `<option value="${p.k}">${esc(p.label)}</option>`).join('')}</select></div>
          <div class="field"><span>From</span><input type="number" id="sensFrom" step="any"></div>
          <div class="field"><span>To</span><input type="number" id="sensTo" step="any"></div>
          <div class="field"><span>Steps</span><input type="number" id="sensSteps" min="2" max="20"></div>
          <div class="small muted" style="margin:8px 0 4px">Metrics</div>
          <div id="sensMetrics" class="small" style="display:flex;flex-direction:column;gap:2px"></div>
          <div class="note" id="sensInfo"></div>
          <div class="btn-row"><button class="btn primary" id="sensRun">Run</button><button class="btn" id="sensStop" disabled>Stop</button></div>
          <div class="progress" style="margin-top:8px"><div id="sensBar"></div></div>
          <div class="small muted" id="sensStatus" style="margin-top:4px"></div>
          <div class="btn-row" style="margin-top:12px"><select id="sensQ"></select><button class="btn sm" id="sensPin">+ Add to report</button></div>
        </div>
        <div><div id="sensPlot" style="height:520px;background:var(--panel-2);border-radius:8px"></div>
          <div class="tablewrap" style="margin-top:8px;max-height:200px"><table class="data" id="sensTable"></table></div></div>
      </div></div>`;
    document.body.appendChild(d);
    $('sensClose').onclick = () => d.classList.add('hidden');
    d.onclick = (e) => { if (e.target === d) d.classList.add('hidden'); };
    $('sensParam').onchange = () => this.paramDefaults();
    $('sensRun').onclick = () => this.run();
    $('sensMetrics').addEventListener('change', () => { if (this.last) this.replot(); });
    $('sensStop').onclick = () => { this.stop = true; };
    $('sensPin').onclick = () => Report.pinFrom('sensPlot', $('sensQ').value, '', this._table, $('sensInfo').textContent);
  },
  open(paramKey) {
    this.ensureModal();
    if (paramKey) $('sensParam').value = paramKey;
    this.paramDefaults();
    const sel = new Set(paramKey === 'red.splitSens' || paramKey === 'red.threshold' ? ['red_count', 'red_avg_area', 'cbc_pct'] : paramKey === 'phase.epsilon' ? ['phase_confluence'] : ['cbc_pct', 'overlap_pct_red', 'green_no_nuc_pct']);
    this.last = null;
    $('sensMetrics').innerHTML = SENS_METRICS.map(k => { const m = Core.METRICS.find(x => x.key === k); return m ? `<label class="inline"><input type="checkbox" value="${k}" ${sel.has(k) ? 'checked' : ''}>${esc(m.name)}</label>` : ''; }).join('');
    Report.fillQuestionSelect($('sensQ')); $('sensQ').value = 'q5';
    $('sensInfo').innerHTML = S.imageSet.length ? `Runs on the <b>${S.imageSet.length} image(s)</b> of the analysis image set (Analysis tab). Each ticked metric gets its own panel; <b>each line = one image</b>. The current value of the parameter is marked with a dashed line. You can tick or untick metrics after a run: the plot updates without re-running.${S.imageSet.length === 1 ? ' <span style="color:var(--warn)">Only one image in the set, so you will see one line per panel. Add more images (e.g. “+ suggested set”) to compare.</span>' : ''}` : '<span style="color:var(--warn)">The image set is empty: add images in the Analysis tab first (e.g. “+ suggested set”).</span>';
    $('sensModal').classList.remove('hidden');
  },
  paramDefaults() {
    const p = SENS_PARAMS.find(x => x.k === $('sensParam').value);
    $('sensFrom').value = p.from; $('sensTo').value = p.to; $('sensSteps').value = p.steps;
  },
  getPath(o, path) { return path.split('.').reduce((a, k) => a && a[k], o); },
  setPath(o, path, v) { const ks = path.split('.'); let t = o; ks.slice(0, -1).forEach(k => { t[k] = t[k] || {}; t = t[k]; }); t[ks[ks.length - 1]] = v; },
  async run() {
    if (this.running) return;
    if (!S.imageSet.length) { toast('Add images to the analysis image set first.', true); return; }
    const param = $('sensParam').value, P = SENS_PARAMS.find(x => x.k === param);
    const metrics = [...$('sensMetrics').querySelectorAll('input:checked')].map(i => i.value);
    if (!metrics.length) { toast('Tick at least one metric.', true); return; }
    const blocked = metrics.map(mk => this.whyNoData(mk)).filter(t => t.includes('switched off'));
    if (blocked.length) toast([...new Set(blocked)][0].replace(/^no data: /, 'Note: '), true);
    const from = +$('sensFrom').value, to = +$('sensTo').value, steps = Math.max(2, Math.min(20, +$('sensSteps').value || 6));
    const values = Array.from({ length: steps }, (_, i) => +(from + (to - from) * i / (steps - 1)).toPrecision(4));
    const base = Analysis.effectiveDef();
    const cur = this.getPath(S.def, param);
    // phase is slow and irrelevant unless needed
    const needPhase = param.startsWith('phase.') || metrics.some(m => m.startsWith('phase_'));
    if (!needPhase) base.phase.enabled = false;
    if (param.startsWith('cbc.') && !base.cbc.enabled) base.cbc.enabled = true;
    this.running = true; this.stop = false; $('sensRun').disabled = true; $('sensStop').disabled = false;
    const items = S.imageSet.slice(), total = values.length * items.length; let done = 0;
    const res = values.map(() => items.map(() => null));
    const t0 = performance.now();
    try {
      await Promise.all(values.flatMap((v, vi) => items.map(async (it, ii) => {
        if (this.stop) return;
        const def = clone(base); this.setPath(def, param, v);
        const phaseLabels = await Analysis.cellposeLabels(it, def);
        if (this.stop) return;
        const r = await getPool().run({ type: 'analyze', files: filesFor(S.vessel.scanList[it.scan].key, it.well, it.field), def, opt: { phaseLabels } });
        res[vi][ii] = r.metrics;
        done++; $('sensBar').style.width = (100 * done / total) + '%'; $('sensStatus').textContent = `${done}/${total} analyses · ${((performance.now() - t0) / 1000).toFixed(0)} s`;
      })));
    } catch (e) { toast('Sensitivity analysis failed: ' + e.message, true); }
    this.running = false; $('sensRun').disabled = false; $('sensStop').disabled = true;
    this.lastParamLabel = P.label;
    this.last = { P, values, items, res, cur };
    this.replot();
  },
  replot() {
    const L = this.last; if (!L) return;
    const metrics = [...$('sensMetrics').querySelectorAll('input:checked')].map(i => i.value);
    if (!metrics.length) { Plotly.purge('sensPlot'); $('sensTable').innerHTML = '<tr><td class="muted">Tick at least one metric.</td></tr>'; return; }
    this.plot(L.P, L.values, L.items, metrics, L.res, L.cur);
  },
  /** Explain why a metric has no values, based on which segmentations are switched on. */
  whyNoData(mk) {
    const d = S.def, off = [];
    const needRed = /^(red_|cbc_|overlap_|green_no_nuc|green_with_nuc)/.test(mk), needGreen = /^(green_|cbc_|overlap_)/.test(mk);
    if (needRed && !(d.red && d.red.enabled)) off.push('Red fluorescence');
    if (needGreen && !(d.green && d.green.enabled)) off.push('Green fluorescence');
    if (/^cbc_/.test(mk) && !(d.cbc && d.cbc.enabled)) off.push('Cell-by-cell');
    if (/^overlap_/.test(mk) && !(d.overlap && d.overlap.enabled)) off.push('Overlap');
    if (off.length) return `no data: ${off.join(' and ')} ${off.length > 1 ? 'are' : 'is'} switched off in tab 3 (tick the box in the section header, or press Reset defaults)`;
    if (mk.startsWith('phase_')) return d.phase && d.phase.enabled && d.phase.method === 'cellpose' && Cellpose.state !== 'ready' ? 'no data: Cellpose is selected for phase but its model is not loaded' : d.phase && !d.phase.enabled ? 'no data: Phase is switched off in tab 3' : 'phase was not analysed in this run: tick this metric before pressing Run';
    return 'no data for this metric with the current settings (e.g. no objects found)';
  },
  plot(P, values, items, metrics, res, cur) {
    const n = metrics.length, traces = [], shapes = [], annotations = [];
    const H = Math.max(420, 90 + 170 * n);
    $('sensPlot').style.height = H + 'px';
    const gap = Math.min(0.12, 60 / H), h = (1 - gap * (n - 1)) / n;
    const layout = Graphs.layout({ height: H, title: { text: `Effect of ${P.label}`, font: { size: 14 } }, margin: { l: 60, r: 20, t: 60, b: 90 }, legend: { orientation: 'h', y: -60 / H, yanchor: 'top', font: { size: 11 } } });
    metrics.forEach((mk, mi) => {
      const m = Core.METRICS.find(x => x.key === mk), ax = mi === 0 ? '' : String(mi + 1);
      const y0 = 1 - (mi + 1) * h - mi * gap;
      layout['yaxis' + ax] = { domain: [y0, y0 + h], gridcolor: '#2a323d', anchor: 'x' + ax };
      annotations.push({ xref: 'paper', yref: 'paper', x: 0, y: y0 + h, yanchor: 'bottom', xanchor: 'left', showarrow: false, text: `<b>${esc(m ? m.name : mk)}</b>${m && m.unit ? ' (' + esc(m.unit) + ')' : ''}`, font: { size: 12 } });
      layout['xaxis' + ax] = { gridcolor: '#2a323d', anchor: 'y' + ax, matches: mi ? 'x' : undefined, showticklabels: mi === n - 1, title: mi === n - 1 ? P.label : undefined };
      items.forEach((it, ii) => traces.push({ x: values, y: res.map(r => r[ii] ? r[ii][mk] : null), xaxis: 'x' + ax, yaxis: 'y' + ax, mode: 'lines+markers', name: Analysis.itemLabel(it), legendgroup: 'i' + ii, showlegend: mi === 0, line: { color: PALETTE[ii % PALETTE.length] } }));
      const hasData = res.some(r => r.some(x => x && typeof x[mk] === 'number'));
      if (!hasData) annotations.push({ xref: 'paper', yref: 'y' + ax + ' domain', x: 0.5, y: 0.5, text: this.whyNoData(mk), showarrow: false, font: { color: '#f0b429', size: 12 } });
      if (cur !== undefined) shapes.push({ type: 'line', xref: 'x' + ax, yref: 'y' + ax + ' domain', x0: cur, x1: cur, y0: 0, y1: 1, line: { color: '#f5c542', dash: 'dash', width: 1 } });
    });
    layout.shapes = shapes; layout.annotations = annotations;
    Plotly.react('sensPlot', traces, layout, { responsive: true, displaylogo: false });
    const head = [P.label, ...metrics.flatMap(mk => { const m = Core.METRICS.find(x => x.key === mk); return [`${m ? m.name : mk} (mean)`, 'range over images']; })];
    const rows = values.map((v, vi) => [v, ...metrics.flatMap(mk => { const vals = res[vi].map(r => r ? r[mk] : null).filter(x => x !== null && x !== undefined); return [fmt(Graphs.stats(vals).mean), vals.length ? `${fmt(Math.min(...vals))}–${fmt(Math.max(...vals))}` : '']; })]);
    this._table = { head, rows };
    $('sensTable').innerHTML = `<tr>${head.map(x => `<th>${esc(x)}</th>`).join('')}</tr>` + rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  },
};
setTimeout(() => { const b = $('btnSens'); if (b) b.onclick = () => Sensitivity.open(); }, 0);
