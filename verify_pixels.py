"""Read-only pixel audit for the 8-bit RGB PNG try-on pipeline. Requires Pillow and NumPy."""

import argparse
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def read_png(source, mode):
    """Do not implicitly downsample 16-bit images, flatten alpha or normalize colors."""
    stream = source if isinstance(source, io.BytesIO) else Path(source).open("rb")
    with stream:
        header = stream.read(26)
        if (header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR"
                or header[24:26] != bytes((8, {"RGB": 2, "L": 0}[mode]))):
            raise ValueError(f"Expected an 8-bit {mode} PNG: {source}")
        stream.seek(0)
        with Image.open(stream) as image:
            if image.mode != mode or getattr(image, "is_animated", False):
                raise ValueError(f"Unexpected image mode or animation: {source}")
            image.load()
            if "transparency" in image.info or image.getexif().get(274, 1) != 1:
                raise ValueError(f"Unexpected transparency or EXIF orientation: {source}")
            metadata = tuple(image.info.get(k) for k in
                             ("icc_profile", "srgb", "gamma", "chromaticity"))
            return np.asarray(image), metadata


def audit(base, result, alpha, zone, old=None, protect=None):
    ref, ref_meta = read_png(base, "RGB")
    out, out_meta = read_png(result, "RGB")
    if ref.shape != out.shape or ref_meta != out_meta:
        raise ValueError("Image dimensions or color metadata differ")

    def mask(source, binary=True):
        arr, _ = read_png(source, "L")
        if arr.shape != ref.shape[:2]:
            raise ValueError("Mask dimensions differ from baseline")
        if binary and np.any((arr != 0) & (arr != 255)):
            raise ValueError("Binary masks must contain only 0 and 255")
        return arr > 0

    visible = mask(alpha, binary=False)
    region = mask(zone)
    if not visible.any() or region.all():
        raise ValueError("Empty earring or unrestricted edit zone")
    allowed = visible.copy()
    if old is not None:
        allowed |= mask(old)
    if np.any(allowed & ~region):
        raise ValueError("Edit mask extends outside the approved ear zone")
    if protect is not None and np.any(allowed & mask(protect)):
        raise ValueError("Edit mask intersects protected pixels")

    changed = np.any(ref != out, axis=2)
    outside = changed & ~allowed
    n = int(outside.sum())
    report = dict(mode="replace" if old is not None else "add",
                  width=ref.shape[1], height=ref.shape[0],
                  allowed_pixels=int(allowed.sum()),
                  changed_on_earring=int((changed & visible).sum()),
                  changed_inside=int(changed.sum()) - n, changed_outside=n,
                  outside_identical=(n == 0), max_channel_delta_outside=0)
    if n:
        y, x = divmod(int(outside.argmax()), ref.shape[1])
        report["first_outside_xy"] = [x, y]
        report["max_channel_delta_outside"] = int(
            np.abs(ref[outside].astype(np.int16) - out[outside]).max())
    return report


def self_test():
    """Synthetic test fixtures only. Encode each buffer, then audit the actual PNG data."""
    def png(arr):
        buf = io.BytesIO()
        Image.fromarray(arr).save(buf, format="PNG")
        buf.seek(0)
        return buf

    base = np.full((7, 8, 3), 80, dtype=np.uint8)
    zone = np.zeros(base.shape[:2], dtype=np.uint8)
    zone[1:6, 1:6] = 255
    alpha = np.zeros_like(zone)
    alpha[2, 2:5] = [255, 0, 96]
    old = np.zeros_like(zone)
    old[4, 2] = 255
    good = base.copy()
    good[2, 2] = [180, 110, 60]
    good[2, 4] = [118, 91, 72]

    def check(out, a=alpha, z=zone, **kwargs):
        return audit(png(base), png(out), png(a), png(z),
                     **{k: png(v) for k, v in kwargs.items()})

    def require(condition, label):
        if not condition:
            raise RuntimeError(f"Test failed: {label}")
        print(f"PASS  {label}")

    def reject(label, *args, **kwargs):
        try:
            check(*args, **kwargs)
        except ValueError:
            require(True, label)
            return
        require(False, label)

    r = check(good)
    require(r["outside_identical"] and r["changed_inside"] == 2, "opaque and soft edges")
    r = check(base)
    require(r["outside_identical"] and r["changed_on_earring"] == 0,
            "distinguish unchanged input from a visible edit")
    bad = good.copy()
    bad[0, 7, 1] += 1
    r = check(bad)
    require(r["changed_outside"] == r["max_channel_delta_outside"] == 1
            and r["first_outside_xy"] == [7, 0], "detect one channel off by one")
    hole = good.copy()
    hole[2, 3] = 0
    require(check(hole)["changed_outside"] == 1, "gap inside ear zone is protected")
    replaced = good.copy()
    replaced[4, 2] = 90
    require(check(replaced)["changed_outside"] == 1, "old jewelry edit in add mode fails")
    require(check(replaced, old=old)["outside_identical"], "approved replacement passes")
    reject("protected face overlap", good, protect=zone)
    reject("full image zone", good, z=np.full_like(zone, 255))
    reject("alpha spill outside ear zone", good, a=np.full_like(alpha, 1))
    reject("resized result", good[:-1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    for name in ("base", "result", "alpha", "zone", "old", "protect"):
        parser.add_argument("--" + name, type=Path)
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return 0
    if any(getattr(args, k) is None for k in ("base", "result", "alpha", "zone")):
        parser.error("Supply --base --result --alpha --zone or use --self-test")
    try:
        report = audit(args.base, args.result, args.alpha, args.zone, args.old, args.protect)
    except (ValueError, OSError, Image.DecompressionBombError) as exc:
        print(f"Invalid input: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(report, indent=2))
    if not report["outside_identical"]:
        return 1
    return 0 if report["changed_on_earring"] else 3


if __name__ == "__main__":
    sys.exit(main())
