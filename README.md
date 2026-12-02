# IncuView – Incucyte archive viewer & analyzer

A zero-install, browser-based tool for teaching live-cell image analysis with
Incucyte S3/SX5 archives. Works on Windows, macOS and Linux.

## Start
1. Copy the `IncuView` folder anywhere (USB stick, shared drive, laptop).
2. Double-click `index.html` (Chrome, Edge, Firefox or Safari 16.4+).
3. Click **Open archive…** and select the archive folder (the one containing
   `EssenFiles` and the `.icarch` file). The browser may say it will "upload"
   files: nothing leaves the computer, the page only gets read access.

No internet connection, Python or admin rights are required (except for the one-time Cellpose model download, which is optional).

## What it does
| Tab | Purpose |
|---|---|
| 1 Plate | Plate layout from the `.PlateMap`, colour by compound / reagent / replicate group, per-well thumbnails at any scan |
| 2 Images | Phase + green + red composite, per-channel contrast / colour / gamma, calibrated GCU/RCU pixel read-out, spectral unmixing, time-lapse playback, image metadata, PNG export |
| 3 Analysis | Incucyte-"Basic Analyzer"-style definition with live preview on an image set: phase segmentation (PHANTAST local contrast, a trainable random-forest pixel classifier, **or Cellpose-SAM deep learning** for single cells), fluorescence objects (top-hat / adaptive / fixed threshold, edge split, hole fill, size adjust, area / intensity / eccentricity filters), red+green overlap |
| 4 Run | Apply the definition to selected scans × wells × images, in parallel web workers; save/load results (.json) |
| Experiment | What the data are: cells, drug, reagents, plate layout (with imaged wells), imaging set-up, channels and filters, scan timeline, archive folder structure, known unknowns |
| 6 Questions | Five guided practicals (cytostatic vs cytotoxic, potency vs time, apoptosis kinetics, nuclear condensation, robustness), with one-click graph set-ups, answer boxes and an exportable HTML report |
| 5 Graphs | Time plots, microplate graph, bar charts, histograms of object features, concentration-response with 4PL EC50/IC50 fit, user-defined ratio metrics, normalisation to a scan, CSV exports (Incucyte-style wide table, tidy long table, per-object table). Question tools: growth-rate inhibition (GR50, GRmax), EC50 over time, kinetics (onset, max rate), cell-by-cell scatter and violin plots by caspase status. **+ Add to report** pins any graph |

The Help tab inside the app has the student guide, algorithm descriptions and exercises.

## macOS notes
- **Browsers:** Chrome or Edge on macOS is the best-tested option and caches the Cellpose model. Safari 16.4+ is supported for viewing and analysis, but it has not been tested on a real Mac yet (see below).
- **Trackpad:** pinch to zoom, two-finger scroll to pan, drag to pan. On the keyboard: `+` / `−` zoom, `0` or `F` fits the image. Multi-select wells with ⌘-click or Shift-click.
- **Copied archives:** archives copied via exFAT/FAT USB sticks, network shares or zip files contain hidden `._*` and `__MACOSX` files. IncuView ignores them automatically.
- **Excel:** CSV exports include a UTF-8 BOM, so Excel for Mac shows µm², ± etc. correctly.
- **Cellpose:** works on Apple Silicon and recent Intel Macs with WebGPU (Chrome/Edge, or Safari 26+). If Safari refuses to store data for local `file://` pages, the model is kept only for the session; use “Load from file…” to avoid downloading it again.
- **If the archive won't open by double-click:** open the page from inside the browser instead (File → Open File…, then choose `index.html`).

## Performance / resource limits
Click **⚙ Performance** (top right) to make analysis lighter on the computer:
- **Presets:**
  - **Gentle** (¼ of the cores, a 300 ms pause after each image, small cache): use this while doing other work.
  - **Balanced** (½ of the cores): the default.
  - **Maximum speed**.
- **Manual settings:** CPU threads, the pause after each image, the image memory cache, and a Cellpose GPU throttle.
- Changes apply immediately, even during a run, and are remembered per browser.
- **Pause / Resume** in the Run tab stops a run temporarily without losing progress.

## Cellpose-SAM (optional deep-learning phase segmentation)
- Choose **Phase → Segmentation → Cellpose-SAM** in the Analysis tab. The model panel shows WebGPU status and has a download button with a progress bar (MB, %, speed, ETA). The download can be paused and resumed.
- The model (`cpsam_fp16.onnx`, 617 MB, from Hugging Face `jax-image-tools/cellpose-sam-onnx`) is stored in the browser's IndexedDB, so it is downloaded once per browser and works offline afterwards.
  For a classroom, download the file once and hand it out (USB stick or share). Students then use **Load from file…**, which needs no internet.
- It runs on the GPU through WebGPU with ONNX Runtime Web 1.26 (loaded from jsDelivr, so the first start needs internet). This needs a recent Chrome or Edge, or Safari 26+, and a GPU with 16-bit float support (`shader-f16`; most GPUs from 2018 or later).
  Without that it falls back to the CPU, which takes about 45 s per 256×256 tile, i.e. minutes per image.
- Speed on a GPU: roughly 0.3–1 s per tile. With the default 50 µm diameter, a 10× image is about 20 tiles, so roughly 5–20 s per image.
- Credits: Cellpose-SAM (Pachitariu, Rariden & Stringer 2025, BSD-3). The ONNX export and the reference JS port are by cellpose-js (The Jackson Laboratory, MIT). `js/cellpose-core.js` is a re-implementation of that pipeline.

## Files
```
index.html        app shell
css/app.css       styles
js/core.js        TIFF decoder + image processing + analysis (no DOM; also runs in workers / Node)
js/archive.js     archive indexing, plate-map parser
js/viewer.js      zoomable multi-channel image viewer with overlays and scribbles
js/plate.js       plate widget + worker pool
js/app.js         loading, Plate and Images tabs
js/analysis.js    analysis definition, classifier training, batch run
js/graphs.js      graphs and exports
js/cellpose-core.js  Cellpose pre/post-processing (normalise, rescale, tiles, flow dynamics, masks)
js/cellpose.js    Cellpose engine: model download/cache, ONNX Runtime Web worker, model panel
js/help.js        in-app guide
vendor/plotly.min.js  Plotly 2.35.2 (MIT), bundled for offline use
```

## Notes / limitations
- Incucyte's own analysis algorithms are proprietary; IncuView uses open, documented
  methods, so the numbers will be similar to the Incucyte software but not identical.
- The `.sdf` databases (SQL Server Compact) are not read; everything needed is in
  `ScanData` (images + embedded XML metadata) and `PlateMaps`.
- Top-hat uses a square structuring element (fast van Herk/Gil-Werman filter).
