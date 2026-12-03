/* Guided biological questions + student report (pinned figures, answers, HTML export). */
const QH = { // helpers used by question steps
  wells() {
    const v = S.vessel, pm = S.pm || (S.results && S.results.plateMap);
    const list = v ? v.wellList : (S.results ? S.results.wells : []);
    let hi = null, hiC = -1, ctrl = null;
    list.forEach(w => { const items = pm && pm.wells[w] ? pm.wells[w].items : []; const c = items.find(i => i.type === 'Compound' && i.conc !== undefined); if (c && c.conc > hiC) { hiC = c.conc; hi = w; } if (!c && !ctrl) ctrl = w; });
    return { hi: hi || list[0], ctrl: ctrl || list[list.length - 1] };
  },
  scanNear(h) { const sc = S.results ? S.results.scans : (S.vessel ? S.vessel.scanList : []); let b = 0; sc.forEach((s, i) => { if (Math.abs(s.elapsed - h) < Math.abs(sc[b].elapsed - h)) b = i; }); return b; },
  images(which, scan) {
    if (!S.vessel) { toast('Open the archive first.', true); return; }
    const w = QH.wells()[which];
    S.well = w; S.scan = scan === 'last' ? S.vessel.scanList.length - 1 : (scan || 0);
    Tabs.show('images'); Images.load();
  },
  tab(t) { if (document.querySelector(`#tabs [data-tab=${t}]`).disabled) { toast('Open the archive first.', true); return; } Tabs.show(t); },
  analysisCasp() {
    if (!S.vessel) { toast('Open the archive first.', true); return; }
    Tabs.show('analysis');
    if (!S.imageSet.length) Analysis.suggested();
    $('lyCasp').checked = true; $('lyGreen').checked = false; Analysis.overlay();
    const box = document.querySelector('#defForm [data-sec=cbc]'); if (box) box.open = true;
  },
  sens(param) {
    if (!S.vessel) { toast('Open the archive first.', true); return; }
    Tabs.show('analysis');
    if (!S.imageSet.length) Analysis.suggested();
    setTimeout(() => Sensitivity.open(param), 50);
  },
};

