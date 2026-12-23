"""Rebuild the small old-jewelry classifier with Python, NumPy, Pillow and Node.

Run python tools/train-removal.py from the repository. No network or private
photos are used. The final evaluation holds out different shapes and textures.
"""
import json
import os
from pathlib import Path
import subprocess

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "studio" / "old-model.js"
SIZE = 96
Y, X = np.mgrid[:SIZE, :SIZE]
ATLAS = Image.open(ROOT / "studio/assets/collection.webp").convert("RGBA")
TRAIN = [(131, 628, 406, 895), (1063, 554, 1466, 935)]
HOLDOUT = [(1145, 227, 1384, 470)]
SEED = 48321


def patch(rng, positive, held):
    """Render one synthetic lobe with a known foreground mask."""
    u = rng.uniform
    x, y = rng.integers([39, 31], [58, 50])
    tone = u(53, 202)
    skin = np.array([tone + u(13, 59), tone, tone - u(6, 46)])
    fold = np.exp(-((Y - u(13, 28) + u(-0.6, 0.6) * (X - x)) / u(2, 7)) ** 2)
    light = 1 + u(-0.4, 0.4) * (X - x) / SIZE + u(-0.4, 0.4) * (Y - y) / SIZE
    light -= u(0.04, 0.45) * fold
    background = np.clip(light[:, :, None] * skin, 0, 255)
    pic = Image.fromarray(background.astype(np.uint8))
    draw = ImageDraw.Draw(pic)
    # Clusters of loose hair, random orientation and occasional flyaways.
    side = rng.choice([-1, 1])
    for _ in range(rng.integers(0, 8)):
        start = int(x + side * u(12, 41))
        hair = int(u(10, 72))
        draw.line((start, 0, start + int(u(-9, 9)), SIZE),
                  (hair + 12, hair, hair - 6), int(u(1, 4)))
    alpha = Image.new("L", pic.size)
    if positive:
        diameter = int(u(7, 26))
        length = int(diameter * u(0.78, 1.21))
        if rng.random() < 0.55:
            boxes = HOLDOUT if held else TRAIN
            piece = ATLAS.crop(boxes[rng.integers(len(boxes))])
            piece = piece.resize((diameter, length), Image.Resampling.LANCZOS)
            piece = piece.rotate(int(u(-46, 46)), Image.Resampling.BICUBIC, expand=True)
            if not held and rng.random() < 0.4:
                pixels = np.asarray(piece.convert("RGB")).astype(float) * u(0.12, 0.51)
            else:
                shades = np.asarray(ImageOps.grayscale(piece)).astype(float) / 255
                base = np.array([u(0, 21), u(0, 26), u(1, 27)])
                pixels = base + shades[:, :, None] ** u(0.8, 3.8) * u(22, 103)
            item = Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8))
            corner = (x - item.width // 2, y - item.height // 2)
            alpha.paste(piece.getchannel("A"), corner)
            pic.paste(item, corner, piece.getchannel("A"))
        else:
            # Unseen polygons in the test split exercise non-catalog designs.
            mask = ImageDraw.Draw(alpha)
            rect = (x - diameter // 2, y - length // 2, x + diameter // 2, y + length // 2)
            if held:
                n = int(rng.integers(5, 9))
                mask.regular_polygon((int(x), int(y), diameter / 2), n, int(u(0, 90)), fill=255)
            else:
                mask.ellipse(rect, fill=255)
            tone = u(8, 70)
            spread = 9 if held else u(0.1, 12.0)
            ink = tuple(int(min(115, max(0, tone + c))) for c in rng.normal(0, spread, 3))
            pic.paste(ink, mask=alpha)
            if rng.random() < 0.7:
                a = int(x - diameter * 0.21)
                b = int(y - length * 0.18)
                shine = int(u(84, 240))
                draw.ellipse((a, b, a + diameter // 8, b + length // 8), (shine,) * 3)
    else:
        # Deliberately hard negatives near the expected piercing. Include
        # natural pigmentation, shadow boundaries, curls and skin highlights.
        kind = rng.integers(10)
        if kind < 6:
            r = int(u(2, 12))
            ry = int(r * u(0.6, 1.45))
            v = int(u(10, min(129, tone * 0.86)))
            color = (v + int(u(5, 46)), v, max(0, v - int(u(1, 27))))
            rect = (x - r, y - ry, x + r, y + ry)
            if held:
                draw.rounded_rectangle(rect, radius=r * 0.6, fill=color)
            else:
                draw.ellipse(rect, fill=color)
            if kind < 3:
                pic = pic.filter(ImageFilter.GaussianBlur(u(0.7, 2.2)))
        elif kind < 8:
            r = int(u(4, 17))
            draw.arc((x - r, y - r, x + r, y + r), 12, int(u(225, 360)),
                     (35, 26, 23), int(u(1, 7)))
        elif kind == 8:
            draw.ellipse((x - 2, y - 1, x + 2, y + 3), (43, 40, 39))
        else:
            draw.ellipse((x - 2, y - 2, x + 2, y + 2), (240, 226, 207))
    pic = pic.filter(ImageFilter.GaussianBlur(u(0, 0.95)))
    raw = np.asarray(pic).astype(float)
    raw *= rng.normal(1, 0.055, (1, 1, 3))
    raw += rng.normal(0, u(0.3, 5.5), raw.shape)
    return np.dstack((np.clip(raw, 0, 255).astype(np.uint8), np.asarray(alpha)))


# Keep training and browser features identical. The fourth byte is ground
# truth for overlap scoring alone. The production extractor reads RGB only.
EXTRACT = r"""
const fs = require('node:fs');
const { training, detect, baseline } = require('./studio/removal.js');
const input = fs.readFileSync(0);
const rows = [], stride = 96*96*4, point = { x:48, y:40 };
for (let p=0; p<input.length; p+=stride) {
  const data = input.subarray(p,p+stride);
  const base = {data,width:96,height:96};
  let size=0;
  for (let i=3; i<data.length; i+=4) if (data[i]>=128) size++;
  function overlap(pixels,w,x,y) {
    let shared=0;
    for (const i of pixels) {
      const k=(x + i%w + (y+Math.floor(i/w))*96)*4 + 3;
      if (data[k]>=128) shared++;
    }
    return shared/(size+pixels.length-shared);
  }
  if (process.argv[1]==='report') {
    // Pad beyond the lobe crop to the normal portrait aspect and scale.
    // All labeled foreground, candidate pixels and context are in the crop.
    const expanded=Buffer.alloc(96*168*4);
    data.copy(expanded);
    for (let row=96;row<168;row++) data.copy(expanded,row*96*4,95*96*4);
    function score(detector) {
      const result=detector({width:96,height:168,data:expanded},[point],200);
      if (!result) return -1;
      const {x,y,width,data} = result.mask;
      const cells=[];
      for (let i=0;i<data.length;i++) if(data[i]) cells.push(i);
      return overlap(cells,width,x,y);
    }
    rows.push([size>0,score(baseline),score(detect)]);
  } else {
    // Each positive/negative pair uses the same simulated face width.
    const {view,objects} = training(base,point,160+(Math.floor(p/stride/2)%8)*24);
    for (const object of objects) {
      const iou=overlap(object.pixels,view.w,view.x,view.y);
      if (iou>0.62 || iou<0.2) rows.push([Number(iou>0.62),...object.features]);
    }
  }
}
process.stdout.write(JSON.stringify(rows));
"""


def samples(seed, n, held=False):
    rng = np.random.default_rng(seed)
    rows = []
    for start in range(0, n, 384):
        raw = b"".join(patch(rng, i % 2 == 0, held).tobytes()
                       for i in range(start, min(start + 384, n)))
        out = subprocess.run(["node", "-e", EXTRACT, "report" if held else "train"],
                             input=raw, stdout=subprocess.PIPE, check=True, cwd=ROOT)
        rows.extend(json.loads(out.stdout))
    return np.array(rows, dtype=float)


def fit(rows):
    # A single hidden layer, binary cross-entropy, and mini-batch Adam.
    rng = np.random.default_rng(SEED)
    y, x = rows[:, :1], rows[:, 1:]
    center, scale = x.mean(0), x.std(0).clip(1e-5)
    x = ((x - center) / scale).clip(-4, 4)
    width = 14
    weights = [rng.normal(0, 0.22, (x.shape[1], width)), np.zeros(width),
               rng.normal(0, 0.21, (width, 1)), np.zeros(1)]
    first = [np.zeros_like(w) for w in weights]
    second = [np.zeros_like(w) for w in weights]
    step = 0
    for _ in range(65):
        order = rng.permutation(len(rows))
        for i in range(0, len(rows), 64):
            step += 1
            idx = order[i:i + 64]
            a, b, c, d = weights
            h = np.tanh(x[idx] @ a + b)
            error = (1 / (1 + np.exp(-(h @ c + d))) - y[idx]) / len(idx)
            delta = (error @ c.T) * (1 - h * h)
            gradients = [x[idx].T @ delta, delta.sum(0), h.T @ error, error.sum(0)]
            for j, grad in enumerate(gradients):
                first[j] = 0.9 * first[j] + 0.1 * grad
                second[j] = 0.999 * second[j] + 0.001 * grad ** 2
                m = first[j] / (1 - 0.9 ** step)
                v = second[j] / (1 - 0.999 ** step)
                weights[j] -= 0.006 * m / (np.sqrt(v) + 1e-8)
    a, b, c, d = weights
    print(f"Training components: {len(y)} including {int(y.sum())} labeled studs")
    return dict(center=center, scale=scale, hidden=a.T, bias=b, output=c.ravel(),
                offset=d[0], threshold=0.992)


def save(model):
    contents = ["// Generated by tools/train-removal.py from synthetic lobe patches.",
                "(function (root) {", "  'use strict';", "  const model = {"]
    for name, value in model.items():
        encoded = json.dumps(np.round(value, 7).tolist(), separators=(",", ":"))
        contents.append(f"    {name}:{encoded},")
    contents += ["  };", "  if (typeof module==='object' && module.exports) module.exports=model;",
                 "  else root.TryOldModel=Object.freeze(model);", "})(globalThis);", ""]
    OUTPUT.write_text("\n".join(contents), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    save(fit(samples(SEED, 4200)))
    report = samples(83117409, 2000, held=True)
    positive = report[:, 0] > 0
    print("Unseen synthetic patches, successful masks require IoU >= 0.5")
    for j, name in enumerate(["Color rules alone", "With classifier"], 1):
        hits = (report[positive, j] >= 0.5).sum()
        false = (report[~positive, j] >= 0).sum()
        print(f"{name}: {hits}/{positive.sum()} hits, {false}/{(~positive).sum()} false positives")
