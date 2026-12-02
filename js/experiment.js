/* "Experiment" tab: what the data are, how the experiment was set up, plate layout, channels and imaging.
 * Uses the opened archive (metadata, plate map, scans) when available, otherwise the known values of the
 * "Condensed Cell Health" example archive. */
const Experiment = {
  render() {
    const v = S.vessel, m = (v && v.meta) || {}, pm = S.pm;
    const loaded = !!v;
    const scans = v ? v.scanList : null;
    const px = m.pixelSize || 1.244, W = m.fullWidth || 1408, H = m.fullHeight || 1040;
    const fovW = W * px / 1000, fovH = H * px / 1000, fovA = fovW * fovH;
    const wellA = 32; // mm², Corning 96-well flat bottom (~0.32 cm² growth area)
    const fields = v ? v.fieldList.length : 2;
    const pad = (n) => String(n).padStart(2, '0');
    const dstr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const scanTxt = scans ? scans.map(s => s.elapsed.toFixed(1)).join(', ') + ' h' : '0, 8.9, 17.9, 26.9, 35.9, 48.0 h';
    const span = scans ? scans[scans.length - 1].elapsed : 48;

    $('expContent').innerHTML = `
<h1>The experiment</h1>
<p>${loaded ? `Showing archive <b>${esc(S.archive.root)}</b>, vessel ${esc(v.id)}. Values come from the image metadata and the plate map.` : '<span class="warn">No archive opened yet: values below describe the “Condensed Cell Health” example archive. Open an archive to see its own metadata.</span>'}
This page explains what was done in the lab, what is in the files and how to read each channel. Points that cannot be read from the data are marked <span class="warn">uncertain</span>.</p>

<div class="cards">
  <div class="ecard"><div class="k">Cells</div><div class="v">HT-1080 NucLight Red</div><div class="s">human fibrosarcoma, nuclear red label · 2,500 cells/well · passage 1</div></div>
  <div class="ecard"><div class="k">Treatment</div><div class="v">Camptothecin (CMP)</div><div class="s">7 concentrations, 1000 → 1.37 nM (3-fold) + DMSO vehicle</div></div>
  <div class="ecard"><div class="k">Readout reagents</div><div class="v">Caspase-3/7 Green</div><div class="s">(plate map also lists Annexin V Green and Cytotox Green)</div></div>
  <div class="ecard"><div class="k">Instrument</div><div class="v">${esc(m.HardwareName || 'Incucyte S3')}</div><div class="s">${esc(m.ObjectiveMagnification || '10')}× objective · ${esc(m.FilterModule || 'Green/Red 4614')} filter module</div></div>
  <div class="ecard"><div class="k">Plate</div><div class="v">${esc(m.Labware || '96-well Corning')}</div><div class="s">${v ? v.wellList.length : 24} wells imaged · ${fields} images per well</div></div>
  <div class="ecard"><div class="k">Time-lapse</div><div class="v">${scans ? scans.length : 6} scans over ${span.toFixed(0)} h</div><div class="s">${scans ? dstr(scans[0].date) + ' → ' + dstr(scans[scans.length - 1].date) : '2016-12-30 13:13 → 2017-01-01 13:13'}</div></div>
</div>

<h2>1 · Biology in one paragraph</h2>
<p><b>HT-1080</b> is a fast-growing human fibrosarcoma line. Cells adhere and spread flat, and they divide quickly: in this experiment the DMSO controls double about every 16 h (you measure it yourself in Question 1). This line (“Lenti NLR”) was transduced with a lentivirus encoding <b>NucLight Red</b>: a red fluorescent protein (mKate2) with a nuclear localisation signal. <b>Every live nucleus is therefore red</b>, so the cells can be counted without any dye.
<b>Camptothecin</b> is a topoisomerase I poison. It stabilises the enzyme–DNA cleavage complex, and when a replication fork runs into it the DNA breaks. Dividing (S-phase) cells are hit hardest: they arrest, and many undergo <b>apoptosis</b>.
The <b>Caspase-3/7 Green</b> reagent is a non-fluorescent DEVD peptide coupled to a DNA-binding dye. When the executioner caspases-3/7 are active they cut the DEVD sequence, and the freed dye binds DNA and lights up the <b>nucleus in green</b>. A cell that is both red and green is a labelled cell in apoptosis. <b>DMSO</b> is the solvent of camptothecin and serves as the vehicle control.</p>

<h2>2 · Plate layout</h2>
<p>The plate map (${pm ? esc(pm.name) : '12.PlateMap'}) describes the whole 96-well plate. Each block of columns tests a different death reagent on the same dose series. <b>White rings</b> mark the wells that were imaged in this archive.</p>
<div id="expPlate"></div>
<div class="legend2">
  <span><span class="sw" style="background:#c9a227"></span>Annexin V Green (columns 1–4): phosphatidylserine exposure, an early apoptosis marker</span>
  <span><span class="sw" style="background:#3f7fe0"></span>Caspase-3/7 Green (columns 5–8): executioner caspase activity</span>
  <span><span class="sw" style="background:#3aa35a"></span>Cytotox Green (columns 9–12): membrane rupture, i.e. dead cells</span>
  <span>darker = lower camptothecin dose · row H = DMSO</span>
</div>
<p>${loaded ? `Imaged wells in this archive: <b>${esc(v.wellList.join(' '))}</b>.` : 'Imaged wells in this archive: <b>A5–H7</b> (columns 5–7).'} So the data contain the <b>Caspase-3/7 arm</b> with <b>3 replicate wells</b> per condition (7 doses + DMSO = 8 conditions × 3 = 24 wells). Column 8 (a fourth caspase replicate) and the Annexin and Cytotox arms are described in the plate map but have no images in this archive.
Plate-map note: <i>“${esc(pm ? pm.notes : 'Image phase/R/G every 3 hours for 48 hours at 10x')}”</i>.</p>
<p class="small muted">Quirk: the compound is called “CMP” in columns 1–4, “CMP.” in columns 5–8 and “ CMP” in 9–12. These are three separately defined plate-map entries for the same camptothecin dilution series. That is why the reagent arms count as different groups.</p>

<h2>3 · Imaging and time course</h2>
<p>The Incucyte sits inside the incubator. The plate never leaves it, and the optics move to each well. At every scan it takes, for every image position (“field”), three pictures: <b>phase contrast</b>, <b>green</b> and <b>red</b> fluorescence. The fields are fixed positions, so the same cells are re-imaged each time (cells do migrate in and out).</p>
<div id="expTimeline"></div>
<ul>
<li><b>Scans in this archive:</b> ${esc(scanTxt)}, so about every ${scans && scans.length > 1 ? (span / (scans.length - 1)).toFixed(1) : '9'} h. The protocol note says every 3 h, so this “condensed” archive keeps only a subset of the scans.</li>
<li><b>Time zero</b> = the first scan in the archive. <span class="warn">Uncertain:</span> the time the drug was added is not stored. We assume camptothecin was added just before the first scan (typical for this assay).</li>
<li><b>Field of view:</b> ${W} × ${H} pixels at ${px.toFixed(3)} µm/pixel = ${fovW.toFixed(2)} × ${fovH.toFixed(2)} mm = <b>${fovA.toFixed(2)} mm²</b> per image. ${fields} images cover ≈ ${(100 * fields * fovA / wellA).toFixed(0)} % of a well (≈ 32 mm²). Counts are therefore <i>samples</i> of the well, not totals.</li>
<li><b>Seeding:</b> 2,500 cells per well ≈ ${(2500 / wellA).toFixed(0)} cells/mm², i.e. about ${(2500 / wellA * fovA).toFixed(0)} cells expected per image at the start. Compare this with your red counts at the first scan.</li>
</ul>

<h2>4 · Channels</h2>
<table>
<tr><th>Channel</th><th>File</th><th>What it shows here</th><th>Optics (S3 Green/Red module)</th><th>Exposure</th><th>Pixel values</th></tr>
<tr><td><b>Phase</b> (HD phase contrast)</td><td><code>…-Ph.tif</code></td><td>All cells, label-free: outline, spreading, rounding, debris. Used for confluence and (with Cellpose) cell segmentation.</td><td>transmitted light</td><td>${esc(this.meta('Ph', 'ExpTime') || '≈ 1.3 ms')}</td><td>8-bit (0–255), background ≈ 128</td></tr>
<tr><td><b>Green</b> (C1)</td><td><code>…-C1.tif</code></td><td>Caspase-3/7 dye in the nuclei of apoptotic cells, plus faint red bleed-through and some debris.</td><td>excitation 440–480 nm (LED 460) · emission 504–544 nm</td><td>${esc(this.meta('C1', 'AcqTime') || '300 ms')}</td><td>16-bit (12 used) → <b>GCU</b> = raw / ${esc(this.meta('C1', 'ConversionScale') || '23.41')}</td></tr>
<tr><td><b>Red</b> (C2)</td><td><code>…-C2.tif</code></td><td>NucLight Red (mKate2): every nucleus. Brightness varies with expression level and cell-cycle stage.</td><td>excitation 565–605 nm (LED 585) · emission 625–705 nm</td><td>${esc(this.meta('C2', 'AcqTime') || '400 ms')}</td><td>16-bit (12 used) → <b>RCU</b> = raw / ${esc(this.meta('C2', 'ConversionScale') || '33.33')}</td></tr>
</table>
<div id="expSpectra"></div>
<p><b>Calibrated units.</b> Incucyte converts camera counts into green/red calibrated units (GCU/RCU), using a per-instrument calibration stored in every TIFF (<code>ConversionScale</code>). Values can then be compared between instruments and over time. All thresholds in IncuView are in these units.</p>
<p><b>Spectral bleed-through.</b> No filter set separates two fluorophores perfectly. Some NucLight Red signal is recorded in the green channel, so bright red nuclei look faintly green. Incucyte corrects this by <b>spectral unmixing</b>: subtracting a fixed percentage of the red image from the green image (2–8 % is typical). IncuView uses 8 %. In Question 5 you test how much this choice matters.</p>
<p><b>Background.</b> The green and red images have a smooth, uneven background (medium fluorescence, stray light). The Top-Hat filter removes background structures larger than the chosen radius before thresholding.</p>

<h2>5 · What is in the archive folder</h2>
<pre>${esc(S.archive ? S.archive.root : 'Condensed Cell Health')}/
├─ ${esc(S.archive ? S.archive.root : 'Condensed Cell Health')}.icarch       archive marker file (empty XML)
├─ EssenFiles/
│  ├─ ScanData/YYMM/DD/HHMM/${esc(v ? v.id : '1013')}/   one folder per scan time, ${esc(v ? v.id : '1013')} = vessel (plate) ID
│  │     A5-1-Ph.tif  A5-1-C1.tif  A5-1-C2.tif   well-image-channel; tiled, deflate-compressed,
│  │     …                                       7-level pyramid + XML metadata inside each TIFF
│  │     Acq.xml                                 fluorescence acquisition strategy (exposures)
│  ├─ PlateMaps/12.PlateMap                      plate map (XML): cells, compounds, concentrations, reagents
│  ├─ Jobs/…/*.sdf                               the instrument's own analysis results (SQL Server Compact)
│  ├─ ImageStacks/…                              extra image stacks (not used)
│  └─ Settings/, Logs/                           instrument info, licence, logs
└─ ProgEssen/DB/*.sdf                            instrument database (scan schedule, audit)</pre>
<p class="small muted">IncuView reads only <code>ScanData</code> (images and their metadata) and <code>PlateMaps</code>. The <code>.sdf</code> databases need Microsoft SQL Server Compact and are not used, so the instrument's original analysis is not shown.</p>

<h2>6 · Known unknowns</h2>
<ul>
<li><span class="warn">Time of compound addition</span>, DMSO percentage and reagent concentrations are not recorded in the archive.</li>
<li>The scan interval in this archive (~9 h) is coarser than the protocol (3 h): fast events can be missed.</li>
<li>Only 2 fields per well (~14 % of the well) are imaged. Cell density varies across a well, so expect field-to-field variation.</li>
<li>The plate map lists 3 reagents, but only the caspase arm was imaged in this archive. The others (Annexin V, Cytotox) would allow the order of death events to be compared.</li>
<li>Replicates are wells on <b>one plate from one experiment</b>, i.e. technical replicates. Biological replicates would require independent experiments.</li>
</ul>`;
    this.plate(); this.timeline(scans); this.spectra();
  },
  meta(ch, key) {
    const v = S.vessel; if (!v || !v.chMeta || !v.chMeta[ch]) return null;
    return v.chMeta[ch][key];
  },
  plate() {
    const pm = S.pm, v = S.vessel;
    const imaged = v ? v.wells : new Set(['5', '6', '7'].flatMap(c => 'ABCDEFGH'.split('').map(r => r + c)));
    const doses = [1000, 333.3, 111.1, 37.04, 12.35, 4.115, 1.372];
    let html = '<div class="pm"><div></div>' + Array.from({ length: 12 }, (_, c) => `<div class="h">${c + 1}</div>`).join('');
    for (let r = 0; r < 8; r++) {
      html += `<div class="h">${'ABCDEFGH'[r]}</div>`;
      for (let c = 1; c <= 12; c++) {
        const w = 'ABCDEFGH'[r] + c;
        const base = c <= 4 ? [201, 162, 39] : c <= 8 ? [63, 127, 224] : [58, 163, 90];
        const items = pm && pm.wells[w] ? pm.wells[w].items : null;
        let conc = r < 7 ? doses[r] : 0;
        if (items) { const it = items.find(i => i.type === 'Compound' && i.conc !== undefined); conc = it ? it.conc : 0; }
        const f = conc > 0 ? 0.35 + 0.65 * (Math.log10(conc) - Math.log10(1.372)) / (3 - Math.log10(1.372)) : 0.18;
        const col = `rgb(${base.map(x => Math.round(x * f + 13 * (1 - f))).join(',')})`;
        const label = conc > 0 ? (conc >= 10 ? conc.toFixed(0) : conc.toFixed(1)) : 'D';
        const tip = items ? Archive.wellLabel(pm, w) : `${c <= 4 ? 'Annexin V' : c <= 8 ? 'Caspase-3/7' : 'Cytotox'} · ${conc > 0 ? conc + ' nM CMP' : 'DMSO'}`;
        html += `<div class="w ${imaged.has(w) ? 'img' : ''}" style="background:${col}" title="${esc(w + ': ' + tip)}${imaged.has(w) ? ' (imaged)' : ''}">${label}</div>`;
      }
    }
    $('expPlate').innerHTML = html + '</div><div class="small muted">Numbers = camptothecin concentration in nM; D = DMSO control.</div>';
  },
  timeline(scans) {
    const ts = scans ? scans.map(s => s.elapsed) : [0, 8.9, 17.9, 26.9, 35.9, 48];
    const span = Math.max(48, ts[ts.length - 1]), W = 760, x = (t) => 40 + t / span * (W - 70);
    const planned = []; for (let t = 0; t <= 48; t += 3) planned.push(t);
    $('expTimeline').innerHTML = `<figure><svg viewBox="0 0 ${W} 92" width="100%" role="img" aria-label="Scan timeline">
      <line x1="${x(0)}" x2="${x(span)}" y1="50" y2="50" stroke="#56657a" stroke-width="2"/>
      ${planned.map(t => `<line x1="${x(t)}" x2="${x(t)}" y1="44" y2="56" stroke="#3a4450" stroke-width="2"/>`).join('')}
      ${ts.map(t => `<circle cx="${x(t)}" cy="50" r="7" fill="#3ba7ff"/><text x="${x(t)}" y="80" text-anchor="middle">${t.toFixed(0)} h</text>`).join('')}
      <path d="M${x(0)} 18 L${x(0)} 38" stroke="#f5c542" stroke-width="2"/><text x="${x(0) + 6}" y="22">compound added (assumed)</text>
      <text x="${x(span)}" y="22" text-anchor="end" fill="#8b96a5">grey ticks: planned 3-h scans · blue: scans in this archive</text>
    </svg></figure>`;
  },
  spectra() {
    const W = 760, Hh = 170, x0 = 40, x1 = W - 20, wl = (n) => x0 + (n - 400) / (750 - 400) * (x1 - x0), y = (v) => 140 - v * 110;
    const curve = (peak, sd, sd2) => { const pts = []; for (let n = 400; n <= 750; n += 3) { const s = n < peak ? sd : sd2; pts.push(`${wl(n).toFixed(1)},${y(Math.exp(-((n - peak) ** 2) / (2 * s * s))).toFixed(1)}`); } return pts.join(' '); };
    const band = (a, b, col, lab, yy) => `<rect x="${wl(a)}" y="30" width="${wl(b) - wl(a)}" height="110" fill="${col}" opacity="0.18"/><text x="${(wl(a) + wl(b)) / 2}" y="${yy}" text-anchor="middle" font-size="10">${lab}</text>`;
    $('expSpectra').innerHTML = `<figure><svg viewBox="0 0 ${W} ${Hh}" width="100%" role="img" aria-label="Filter bands and approximate fluorophore spectra">
      ${band(440, 480, '#4a7dff', 'green exc.', 24)}${band(504, 544, '#2ecc71', 'green em.', 24)}${band(565, 605, '#f5a623', 'red exc.', 24)}${band(625, 705, '#ff4d4d', 'red em.', 24)}
      <polyline points="${curve(500, 22, 30)}" fill="none" stroke="#7fe08a" stroke-width="1.5" stroke-dasharray="4 3"/>
      <polyline points="${curve(530, 18, 32)}" fill="none" stroke="#2ecc71" stroke-width="2"/>
      <polyline points="${curve(588, 28, 22)}" fill="none" stroke="#ffb27a" stroke-width="1.5" stroke-dasharray="4 3"/>
      <polyline points="${curve(633, 25, 40)}" fill="none" stroke="#ff4d4d" stroke-width="2"/>
      <line x1="${x0}" x2="${x1}" y1="140" y2="140" stroke="#56657a"/>
      ${[400, 450, 500, 550, 600, 650, 700, 750].map(n => `<text x="${wl(n)}" y="158" text-anchor="middle">${n}</text>`).join('')}
      <text x="${wl(748)}" y="132" text-anchor="end" fill="#8b96a5">nm</text>
      <text x="${wl(532)}" y="44" fill="#2ecc71">caspase dye (DNA-bound)</text><text x="${wl(640)}" y="44" fill="#ff8080">mKate2 (NucLight Red)</text>
    </svg><figcaption class="small muted">Shaded = filter bands of the Incucyte S3 Green/Red module (from the image metadata). Curves = approximate excitation (dashed) and emission (solid) shapes, for illustration only. In practice, red-labelled nuclei also give a weak signal in the green channel (Incucyte reports 2–8 % for red fluorophores, manual p. 97). The exact mechanism depends on the dye and the optics; what matters is that it is measurable and can be corrected by spectral unmixing.</figcaption></figure>`;
  },
};
window.addEventListener('tabshown', (e) => { if (e.detail === 'experiment') Experiment.render(); });
window.addEventListener('vesselchanged', () => { if (S.tab === 'experiment') Experiment.render(); });
setTimeout(() => Experiment.render(), 0);
