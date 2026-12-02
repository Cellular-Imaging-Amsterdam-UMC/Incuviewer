/* IncuView core: TIFF decoding, image processing and analysis.
 * Self-contained (no DOM) so it can run on the main thread, inside a Blob web worker
 * (works from file://) and in Node for testing.  Everything lives inside IncuCore()
 * so the whole function can be stringified into a worker.
 */
function IncuCore() {
  'use strict';

  // ------------------------------------------------------------------ TIFF
  async function inflate(u8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser lacks DecompressionStream (needs Chrome 80+, Edge, Firefox 113+, Safari 16.4+).');
    const ds = new DecompressionStream('deflate');
    const stream = new Blob([u8]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function lzwDecode(input, expected) {
    const out = new Uint8Array(expected);
    let op = 0, bitPos = 0, codeLen = 9;
    let dict = [];
    const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict[i] = [i]; dict[256] = null; dict[257] = null; codeLen = 9; };
    const read = () => {
      let v = 0;
      for (let i = 0; i < codeLen; i++) {
        const byte = input[(bitPos + i) >> 3];
        v = (v << 1) | ((byte >> (7 - ((bitPos + i) & 7))) & 1);
      }
      bitPos += codeLen; return v;
    };
    reset(); let prev = null;
    while ((bitPos + codeLen) <= input.length * 8) {
      const code = read();
      if (code === 257) break;
      if (code === 256) { reset(); prev = null; continue; }
      let entry;
      if (code < dict.length && dict[code]) entry = dict[code];
      else if (prev) entry = prev.concat([prev[0]]);
      else break;
      for (let i = 0; i < entry.length && op < expected; i++) out[op++] = entry[i];
      if (prev) dict.push(prev.concat([entry[0]]));
      prev = entry;
      if (dict.length + 1 >= (1 << codeLen) && codeLen < 12) codeLen++;
    }
    return out;
  }

  function parseIFDs(buf) {
    const dv = new DataView(buf);
    const bo = dv.getUint16(0);
    const le = bo === 0x4949;
    if (!le && bo !== 0x4d4d) throw new Error('Not a TIFF file');
    if (dv.getUint16(2, le) !== 42) throw new Error('BigTIFF/unknown TIFF variant not supported');
    const typeSize = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };
    const pages = [];
    let off = dv.getUint32(4, le);
    const seen = new Set();
    while (off && !seen.has(off) && off < buf.byteLength) {
      seen.add(off);
      const n = dv.getUint16(off, le);
      const tags = {};
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12;
        const tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le);
        const sz = (typeSize[type] || 1) * count;
        const vo = sz <= 4 ? e + 8 : dv.getUint32(e + 8, le);
        let val;
        if (type === 2) {
          val = new TextDecoder('latin1').decode(new Uint8Array(buf, vo, Math.max(0, count - 1)));
        } else {
          val = [];
          for (let k = 0; k < count && k < 1e6; k++) {
            switch (type) {
              case 1: case 7: val.push(dv.getUint8(vo + k)); break;
              case 3: val.push(dv.getUint16(vo + 2 * k, le)); break;
              case 4: val.push(dv.getUint32(vo + 4 * k, le)); break;
              case 5: val.push(dv.getUint32(vo + 8 * k, le) / dv.getUint32(vo + 8 * k + 4, le)); break;
              case 16: val.push(Number(dv.getBigUint64(vo + 8 * k, le))); break;
              default: val.push(dv.getUint8(vo + k));
            }
          }
          if (val.length === 1 && tag !== 273 && tag !== 279 && tag !== 324 && tag !== 325) val = val[0];
        }
        tags[tag] = val;
      }
      pages.push(tags);
      off = dv.getUint32(off + 2 + n * 12, le);
    }
    return { le, pages };
  }

  function extractXML(buf, tags) {
    // Incucyte stores <ImageInfo> XML in a private IFD pointed to by tag 60000; just search for it.
    const u8 = new Uint8Array(buf);
    let start = 0;
    if (tags && typeof tags[60000] === 'number' && tags[60000] < buf.byteLength) start = tags[60000];
    const txt = new TextDecoder('latin1').decode(u8.subarray(start));
    const a = txt.indexOf('<ImageInfo>'), b = txt.indexOf('</ImageInfo>');
    if (a < 0 || b < 0) return null;
    return txt.substring(a, b + 12);
  }

  function parseMeta(xml) {
    const m = {};
    if (!xml) return m;
    const get = (tag) => { const r = new RegExp('<' + tag + '>([^<]*)</' + tag + '>').exec(xml); return r ? r[1].trim() : undefined; };
    ['ImageType', 'ObjectiveMagnification', 'FullResPixelSpacing', 'WellorSector', 'UnityBasedImageIndex', 'ImagesPerWellorSector',
      'GantryCoordinates', 'FocusPosition', 'AcqTime', 'ExpTime', 'AcqStrategy', 'ConversionScale', 'ConversionBias', 'FLRSignalCal',
      'ReadNoise', 'Temperature', 'TimeStamp', 'VesselID', 'ScanType', 'ScanDateTime', 'Name', 'HardwareName', 'BitsPerPixel', 'EffectiveBitsPerPixel'
    ].forEach(k => { const v = get(k); if (v !== undefined) m[k] = v; });
    const lab = /<Labware>\s*<Name>([^<]*)<\/Name>/.exec(xml); if (lab) m.Labware = lab[1];
    const fm = /<FilterModule>\s*<Name>([^<]*)<\/Name>/.exec(xml); if (fm) m.FilterModule = fm[1];
    m.scale = parseFloat(m.ConversionScale) || 1;
    m.bias = parseFloat(m.ConversionBias) || 0;
    m.pixelSize = parseFloat(m.FullResPixelSpacing) || 1.24;
    return m;
  }

  /** Decode one page (pyramid level) of a TIFF. Returns {width,height,data(Uint8Array|Uint16Array|Float32Array),bits,meta,levels}. */
  async function decodeTiff(buf, opt) {
    opt = opt || {};
    const { le, pages } = parseIFDs(buf);
    let pi = opt.page || 0;
    if (opt.maxSize) { // choose the smallest level whose width >= maxSize
      pi = 0;
      for (let i = 0; i < pages.length; i++) if ((pages[i][256] || 0) >= opt.maxSize) pi = i;
    }
    pi = Math.min(pi, pages.length - 1);
    const t = pages[pi];
    const w = t[256], h = t[257];
    const bps = Array.isArray(t[258]) ? t[258][0] : (t[258] || 8);
    const comp = t[259] || 1, pred = t[317] || 1, spp = t[277] || 1, fmt = Array.isArray(t[339]) ? t[339][0] : (t[339] || 1);
    const bpp = bps / 8 * spp;
    const out = new Uint8Array(w * h * bpp);
    const tiled = t[322] !== undefined;
    const tw = tiled ? t[322] : w;
    const th = tiled ? t[323] : (t[278] || h);
    const offs = tiled ? t[324] : t[273];
    const cnts = tiled ? t[325] : t[279];
    const across = Math.ceil(w / tw);
    const blocks = await Promise.all(offs.map(async (o, i) => {
      const raw = new Uint8Array(buf, o, cnts[i]);
      if (comp === 1) return raw;
      if (comp === 8 || comp === 32946) return inflate(raw);
      if (comp === 5) return lzwDecode(raw, tw * th * bpp);
      throw new Error('Unsupported TIFF compression ' + comp);
    }));
    blocks.forEach((blk, i) => {
      const bx = tiled ? (i % across) * tw : 0;
      const by = tiled ? Math.floor(i / across) * th : i * th;
      const rowBytes = tw * bpp;
      for (let y = 0; y < th; y++) {
        const yy = by + y; if (yy >= h) break;
        const ncols = Math.min(tw, w - bx);
        const srcStart = y * rowBytes;
        if (srcStart >= blk.length) break;
        out.set(blk.subarray(srcStart, srcStart + ncols * bpp), (yy * w + bx) * bpp);
      }
    });
    let data;
    if (bps === 8) data = out;
    else if (bps === 16) {
      data = new Uint16Array(w * h);
      const dv = new DataView(out.buffer);
      for (let i = 0; i < w * h; i++) data[i] = dv.getUint16(2 * i, le);
    } else if (bps === 32 && fmt === 3) {
      data = new Float32Array(w * h); const dv = new DataView(out.buffer);
      for (let i = 0; i < w * h; i++) data[i] = dv.getFloat32(4 * i, le);
    } else if (bps === 32) {
      data = new Float32Array(w * h); const dv = new DataView(out.buffer);
      for (let i = 0; i < w * h; i++) data[i] = dv.getUint32(4 * i, le);
    } else throw new Error('Unsupported bit depth ' + bps);
    if (pred === 2) {
      for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) {
        const i = y * w + x; data[i] = (data[i] + data[i - 1]) & (bps === 8 ? 0xff : 0xffff);
      }
    }
    const meta = parseMeta(extractXML(buf, pages[0]));
    meta.fullWidth = pages[0][256]; meta.fullHeight = pages[0][257];
    return { width: w, height: h, data, bits: bps, meta, level: pi, levels: pages.length };
  }

  // ---------------------------------------------------- basic image filters
  function toFloat(src) { const f = new Float32Array(src.length); for (let i = 0; i < src.length; i++) f[i] = src[i]; return f; }

  function boxBlur1D(src, dst, w, h, r, horiz) {
    const n = horiz ? w : h, lines = horiz ? h : w;
    const step = horiz ? 1 : w, lstep = horiz ? w : 1;
    for (let l = 0; l < lines; l++) {
      const base = l * lstep;
      let s = 0, c = 0;
      for (let i = 0; i <= Math.min(r, n - 1); i++) { s += src[base + i * step]; c++; }
      for (let i = 0; i < n; i++) {
        dst[base + i * step] = s / c;
        const add = i + r + 1, rem = i - r;
        if (add < n) { s += src[base + add * step]; c++; }
        if (rem >= 0) { s -= src[base + rem * step]; c--; }
      }
    }
  }
  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
    if (r < 1) { out.set(src); return out; }
    boxBlur1D(src, tmp, w, h, r, true); boxBlur1D(tmp, out, w, h, r, false);
    return out;
  }
  function gaussian(src, w, h, sigma) {
    const out = new Float32Array(src.length);
    if (!(sigma > 0.05)) { out.set(src); return out; }
    if (sigma > 4) { // 3 box passes approximate a Gaussian
      const r = Math.max(1, Math.round(Math.sqrt(12 * sigma * sigma / 3 + 1) / 2 - 0.5));
      let a = boxBlur(src, w, h, r); a = boxBlur(a, w, h, r); return boxBlur(a, w, h, r);
    }
    const r = Math.ceil(sigma * 3), k = new Float32Array(2 * r + 1);
    let s = 0; for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-i * i / (2 * sigma * sigma)); s += k[i + r]; }
    for (let i = 0; i < k.length; i++) k[i] /= s;
    const tmp = new Float32Array(src.length);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) { let xx = x + j; xx = xx < 0 ? -xx : (xx >= w ? 2 * w - xx - 2 : xx); acc += src[row + xx] * k[j + r]; }
        tmp[row + x] = acc;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -r; j <= r; j++) { let yy = y + j; yy = yy < 0 ? -yy : (yy >= h ? 2 * h - yy - 2 : yy); acc += tmp[yy * w + x] * k[j + r]; }
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  // van Herk / Gil-Werman running min or max over window 2r+1 (O(1) per pixel)
  function vhgw1D(src, dst, w, h, r, horiz, isMax) {
    const n = horiz ? w : h, lines = horiz ? h : w;
    const step = horiz ? 1 : w, lstep = horiz ? w : 1;
    const k = 2 * r + 1, pad = n + 2 * r;
    const L = Math.ceil(pad / k) * k;
    const line = new Float32Array(L), g = new Float32Array(L), hh = new Float32Array(L);
    const sgn = isMax ? -1 : 1; // compute running minimum of sgn*x
    for (let l = 0; l < lines; l++) {
      const base = l * lstep;
      line.fill(Infinity);
      for (let i = 0; i < n; i++) line[i + r] = sgn * src[base + i * step];
      for (let b = 0; b < L; b += k) {
        let m = line[b]; g[b] = m;
        for (let i = 1; i < k; i++) { const v = line[b + i]; if (v < m) m = v; g[b + i] = m; }
        m = line[b + k - 1]; hh[b + k - 1] = m;
        for (let i = k - 2; i >= 0; i--) { const v = line[b + i]; if (v < m) m = v; hh[b + i] = m; }
      }
      for (let i = 0; i < n; i++) { const a = hh[i], c = g[i + k - 1]; dst[base + i * step] = sgn * (a < c ? a : c); }
    }
  }
  function rankFilter(src, w, h, r, isMax) {
    const out = new Float32Array(src.length);
    if (r < 1) { out.set(src); return out; }
    const tmp = new Float32Array(src.length);
    vhgw1D(src, tmp, w, h, r, true, isMax); vhgw1D(tmp, out, w, h, r, false, isMax);
    return out;
  }
  const erode = (s, w, h, r) => rankFilter(s, w, h, r, false);
  const dilate = (s, w, h, r) => rankFilter(s, w, h, r, true);
  // Approximate a disk by intersecting a square (r') and a diamond-ish octagon: square of r, then square of r*0.7 rotated
  // is not separable; we use a square SE for speed and document it.
  function opening(s, w, h, r) { return dilate(erode(s, w, h, r), w, h, r); }

  function localStd(src, w, h, sigma) {
    const m = gaussian(src, w, h, sigma);
    const sq = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) sq[i] = src[i] * src[i];
    const m2 = gaussian(sq, w, h, sigma);
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) { const v = m2[i] - m[i] * m[i]; out[i] = v > 0 ? Math.sqrt(v) : 0; }
    return { std: out, mean: m };
  }

  // ------------------------------------------------- binary / label ops
  function threshold(src, t) { const m = new Uint8Array(src.length); for (let i = 0; i < src.length; i++) m[i] = src[i] > t ? 1 : 0; return m; }

  /** Connected component labelling (union-find). conn: 4 or 8. Returns {labels:Int32Array, n} */
  function label(mask, w, h, conn) {
    conn = conn || 8;
    const lab = new Int32Array(w * h);
    const parent = [0];
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) { if (a < b) parent[b] = a; else parent[a] = b; } };
    let next = 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        let l = 0;
        const nb = [];
        if (x > 0 && lab[i - 1]) nb.push(lab[i - 1]);
        if (y > 0) {
          if (lab[i - w]) nb.push(lab[i - w]);
          if (conn === 8) {
            if (x > 0 && lab[i - w - 1]) nb.push(lab[i - w - 1]);
            if (x < w - 1 && lab[i - w + 1]) nb.push(lab[i - w + 1]);
          }
        }
        if (nb.length === 0) { l = next++; parent.push(l); }
        else { l = nb[0]; for (let k = 1; k < nb.length; k++) { if (nb[k] < l) l = nb[k]; } for (let k = 0; k < nb.length; k++) unite(l, nb[k]); }
        lab[i] = l;
      }
    }
    const remap = new Int32Array(next);
    let n = 0;
    for (let l = 1; l < next; l++) { const r = find(l); if (!remap[r]) remap[r] = ++n; remap[l] = remap[r]; }
    for (let i = 0; i < lab.length; i++) if (lab[i]) lab[i] = remap[lab[i]];
    return { labels: lab, n };
  }

  /** Fill holes (background components not touching the border) with area <= maxArea pixels. */
  function fillHoles(mask, w, h, maxArea) {
    const inv = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
    const { labels, n } = label(inv, w, h, 4);
    const area = new Int32Array(n + 1), border = new Uint8Array(n + 1);
    for (let i = 0; i < labels.length; i++) area[labels[i]]++;
    for (let x = 0; x < w; x++) { border[labels[x]] = 1; border[labels[(h - 1) * w + x]] = 1; }
    for (let y = 0; y < h; y++) { border[labels[y * w]] = 1; border[labels[y * w + w - 1]] = 1; }
    const out = new Uint8Array(mask);
    for (let i = 0; i < labels.length; i++) { const l = labels[i]; if (l && !border[l] && area[l] <= maxArea) out[i] = 1; }
    return out;
  }

  function maskDilate(mask, w, h, r) { const f = toFloat(mask); const d = dilate(f, w, h, r); return threshold(d, 0.5); }
  function maskErode(mask, w, h, r) { const f = toFloat(mask); const d = erode(f, w, h, r); return threshold(d, 0.5); }

  function removeSmall(mask, w, h, minArea, maxArea) {
    const { labels, n } = label(mask, w, h, 8);
    const area = new Int32Array(n + 1);
    for (let i = 0; i < labels.length; i++) area[labels[i]]++;
    const out = new Uint8Array(mask.length);
    for (let i = 0; i < labels.length; i++) { const l = labels[i]; if (l && area[l] >= minArea && (!maxArea || area[l] <= maxArea)) out[i] = 1; }
    return out;
  }

  /** Exact Euclidean distance transform (Felzenszwalb & Huttenlocher) of mask foreground to nearest background. */
  function distanceTransform(mask, w, h) {
    const INF = 1e20;
    const f = new Float64Array(Math.max(w, h)), d = new Float64Array(Math.max(w, h));
    const v = new Int32Array(Math.max(w, h)), z = new Float64Array(Math.max(w, h) + 1);
    const grid = new Float64Array(w * h);
    for (let i = 0; i < grid.length; i++) grid[i] = mask[i] ? INF : 0;
    const dt1 = (n) => {
      let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
      for (let q = 1; q < n; q++) {
        let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
        k++; v[k] = q; z[k] = s; z[k + 1] = INF;
      }
      k = 0;
      for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
    };
    for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = grid[y * w + x]; dt1(h); for (let y = 0; y < h; y++) grid[y * w + x] = d[y]; }
    for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = grid[y * w + x]; dt1(w); for (let x = 0; x < w; x++) grid[y * w + x] = d[x]; }
    const out = new Float32Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(grid[i]);
    return out;
  }

  /** Marker-controlled watershed on `elev` (higher = flooded first) restricted to mask. Returns labels. */
  function watershed(elev, markers, mask, w, h) {
    const NB = 1024;
    let mx = 0; for (let i = 0; i < elev.length; i++) if (mask[i] && elev[i] > mx) mx = elev[i];
    const scale = mx > 0 ? (NB - 1) / mx : 1;
    const buckets = []; for (let i = 0; i < NB; i++) buckets.push([]);
    const lab = new Int32Array(markers);
    const push = (i) => buckets[Math.max(0, Math.min(NB - 1, Math.round(elev[i] * scale)))].push(i);
    for (let i = 0; i < lab.length; i++) {
      if (!lab[i]) continue;
      const x = i % w, y = (i / w) | 0;
      if ((x > 0 && !lab[i - 1] && mask[i - 1]) || (x < w - 1 && !lab[i + 1] && mask[i + 1]) || (y > 0 && !lab[i - w] && mask[i - w]) || (y < h - 1 && !lab[i + w] && mask[i + w])) push(i);
    }
    const visit = (j, l, b) => {
      if (mask[j] && !lab[j]) {
        lab[j] = l;
        const bj = Math.max(0, Math.min(NB - 1, Math.round(elev[j] * scale)));
        buckets[bj < b ? bj : b].push(j);
      }
    };
    for (let b = NB - 1; b >= 0; b--) {
      const q = buckets[b];
      while (q.length) {
        const i = q.pop();
        const l = lab[i], x = i % w, y = (i / w) | 0;
        if (x > 0) visit(i - 1, l, b);
        if (x < w - 1) visit(i + 1, l, b);
        if (y > 0) visit(i - w, l, b);
        if (y < h - 1) visit(i + w, l, b);
      }
    }
    return lab;
  }

  /** Split touching objects in mask using distance transform maxima. sens 0..10 (higher = more splitting). */
  function splitObjects(mask, w, h, sens, intensity) {
    let dist = distanceTransform(mask, w, h);
    dist = gaussian(dist, w, h, 1.0);
    let elev = dist;
    if (intensity) { // blend in normalised intensity so bright cores seed markers (helps nuclei)
      let mx = 0; for (let i = 0; i < intensity.length; i++) if (mask[i] && intensity[i] > mx) mx = intensity[i];
      let dmx = 0; for (let i = 0; i < dist.length; i++) if (dist[i] > dmx) dmx = dist[i];
      if (mx > 0) { elev = new Float32Array(dist.length); const sm = gaussian(intensity, w, h, 1.5); for (let i = 0; i < elev.length; i++) elev[i] = mask[i] ? dist[i] + 0.5 * dmx * Math.max(0, sm[i]) / mx : 0; }
    }
    const win = Math.max(1, Math.round(10 - 0.85 * Math.max(0, Math.min(10, sens))));
    const mxf = dilate(elev, w, h, win);
    const mk = new Uint8Array(mask.length);
    for (let i = 0; i < mk.length; i++) if (mask[i] && dist[i] >= 1.5 && elev[i] >= mxf[i] - 1e-6) mk[i] = 1;
    let { labels } = label(maskDilate(mk, w, h, 1), w, h, 8);
    for (let i = 0; i < labels.length; i++) if (!mask[i]) labels[i] = 0;
    const lab = watershed(elev, labels, mask, w, h);
    // anything left unlabeled (no marker) gets its own component label
    const rest = new Uint8Array(mask.length); let any = false;
    for (let i = 0; i < lab.length; i++) if (mask[i] && !lab[i]) { rest[i] = 1; any = true; }
    if (any) {
      let mxl = 0; for (let i = 0; i < lab.length; i++) if (lab[i] > mxl) mxl = lab[i];
      const r = label(rest, w, h, 8);
      for (let i = 0; i < lab.length; i++) if (r.labels[i]) lab[i] = r.labels[i] + mxl;
    }
    return lab;
  }

  function adjustLabels(lab, w, h, n) {
    if (!n) return lab;
    let cur = new Int32Array(lab);
    const it = Math.abs(n);
    for (let k = 0; k < it; k++) {
      const nxt = new Int32Array(cur);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (n > 0) {
          if (cur[i]) continue;
          let l = 0;
          if (x > 0 && cur[i - 1]) l = cur[i - 1]; else if (x < w - 1 && cur[i + 1]) l = cur[i + 1];
          else if (y > 0 && cur[i - w]) l = cur[i - w]; else if (y < h - 1 && cur[i + w]) l = cur[i + w];
          nxt[i] = l;
        } else {
          const l = cur[i]; if (!l) continue;
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || cur[i - 1] !== l || cur[i + 1] !== l || cur[i - w] !== l || cur[i + w] !== l) nxt[i] = 0;
        }
      }
      cur = nxt;
    }
    return cur;
  }

  function relabel(lab) {
    const map = new Map(); let n = 0;
    const out = new Int32Array(lab.length);
    for (let i = 0; i < lab.length; i++) { const l = lab[i]; if (!l) continue; let m = map.get(l); if (!m) { m = ++n; map.set(l, m); } out[i] = m; }
    return { labels: out, n };
  }

  /** Region properties on label image. intensity optional (Float32Array). */
  function regionProps(lab, n, w, h, intensity) {
    const A = new Float64Array(n + 1), S = new Float64Array(n + 1), SX = new Float64Array(n + 1), SY = new Float64Array(n + 1),
      SXX = new Float64Array(n + 1), SYY = new Float64Array(n + 1), SXY = new Float64Array(n + 1), MX = new Float64Array(n + 1).fill(-Infinity),
      bx0 = new Int32Array(n + 1).fill(1e9), by0 = new Int32Array(n + 1).fill(1e9), bx1 = new Int32Array(n + 1), by1 = new Int32Array(n + 1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, l = lab[i]; if (!l) continue;
      A[l]++; SX[l] += x; SY[l] += y; SXX[l] += x * x; SYY[l] += y * y; SXY[l] += x * y;
      if (intensity) { const v = intensity[i]; S[l] += v; if (v > MX[l]) MX[l] = v; }
      if (x < bx0[l]) bx0[l] = x; if (x > bx1[l]) bx1[l] = x; if (y < by0[l]) by0[l] = y; if (y > by1[l]) by1[l] = y;
    }
    const props = [];
    for (let l = 1; l <= n; l++) {
      const a = A[l]; if (!a) { props.push(null); continue; }
      const cx = SX[l] / a, cy = SY[l] / a;
      const mxx = SXX[l] / a - cx * cx + 1 / 12, myy = SYY[l] / a - cy * cy + 1 / 12, mxy = SXY[l] / a - cx * cy;
      const tr = mxx + myy, det = mxx * myy - mxy * mxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
      const l1 = tr / 2 + disc, l2 = Math.max(0, tr / 2 - disc);
      props.push({
        id: l, area: a, cx, cy, sum: S[l], mean: intensity ? S[l] / a : 0, max: intensity ? MX[l] : 0,
        ecc: l1 > 0 ? Math.sqrt(1 - l2 / l1) : 0, major: 4 * Math.sqrt(l1), minor: 4 * Math.sqrt(l2),
        bbox: [bx0[l], by0[l], bx1[l], by1[l]]
      });
    }
    return props;
  }

  // ------------------------------------------------- pixel classifier (random forest)
  const FEATURE_SIGMAS = [0.7, 1.6, 3.5, 5.0];
  function pixelFeatures(img, w, h) {
    // returns array of Float32Array feature planes (ilastik-like: smoothed intensity, gradient magnitude, LoG, local std)
    const f = [];
    const norm = new Float32Array(img.length);
    let mean = 0; for (let i = 0; i < img.length; i++) mean += img[i]; mean /= img.length;
    let sd = 0; for (let i = 0; i < img.length; i += 7) sd += (img[i] - mean) ** 2; sd = Math.sqrt(sd / (img.length / 7)) || 1;
    for (let i = 0; i < img.length; i++) norm[i] = (img[i] - mean) / sd;
    f.push(norm);
    for (const s of FEATURE_SIGMAS) {
      const g = gaussian(norm, w, h, s);
      f.push(g);
      const gm = new Float32Array(img.length), lg = new Float32Array(img.length);
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const gx = g[i + 1] - g[i - 1], gy = g[i + w] - g[i - w];
        gm[i] = Math.sqrt(gx * gx + gy * gy);
        lg[i] = (g[i + 1] + g[i - 1] + g[i + w] + g[i - w] - 4 * g[i]) * s * s;
      }
      f.push(gm, lg);
      f.push(localStd(norm, w, h, s).std);
    }
    return f;
  }
  function rfTrain(X, y, nFeat, opt) {
    opt = opt || {};
    const nTrees = opt.trees || 25, maxDepth = opt.depth || 10, minLeaf = opt.minLeaf || 3;
    const nClass = Math.max(...y) + 1;
    const mtry = Math.max(1, Math.round(Math.sqrt(nFeat)));
    let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const trees = [];
    const N = y.length;
    for (let t = 0; t < nTrees; t++) {
      const idx = new Int32Array(N); for (let i = 0; i < N; i++) idx[i] = Math.floor(rnd() * N);
      const nodes = []; // [feat, thr, left, right] or leaf: [-1, probClass1..]
      const build = (ids, depth) => {
        const counts = new Float64Array(nClass); for (const i of ids) counts[y[i]]++;
        const nodeId = nodes.length; nodes.push(null);
        const pure = counts.filter(c => c > 0).length <= 1;
        if (depth >= maxDepth || ids.length <= 2 * minLeaf || pure) { nodes[nodeId] = [-1, ...Array.from(counts, c => c / ids.length)]; return nodeId; }
        let best = null;
        for (let m = 0; m < mtry; m++) {
          const fi = Math.floor(rnd() * nFeat);
          for (let k = 0; k < 8; k++) {
            const a = X[ids[Math.floor(rnd() * ids.length)] * nFeat + fi], b = X[ids[Math.floor(rnd() * ids.length)] * nFeat + fi];
            const thr = (a + b) / 2;
            const cl = new Float64Array(nClass), cr = new Float64Array(nClass); let nl = 0, nr = 0;
            for (const i of ids) { if (X[i * nFeat + fi] <= thr) { cl[y[i]]++; nl++; } else { cr[y[i]]++; nr++; } }
            if (nl < minLeaf || nr < minLeaf) continue;
            let gl = 1, gr = 1; for (let c = 0; c < nClass; c++) { gl -= (cl[c] / nl) ** 2; gr -= (cr[c] / nr) ** 2; }
            const g = (nl * gl + nr * gr) / ids.length;
            if (!best || g < best.g) best = { g, fi, thr };
          }
        }
        if (!best) { nodes[nodeId] = [-1, ...Array.from(counts, c => c / ids.length)]; return nodeId; }
        const L = [], R = []; for (const i of ids) (X[i * nFeat + best.fi] <= best.thr ? L : R).push(i);
        const l = build(L, depth + 1), r = build(R, depth + 1);
        nodes[nodeId] = [best.fi, best.thr, l, r];
        return nodeId;
      };
      build(Array.from(idx), 0);
      trees.push(nodes);
    }
    return { trees, nClass, nFeat };
  }
  function rfPredictPlanes(model, planes, n, cls) {
    cls = cls || 1;
    const out = new Float32Array(n);
    const T = model.trees.length;
    for (let i = 0; i < n; i++) {
      let p = 0;
      for (let t = 0; t < T; t++) {
        const nodes = model.trees[t]; let k = 0;
        while (nodes[k][0] >= 0) k = planes[nodes[k][0]][i] <= nodes[k][1] ? nodes[k][2] : nodes[k][3];
        p += nodes[k][1 + cls] || 0;
      }
      out[i] = p / T;
    }
    return out;
  }
  /** Train from scribbles: samples = [{img:Float32Array,w,h, labels:Uint8Array (0 none, 1 cell, 2 background)}] */
  function trainPixelClassifier(samples, opt) {
    const X = [], y = [];
    let nFeat = 0;
    for (const s of samples) {
      const planes = pixelFeatures(s.img, s.w, s.h); nFeat = planes.length;
      const fg = [], bg = [];
      for (let i = 0; i < s.labels.length; i++) { if (s.labels[i] === 1) fg.push(i); else if (s.labels[i] === 2) bg.push(i); }
      const cap = 4000;
      const pick = (arr, cls) => { const stepv = Math.max(1, arr.length / cap); for (let k = 0; k < arr.length; k += stepv) { const i = arr[Math.floor(k)]; for (const p of planes) X.push(p[i]); y.push(cls); } };
      pick(fg, 1); pick(bg, 0);
    }
    if (!y.includes(0) || !y.includes(1)) throw new Error('Draw scribbles for BOTH classes (cells and background).');
    return rfTrain(Float32Array.from(X), y, nFeat, opt);
  }

  // ------------------------------------------------- analysis pipelines
  const DEFAULT_DEFINITION = {
    name: 'Basic Analyzer',
    unmix: { redInGreen: 8, greenInRed: 0 },   // percent
    phase: { enabled: true, method: 'phantast', sigma: 2.0, epsilon: 0.045, classifier: null, probThreshold: 0.5, closeRadius: 2, holeFill: 300, minArea: 150, adjustSize: 0, cpDiameter: 50, cpChannels: 'ph_red', cpCellprob: 0 },
    green: { enabled: true, method: 'tophat', radius: 25, threshold: 2.0, smoothing: 1.0, edgeSplit: false, splitSens: 5, holeFill: 30, adjustSize: 0, minArea: 30, maxArea: 5000, minMean: 0, maxMean: 1e9, maxEcc: 1.0 },
    red: { enabled: true, method: 'tophat', radius: 25, threshold: 2.0, smoothing: 1.0, edgeSplit: true, splitSens: 5, holeFill: 30, adjustSize: 0, minArea: 30, maxArea: 5000, minMean: 0, maxMean: 1e9, maxEcc: 1.0 },
    overlap: { enabled: true, minArea: 10 },
    cbc: { enabled: true, threshold: 2.0, minFrac: 0 }   // cell-by-cell: nucleus is caspase+ if its mean (background-corrected) green ≥ threshold
  };

  function calibrate(img, meta) {
    const s = meta && meta.scale ? meta.scale : 1, b = meta && meta.bias ? meta.bias : 0;
    const out = new Float32Array(img.data.length);
    for (let i = 0; i < out.length; i++) out[i] = img.data[i] / s - b;
    return out;
  }

  function segmentPhase(ph, w, h, p, px) {
    const pxArea = px * px;
    let mask;
    let score;
    if (p.method === 'classifier' && p.classifier) {
      const planes = pixelFeatures(ph, w, h);
      score = rfPredictPlanes(p.classifier, planes, w * h, 1);
      mask = threshold(score, p.probThreshold);
    } else {
      // PHANTAST local contrast (Jaccard et al. 2014): C = local std / local mean
      const { std, mean } = localStd(ph, w, h, p.sigma);
      score = new Float32Array(ph.length);
      for (let i = 0; i < ph.length; i++) score[i] = mean[i] > 1 ? std[i] / mean[i] : 0;
      mask = threshold(score, p.epsilon);
    }
    if (p.closeRadius > 0) mask = maskErode(maskDilate(mask, w, h, p.closeRadius), w, h, p.closeRadius);
    if (p.holeFill > 0) mask = fillHoles(mask, w, h, p.holeFill / pxArea);
    if (p.minArea > 0) mask = removeSmall(mask, w, h, p.minArea / pxArea);
    if (p.adjustSize > 0) mask = maskDilate(mask, w, h, p.adjustSize); else if (p.adjustSize < 0) mask = maskErode(mask, w, h, -p.adjustSize);
    let area = 0; for (let i = 0; i < mask.length; i++) area += mask[i];
    const { labels, n } = label(mask, w, h, 8);
    return { mask, labels, n, area, confluence: 100 * area / (w * h), score };
  }

  function segmentFluor(img, w, h, p, px) {
    const pxArea = px * px;
    const sm = p.smoothing > 0 ? gaussian(img, w, h, p.smoothing) : img;
    let bgsub;
    const rpx = Math.max(1, Math.round(p.radius / px));
    if (p.method === 'tophat') {
      const op = opening(sm, w, h, rpx);
      bgsub = new Float32Array(sm.length); for (let i = 0; i < sm.length; i++) bgsub[i] = sm[i] - op[i];
    } else if (p.method === 'adaptive') {
      // local background: smoothed rolling minimum (robust to objects)
      const bg = boxBlur(erode(sm, w, h, rpx), w, h, rpx);
      bgsub = new Float32Array(sm.length); for (let i = 0; i < sm.length; i++) bgsub[i] = sm[i] - bg[i];
    } else { bgsub = sm; }
    let mask = threshold(bgsub, p.threshold);
    if (p.holeFill > 0) mask = fillHoles(mask, w, h, p.holeFill / pxArea);
    let lab, n;
    if (p.edgeSplit) { lab = splitObjects(mask, w, h, p.splitSens, bgsub); }
    else lab = label(mask, w, h, 8).labels;
    if (p.adjustSize) lab = adjustLabels(lab, w, h, p.adjustSize);
    ({ labels: lab, n } = relabel(lab));
    // intensities measured on background-corrected (unsmoothed) image
    let meas = bgsub;
    if (p.smoothing > 0 && p.method !== 'fixed') {
      const diff = new Float32Array(img.length); for (let i = 0; i < img.length; i++) diff[i] = bgsub[i] + (img[i] - sm[i]); meas = diff;
    } else if (p.method === 'fixed') meas = img;
    let props = regionProps(lab, n, w, h, meas);
    const keep = new Int32Array(n + 1);
    let k = 0;
    const kept = [];
    for (const o of props) {
      if (!o) continue;
      const aum = o.area * pxArea;
      if (aum < p.minArea || aum > p.maxArea || o.mean < p.minMean || o.mean > p.maxMean || o.ecc > p.maxEcc) continue;
      keep[o.id] = ++k;
      o.id = k; o.areaUm = aum; o.intInt = o.sum * pxArea; kept.push(o);
    }
    for (let i = 0; i < lab.length; i++) lab[i] = keep[lab[i]];
    return { labels: lab, n: k, objects: kept, bgsub };
  }

  /** Full analysis of one image set. imgs: {Ph, C1, C2} each {width,height,data,meta}. */
  function analyzeImageSet(imgs, def, opt) {
    opt = opt || {};
    const any = imgs.Ph || imgs.C1 || imgs.C2;
    const w = any.width, h = any.height;
    const px = (any.meta && any.meta.pixelSize ? any.meta.pixelSize : 1.24) * ((any.meta && any.meta.fullWidth) ? any.meta.fullWidth / w : 1);
    const imgAreaMm2 = w * h * px * px / 1e6;
    const res = { metrics: {}, w, h, px, imgAreaMm2 };
    let G = imgs.C1 ? calibrate(imgs.C1, imgs.C1.meta) : null;
    let R = imgs.C2 ? calibrate(imgs.C2, imgs.C2.meta) : null;
    if (G && R && def.unmix) {
      const a = (def.unmix.redInGreen || 0) / 100, b = (def.unmix.greenInRed || 0) / 100;
      if (a || b) {
        const G2 = new Float32Array(G.length), R2 = new Float32Array(R.length);
        for (let i = 0; i < G.length; i++) { G2[i] = G[i] - a * R[i]; R2[i] = R[i] - b * G[i]; }
        G = G2; R = R2;
      }
    }
    const M = res.metrics;
    if (def.phase && def.phase.enabled && opt.phaseLabels) {
      // instance labels computed elsewhere (Cellpose); apply the area filter here
      const lab = opt.phaseLabels instanceof Int32Array ? opt.phaseLabels : Int32Array.from(opt.phaseLabels);
      let mx = 0; for (let i = 0; i < lab.length; i++) if (lab[i] > mx) mx = lab[i];
      const cnt = new Int32Array(mx + 1); for (let i = 0; i < lab.length; i++) cnt[lab[i]]++;
      const minPx = (def.phase.minArea || 0) / (px * px), remap = new Int32Array(mx + 1); let n = 0;
      for (let l = 1; l <= mx; l++) if (cnt[l] >= minPx) remap[l] = ++n;
      const mask = new Uint8Array(lab.length); let area = 0;
      for (let i = 0; i < lab.length; i++) { lab[i] = remap[lab[i]]; if (lab[i]) { mask[i] = 1; area++; } }
      M.phase_confluence = 100 * area / (w * h);
      M.phase_area = area * px * px;
      M.phase_count = n;
      M.phase_count_mm2 = n / imgAreaMm2;
      M.phase_avg_area = n ? area * px * px / n : 0;
      if (opt.keepMasks) res.phase = { mask, labels: lab };
      if (opt.keepObjects) { const props = regionProps(lab, n, w, h, null); res.phaseObjects = props.filter(Boolean).map(o => [+(o.area * px * px).toFixed(1), 0, 0, +o.ecc.toFixed(3)]); }
    } else if (def.phase && def.phase.enabled && imgs.Ph && def.phase.method !== 'cellpose') {
      const ph = toFloat(imgs.Ph.data);
      const s = segmentPhase(ph, w, h, def.phase, px);
      M.phase_confluence = s.confluence;
      M.phase_area = s.area * px * px;
      M.phase_count = s.n;
      if (opt.keepMasks) res.phase = { mask: s.mask, labels: s.labels, score: s.score };
    }
    const doCh = (key, img) => {
      const p = def[key];
      if (!p || !p.enabled || !img) return null;
      const s = segmentFluor(img, w, h, p, px);
      const objs = s.objects;
      let area = 0, intInt = 0, meanSum = 0;
      for (const o of objs) { area += o.areaUm; intInt += o.intInt; meanSum += o.mean; }
      M[key + '_count'] = objs.length;
      M[key + '_count_mm2'] = objs.length / imgAreaMm2;
      M[key + '_area'] = area;
      M[key + '_confluence'] = 100 * area / (imgAreaMm2 * 1e6);
      M[key + '_avg_area'] = objs.length ? area / objs.length : 0;
      M[key + '_mean_int'] = objs.length ? meanSum / objs.length : 0;
      M[key + '_total_int'] = intInt;
      M[key + '_avg_int_int'] = objs.length ? intInt / objs.length : 0;
      if (opt.keepMasks) res[key] = { labels: s.labels, objects: objs };
      return s;
    };
    const sg = doCh('green', G), sr = doCh('red', R);
    // ---- cell-by-cell: green signal inside every red nucleus, nucleus status, green objects with/without a nucleus
    if (sr && G) {
      const gimg = sg ? sg.bgsub : G;
      const n = sr.n, gsum = new Float64Array(n + 1), gin = new Float64Array(n + 1), cnt = new Float64Array(n + 1);
      const gHasNuc = sg ? new Uint8Array(sg.n + 1) : null;
      for (let i = 0; i < sr.labels.length; i++) {
        const l = sr.labels[i];
        if (l) { gsum[l] += gimg[i]; cnt[l]++; if (sg && sg.labels[i]) gin[l]++; }
        if (sg && l && sg.labels[i]) gHasNuc[sg.labels[i]] = 1;
      }
      const cb = def.cbc || { enabled: false };
      const thr = cb.threshold !== undefined ? cb.threshold : 2;
      let pos = 0, posA = 0, negA = 0, posR = 0, negR = 0;
      const posLab = opt.keepMasks ? new Int32Array(sr.labels.length) : null;
      const isPos = new Uint8Array(n + 1);
      for (const o of sr.objects) {
        const l = o.id; o.gmean = cnt[l] ? gsum[l] / cnt[l] : 0; o.gfrac = cnt[l] ? gin[l] / cnt[l] : 0;
        o.casp = o.gmean >= thr && o.gfrac >= (cb.minFrac || 0);
        if (o.casp) { pos++; posA += o.areaUm; posR += o.mean; isPos[l] = 1; } else { negA += o.areaUm; negR += o.mean; }
      }
      if (cb.enabled) {
        M.cbc_pos = pos;
        M.cbc_pct = n ? 100 * pos / n : 0;
        M.cbc_pos_area = pos ? posA / pos : null;
        M.cbc_neg_area = n - pos ? negA / (n - pos) : null;
        M.cbc_pos_rint = pos ? posR / pos : null;
        M.cbc_neg_rint = n - pos ? negR / (n - pos) : null;
        if (posLab) { for (let i = 0; i < sr.labels.length; i++) if (isPos[sr.labels[i]]) posLab[i] = sr.labels[i]; res.cbc = { labels: posLab }; }
      }
      if (sg) {
        let wn = 0; for (let l = 1; l <= sg.n; l++) wn += gHasNuc[l];
        M.green_with_nuc = wn; M.green_no_nuc = sg.n - wn;
        M.green_no_nuc_pct = sg.n ? 100 * (sg.n - wn) / sg.n : 0;
        for (const o of sg.objects) o.hasNuc = gHasNuc[o.id] ? 1 : 0;
      }
    }
    if (opt.keepObjects) {
      // per-object rows: red  = [area µm², mean red, integrated red, eccentricity, mean green in nucleus, fraction of nucleus covered by green objects]
      //                  green= [area µm², mean green, integrated green, eccentricity, overlaps a nucleus (0/1)]
      if (sr) res.redObjects = sr.objects.map(o => [+o.areaUm.toFixed(1), +o.mean.toFixed(3), +o.intInt.toFixed(1), +o.ecc.toFixed(3), +(o.gmean || 0).toFixed(3), +(o.gfrac || 0).toFixed(3)]);
      if (sg) res.greenObjects = sg.objects.map(o => [+o.areaUm.toFixed(1), +o.mean.toFixed(3), +o.intInt.toFixed(1), +o.ecc.toFixed(3), o.hasNuc || 0]);
    }
    if (def.overlap && def.overlap.enabled && sg && sr) {
      const inter = new Uint8Array(w * h);
      for (let i = 0; i < inter.length; i++) inter[i] = sg.labels[i] && sr.labels[i] ? 1 : 0;
      const cleaned = removeSmall(inter, w, h, Math.max(1, (def.overlap.minArea || 0) / (px * px)));
      const { labels, n } = label(cleaned, w, h, 8);
      let a = 0; for (let i = 0; i < cleaned.length; i++) a += cleaned[i];
      // red objects that contain any overlap pixel (double-positive cells)
      const redHit = new Uint8Array(sr.n + 1);
      for (let i = 0; i < cleaned.length; i++) if (cleaned[i]) redHit[sr.labels[i]] = 1;
      let rh = 0; for (let l = 1; l <= sr.n; l++) rh += redHit[l];
      M.overlap_count = n;
      M.overlap_count_mm2 = n / imgAreaMm2;
      M.overlap_area = a * px * px;
      M.overlap_confluence = 100 * a / (w * h);
      M.overlap_red_with_green = rh;
      M.overlap_pct_red = sr.n ? 100 * rh / sr.n : 0;
      if (opt.keepMasks) res.overlap = { labels };
    }
    return res;
  }

  const METRICS = [
    { key: 'phase_confluence', ch: 'Phase', name: 'Phase Object Confluence', unit: 'Percent' },
    { key: 'phase_area', ch: 'Phase', name: 'Phase Object Area', unit: 'µm²/Image' },
    { key: 'phase_count', ch: 'Phase', name: 'Phase Object Count', unit: '1/Image' },
    { key: 'phase_count_mm2', ch: 'Phase', name: 'Phase Object Count per mm²', unit: '1/mm²' },
    { key: 'phase_avg_area', ch: 'Phase', name: 'Phase Object Average Area', unit: 'µm²' },
  ];
  [['green', 'Green', 'GCU'], ['red', 'Red', 'RCU']].forEach(([k, C, U]) => {
    METRICS.push(
      { key: k + '_count', ch: C, name: C + ' Object Count', unit: '1/Image' },
      { key: k + '_count_mm2', ch: C, name: C + ' Object Count per mm²', unit: '1/mm²' },
      { key: k + '_area', ch: C, name: C + ' Object Area', unit: 'µm²/Image' },
      { key: k + '_confluence', ch: C, name: C + ' Object Confluence', unit: 'Percent' },
      { key: k + '_avg_area', ch: C, name: C + ' Object Average Area', unit: 'µm²' },
      { key: k + '_mean_int', ch: C, name: C + ' Mean Intensity', unit: U },
      { key: k + '_total_int', ch: C, name: C + ' Object Total Integrated Intensity', unit: U + ' × µm²/Image' },
      { key: k + '_avg_int_int', ch: C, name: C + ' Object Average Integrated Intensity', unit: U + ' × µm²' });
  });
  METRICS.push(
    { key: 'overlap_count', ch: 'Overlap', name: 'Overlap Object Count', unit: '1/Image' },
    { key: 'overlap_count_mm2', ch: 'Overlap', name: 'Overlap Object Count per mm²', unit: '1/mm²' },
    { key: 'overlap_area', ch: 'Overlap', name: 'Overlap Object Area', unit: 'µm²/Image' },
    { key: 'overlap_confluence', ch: 'Overlap', name: 'Overlap Object Confluence', unit: 'Percent' },
    { key: 'overlap_red_with_green', ch: 'Overlap', name: 'Red Objects with Green (double positive)', unit: '1/Image' },
    { key: 'overlap_pct_red', ch: 'Overlap', name: 'Double-positive % of Red Objects', unit: 'Percent' },
    { key: 'green_with_nuc', ch: 'Overlap', name: 'Green Objects on a Nucleus', unit: '1/Image' },
    { key: 'green_no_nuc', ch: 'Overlap', name: 'Green Objects without Nucleus', unit: '1/Image' },
    { key: 'green_no_nuc_pct', ch: 'Overlap', name: 'Green Objects without Nucleus (% of green)', unit: 'Percent' },
    { key: 'cbc_pct', ch: 'Cell-by-cell', name: 'Caspase+ Nuclei (% of nuclei)', unit: 'Percent' },
    { key: 'cbc_pos', ch: 'Cell-by-cell', name: 'Caspase+ Nuclei Count', unit: '1/Image' },
    { key: 'cbc_pos_area', ch: 'Cell-by-cell', name: 'Caspase+ Nuclei Mean Area', unit: 'µm²' },
    { key: 'cbc_neg_area', ch: 'Cell-by-cell', name: 'Caspase− Nuclei Mean Area', unit: 'µm²' },
    { key: 'cbc_pos_rint', ch: 'Cell-by-cell', name: 'Caspase+ Nuclei Mean Red Intensity', unit: 'RCU' },
    { key: 'cbc_neg_rint', ch: 'Cell-by-cell', name: 'Caspase− Nuclei Mean Red Intensity', unit: 'RCU' });

  // ------------------------------------------------- curve fitting (4PL)
  function fit4PL(xs, ys, cons) {
    // x = log10 concentration. y = bottom + (top-bottom)/(1+10^((logEC50-x)*hill)). cons: {top, bottom} to fix parameters.
    cons = cons || {};
    const n = xs.length;
    const nFree = 4 - (cons.top !== undefined && cons.top !== null ? 1 : 0) - (cons.bottom !== undefined && cons.bottom !== null ? 1 : 0);
    if (n < nFree + 1) return null;
    const ymin = Math.min(...ys), ymax = Math.max(...ys), span = Math.max(1e-9, ymax - ymin);
    const xmin = Math.min(...xs), xmax = Math.max(...xs), xmid = (xmin + xmax) / 2;
    const full = (q) => [cons.bottom ?? q[0], cons.top ?? q[1], q[2], q[3]];
    const f = (p, x) => p[0] + (p[1] - p[0]) / (1 + Math.pow(10, (p[2] - x) * p[3]));
    const sse = (q) => {
      const p = full(q);
      let pen = 0; // soft bounds keep the fit physically sensible
      if (p[2] < xmin - 2) pen += (xmin - 2 - p[2]) ** 2; if (p[2] > xmax + 2) pen += (p[2] - xmax - 2) ** 2;
      if (Math.abs(p[3]) > 10) pen += (Math.abs(p[3]) - 10) ** 2;
      const lo = ymin - span, hi = ymax + span;
      for (const v of [p[0], p[1]]) { if (v < lo) pen += ((lo - v) / span) ** 2; if (v > hi) pen += ((v - hi) / span) ** 2; }
      let s = 0; for (let i = 0; i < n; i++) { const r = ys[i] - f(p, xs[i]); s += r * r; }
      s += pen * span * span * n;
      return isFinite(s) ? s : 1e300;
    };
    let best = null;
    for (const hill of [1, -1, 3, -3]) {
      let simplex = [[ymin, ymax, xmid, hill]];
      const steps = [span * 0.2, span * 0.2, 0.5, 0.5 * Math.sign(hill)];
      for (let i = 0; i < 4; i++) { const p = simplex[0].slice(); p[i] += steps[i]; simplex.push(p); }
      let vals = simplex.map(sse);
      for (let it = 0; it < 4000; it++) {
        const ord = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
        simplex = ord.map(i => simplex[i]); vals = ord.map(i => vals[i]);
        if (Math.abs(vals[4] - vals[0]) < 1e-12 * (1 + Math.abs(vals[0]))) break;
        const c = [0, 0, 0, 0]; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) c[j] += simplex[i][j] / 4;
        const refl = c.map((v, j) => v + (v - simplex[4][j])); const fr = sse(refl);
        if (fr < vals[0]) { const exp = c.map((v, j) => v + 2 * (v - simplex[4][j])); const fe = sse(exp); if (fe < fr) { simplex[4] = exp; vals[4] = fe; } else { simplex[4] = refl; vals[4] = fr; } }
        else if (fr < vals[3]) { simplex[4] = refl; vals[4] = fr; }
        else {
          const con = c.map((v, j) => v + 0.5 * (simplex[4][j] - v)); const fc = sse(con);
          if (fc < vals[4]) { simplex[4] = con; vals[4] = fc; }
          else { for (let i = 1; i < 5; i++) { simplex[i] = simplex[i].map((v, j) => simplex[0][j] + 0.5 * (v - simplex[0][j])); vals[i] = sse(simplex[i]); } }
        }
      }
      if (!best || vals[0] < best.sse) best = { q: simplex[0], sse: vals[0] };
    }
    const p = full(best.q);
    let rss = 0; for (let i = 0; i < n; i++) rss += (ys[i] - f(p, xs[i])) ** 2;
    const mean = ys.reduce((a, b) => a + b, 0) / n;
    const sst = ys.reduce((a, b) => a + (b - mean) ** 2, 0);
    return { bottom: p[0], top: p[1], logEC50: p[2], EC50: Math.pow(10, p[2]), hill: p[3], r2: sst > 0 ? 1 - rss / sst : 0, f: (x) => f(p, x) };
  }

  return {
    decodeTiff, parseMeta, inflate, toFloat, gaussian, boxBlur, erode, dilate, opening, localStd, label, fillHoles, distanceTransform,
    watershed, splitObjects, regionProps, threshold, removeSmall, maskDilate, maskErode, calibrate,
    pixelFeatures, rfTrain, rfPredictPlanes, trainPixelClassifier,
    segmentPhase, segmentFluor, analyzeImageSet, DEFAULT_DEFINITION, METRICS, fit4PL
  };
}
if (typeof module !== 'undefined') module.exports = IncuCore;
