/* Archive indexing: turns a list of File objects (from a folder picker or drag & drop)
 * into a structured Incucyte vessel description. */
const Archive = (() => {
  const SCAN_RE = /(?:^|\/)ScanData\/(\d{2})(\d{2})\/(\d{2})\/(\d{2})(\d{2})\/(\d+)\/([A-Za-z]{1,2})(\d{1,2})-(\d+)-([A-Za-z0-9]+)\.tiff?$/i;
  const CH_INFO = {
    Ph: { name: 'Phase', color: '#ffffff', unit: '', order: 0 },
    P: { name: 'Phase', color: '#ffffff', unit: '', order: 0 },
    C1: { name: 'Green', color: '#22ff44', unit: 'GCU', order: 1 },
    C2: { name: 'Red', color: '#ff3030', unit: 'RCU', order: 2 },
    C3: { name: 'NIR', color: '#d040ff', unit: 'NCU', order: 3 },
    B: { name: 'Brightfield', color: '#ffffff', unit: '', order: 0 },
  };
  const chInfo = (c) => CH_INFO[c] || { name: c, color: '#ffffff', unit: '', order: 9 };

  function relPath(f) { return (f.webkitRelativePath || f.relPath || f.name).replace(/\\/g, '/'); }

  function wellSort(a, b) {
    const ra = a.match(/^([A-Z]+)(\d+)$/), rb = b.match(/^([A-Z]+)(\d+)$/);
    if (!ra || !rb) return a < b ? -1 : 1;
    return ra[1] === rb[1] ? (+ra[2] - +rb[2]) : (ra[1] < rb[1] ? -1 : 1);
  }

  function index(files) {
    const vessels = {};
    const plateMaps = [];
    let root = '';
    let other = 0;
    for (const f of files) {
      const p = relPath(f);
      const base = p.split('/').pop();
      // macOS metadata: AppleDouble "._*" files (USB sticks, network shares, zips), Finder files, __MACOSX folders
      if (base.startsWith('._') || base === '.DS_Store' || p.includes('__MACOSX/')) continue;
      if (!root) root = p.split('/')[0];
      const m = SCAN_RE.exec(p);
      if (m) {
        const [, yy, mo, dd, hh, mi, vid, row, col, field, ch] = m;
        const v = vessels[vid] || (vessels[vid] = { id: vid, scans: {}, wells: new Set(), fields: new Set(), channels: new Set(), files: new Map(), nImages: 0 });
        const key = `${yy}${mo}/${dd}/${hh}${mi}`;
        if (!v.scans[key]) v.scans[key] = { key, date: new Date(2000 + +yy, +mo - 1, +dd, +hh, +mi) };
        const well = row.toUpperCase() + (+col);
        v.wells.add(well); v.fields.add(+field); v.channels.add(ch);
        v.files.set(`${key}|${well}|${field}|${ch}`, f);
        v.nImages++;
        continue;
      }
      if (/\.PlateMap$/i.test(p)) { plateMaps.push({ name: p.split('/').pop(), path: p, file: f }); continue; }
      other++;
    }
    const list = Object.values(vessels);
    for (const v of list) {
      v.scanList = Object.values(v.scans).sort((a, b) => a.date - b.date);
      const t0 = v.scanList.length ? v.scanList[0].date : 0;
      v.scanList.forEach((s, i) => { s.index = i; s.elapsed = (s.date - t0) / 3600000; });
      v.wellList = [...v.wells].sort(wellSort);
      v.fieldList = [...v.fields].sort((a, b) => a - b);
      v.channelList = [...v.channels].sort((a, b) => chInfo(a).order - chInfo(b).order);
      let maxRow = 0, maxCol = 0;
      v.wellList.forEach(w => { const m = w.match(/^([A-Z]+)(\d+)$/); maxRow = Math.max(maxRow, m[1].charCodeAt(0) - 64); maxCol = Math.max(maxCol, +m[2]); });
      if (maxRow <= 2 && maxCol <= 3) { v.rows = 2; v.cols = 3; }
      else if (maxRow <= 4 && maxCol <= 6) { v.rows = 4; v.cols = 6; }
      else if (maxRow <= 8 && maxCol <= 12) { v.rows = 8; v.cols = 12; }
      else { v.rows = 16; v.cols = 24; }
    }
    return { root, vessels: list, plateMaps, other, nFiles: files.length };
  }

  function argbToCss(n) {
    n = (+n) >>> 0;
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return `rgb(${r},${g},${b})`;
  }

  async function parsePlateMap(file) {
    const txt = (await file.text()).replace(/^﻿/, '');
    const doc = new DOMParser().parseFromString(txt, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Plate map XML could not be parsed');
    const wells = {};
    doc.querySelectorAll('wellStore > wells > well').forEach(w => {
      const r = +w.getAttribute('row'), c = +w.getAttribute('col');
      const name = String.fromCharCode(65 + r) + (c + 1);
      const items = [];
      w.querySelectorAll(':scope > items > wellItem').forEach(it => {
        const ref = it.querySelector('referenceItem');
        const o = {
          type: it.getAttribute('type'),
          name: (ref && (ref.getAttribute('displayName') || ref.getAttribute('description')) || '').trim(),
          desc: ref ? ref.getAttribute('description') : '',
          color: ref ? argbToCss(ref.getAttribute('colorArgb')) : '#888',
        };
        if (it.hasAttribute('concentration')) { o.conc = parseFloat(it.getAttribute('concentration')); o.units = it.getAttribute('concentrationUnits') || ''; }
        if (it.hasAttribute('seedingDensity')) { o.density = it.getAttribute('seedingDensity'); o.densityUnits = it.getAttribute('seedingDensityUnits'); }
        if (it.hasAttribute('passage')) o.passage = it.getAttribute('passage');
        items.push(o);
      });
      wells[name] = { name, items, custom: w.getAttribute('customColorArgb') ? argbToCss(w.getAttribute('customColorArgb')) : null };
    });
    const notes = (doc.querySelector('plateMap > notes') || {}).textContent || '';
    return { wells, notes, name: file.name };
  }

  function fmtConc(c) {
    if (c === undefined || c === null || isNaN(c)) return '';
    const a = Math.abs(c);
    if (a >= 100) return c.toFixed(0);
    if (a >= 10) return c.toFixed(1);
    if (a >= 1) return c.toFixed(2);
    return c.toPrecision(3);
  }
  function itemLabel(it) { return it.name + (it.conc !== undefined ? ` ${fmtConc(it.conc)} ${it.units}` : ''); }
  function wellLabel(pm, well, exclude) {
    const w = pm && pm.wells[well]; if (!w) return '';
    return w.items.filter(it => !exclude || !exclude.has(itemLabel(it))).map(itemLabel).join(' · ');
  }
  function groupKey(pm, well) {
    const w = pm && pm.wells[well]; if (!w) return 'well ' + well;
    return w.items.map(itemLabel).sort().join(' | ') || 'well ' + well;
  }
  /** Items common to all listed wells (to remove from labels for brevity). */
  function commonItems(pm, wells) {
    if (!pm || !wells.length) return new Set();
    let common = null;
    for (const w of wells) {
      const s = new Set((pm.wells[w] ? pm.wells[w].items : []).map(itemLabel));
      common = common ? new Set([...common].filter(x => s.has(x))) : s;
    }
    return common || new Set();
  }

  /** Collect files from a drag-and-drop DataTransfer containing folders. */
  async function filesFromDrop(dt) {
    const out = [];
    const walk = async (entry, path) => {
      if (entry.isFile) {
        const f = await new Promise((res, rej) => entry.file(res, rej));
        f.relPath = path + entry.name; out.push(f);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const e of batch) await walk(e, path + entry.name + '/');
        } while (batch.length);
      }
    };
    const entries = [...dt.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    for (const e of entries) await walk(e, '');
    return out;
  }

  return { index, parsePlateMap, wellLabel, groupKey, itemLabel, commonItems, chInfo, wellSort, fmtConc, filesFromDrop, CH_INFO };
})();