const QUESTIONS = [
  {
    id: 'q1', short: 'Cytostatic or cytotoxic?',
    title: 'Does camptothecin stop cells from dividing (cytostatic) or kill them (cytotoxic), and at which doses?',
    background: `Camptothecin traps topoisomerase I on DNA. Replication forks then collide with it, which causes DNA damage, cell-cycle arrest and eventually apoptosis. The number of cells in a well reflects division <i>minus</i> death. A relative cell count at one time point (as in a classic IC50) cannot tell “fewer cells were born” from “cells died”.
      The <b>growth-rate (GR) value</b> (Hafner et al., <i>Nat. Methods</i> 2016) compares the growth of treated cells with the growth of controls over the same interval: GR = 2^(log2(x/x₀) / log2(x_ctrl/x_ctrl₀)) − 1. GR = 1 means no effect, 0 means complete stasis, and a negative value means the cell number goes down.`,
    hypothesis: 'Predict: which doses will only slow growth, and which will reduce the number of cells below the starting number?',
    steps: [
      { t: 'Look first: compare the highest dose with the DMSO control at the start and at the end.', a: [['High dose, first scan', () => QH.images('hi', 0)], ['High dose, last scan', () => QH.images('hi', 'last')], ['Control, last scan', () => QH.images('ctrl', 'last')]] },
      { t: 'Run the analysis on all wells and scans (tab 4 Run) with the default settings. Make sure red nuclei are segmented well (tab 3).', a: [['Go to Run', () => QH.tab('run')]] },
      { t: 'Plot red nuclei count normalised to the first scan (fold change). Which curves go below 1?', a: [['Fold-change plot', () => Graphs.preset({ type: 'time', metric: 'red_count', norm: 0, normMode: 'ratio', q: 'q1' })]] },
      { t: 'Plot GR over time per dose, first cumulative (from t₀), then per scan interval. In the first interval, do high-dose cells stop dividing (GR ≈ 0) or already die (GR < 0)? In which interval does net cell loss start, and does any dose recover later?', a: [['GR over time (cumulative)', () => Graphs.preset({ type: 'gr', metric: 'red_count', grView: 'time', q: 'q1' })], ['GR per interval', () => Graphs.preset({ type: 'gr', metric: 'red_count', grView: 'interval', q: 'q1' })]] },
      { t: 'Make the GR dose–response at the last scan and read GR50 and GRmax. Compare the doubling times in the table.', a: [['GR dose–response', () => Graphs.preset({ type: 'gr', metric: 'red_count', grView: 'dose', scan: 'last', q: 'q1' })]] },
    ],
    report: 'Which concentrations are cytostatic and which cytotoxic? Report GR50, GRmax and the control doubling time. Why is GR more informative than “% of control”?',
    caveat: 'Counts are nuclei in 2 fields per well (~7 % of the well). Dead cells that detach or break up disappear from the count, so cell loss can look faster than death.',
  },
  {
    id: 'q2', short: 'Potency vs time & endpoint',
    title: 'How potent is camptothecin, and does the answer depend on when and how you measure?',
    background: `An EC50/IC50 is often reported as if it were a constant of the drug. In reality it depends on <b>exposure time</b> (effects build up) and on the <b>endpoint</b>: cell number, a death marker (caspase-3/7) or confluence. Each endpoint measures a different stage of the response.`,
    hypothesis: 'Predict: will the IC50 for cell number rise, fall or stay the same between 24 h and 48 h? Will caspase activation and cell number give the same EC50?',
    steps: [
      { t: 'Concentration–response of red nuclei count at the last scan (Top fixed to control).', a: [['Count at last scan', () => Graphs.preset({ type: 'cr', metric: 'red_count', crResp: 'scan', scan: 'last', q: 'q2' })]] },
      { t: 'The same at about 24 h. Compare the IC50.', a: [['Count at ~24 h', () => Graphs.preset({ type: 'cr', metric: 'red_count', crResp: 'scan', scan: QH.scanNear(24), q: 'q2' })]] },
      { t: 'Concentration–response of caspase+ nuclei (%) at the last scan.', a: [['% caspase+ at last scan', () => Graphs.preset({ type: 'cr', metric: 'cbc_pct', crResp: 'scan', scan: 'last', q: 'q2' })]] },
      { t: 'Potency over time: an EC50 at every scan for count, % caspase+ and % double-positive. Which fits are unreliable, and why?', a: [['Potency over time', () => Graphs.preset({ type: 'potency', potency: ['red_count', 'cbc_pct', 'phase_confluence'], q: 'q2' })]] },
    ],
    report: 'Make a table of EC50 per endpoint at ~24 h and at the last scan. Explain why they differ. Which value would you report in a paper, and how would you describe it?',
    caveat: 'Only 7 concentrations, 3-fold apart, and 3 wells each: EC50 values outside the tested range are extrapolations. Early time points have little effect, so the fits are poor there.',
  },
  {
    id: 'q3', short: 'Apoptosis kinetics',
    title: 'How fast does apoptosis start, and is the onset dose-dependent?',
    background: `Caspase-3/7 are the executioner caspases. The Incucyte Caspase-3/7 reagent is a DEVD peptide linked to a DNA dye: when caspases cleave the peptide, the dye enters the nucleus and fluoresces green. The time course of the fraction of caspase+ nuclei shows <b>when</b> apoptosis starts and <b>how fast</b> it spreads through the population.`,
    hypothesis: 'Predict: do higher doses start apoptosis earlier, or do they just push a larger fraction of cells into apoptosis in the same time?',
    steps: [
      { t: 'Check the cell-by-cell classification: tick “Casp+ nuclei” and hover over nuclei to see their green value. Adjust the threshold if needed, then rerun.', a: [['Check caspase+ calls', () => QH.analysisCasp()]] },
      { t: 'Plot % caspase+ nuclei over time per dose.', a: [['% caspase+ over time', () => Graphs.preset({ type: 'time', metric: 'cbc_pct', q: 'q3' })]] },
      { t: 'Kinetics: onset time (crossing 10 % caspase+) vs concentration, plus maximum rate and AUC in the table.', a: [['Onset at 10 %', () => Graphs.preset({ type: 'kinetics', metric: 'cbc_pct', kMode: 'abs', kThr: 10, q: 'q3' })], ['Onset at 50 % of max', () => Graphs.preset({ type: 'kinetics', metric: 'cbc_pct', kMode: 'pctmax', kThr: 50, q: 'q3' })]] },
      { t: 'Compare with cell loss: kinetics of the red count normalised to the first scan (onset = falling below 0.8).', a: [['Cell-loss kinetics', () => Graphs.preset({ type: 'kinetics', metric: 'red_count', norm: 0, kMode: 'abs', kThr: 0.8, q: 'q3' })]] },
    ],
    report: 'Report onset times and maximum rates per dose. Does caspase activation come before cell loss? Is onset or extent the main dose-dependent effect?',
    caveat: 'This archive has only 6 scans (about every 9 h), so onset times have a resolution of hours. Dead nuclei lose their signal over time, so % caspase+ can fall again at late times.',
  },
  {
    id: 'q4', short: 'Nuclear condensation',
    title: 'Do apoptotic cells show nuclear condensation (pyknosis)?',
    background: `A hallmark of apoptosis is <b>chromatin condensation and nuclear shrinkage (pyknosis)</b>, followed by nuclear fragmentation. NucLight Red labels every nucleus, so we can compare nuclear size and red intensity of caspase+ and caspase− nuclei <b>cell by cell</b>, within the same well. This controls for differences between wells.`,
    hypothesis: 'Predict: will caspase+ nuclei be smaller, larger or the same size as caspase− nuclei? Brighter or dimmer in red?',
    steps: [
      { t: 'Scatter of nuclear area vs mean green in the nucleus at the last scan, coloured by status. Is the threshold sensible?', a: [['Area vs green', () => Graphs.preset({ type: 'scatter', scan: 'last', obj: { ch: 'red', x: '4', y: '0', split: 'status', log: true }, q: 'q4' })]] },
      { t: 'Violin plots of nuclear area per dose, split into caspase− and caspase+. Read the effect sizes (Cohen’s d) in the table.', a: [['Nuclear area by status', () => Graphs.preset({ type: 'box', scan: 'last', obj: { ch: 'red', feat: '0', split: 'status', style: 'violin' }, q: 'q4' })]] },
      { t: 'The same for mean red intensity (condensed chromatin can look brighter).', a: [['Red intensity by status', () => Graphs.preset({ type: 'box', scan: 'last', obj: { ch: 'red', feat: '1', split: 'status', style: 'violin' }, q: 'q4' })]] },
      { t: 'Over time: mean area of caspase+ vs caspase− nuclei (plot both metrics one after the other).', a: [['Casp+ nuclear area', () => Graphs.preset({ type: 'time', metric: 'cbc_pos_area', q: 'q4' })], ['Casp− nuclear area', () => Graphs.preset({ type: 'time', metric: 'cbc_neg_area', q: 'q4' })]] },
    ],
    report: 'Are caspase+ nuclei smaller or brighter? Give medians and Cohen’s d for at least two doses. Is the difference consistent across doses? Name one alternative explanation (e.g. segmentation of fragmented nuclei, mitotic cells).',
    caveat: 'At 10× magnification a nucleus is only about 10–15 pixels across. Fragmented nuclei may be split into several small objects, which also lowers the average area.',
  },
  {
    id: 'q5', short: 'Robustness of the readout',
    title: 'How robust are the conclusions? Is the caspase signal specific, and how much do analysis choices matter?',
    background: `Every number in this practical depends on analysis choices: spectral unmixing, thresholds and object splitting. A conclusion is only convincing if it holds over a reasonable range of settings. NucLight Red bleeds into the green channel, so without <b>spectral unmixing</b> every bright nucleus can look slightly green. Green objects <b>without a nucleus</b> may be debris or cell fragments rather than apoptotic cells.`,
    hypothesis: 'Predict: which parameter will change % caspase+ the most: unmixing, the caspase threshold or the green threshold?',
    steps: [
      { t: 'Vary red→green unmixing from 0 to 16 % on the image set. Watch % caspase+, % double-positive and % green objects without a nucleus.', a: [['Sensitivity: unmixing', () => QH.sens('unmix.redInGreen')]] },
      { t: 'Vary the caspase+ threshold. Is there a plateau where the result hardly changes?', a: [['Sensitivity: caspase threshold', () => QH.sens('cbc.threshold')]] },
      { t: 'Vary red edge-split sensitivity: how stable is the nuclei count in dense (control) and sparse (treated) images?', a: [['Sensitivity: edge split', () => QH.sens('red.splitSens')]] },
      { t: 'Specificity over the whole experiment: % green objects without a nucleus over time per dose.', a: [['Green without nucleus', () => Graphs.preset({ type: 'time', metric: 'green_no_nuc_pct', q: 'q5' })]] },
    ],
    report: 'Which parameter has the largest effect, and does it change your conclusions to Q1–Q4 (or only the exact numbers)? Justify your final settings. What extra control experiment would show that the green signal is caspase-specific (hint: a caspase inhibitor such as Z-VAD-FMK)?',
    caveat: 'The sensitivity analysis uses only the images in the image set. Choose images that cover the extremes: a dense control, a sparse treated well, early and late scans.',
  },
];

