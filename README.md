# Earring Try-On V2

Try earrings on a portrait and save a verified, full-resolution PNG. The editor has a Simplified Chinese interface. It runs in the browser without an account, API key, or photo uploads. The demo portrait and sample earrings are AI-generated.

## Run locally

From the repository root, start a static server with Python 3.

```sh
python -m http.server 8080 --bind 127.0.0.1
```

Open [the editor](http://127.0.0.1:8080/). Local development needs no build step.

## Try a pair

1. Pick an opaque portrait up to 25 megapixels with a visible ear. Tap the piercing or request an on-device placement estimate. Drag each earring to correct the fit.
2. Choose a sample or import a product photo. Transparent PNGs and plain backgrounds work best. The product image is capped at 1,800 pixels on its longest side. Select one earring, refine its cutout with the smart region and brush tools, and mark the attachment point.
3. Add a second piece if needed. Adjust size, rotation, mirror direction, brightness and warmth. Link the pair for shared slider changes. To estimate physical scale, enter the earring length and mark both ends of a known reference near the ear.
4. Zoom in to hide parts behind hair or repair old jewelry. Paint a protected area or limit edits to a specific ear region for extra control. Hold the original view to compare.
5. Export, inspect the highlighted changes and save the PNG. In WeChat, try pressing and holding the finished image. Keep the downloaded PNG for exact pixel checks because other apps may re-encode saved or shared images.

Save up to 16 uploaded cutouts in the local jewelry box. They stay in this browser on this site until removed or site data is cleared. Compare up to four looks in memory for the current portrait. Switching portraits or refreshing clears the comparison list.

Only visible earring pixels and painted repair strokes may change relative to the browser-decoded portrait. The optional audit ZIP contains the **private portrait** and masks. Keep it outside the website. See [Design and verification](./DESIGN.md) for the pixel guarantee, limitations and independent checks.

## Deploy on EdgeOne Pages

Connect the GitHub repository, select `main` for production, keep the repository root as the project root and leave the framework preset unset. The [configuration](./edgeone.json) uses these settings.

| Setting | Value |
| --- | --- |
| Install command | `node --version` (no packages to install) |
| Build command | `node tools/build.cjs` |
| Output directory | `./dist` |

For direct upload, run `node tools/build.cjs` and zip the **contents** of `dist/` with `index.html` at the top level. The build copies only the listed public files and stops if it finds unexpected files in `dist/`. In that case, move the directory aside before rebuilding. Test the deployed HTTPS link inside WeChat before sharing.

## Tests

Run the JavaScript tests with Node.js 22 or later.

```sh
node --test tests/*.test.cjs
```

While the local server is running, open the [browser smoke test](http://127.0.0.1:8080/tests/browser.html) and look for `PASS`. The optional [offline checker](./verify_pixels.py) runs separately from the app.

```sh
python -m pip install Pillow numpy
python verify_pixels.py --self-test
```
