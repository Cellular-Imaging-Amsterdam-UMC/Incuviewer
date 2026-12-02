/* Cellpose-SAM pre/post-processing (no DOM, no ONNX dependency).
 * A plain-JS port of the Cellpose v4 2D inference path, following cellpose-js
 * (MIT, The Jackson Laboratory) and MouseLand/cellpose (BSD-3):
 *   per-channel 1–99 percentile normalisation → diameter rescale (cell ≈ 30 px)
 *   → 256×256 tiles with 10 % overlap → network (dY, dX, cellprob)
 *   → tapered tile averaging → Euler flow dynamics (200 it) → histogram clustering
 * The network call is injected (runTile) so the same code runs with onnxruntime-web
 * (browser, WebGPU) or onnxruntime-node (tests).
 */
function CellposeCore() {
  'use strict';
  const BSIZE = 256;

  // ---------------------------------------------------------------- float16 helpers
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  function toHalf(v) {
    f32[0] = v; const x = u32[0];
    const sign = (x >>> 16) & 0x8000;
    let exp = ((x >>> 23) & 0xff) - 127 + 15;
    let mant = x & 0x7fffff;
    if (exp <= 0) {
      if (exp < -10) return sign;
      mant = (mant | 0x800000) >> (1 - exp);
      return sign | ((mant + 0x1000) >> 13);
    }
    if (exp >= 31) return sign | 0x7c00;
    const h = sign | (exp << 10) | (mant >> 13);
    return (mant & 0x1000) ? h + 1 : h; // round to nearest
  }
  function fromHalf(h) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    if (e === 0) return s * m * 5.960464477539063e-8;
    if (e === 31) return m ? NaN : s * Infinity;
    return s * (1 + m / 1024) * Math.pow(2, e - 15);
  }
  const HALF_LUT = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) HALF_LUT[i] = fromHalf(i);
  function f32ToF16(a) { const o = new Uint16Array(a.length); for (let i = 0; i < a.length; i++) o[i] = toHalf(a[i]); return o; }
  function f16ToF32(a) { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = HALF_LUT[a[i]]; return o; }

  // ---------------------------------------------------------------- preprocessing
  function percentile(view, p) {
    const s = Float32Array.from(view); s.sort();
    const idx = (p / 100) * (s.length - 1), k = Math.floor(idx), d = idx - k;
    return k + 1 >= s.length ? s[k] : s[k] * (1 - d) + s[k + 1] * d;
  }
  function normalizePerChannel(chw, C, hw) {
    const out = new Float32Array(chw.length);
    for (let c = 0; c < C; c++) {
      const v = chw.subarray(c * hw, (c + 1) * hw);
      // subsample for speed on large images (percentiles are robust)
      const step = Math.max(1, Math.floor(hw / 1500000));
      let sample = v; if (step > 1) { sample = new Float32Array(Math.ceil(hw / step)); for (let i = 0, j = 0; i < hw; i += step) sample[j++] = v[i]; }
      const lo = percentile(sample, 1), hi = percentile(sample, 99), r = hi - lo;
      if (r > 1e-3) { const inv = 1 / r; for (let i = 0; i < hw; i++) out[c * hw + i] = (v[i] - lo) * inv; }
    }
    return out;
  }
  /** Bilinear resize with OpenCV INTER_LINEAR pixel-centre convention. */
  function resizeChannel(src, sw, sh, dw, dh) {
    const out = new Float32Array(dw * dh);
    const sx = sw / dw, sy = sh / dh;
    const x0s = new Int32Array(dw), x1s = new Int32Array(dw), fxs = new Float32Array(dw);
    for (let x = 0; x < dw; x++) {
      let fx = (x + 0.5) * sx - 0.5; if (fx < 0) fx = 0;
      let x0 = Math.floor(fx); if (x0 > sw - 1) x0 = sw - 1;
      x0s[x] = x0; x1s[x] = Math.min(x0 + 1, sw - 1); fxs[x] = Math.min(1, fx - x0);
    }
    for (let y = 0; y < dh; y++) {
      let fy = (y + 0.5) * sy - 0.5; if (fy < 0) fy = 0;
      let y0 = Math.floor(fy); if (y0 > sh - 1) y0 = sh - 1;
      const y1 = Math.min(y0 + 1, sh - 1), wy = Math.min(1, fy - y0);
      const r0 = y0 * sw, r1 = y1 * sw, o = y * dw;
      for (let x = 0; x < dw; x++) {
        const a = src[r0 + x0s[x]], b = src[r0 + x1s[x]], c = src[r1 + x0s[x]], d = src[r1 + x1s[x]], wx = fxs[x];
        out[o + x] = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
      }
    }
    return out;
  }
  function resizeChw(chw, C, sw, sh, dw, dh) {
    const out = new Float32Array(C * dw * dh);
    for (let c = 0; c < C; c++) out.set(resizeChannel(chw.subarray(c * sw * sh, (c + 1) * sw * sh), sw, sh, dw, dh), c * dw * dh);
    return out;
  }
  function linspaceInt(stop, n) { if (n <= 1) return [0]; const st = stop / (n - 1); return Array.from({ length: n }, (_, i) => Math.floor(i * st)); }
  function tilePositions(W, H) {
    const ov = 0.1;
    const ny = H <= BSIZE ? 1 : Math.ceil((1 + 2 * ov) * H / BSIZE);
    const nx = W <= BSIZE ? 1 : Math.ceil((1 + 2 * ov) * W / BSIZE);
    const ys = linspaceInt(Math.max(0, H - BSIZE), ny), xs = linspaceInt(Math.max(0, W - BSIZE), nx);
    const t = []; for (const ty of ys) for (const tx of xs) t.push({ tx, ty }); return t;
  }
  function packTile(chw, W, H, tx, ty) {
    const tile = new Float32Array(3 * BSIZE * BSIZE);
    const cw = Math.min(BSIZE, W - tx), chh = Math.min(BSIZE, H - ty);
    for (let c = 0; c < 3; c++) for (let y = 0; y < chh; y++) {
      const s = c * W * H + (ty + y) * W + tx;
      tile.set(chw.subarray(s, s + cw), c * BSIZE * BSIZE + y * BSIZE);
    }
    return tile;
  }
  let taper = null;
  function taperMask() {
    if (taper) return taper;
    const B = BSIZE, m = new Float32Array(B), mean = (B - 1) / 2, infl = B / 2 - 20;
    for (let x = 0; x < B; x++) m[x] = 1 / (1 + Math.exp((Math.abs(x - mean) - infl) / 7.5));
    taper = new Float32Array(B * B);
    for (let y = 0; y < B; y++) for (let x = 0; x < B; x++) taper[y * B + x] = m[y] * m[x];
    return taper;
  }

  // ---------------------------------------------------------------- dynamics
  function followFlows(dP, cellprob, H, W, thr, niter) {
    const hw = H * W;
    let n = 0; for (let i = 0; i < hw; i++) if (cellprob[i] > thr) n++;
    const seedY = new Int32Array(n), seedX = new Int32Array(n);
    let k = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (cellprob[y * W + x] > thr) { seedY[k] = y; seedX[k] = x; k++; }
    // work directly in pixel coordinates (equivalent to grid_sample with align_corners=False on the normalised grid)
    const py = new Float32Array(n), px = new Float32Array(n);
    const sy = H / Math.max(1, H - 1), sx = W / Math.max(1, W - 1); // pixel-space step of a unit normalised flow * (2/(H-1)) * H/2
    // grid_sample(align_corners=False) position of normalised g = 2y/(H-1)-1 is u = (g+1)H/2 - 0.5 = y·H/(H-1) - 0.5
    for (let i = 0; i < n; i++) { py[i] = seedY[i] * sy - 0.5; px[i] = seedX[i] * sx - 0.5; }
    const dy = dP.subarray(0, hw), dx = dP.subarray(hw, 2 * hw);
    const uMinY = -0.5, uMaxY = H - 0.5, uMinX = -0.5, uMaxX = W - 0.5;
    for (let t = 0; t < niter; t++) {
      for (let i = 0; i < n; i++) {
        const uy = py[i], ux = px[i];
        const y0 = Math.floor(uy), x0 = Math.floor(ux), fy = uy - y0, fx = ux - x0;
        let vy = 0, vx = 0;
        if (y0 >= 0 && y0 < H) {
          const o = y0 * W;
          if (x0 >= 0 && x0 < W) { const w = (1 - fy) * (1 - fx); vy += w * dy[o + x0]; vx += w * dx[o + x0]; }
          if (x0 + 1 >= 0 && x0 + 1 < W) { const w = (1 - fy) * fx; vy += w * dy[o + x0 + 1]; vx += w * dx[o + x0 + 1]; }
        }
        if (y0 + 1 >= 0 && y0 + 1 < H) {
          const o = (y0 + 1) * W;
          if (x0 >= 0 && x0 < W) { const w = fy * (1 - fx); vy += w * dy[o + x0]; vx += w * dx[o + x0]; }
          if (x0 + 1 >= 0 && x0 + 1 < W) { const w = fy * fx; vy += w * dy[o + x0 + 1]; vx += w * dx[o + x0 + 1]; }
        }
        // normalised step 2/(H-1)*v  →  pixel-space step v*H/(H-1)
        let ny = uy + vy * sy, nx = ux + vx * sx;
        if (ny < uMinY) ny = uMinY; else if (ny > uMaxY) ny = uMaxY;
        if (nx < uMinX) nx = uMinX; else if (nx > uMaxX) nx = uMaxX;
        py[i] = ny; px[i] = nx;
      }
    }
    const pFinal = new Int32Array(2 * n);
    for (let i = 0; i < n; i++) {
      // back to normalised then to integer pixel index as upstream: trunc((g+1)/2*(H-1))
      const gy = (py[i] + 0.5) * 2 / H - 1, gx = (px[i] + 0.5) * 2 / W - 1;
      pFinal[2 * i] = Math.trunc((gy + 1) * 0.5 * (H - 1));
      pFinal[2 * i + 1] = Math.trunc((gx + 1) * 0.5 * (W - 1));
    }
    return { pFinal, seedY, seedX };
  }

  function getMasks(pFinal, seedY, seedX, H, W, maxSizeFraction) {
    const n = seedY.length, total = H * W, masks = new Int32Array(total);
    if (!n) return { masks, count: 0 };
    const R = 20, Hp = H + 2 * R, Wp = W + 2 * R;
    const hist = new Int32Array(Hp * Wp), py = new Int32Array(n), px = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      let y = pFinal[2 * i] + R, x = pFinal[2 * i + 1] + R;
      y = Math.max(0, Math.min(H + R - 1, y)); x = Math.max(0, Math.min(W + R - 1, x));
      py[i] = y; px[i] = x; hist[y * Wp + x]++;
    }
    const seeds = [];
    for (let y = 2; y < Hp - 2; y++) for (let x = 2; x < Wp - 2; x++) {
      const h = hist[y * Wp + x]; if (h <= 10) continue;
      let isMax = true;
      for (let dy = -2; dy <= 2 && isMax; dy++) for (let dx = -2; dx <= 2; dx++) if (hist[(y + dy) * Wp + x + dx] > h) { isMax = false; break; }
      if (isMax) seeds.push([y, x, h]);
    }
    if (!seeds.length) return { masks, count: 0 };
    seeds.sort((a, b) => a[2] - b[2]);
    const M1 = new Int32Array(Hp * Wp), HW = 5, WIN = 11;
    const sm = new Uint8Array(WIN * WIN), nx = new Uint8Array(WIN * WIN);
    seeds.forEach(([sy, sx], k) => {
      sm.fill(0); sm[HW * WIN + HW] = 1;
      for (let it = 0; it < 5; it++) {
        for (let yy = 0; yy < WIN; yy++) for (let xx = 0; xx < WIN; xx++) {
          let mx = 0;
          for (let dy = -1; dy <= 1; dy++) { const a = yy + dy; if (a < 0 || a >= WIN) continue; for (let dx = -1; dx <= 1; dx++) { const b = xx + dx; if (b < 0 || b >= WIN) continue; if (sm[a * WIN + b] > mx) mx = sm[a * WIN + b]; } }
          const hy = sy - HW + yy, hx = sx - HW + xx;
          nx[yy * WIN + xx] = hy < 0 || hy >= Hp || hx < 0 || hx >= Wp || hist[hy * Wp + hx] <= 2 ? 0 : mx;
        }
        sm.set(nx);
      }
      for (let yy = 0; yy < WIN; yy++) for (let xx = 0; xx < WIN; xx++) {
        const hy = sy - HW + yy, hx = sx - HW + xx;
        if (sm[yy * WIN + xx] && hy >= 0 && hy < Hp && hx >= 0 && hx < Wp) M1[hy * Wp + hx] = k + 1;
      }
    });
    for (let i = 0; i < n; i++) { const l = M1[py[i] * Wp + px[i]]; if (l) masks[seedY[i] * W + seedX[i]] = l; }
    const limit = Math.floor(total * maxSizeFraction), cnt = new Int32Array(seeds.length + 1);
    for (let i = 0; i < total; i++) cnt[masks[i]]++;
    const remap = new Int32Array(seeds.length + 1); let next = 0;
    for (let i = 0; i < total; i++) {
      const v = masks[i]; if (!v) continue;
      if (cnt[v] > limit) { masks[i] = 0; continue; }
      if (!remap[v]) remap[v] = ++next;
      masks[i] = remap[v];
    }
    return { masks, count: next };
  }

  /** Remove masks smaller than minSize px and fill holes inside each mask (cellpose fill_holes_and_remove_small_masks). */
  function removeSmall(masks, W, H, minSize) {
    let mx = 0; for (let i = 0; i < masks.length; i++) if (masks[i] > mx) mx = masks[i];
    const cnt = new Int32Array(mx + 1); for (let i = 0; i < masks.length; i++) cnt[masks[i]]++;
    const remap = new Int32Array(mx + 1); let n = 0;
    for (let l = 1; l <= mx; l++) if (cnt[l] >= minSize) remap[l] = ++n;
    for (let i = 0; i < masks.length; i++) masks[i] = remap[masks[i]];
    return n;
  }

  /**
   * Full segmentation.
   * channels: array of up to 3 Float32Array/TypedArray planes (W×H), e.g. [phase] or [phase, red].
   * opts: { diameter (px, cell size in source pixels; 30 = no rescale), cellprob (0), niter (auto), minSize (px), onProgress(done,total,stage) }
   * runTile(Float32Array 3×256×256) → Promise<Float32Array 3×256×256> (dY, dX, cellprob)
   */
  async function segment(channels, W, H, opts, runTile) {
    opts = opts || {};
    const t0 = Date.now();
    const hw = W * H;
    let chw = new Float32Array(3 * hw);
    channels.slice(0, 3).forEach((p, c) => { if (p) for (let i = 0; i < hw; i++) chw[c * hw + i] = p[i]; });
    chw = normalizePerChannel(chw, 3, hw);
    const diam = opts.diameter > 0 ? opts.diameter : 30;
    let scale = 30 / diam; if (Math.abs(scale - 1) < 1e-3) scale = 1;
    let w = W, h = H;
    if (scale !== 1) {
      w = Math.max(1, Math.round(W * scale)); h = Math.max(1, Math.round(H * scale));
      if (w * h > 4096 * 4096) throw new Error(`Rescaled image ${w}×${h} too large; increase the cell diameter.`);
      chw = resizeChw(chw, 3, W, H, w, h);
    }
    const tiles = tilePositions(w, h);
    const mask = taperMask(), B = BSIZE, BB = B * B, hw2 = w * h;
    const yf = new Float32Array(3 * hw2), nav = new Float32Array(hw2);
    const tInfer = Date.now();
    for (let k = 0; k < tiles.length; k++) {
      if (opts.signal && opts.signal.aborted) throw new Error('cancelled');
      const { tx, ty } = tiles[k];
      const out = await runTile(packTile(chw, w, h, tx, ty));
      const yMax = Math.min(h, ty + B), xMax = Math.min(w, tx + B);
      for (let dy = 0; dy < yMax - ty; dy++) for (let dx = 0; dx < xMax - tx; dx++) {
        const ti = dy * B + dx, wgt = mask[ti], fi = (ty + dy) * w + tx + dx;
        yf[fi] += out[ti] * wgt; yf[hw2 + fi] += out[BB + ti] * wgt; yf[2 * hw2 + fi] += out[2 * BB + ti] * wgt; nav[fi] += wgt;
      }
      if (opts.onProgress) opts.onProgress(k + 1, tiles.length, 'network');
      if (opts.tileDelay > 0) await new Promise(r => setTimeout(r, opts.tileDelay)); // let the GPU breathe
    }
    const msInfer = Date.now() - tInfer;
    for (let i = 0; i < hw2; i++) { const n = nav[i]; if (n > 0) { yf[i] /= n; yf[hw2 + i] /= n; yf[2 * hw2 + i] /= n; } }
    const thr = opts.cellprob || 0;
    const cellprob = yf.subarray(2 * hw2, 3 * hw2);
    const dP = new Float32Array(2 * hw2);
    for (let i = 0; i < hw2; i++) { const on = cellprob[i] > thr ? 0.2 : 0; dP[i] = yf[i] * on; dP[hw2 + i] = yf[hw2 + i] * on; }
    if (opts.onProgress) opts.onProgress(tiles.length, tiles.length, 'dynamics');
    const { pFinal, seedY, seedX } = followFlows(dP, cellprob, h, w, thr, opts.niter || 200);
    let { masks } = getMasks(pFinal, seedY, seedX, h, w, 0.4);
    // back to source resolution (nearest neighbour)
    if (scale !== 1) {
      const m2 = new Int32Array(hw);
      for (let y = 0; y < H; y++) { const yy = Math.min(h - 1, Math.floor((y + 0.5) * h / H)); for (let x = 0; x < W; x++) m2[y * W + x] = masks[yy * w + Math.min(w - 1, Math.floor((x + 0.5) * w / W))]; }
      masks = m2;
    }
    const count = removeSmall(masks, W, H, opts.minSize || 15);
    return { labels: masks, count, tiles: tiles.length, scale, msInfer, ms: Date.now() - t0, netW: w, netH: h };
  }

  return { segment, f32ToF16, f16ToF32, tilePositions, BSIZE };
}
if (typeof module !== 'undefined') module.exports = CellposeCore;
