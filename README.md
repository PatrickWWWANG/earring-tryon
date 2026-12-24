# Earring Try-On V2

Try earrings on a portrait and save a verified, full-resolution PNG. The editor has a Simplified Chinese interface. It runs in the browser without an account, API key, or photo uploads. The demo portrait and sample earrings are AI-generated.

## Run locally

From the repository root, start a static server with Python 3.

```sh
python -m http.server 8080 --bind 127.0.0.1
```

Open [the editor](http://127.0.0.1:8080/). Local development needs no build step.

## Automatic try-on

1. Pick a portrait and a product image in either order. Use an opaque portrait up to 25 megapixels with a visible ear. Use a clear product image with one prominent piece or pair. Transparent PNGs and plain backdrops take the fast path. For complex backgrounds the app can load a local AI model. The product is processed at up to 1,800 pixels on its longest side.
2. The editor locates the visible lobes, detects and repairs existing jewelry, extracts the new earring and adapts its angle, apparent width, brightness and color temperature to the portrait. A clearly separated pair can supply distinct pieces for each ear. Changing the product reuses the placement and repair. Multi-strand earrings hang close to vertical. Side lighting, color and highlights respond to the portrait while the source cutout stays unchanged. With automatic fitting enabled, a top-fastened hoop can pass behind a visible cheek and a dangling hook can hide its free end.
3. Hold the original view to compare. Save the verified PNG. In WeChat, try pressing and holding the finished image. Keep the downloaded PNG for exact pixel checks because other apps may re-encode saved or shared images.

### Local models

The editor can search overlapping crops, compensate for low contrast and retry rotated faces. It uses facial landmarks to estimate placement. Two lightweight classifiers help detect dark studs and dangling gold earrings. Local shape and color checks also look for reflective hoops, pearl studs and colored drops. The cutout editor uses U²-NetP for complex backgrounds. The first complex cutout loads about 20 MB of model and runtime files from this site. It requires a browser with module workers and WebAssembly SIMD. A timeout or a weak result leaves the manual editor available. No photo or face crop is sent to an inference service. See the [processing details](./DESIGN.md#images-and-placement) and [model notices](./studio/assets/segmentation/NOTICE.txt).

### Reviewing a cutout

On light, plain backgrounds the keyer distinguishes repeated openings in warm metal from isolated stones and highlights. For complex images, the local model refines the opacity of uncertain pixels at product resolution. The automatic path checks for aligned pairs, preserves nearby loose drops and suppresses detached props. If a pendant appears to be missing its top, the editor can retry once with a closer crop. The retry must retain the original subject and add a plausible mount. Workers run sequentially.

If the first result includes a display card or tray, the editor looks for two matching designs inside it. A strong match triggers a closer pass on one earring. That single piece can be worn on either side. To preserve different left and right designs, check the pair or crop the individual pieces manually. A rejected display without a usable alternative opens the manual workflow. For a flat lay with a separate prop, a distinctive central pair can be kept together.

Use the review action to inspect the result on a contrasting background. Erase unwanted regions, restore missing links or crop to one piece and run extraction again. Overlapping items, card holes, strong shadows and glass reflections can still cause errors. Transparent inputs skip the new subject filtering. No additional model download is needed.

After segmentation, the editor looks for a continuous trace between supported ends of broken chains. It rechecks edge opacity and removes color spill using the original product pixels. A long recovered link prompts review. Inspect the chain ends, the space between strands and the mounting point. See [product edge refinement](./DESIGN.md#product-edge-refinement) for the safeguards and mobile memory limits.

### Enhanced local repair

Standard removal runs automatically. If a repair mask exists, choose the enhancement button to run [LaMa](./studio/assets/lama/NOTICE.txt) on the device. Switch between standard and enhanced previews before saving. If detection misses a piece, paint it in the retouch panel first. Only the most recent enhanced patch stays in memory. Replacing a portrait or changing the removal mask may require another run.

The first enhancement loads about 70 MB over HTTPS, including the shared runtime. Use Wi-Fi if possible. The site never sends a portrait, crop or mask to a server. An unsupported device, a failed download, a timeout or cancellation leaves the standard result available. The model estimates hidden content. Inspect earlobe edges, overlapping strands and large occlusions before export.

The Help panel shows the estimated download, bytes saved on this device and an option to clear just the enhancement model. Clearing keeps the current preview and jewelry box. A later attempt reuses complete, verified files and restarts any unfinished file. Only missing, changed or corrupt files need to be fetched. This applies to the model package. The editor and its scripts still need to load.

The model cache is local to this site and browser. Opening the link in another app, switching domains or clearing site data can require another download. WeChat or the OS can evict data under storage pressure. If local storage is unavailable, enhancement can still run with temporary downloads. Keep separate backups of saved jewelry.

### Moving and zooming

- Drag the portrait to pan the entire preview at any zoom. Pinch to move and zoom around the midpoint. Recenter to restore the full view. These gestures leave export framing and history unchanged.
- Drag a visible earring to move just that piece. Use the position button in manual adjustments to tap a new piercing instead, or use the arrow keys when the canvas is focused. The old jewelry repair stays fixed to the original portrait.
- In retouch mode, one finger paints. Pan with two fingers or the hand control. Measurement and second-ear placement accept a tap on release.

### Optional adjustments

- If an ear cannot be located, tap the piercing. If background removal is uncertain, draw a box around one earring with a small margin, then run AI extraction on that area. Refine the selection or choose another photo if needed. Refine holes and edges, select a side or set the attachment point.
- Review the highlighted repair, disable automatic removal or restore a mistaken selection with the brush. Faint, dark, overlapping or partially hidden jewelry can be missed. Local repair estimates what was behind an object.
- Drag either earring or adjust size, rotation, mirror direction, brightness and warmth. Link a pair to change both sides. Calibrate scale with the length of the piece and a reference near the ear. Paint a protected area or limit edits to a specific ear region for extra control.

Compare up to four looks in memory for the current portrait. Switching portraits or refreshing clears the comparison list.

Only visible earring pixels and the active automatic or hand-painted repair area may change relative to the browser-decoded portrait. The optional audit ZIP contains the **private portrait** and masks. Keep it outside the website. See [Design and verification](./DESIGN.md) for the pixel guarantee, limitations and independent checks.

### Jewelry box and backups

Save up to 100 named cutouts in the jewelry box. Existing collections carry over at the same origin in the same browser profile. An embedded browser, an external browser and a different domain can each have a separate collection. There is no account or cloud copy.

1. Open the jewelry box. Where supported, request persistent storage to reduce automatic eviction. The browser decides whether to grant it. Clearing site data can still delete the collection. The usage and quota estimates apply to the whole site.
2. Export where the pieces are visible. On iPhone or in WeChat, tap the system share button if available and choose Save to Files. The original `.eryubox` download remains available. Switching from WeChat to Safari before exporting can show an empty collection.
3. If file handling is unavailable, use the album option. Long-press and save **every original PNG** in the set. The colored pattern carries your collection. Screenshots, cropping, and image messaging services that recompress photos can destroy the backup.
4. Before clearing any data, use the verification action to select the saved file or the complete set of images. This compares the saved bytes against the current export without writing to your collection. If verification fails, keep the originals in the jewelry box and try another method.
5. Transfer the backup privately. On the destination, choose the file or the album option. Images can be selected in batches in any order while the dialog stays open. Review the additions and duplicates, then confirm. A matching name, cutout and placement settings count as a duplicate. A different design with the same name stays separate. If the merged collection would exceed 100, no entries are added.

Backups require HTTPS or localhost. An unencrypted backup holds saved cropped product pixels (including transparent pixels), names, attachment points, scale ratios and optional lengths. Portraits, comparison frames and editing sessions are excluded. Keep the file private. Large collections can take substantial space on a phone.

## Deploy on EdgeOne Pages

Connect the GitHub repository, select `main` for production, keep the repository root as the project root and leave the framework preset unset. The [configuration](./edgeone.json) uses these settings.

| Setting | Value |
| --- | --- |
| Install command | `node --version` (no packages to install) |
| Build command | `node tools/build.cjs` |
| Output directory | `./dist` |

For direct upload, run `node tools/build.cjs` and zip the **contents** of `dist/` with `index.html` at the top level. The build versions script and stylesheet URLs by content, copies only the listed public files and stops if it finds unexpected files in `dist/`. In that case, move the directory aside before rebuilding. Test the deployed HTTPS link inside WeChat before sharing.

## Tests

Run the JavaScript tests with Node.js 22 or later. The [cutout tests](./tests/cutout.test.cjs) cover shaded filigree, colored stones and light backdrops. The [rendering tests](./tests/engine.test.cjs) compare fine chains and the resting preview against the exported pixels. The [drop tests](./tests/drops.test.cjs) cover small faces, broken links, muted gold, bare skin and objects away from the ear using generated pixels.

```sh
node --test tests/*.test.cjs
```

Install Python and Pillow for the WebP fixtures. The [catalog tests](./tests/catalog.test.cjs) render six built-in designs on nine simulated surfaces or lighting conditions. They score soft alpha intersection over union, the sum of the smaller opacities divided by the sum of the larger opacities at each pixel. A failed extraction or incorrect pair split scores zero. The [patterned background tests](./tests/segment-atlas.test.cjs) exercise the actual local model and require the result to pass automatic selection. The browser suite also compresses 18 catalog composites to JPEG.

The [placement tests](./tests/placement.test.cjs) transform one bundled portrait. The [repair tests](./tests/removal-range.test.cjs) generate local scenes with varied lighting, face widths and distractions. They check mask precision, coverage and attachment error. The [contact shadow tests](./tests/drop-boundary.test.cjs) check removal near intact skin and hollow jewelry. The [earlobe tests](./tests/lobe-contour.test.cjs) measure contour position, abrupt steps, blur and color error against known clean patches. They also check that two ears use independent curves and that a changed attachment invalidates an old preview. These controlled tests detect regressions. They cannot estimate accuracy on the population of real uploads.

While the local server is running, open the [browser smoke test](http://127.0.0.1:8080/tests/browser.html) and look for `PASS`. After building, run the [full browser test](http://127.0.0.1:8080/tests/browser.html?dist&ai&lama) for real segmentation and inpainting, cancellation, comparison and PNG verification. The optional [offline checker](./verify_pixels.py) runs separately from the app.

### Rebuilding model assets

Deployment uses the checked-in files directly. To reproduce the LaMa package, download the [pinned source export](https://huggingface.co/sirpibeyond/lama-web-onnx/resolve/06cc043e30b0e0afc94e631543aefdde9b4cacfe/lama_web_v3_256.onnx) into the ignored `private/` directory. Use Python 3.13, NumPy 2.1.3 and ONNX 1.18.0. The packer checks the source digest before loading it.

```sh
python tools/pack_lama.py private/lama_web_v3_256.onnx private/rebuilt
```

Compare the generated files with `studio/assets/lama/` before replacing any assets. The client pins the SHA-256 digest of the manifest in `studio/lama.js`. The [package tests](./tests/lama.test.cjs) validate the files, graph variants and runtime digest.

The [jewelry box browser test](http://127.0.0.1:8080/tests/box-browser.html?dist) runs against the build on localhost with a temporary database. It exercises legacy data, storage permission handling, backup integrity, share cancellation, photo sets, merge previews, rollback, concurrent writes and capacity. The mobile tests simulate WeChat and its share API. For a device check, use WeChat on an iPhone to save and verify a test collection through both Files and Photos, then import into a separate browser and compare. Keep the source collection intact.

```sh
python -m pip install Pillow numpy
python verify_pixels.py --self-test
```
