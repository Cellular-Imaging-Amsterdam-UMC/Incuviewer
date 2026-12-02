$('helpContent').innerHTML = `
<h1>IncuView: student guide</h1>
<p>IncuView opens an <b>Incucyte S3 / SX5 archive</b> (<code>.icarch</code> folder) directly in your browser. It follows the workflow of the
Incucyte software (Vessel View → Launch Analysis wizard → Graph Metrics), and every algorithm it uses is open and explained below.
Nothing is uploaded: the files are read locally.</p>

<h2>Workflow</h2>
<table>
<tr><th>Step</th><th>IncuView tab</th><th>Incucyte equivalent (user manual page)</th></tr>
<tr><td>1. Look at the plate layout and treatments</td><td>Plate</td><td>Plate Map Editor (p. 167), Vessel View (p. 89)</td></tr>
<tr><td>2. Browse images over time, adjust channels, spectral unmixing</td><td>Images</td><td>Vessel View, Image Channel popup, Spectral Unmixing (p. 97)</td></tr>
<tr><td>3. Pick a representative image set, define and preview segmentation</td><td>Analysis definition</td><td>Launch Analysis wizard: Image Set Selection, Analysis Definition (p. 115–122)</td></tr>
<tr><td>4. Apply the definition to scans and wells</td><td>Run analysis</td><td>Scan Times and Wells page (p. 123)</td></tr>
<tr><td>5. Graph, normalise, fit dose–response, export</td><td>Graphs &amp; export</td><td>Graph Metrics window, user-defined metrics, concentration response, Export Data (p. 138–162)</td></tr>
</table>

<h2>The archive format</h2>
<ul>
<li><code>EssenFiles/ScanData/YYMM/DD/HHMM/&lt;vessel&gt;/&lt;well&gt;-&lt;image&gt;-&lt;channel&gt;.tif</code>: one folder per scan time.
Channels: <code>Ph</code> = HD phase (8-bit), <code>C1</code> = green, <code>C2</code> = red fluorescence (16-bit, 12 bits used).</li>
<li>Each TIFF is tiled, deflate-compressed and holds a 7-level image pyramid (full resolution plus 6 reduced levels used for fast thumbnails), together with an embedded XML block (<code>&lt;ImageInfo&gt;</code>) giving exposure, objective, pixel size, focus, temperature and the <b>ConversionScale</b>.</li>
<li><b>Calibrated units</b>: fluorescence values are shown as <i>GCU</i> (green calibrated units) and <i>RCU</i> (red) = raw counts / ConversionScale. These units allow comparison between instruments and experiments.</li>
<li><code>EssenFiles/PlateMaps/*.PlateMap</code>: XML plate map (cell type, seeding density, compounds with concentration, reagents).</li>
<li><code>*.sdf</code> files are the instrument's SQL Server Compact databases (scan schedule, original analysis jobs). IncuView does not need them.</li>
</ul>

<h2>Fluorescence segmentation (Basic Analyzer-style)</h2>
<ol>
<li><b>Calibrate</b> to GCU/RCU and apply <b>spectral unmixing</b>: G′ = G − a·R and R′ = R − b·G. NucLight Red bleeds about 8 % into the green channel; without unmixing every red nucleus would look slightly "green-positive".</li>
<li><b>Pre-smoothing</b>: Gaussian blur (σ in pixels) to suppress camera noise.</li>
<li><b>Background removal</b>:
 <ul><li><i>Top-Hat</i>: subtract a morphological opening (rolling minimum, then maximum) with the given radius. This removes uneven background that is wider than the radius. Choose a radius bigger than the largest object (nuclei here are about 10–15 µm across, so use 20–30 µm).</li>
 <li><i>Adaptive</i>: subtract a smoothed local minimum (local background estimate).</li>
 <li><i>Fixed</i>: no background removal.</li></ul></li>
<li><b>Threshold</b>: pixels above the threshold (GCU/RCU above background) form the mask.</li>
<li><b>Edge split</b>: separates touching objects with a marker-controlled watershed on the distance transform (plus the intensity). Higher sensitivity gives more splits.</li>
<li><b>Cleanup</b>: hole fill (holes smaller than this area are filled) and adjust size (grow or shrink objects by n pixels).</li>
<li><b>Filters</b>: remove objects outside the area, mean intensity or eccentricity limits (eccentricity: 0 = circle, 1 = line).</li>
</ol>
<p><b>Overlap</b>: the pixels that are in both the red and the green mask. "Double-positive % of red objects" is the fraction of red nuclei that touch green signal, for example apoptotic (caspase-3/7 positive) cells among all NucLight-labelled cells.</p>

<h2>Phase (label-free) segmentation</h2>
<p>Incucyte's confluence algorithm is proprietary. IncuView provides three open alternatives:</p>
<ul>
<li><b>Local contrast (PHANTAST)</b>, Jaccard et al., <i>Biotechnol. Bioeng.</i> 2014. Cells create texture in phase contrast, while the background is flat. The algorithm computes the local contrast C = local std / local mean within a Gaussian window σ, then sets mask = C &gt; ε. This is followed by closing, hole filling and removal of small objects. Lower ε (or larger σ) includes more of the faint, flat cell bodies.</li>
<li><b>Trained pixel classifier</b>: the same idea as ilastik / Weka Trainable Segmentation. You paint a few strokes of "cell" and "background" on one or more images. A random forest is then trained on per-pixel features: Gaussian-smoothed intensity, gradient magnitude, Laplacian of Gaussian and local standard deviation, each at 4 scales. The forest predicts a cell probability for every pixel. Paint tricky areas (flat cells, debris, halos) and retrain. The trained model is saved inside the analysis definition.</li>

<li><b>Cellpose-SAM</b> (deep learning; Pachitariu, Rariden &amp; Stringer 2025). This is a generalist model: a SAM ViT-L image encoder trained to predict, for every pixel, a "flow" pointing to the centre of its cell plus a cell probability. The pixels are then moved along the flows, and pixels that end up at the same centre form one cell. This gives <i>individual cells</i> (instance segmentation), not just a confluence mask, so you also get a real phase cell count and per-cell areas.
 <ul>
 <li>It runs inside your browser on the GPU (WebGPU, via ONNX Runtime Web). The 617 MB model is downloaded once and kept in browser storage, so after that it works offline. In a classroom, one person can share <code>cpsam_fp16.onnx</code> on a USB stick, and the others use "Load from file…".</li>
 <li><b>Cell diameter</b>: the image is rescaled so a typical cell is about 30 px wide. Smaller values mean more upscaling, more tiles and slower runs.</li>
 <li><b>Network input</b>: phase alone, or phase plus the nuclear (red) channel. Nuclei help separate touching cells.</li>
 <li><b>Cell probability threshold</b>: lower values (e.g. −2) give larger and more numerous cells; higher values give fewer, more confident cells.</li>
 <li>Speed: about 0.3–1 s per 256×256 tile on a laptop GPU, so roughly 5–30 s per image. Without WebGPU it falls back to the CPU and is very slow.</li>
 </ul></li>
</ul>
<p><b>Comparing methods</b> is a good exercise. PHANTAST and the classifier measure covered area; Cellpose segments cells. Compare the Cellpose cell count with the red-nuclei count: in dense monolayers, how do they differ, and why?</p>
<p>Other open tools: <a href="https://www.cellpose.org" target="_blank">Cellpose</a> (Python/GUI, can be fine-tuned on your own images),
<a href="https://sartorius-research.github.io/LIVECell/" target="_blank">LIVECell</a> (a large annotated dataset of Incucyte phase images), <a href="https://www.ilastik.org" target="_blank">ilastik</a>, and StarDist (nuclei).</p>

<h2>Metrics</h2>
<table>
<tr><th>Metric</th><th>Definition</th></tr>
<tr><td>Phase Object Confluence (%)</td><td>Area of the phase mask / image area × 100</td></tr>
<tr><td>Object Count (1/image, 1/mm²)</td><td>Number of objects after filtering. Per mm² uses the image area (10×: 1408×1040 px × 1.244 µm ≈ 2.27 mm²)</td></tr>
<tr><td>Object Area (µm²/image), Confluence (%)</td><td>Summed object area, absolute or as a percentage of the image</td></tr>
<tr><td>Mean Intensity (GCU/RCU)</td><td>Average of the objects' mean background-corrected intensities</td></tr>
<tr><td>Total Integrated Intensity</td><td>Sum over objects of (mean intensity × area): GCU × µm² per image</td></tr>
<tr><td>Overlap count / area</td><td>Connected regions in red ∩ green</td></tr>
</table>
<p>Per-well values are the average over the images (fields) of that well. Replicate groups are wells with identical plate-map contents, shown as mean ± SEM (or SD).
User-defined metrics divide one metric by another (for example Green Count / Red Count × 100 = % apoptotic). Normalising to a scan (for example the first one) corrects for differences in seeding density (manual p. 139).</p>

<h2>About this example archive</h2>
<p>HT-1080 NucLight Red cells (red nuclei), Incucyte Caspase-3/7 Green reagent (green = apoptosis), camptothecin dose series (1000 nM to 1.37 nM, 3-fold dilutions, rows A–G) and DMSO control (row H), columns 5–7. Imaged at 10× with phase, green and red. This archive contains 6 scans over 24 h.</p>
<p><b>Suggested exercises</b></p>
<ol>
<li>Compare A5 (1 µM) and H5 (DMSO) over time in the Images tab. What happens to cell morphology, to the red count and to the green signal?</li>
<li>Set spectral unmixing to 0 %, then to 8 %, and hover over a red nucleus. How does its green value change? What happens to the overlap count?</li>
<li>Build an analysis that counts red nuclei (with edge split) and green apoptotic objects. Check it on a dense control image and on a sparse treated image.</li>
<li>Plot Red Object Count over time per concentration. Make a user metric Overlap count / Red count × 100 and plot it.</li>
<li>Make a concentration-response curve of red count at the last scan (or AUC) and report the IC50 with its Hill slope.</li>
<li>Train the phase pixel classifier and compare its confluence with the PHANTAST result on the same images.</li>
</ol>

<h2>Technical notes</h2>
<ul>
<li>Runs in current Chrome, Edge, Firefox and Safari (16.4+) on Windows, macOS and Linux. Just open <code>index.html</code>. No installation or internet connection is needed.</li>
<li>Batch analysis runs in parallel web workers (one per CPU core minus one). A full run of this archive (288 image sets) takes about 1–3 minutes.</li>
<li>Results (.json) contain the definition, the plate map and all metrics, so they can be reopened without the images (Run tab → Load results).</li>
<li>Top-hat uses a square structuring element (fast van Herk/Gil-Werman filter). Its results differ slightly from a disk.</li>
</ul>
`;
