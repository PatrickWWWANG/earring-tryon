# Earring Try-On V2 design and verification

The editor places transparent jewelry layers on a fixed portrait. Photos, cutouts, facial landmarks, rendering and verification stay on the device. The page requests its own static files, including the [AI-generated portrait](./studio/assets/portrait.webp) and [sample collection](./studio/assets/collection.webp).

## Images and placement

- **Portrait.** The browser decodes the oriented image into opaque 8-bit sRGB pixels. That full grid is the immutable baseline. Portraits with transparency or more than 25,000,000 pixels are rejected. The preview uses at most 2,200 pixels on the long edge. Zoom, pan and screen size have no effect on export dimensions. Device memory and canvas limits may require a smaller input.
- **Product.** [Cutout tools](./studio/product.js) reduce the long edge to at most 1,800 pixels. On selection, the editor preserves existing transparency or estimates a solid or smoothly varying background. It filters small specks, separates side-by-side pieces, and estimates an attachment point on opaque material. On bright paper, the [matte estimator](./studio/cutout.js) uses nearby material colors to estimate fractional coverage, subtracts the paper contribution and discounts repeated neutral shadows inside warm filigree. Pale stones can resemble shaded paper. Supplied transparency takes precedence. Ambiguous cutouts block export until corrected or replaced. Manual edits reuse the automatic crop and selections. A smart selection removes or restores a connected region of similar colors at the chosen tolerance. Tap enclosed holes separately and refine with the brushes. Check both light and dark backdrops before setting the attachment point. Reflections and low-contrast edges need visual review.
- **Complex backgrounds.** When the edge colors vary too much for the simple path or no reliable cutout is found, [the segmentation module](./studio/segment.js) resizes a product thumbnail to 320 × 320 RGB. A disposable [worker](./studio/assets/segmentation/worker.js) runs U²-NetP through ONNX Runtime Web. Model and WebAssembly binaries are served locally and loaded on demand. A color-guided pass refines the soft mask at product resolution, keeping original RGB for manual restoration. On opaque products, original-resolution pixels that match supported metal colors can reconnect narrow links between two foreground anchors. Repeated background colors between supported strands can open gaps. The model detects salient objects. Other jewelry, cards, hands or a model wearing the product can distract it. Thin chains, reflections and hollow centers may need editing. Weak, empty and near-full masks can be rejected. The same inference can be requested manually. See the [distribution and license notes](./studio/assets/segmentation/NOTICE.txt).
- **Placement.** Portrait selection starts detection while the user can still choose a product. The latest portrait and a request token prevent late results from replacing a different portrait or manual placement. [Local JavaScript](./studio/placement.js) loads Google's approximately 230 KB MediaPipe BlazeFace Short Range model from this site on demand with an integrity check. Facial landmarks, including the points near the ear canals, guide estimates for up to two lobes on one prominent face. For a small face, one additional pass uses a closer crop of the preview. The editor checks the center, size and visible sides against the original estimate before using the refined landmarks. The model cannot locate a piercing directly. Hair, profiles, distant faces and group photos can produce missing or misplaced suggestions. Drag to correct the fit, or tap a piercing if detection fails. The [model notice](./studio/assets/vision/NOTICE.txt) records the source and checksum. The weights ship under the [Apache 2.0 license](./studio/assets/vision/LICENSE.txt).
- **Appearance.** [Fit estimation](./studio/fit.js) uses the pose inferred from landmarks, the attachment point and the product silhouette to rotate and foreshorten the piece in two dimensions. Brightness and color temperature use local samples and the product colors. Repeated runs of three or more separated strands give a size and gravity cue. A flared top uses the width of its stud for placement. For pale gold, lateral portrait samples help shade the hanging piece while reducing the effect on colored stones. The material adjustment runs on a copy and preserves alpha. Stored cutouts retain the original colors. Only the new jewelry is recolored. These estimates cannot reconstruct hidden surfaces, reflections or shadows from a single view. They can be disabled and fine-tuned independently.
- **Existing jewelry.** [Local detection](./studio/removal.js) searches near each lobe for bounded high-contrast components with material, color, shape and size evidence. Separate classifiers score [dark studs](./studio/old-model.js) and [gold drops](./studio/drop-model.js). For a drop, the detector groups nearby gold fragments, looking for a fastening, a narrow joint and a pendant. Small faces get a second search for muted colors when compression weakens the connector. The classifier uses shape, color, location and edge contrast. A confident match anchors the new piece at the fastening. Only the original fragments and their local edge refinements seed the repair. The grouping bridge is discarded to preserve openings. The resulting repair mask is editable. The user may inspect or disable that layer, erase mistakes or paint missing areas. A product change never modifies the repair. Shadows, hair, dark studs, clipped drops, strong reflections and background colors similar to jewelry can lead to omissions or false detections.
- **Scale.** Initial size uses face width and product aspect ratio. Set the length from the stud to the bottom of the piece and mark a reference in the same plane as the ear. At 100% size, the drop in pixels is `reference pixels × earring mm / reference mm`. Perspective, camera angle and inaccurate measurements affect this estimate. Without calibration the size is approximate.
- **Training.** Run `python tools/train-removal.py` for studs or `python tools/train-drops.py` for drops with NumPy, Pillow and Node.js installed. The [stud trainer](./tools/train-removal.py) uses synthetic patches and the bundled atlas. The [drop trainer](./tools/train-drops.py) generates silhouettes and distractors procedurally. Both evaluate simulated cases. Scores on proposed regions do not measure real-world end-to-end detection accuracy.
- **Storage.** The [jewelry box](./studio/box.js) saves up to 16 named cutouts, their anchors, scale ratios and optional lengths in IndexedDB on explicit request. Storage is specific to the browser and site origin. Portraits stay out of this database. Up to four comparison snapshots live in page memory and clear on portrait change or reload.

