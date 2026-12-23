# Earring Try-On V2 design and verification

The editor places transparent jewelry layers on a fixed portrait. Photos, cutouts, facial landmarks, rendering and verification stay on the device. The page requests its own static files, including the [AI-generated portrait](./studio/assets/portrait.webp) and [sample collection](./studio/assets/collection.webp).

## Images and placement

- **Portrait.** The browser decodes the oriented image into opaque 8-bit sRGB pixels. That full grid is the immutable baseline. Portraits with transparency or more than 25,000,000 pixels are rejected. The preview uses at most 2,200 pixels on the long edge. Zoom, pan and screen size have no effect on export dimensions. Device memory and canvas limits may require a smaller input.
- **Product.** [Cutout tools](./studio/product.js) reduce the long edge to at most 1,800 pixels. Isolate one piece from a pair, sample the background and adjust removal strength. A smart selection removes or restores a connected region of similar colors at the chosen tolerance. Tap enclosed holes separately and refine with the brushes. Check both light and dark backdrops before setting the attachment point. Reflections and low-contrast edges need visual review.
- **Placement.** Tap the piercing or request an estimate. [Local JavaScript](./studio/placement.js) loads Google's approximately 230 KB MediaPipe BlazeFace Short Range model from this site on demand with an integrity check. Facial landmarks, including the points near the ear canals, guide estimates for up to two lobes on one prominent face. The model cannot locate a piercing directly. Hair, profiles, distant faces and group photos can produce missing or misplaced suggestions. Check each position by hand. The [model notice](./studio/assets/vision/NOTICE.txt) records the source and checksum. The weights ship under the [Apache 2.0 license](./studio/assets/vision/LICENSE.txt).
- **Scale.** Set the length from the stud to the bottom of the piece and mark a reference in the same plane as the ear. At 100% size, the drop in pixels is `reference pixels × earring mm / reference mm`. Perspective, camera angle and inaccurate measurements affect this estimate. Without calibration the size is approximate.
- **Storage.** The [jewelry box](./studio/box.js) saves up to 16 named cutouts, their anchors, scale ratios and optional lengths in IndexedDB on explicit request. Storage is specific to the browser and site origin. Portraits stay out of this database. Up to four comparison snapshots live in page memory and clear on portrait change or reload.

## Pixel guarantee

[Rendering](./studio/engine.js) starts from a copy of the baseline. It fills old jewelry strokes from nearby colors, then blends the transformed jewelry in linear light. Repair estimates hidden detail and can leave artifacts. Use a bare ear and omit repair for the smallest possible change area.

| Mask | Meaning |
| --- | --- |
| `A` | Combined 8-bit earring opacity after transforms, edge smoothing and the hide brush |
| `R` | All nonzero old jewelry repair strokes, including soft edges |
| `P` | User-painted protection |
| `Z` | Allowed zone, either painted or automatically bounded |

The only editable pixels are `M = (A > 0) ∪ R`. Fully hidden areas and transparent gaps stay unchanged unless explicitly painted for repair. A zone never adds editable pixels. Export fails if `M` intersects `P`, extends outside `Z`, or if `Z` covers the entire frame. With no manual zone, the app combines tight rectangles around each visible earring and one around all repair strokes. These bounds follow the edits. Paint an independent zone to guard against placement mistakes.

[Export verification](./studio/export.js) decodes the actual PNG and checks every pixel in strips. Dimensions must match. Every channel outside `M` must equal the baseline exactly, and every channel inside must equal the rendered value. Jewelry must contribute a change beyond the repaired image and at least one visible jewelry pixel must differ from the original. The gold difference view summarizes actual changes. A pass cannot judge realism, confirm an anatomical location or guarantee that another app will preserve the file.

## Independent audit

In the export dialog, generate and then download `earring-audit.zip`. Extract it privately outside the project. The [bundle generator](./studio/audit.js) writes all images at the same dimensions.

| File | Contents |
| --- | --- |
| `base.png` and `result.png` | Baseline and verified result pixels encoded as 8-bit sRGB RGB PNGs. Encoded file bytes may differ from the input and download. |
| `alpha.png` | Grayscale `A` with values from 0 to 255 |
| `zone.png` | Binary `Z` |
| `old.png` and `protect.png` | Optional binary `R` and `P` when present |
| `README.txt` | The exact verification command for these files |

Copy [verify_pixels.py](./verify_pixels.py) alongside the extracted files and run the command in `README.txt`. A complete example with both optional masks follows. Omit the corresponding flags when a mask is absent.

```sh
python -m pip install Pillow numpy
python verify_pixels.py --base base.png --result result.png --alpha alpha.png --zone zone.png --old old.png --protect protect.png
```

A pass returns exit code `0`, zero for both `changed_outside` and `max_channel_delta_outside`, and a positive `changed_on_earring`. Code `1` indicates changes outside the mask, `2` invalid inputs or masks, and `3` no visible jewelry change. The checker trusts the supplied masks. In overlapping repair and jewelry regions it cannot isolate the contribution of each layer.

## Acceptance checks

1. Run the [unit and browser tests](./README.md#tests). Verify undo, redo, assisted and manual placement, linked adjustments, comparison snapshots and two-point calibration.
2. Try transparent and plain-background product photos, a pair and a hollow hoop. Check that separate holes stay clear and restored details survive export. Confirm that a saved cutout survives refresh while the portrait and looks do not.
3. Test hide and repair separately. Confirm a protected overlap and an edit outside a manual zone both block export. Run the offline audit on a successful export and verify that a one-channel change outside the mask fails.
4. On a phone in WeChat, open the production link, select both photos, zoom, adjust and save. Check that a failed placement estimate still permits manual editing. Verify the original dimensions and compare the downloaded PNG before sharing.