const Report = {
  figures: [], notes: {}, cur: 'q1', student: '',
  init() {
    this.figures = store.get('report.figures', []) || [];
    this.notes = store.get('report.notes', {}) || {};
    this.student = store.get('report.student', '') || '';
    this.render();
    window.addEventListener('tabshown', (e) => { if (e.detail === 'questions') this.render(); });
  },
  save() {
    store.set('report.notes', this.notes); store.set('report.student', this.student);
    try { localStorage.setItem('incuview.report.figures', JSON.stringify(this.figures)); }
    catch (e) { if (!this._warned) { this._warned = true; toast('Browser storage is not available (full, or blocked by the page this app is embedded in). Your report is kept until you close the tab: save the results file (Run tab) to keep it.', true); } }
  },
  fillQuestionSelect(sel) {
    if (!sel) return;
    const v = sel.value;
    sel.innerHTML = QUESTIONS.map((q, i) => `<option value="${q.id}">Q${i + 1} · ${esc(q.short)}</option>`).join('') + '<option value="general">General</option>';
    if (v) sel.value = v;
  },
  lightLayout(layout) {
    const L = JSON.parse(JSON.stringify(layout || {}));
    L.paper_bgcolor = '#ffffff'; L.plot_bgcolor = '#ffffff'; L.font = Object.assign({}, L.font, { color: '#222' });
    Object.keys(L).filter(k => /^[xy]axis\d*$/.test(k)).forEach(k => { L[k].gridcolor = '#e3e3e3'; L[k].zerolinecolor = '#bbb'; L[k].linecolor = '#999'; });
    if (L.legend) L.legend.bgcolor = 'rgba(255,255,255,0)';
    (L.annotations || []).forEach(a => { if (a.font) a.font.color = '#444'; });
    return L;
  },
  async snapshot(divId) {
    const gd = $(divId);
    if (!gd || !gd.data || !gd.data.length) throw new Error('Nothing to capture: make a graph first.');
    return Plotly.toImage({ data: gd.data, layout: this.lightLayout(gd.layout) }, { format: 'png', width: 1100, height: Math.max(620, (gd.layout && gd.layout.height) || 0) });
  },
  async pinFrom(divId, q, caption, table, note) {
    try {
      const img = await this.snapshot(divId);
      this.figures.push({ id: Date.now() + Math.random(), q, caption, img, table: table ? JSON.parse(JSON.stringify(table)) : null, note: note || '', created: new Date().toISOString() });
      this.save();
      const qi = QUESTIONS.findIndex(x => x.id === q);
      toast(`Figure added to the report (${qi >= 0 ? 'Q' + (qi + 1) : 'General'}).${caption ? '' : ' Write its caption in tab 6 Questions.'}`);
      this.render();
    } catch (e) { toast(e.message, true); }
  },
  pinGraph() {
    const t = $('gType').value;
    if (t === 'plate') { toast('The microplate graph cannot be added as an image: use a time plot instead.', true); return; }
    const fit = $('fitBox').classList.contains('hidden') ? '' : $('fitBox').innerText;
    this.pinFrom('plot', $('pinQ').value, $('pinCap').value.trim(), Graphs._table, fit);
    $('pinCap').value = '';
  },
  render() {
    const el = $('qContent'); if (!el) return;
    this.renderList();
    $('qStudent').value = this.student;
    const q = QUESTIONS.find(x => x.id === this.cur), qi = QUESTIONS.indexOf(q);
    const figs = this.figures.filter(f => f.q === this.cur);
    const figHTML = figs.length ? figs.map(f => `<div class="qfig" data-id="${f.id}"><img src="${f.img}" alt=""><div class="qfig-body"><textarea class="qcap ${f.caption && f.caption.trim() ? '' : 'missing'}" rows="2" placeholder="Write your caption: what does this figure show, and what should the reader notice?">${esc(f.caption || '')}</textarea>${f.caption && f.caption.trim() ? '' : '<div class="small" style="color:var(--warn)">Caption missing</div>'}<div class="small muted">${new Date(f.created).toLocaleString()}${f.table ? ' · table: ' + f.table.rows.length + ' rows' : ''}</div><div class="btn-row"><button class="btn sm" data-act="up">↑</button><button class="btn sm" data-act="down">↓</button><button class="btn sm" data-act="del">Remove</button></div></div></div>`).join('') : '<div class="muted small">No figures yet. Make a graph in tab 5 and press “+ Add to report”.</div>';
    if (!q) {
      el.innerHTML = `<h2>General figures</h2><div class="qfigs">${figHTML}</div>`;
    } else {
      el.innerHTML = `<div class="small muted">Question ${qi + 1} of ${QUESTIONS.length}</div><h2 class="qtitle">${esc(q.title)}</h2>
        <div class="qbg">${q.background}</div>
        <div class="note"><b>Your prediction first:</b> ${esc(q.hypothesis)}</div>
        <h3>Steps</h3><ol class="qsteps">${q.steps.map((s, si) => `<li><div>${esc(s.t)}</div><div class="btn-row">${s.a.map((a, ai) => `<button class="btn sm" data-step="${si}" data-a="${ai}">${esc(a[0])} →</button>`).join('')}</div></li>`).join('')}</ol>
        <div class="note"><b>Watch out:</b> ${esc(q.caveat)}</div>
        <h3>Your answer</h3><div class="small muted" style="margin-bottom:4px">${esc(q.report)}</div>
        <textarea id="qAnswer" rows="8" placeholder="Prediction, observations with numbers, conclusion, limitations…">${esc(this.notes[q.id] || '')}</textarea>
        <h3>Figures for this question</h3><div class="qfigs">${figHTML}</div>`;
      el.querySelectorAll('[data-step]').forEach(b => b.onclick = () => q.steps[+b.dataset.step].a[+b.dataset.a][1]());
      $('qAnswer').oninput = (e) => { this.notes[q.id] = e.target.value; clearTimeout(this._t); this._t = setTimeout(() => { this.save(); this.renderListOnly(); }, 500); };
    }
    el.querySelectorAll('.qfig').forEach(d => {
      const id = +d.dataset.id, f = this.figures.find(x => x.id === id);
      d.querySelector('.qcap').onchange = (e) => { f.caption = e.target.value; this.save(); this.render(); };
      d.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
        const i = this.figures.indexOf(f);
        if (b.dataset.act === 'del') this.figures.splice(i, 1);
        else { const sameQ = this.figures.map((x, k) => [x, k]).filter(([x]) => x.q === f.q).map(([, k]) => k); const pos = sameQ.indexOf(i), tgt = sameQ[pos + (b.dataset.act === 'up' ? -1 : 1)]; if (tgt !== undefined) [this.figures[i], this.figures[tgt]] = [this.figures[tgt], this.figures[i]]; }
        this.save(); this.render();
      });
    });
  },
  renderListOnly() { this.renderList(); },
  renderList() {
    const done = (q) => ({ n: this.figures.filter(f => f.q === q.id).length, a: (this.notes[q.id] || '').trim().length > 0, nc: this.figures.filter(f => f.q === q.id && !(f.caption || '').trim()).length });
    $('qList').innerHTML = QUESTIONS.map((q, i) => { const d = done(q); return `<div class="qcard ${q.id === this.cur ? 'active' : ''}" data-q="${q.id}"><div class="qn">Q${i + 1}</div><div><div class="qt">${esc(q.short)}</div><div class="small muted">${d.n} figure${d.n === 1 ? '' : 's'}${d.a ? ' · answered' : ''}${d.nc ? ` · <span style="color:var(--warn)">${d.nc} caption${d.nc === 1 ? '' : 's'} missing</span>` : ''}</div></div></div>`; }).join('') +
      `<div class="qcard ${this.cur === 'general' ? 'active' : ''}" data-q="general"><div class="qn">+</div><div><div class="qt">General figures</div><div class="small muted">${this.figures.filter(f => f.q === 'general').length} figure(s)</div></div></div>`;
    $('qList').querySelectorAll('.qcard').forEach(c => c.onclick = () => { this.cur = c.dataset.q; this.render(); });
  },
  tableHTML(t) { return t ? `<table><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${t.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>` : ''; },
  exportHTML() {
    const R = S.results, d = R ? R.def : S.def;
    let fn = 0;
    const section = (title, q, figs, answer) => `<section><h2>${esc(title)}</h2>${q ? `<p class="bg">${q.background}</p>` : ''}${answer ? `<h3>Answer</h3><div class="answer">${esc(answer).replace(/\n/g, '<br>')}</div>` : (q ? '<p class="missing">(no answer written)</p>' : '')}${figs.map(f => `<figure><img src="${f.img}" alt=""><figcaption><b>Figure ${++fn}.</b> ${f.caption && f.caption.trim() ? esc(f.caption) : '<span class="missing">(caption missing)</span>'}</figcaption>${f.note ? `<div class="fit">${esc(f.note).replace(/\n/g, '<br>')}</div>` : ''}${f.table ? `<details><summary>Data table</summary>${this.tableHTML(f.table)}</details>` : ''}</figure>`).join('')}</section>`;
    const methods = `<section><h2>Methods (automatically generated)</h2><p>Images: Incucyte archive “${esc(R ? R.archive : (S.archive ? S.archive.root : ''))}”, vessel ${esc(R ? R.vessel : (S.vessel ? S.vessel.id : ''))}, ${R ? R.scans.length : '?'} scans, ${R ? R.wells.length : '?'} wells, ${R ? R.fields.length : '?'} image(s) per well, 10× (${R && R.pixelSize ? R.pixelSize.toFixed(3) : '1.24'} µm/pixel).
      Analysis in IncuView (open-source, browser based): spectral unmixing ${d.unmix.redInGreen}% red→green.
      Phase: ${d.phase.enabled ? (d.phase.method === 'cellpose' ? `Cellpose-SAM (diameter ${d.phase.cpDiameter} µm)` : d.phase.method === 'classifier' ? 'random-forest pixel classifier' : `PHANTAST local contrast (σ = ${d.phase.sigma} px, ε = ${d.phase.epsilon})`) : 'not analysed'}.
      Red nuclei: ${d.red.method} background removal (radius ${d.red.radius} µm), threshold ${d.red.threshold} RCU${d.red.edgeSplit ? `, edge split (sensitivity ${d.red.splitSens})` : ''}, area ${d.red.minArea}–${d.red.maxArea} µm².
      Green objects: ${d.green.method} (radius ${d.green.radius} µm), threshold ${d.green.threshold} GCU, area ≥ ${d.green.minArea} µm².
      ${d.cbc && d.cbc.enabled ? `A nucleus was called caspase-positive if its mean background-corrected green intensity was ≥ ${d.cbc.threshold} GCU.` : ''}
      Values per well are averages of the images per well; groups are replicate wells with identical plate-map contents (mean ± SEM unless stated).
      Dose–response curves: 4-parameter logistic fits. GR values according to Hafner et al. (2016).</p></section>`;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>IncuView report${this.student ? ' – ' + esc(this.student) : ''}</title>
<style>body{font:15px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d232b;max-width:960px;margin:0 auto;padding:32px 20px 80px;background:#fff}h1{font-size:26px;margin-bottom:4px}h2{font-size:19px;margin-top:40px;border-bottom:1px solid #e3e6ea;padding-bottom:6px}h3{font-size:14px;text-transform:uppercase;letter-spacing:.05em;color:#56606d}
.meta{color:#56606d}.bg{color:#3a434e;background:#f5f7fa;border-left:3px solid #9fb6cf;padding:8px 12px}.answer{white-space:normal;background:#fbfbf4;border:1px solid #ecebd6;padding:10px 14px;border-radius:6px}.missing{color:#b14}
figure{margin:22px 0;page-break-inside:avoid}figure img{width:100%;border:1px solid #e3e6ea;border-radius:6px}figcaption{margin-top:6px}.fit{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:#3a434e;background:#f5f7fa;padding:6px 10px;margin-top:6px;border-radius:4px}
table{border-collapse:collapse;font-size:12px;margin-top:6px}td,th{border:1px solid #dde1e6;padding:3px 7px;text-align:right}th{background:#f2f4f7}td:first-child,th:first-child{text-align:left}details{margin-top:6px}@media print{details{display:block}summary{display:none}}</style></head><body>
<h1>Live-cell imaging practical: camptothecin and HT-1080 cells</h1>
<div class="meta">${this.student ? esc(this.student) + ' · ' : ''}${new Date().toLocaleDateString()} · generated with IncuView</div>
${QUESTIONS.map((q, i) => section(`Q${i + 1}. ${q.title}`, q, this.figures.filter(f => f.q === q.id), (this.notes[q.id] || '').trim())).join('')}
${this.figures.some(f => f.q === 'general') ? section('Additional figures', null, this.figures.filter(f => f.q === 'general'), '') : ''}
${methods}
</body></html>`;
    download(`IncuView_report${this.student ? '_' + this.student.replace(/[^\w]+/g, '_') : ''}.html`, html, 'text/html');
  },
};
setTimeout(() => {
  $('qStudent').oninput = (e) => { Report.student = e.target.value; Report.save(); };
  $('qExport').onclick = () => Report.exportHTML();
  $('qClear').onclick = (e) => { const b = e.target; if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Click again to clear everything'; setTimeout(() => { delete b.dataset.armed; b.textContent = 'Clear report'; }, 3000); return; } Report.figures = []; Report.notes = {}; Report.save(); Report.render(); };
  Report.init();
}, 0);