## Gesture handling

The [portrait view](./studio/tools.js) locks a gesture to the first contact. The [hit test](./studio/hit.js) projects the touch back into each piece, testing alpha and occlusion after perspective, mirroring, rotation and zoom. A small screen-space margin helps with tiny studs. A touch can move up to five CSS pixels before it counts as a drag. A second pointer cancels a tentative edit and takes over the viewport. The remaining finger pans until release. The aspect-fit transform and offsets affect only the preview.

Design references include [Apple gesture guidance](https://developer.apple.com/design/human-interface-guidelines/gestures), [Android movement tracking](https://developer.android.com/develop/ui/views/touch-and-input/gestures/movement), and the W3C guidance on [target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) and [alternatives to dragging](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html). The specific tolerance and pan bounds are editor design choices.

## Pixel guarantee

[Rendering](./studio/engine.js) starts from a copy of the baseline. It interpolates from neighboring pixels inside the active repair mask, smooths large repairs and borrows subtle texture from adjacent areas of similar color. For red JPEG fringes against nearly black hair, the fill can sample up to four pixels farther along an unmasked direction to avoid copying a color cast. This never enlarges the repair mask. It then blends the transformed jewelry in linear light. Strong reductions integrate projected texel areas with premultiplied color. At rest, the preview uses the same renderer on small, non-overlapping tiles. During drags and slider changes, for overlapping pieces or large tiles, a filtered canvas preview can differ slightly along translucent edges. Export always uses full portrait resolution. Repair estimates hidden detail and can leave artifacts. Use a bare ear and omit repair for the smallest possible change area.

| Mask | Meaning |
| --- | --- |
| `A` | Combined 8-bit earring opacity after transforms, edge smoothing and the hide brush |
| `R` | Automatic repair if enabled, plus additions and subtractions from the brush, including soft edges |
| `P` | User-painted protection |
| `Z` | Allowed zone, either painted or automatically bounded |

The only editable pixels are `M = (A > 0) ∪ R`. Fully hidden areas and transparent gaps stay unchanged unless covered by the active repair mask. A zone never adds editable pixels. Export fails if `M` intersects `P`, extends outside `Z`, or if `Z` covers the entire frame. With no manual zone, the app combines tight rectangles around each visible earring and one around the repair mask. These bounds follow the edits. Paint an independent zone to guard against placement mistakes.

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

1. Run the [unit and browser tests](./README.md#tests). Verify undo, redo, both upload orders, automatic and manual placement, linked adjustments, comparison snapshots and two-point calibration.
2. Try transparent, plain-background and textured product photos, a pair and a hollow hoop. Check that separate holes stay clear and restored details survive export. Confirm that a saved cutout survives refresh while the portrait and looks do not.
3. Check the browser test's side-by-side comparison of the original drop, replacement, disabled repair and bare-ear reference. Its known overlays measure behavior on controlled examples only. Test hide and repair separately. Confirm a protected overlap and an edit outside a manual zone both block export. Run the offline audit on a successful export and verify that a one-channel change outside the mask fails.
4. On a phone in WeChat, open the production link, select both photos, zoom, adjust and save. Check that a failed placement estimate still permits manual editing. Verify the original dimensions and compare the downloaded PNG before sharing.
