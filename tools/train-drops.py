"""Train the local warm-drop classifier using only procedural patches.

Run python tools/train-drops.py with NumPy, Pillow and Node installed.
Each supervision target belongs to a proposed region, not to a portrait.
"""
import json
import math
import os
from pathlib import Path
import re
import subprocess

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "studio/drop-model.js"
W, H = 64, 120
Y, X = np.mgrid[:H, :W]


def draw_sample(rng, positive, held):
    """A lobe crop spans 160 pixels per face width and includes a candidate."""
    u = rng.uniform
    x, y = int(u(13, 51)), int(u(7, 46))
    width, height = int(u(7, 27)), int(u(26, 79))
    height = min(height, H - y - 3)
    mask = Image.new("L", (W, H))
    pen = ImageDraw.Draw(mask)
    gold = np.array([u(165, 231), 0, 0])
    gold[1] = gold[0] - u(23, 68)
    # Weak chroma and low saturation occur together on small JPEG edges.
    low_contrast = gold[0] - gold[1] < 41
    gold[2] = gold[1] - u(28 if low_contrast else 38, 84)
    kind = int(rng.integers(6))
    if positive or kind == 5:
        # Stud, narrow or interrupted connector, and a sculpted lower drop.
        radius = max(2, int(min(width * u(0.17, 0.5), height * 0.18)))
        petals = 7 if held else int(rng.integers(4, 7))
        flower = []
        for i in range(2 * petals):
            a = i * math.pi / petals
            r = radius * (u(0.38, 0.75) if i % 2 else 1)
            flower.append((x + math.cos(a)*r, y + radius + math.sin(a)*r))
        pen.polygon(flower, fill=255)
        neck = min(height//2, int(max(radius*2 + 1, height*u(0.18, 0.47))))
        if rng.random() < 0.63:
            pen.line((x, y + radius, x, y + neck + 1), fill=255, width=int(u(1, 4)))
        # Independent silhouettes on the held-out split.
        profile = [0.3, 0.4, 1, 0.38, 0.61, 0.9, 0.52] if held else [
            u(0.16, 0.65), u(0.3, 0.94), u(0.35, 1), u(0.23, 0.92), 1, u(0.1, 0.91)]
        shape = []
        for sign in (-1, 1):
            indices = range(len(profile))
            for k in indices if sign < 0 else reversed(indices):
                shape.append((x + sign * profile[k] * width * 0.5 + u(-1.5, 1.5),
                              y + neck + (height-neck) * k / (len(profile)-1)))
        pen.polygon(shape, fill=255)
        # The same silhouette can occur along exposed skin between strands
        # of hair. Use hard negatives to avoid learning shape alone.
        tone = u(74, 182)
        color = gold if positive else np.array([tone+u(46, 68), tone, tone-u(9, 35)])
    else:
        # Include the same warm material on hair streaks and isolated bright
        # background objects, plus skin and ear folds overlapping dark hair.
        tone = u(66, 194)
        skin = np.array([tone + u(27, 70), tone, tone - u(15, 55)])
        color = skin if kind <= 1 else gold
        if kind in (0, 2):
            pen.ellipse((x-width//2, y, x+width//2, y+height), fill=255)
        elif kind in (1, 3):
            stride = max(1, height//5)
            pen.line([(x+int(u(-6, 6)), y+i*stride) for i in range(6)],
                     fill=255, width=int(u(2, 13)))
        else:
            side = int(u(6, 30))
            pen.rounded_rectangle((x-side//2, y, x+side//2, y+int(side*u(0.6, 1.6))),
                                  radius=3, fill=255)
    split = x+u(-25, 25) + u(-0.65, 0.65)*(Y-y)
    hair = np.array([44, 30, 24]) * u(0.33, 1.82)
    cheek = np.array([204, 151, 112]) * u(0.49, 1.12)
    background = np.where((X > split)[:, :, None], hair, cheek)
    material = color + np.sin(X*u(0.3, 1.2))[:, :, None]*u(1, 20)
    if (positive or kind == 5) and rng.random() < 0.65:
        material[:y+2*radius] *= u(0.73, 1.25)
    pixels = np.where((np.asarray(mask)>0)[:, :, None], material, background)
    pixels += rng.normal(0, u(0.1, 8), pixels.shape)
    return np.dstack((np.clip(pixels, 0, 255).astype(np.uint8), np.asarray(mask)))


# Extract features with the browser implementation. The fourth channel
# contains the proposed component. Only the trainer sees the labels.
EXTRACT = r"""
const {features,score,threshold}=require('./studio/drop-model.js');
const raw=require('node:fs').readFileSync(0);
const w=64,h=120,result=[];
for(let start=0;start<raw.length;start+=w*h*4){
  const pixels=[], data=new Uint8Array(w*h*3);
  let left=w,top=h,right=-1,bottom=-1;
  for(let p=0;p<w*h;p++){
    const i=start+4*p;
    for(let j=0;j<3;j++)data[3*p+j]=raw[i+j];
    if(!raw[i+3])continue;
    const x=p%w,y=Math.floor(p/w);
    left=Math.min(x,left);right=Math.max(x,right);
    top=Math.min(top,y);bottom=Math.max(bottom,y);
    pixels.push(p);
  }
  const view={w,h,data,unit:160,px:32,py:25},piece={pixels,left,top,right,bottom};
  result.push(process.argv[1]==='test' ? Number(score(view,piece)>=threshold): features(view,piece));
}
process.stdout.write(JSON.stringify(result));
"""


def samples(n, held=False):
    rng = np.random.default_rng(561502 if held else 76311)
    labels = np.arange(n) % 2
    values = []
    for start in range(0, n, 500):
        batch = b"".join(draw_sample(rng, label, held).tobytes()
                         for label in labels[start:start+500])
        run = subprocess.run(["node", "-e", EXTRACT, "test" if held else "train"],
                             cwd=ROOT, input=batch, stdout=subprocess.PIPE, check=True)
        values.extend(json.loads(run.stdout))
    return np.asarray(values), labels


def train(x, labels):
    rng = np.random.default_rng(1783)
    center, scale = x.mean(0), x.std(0).clip(1e-6)
    x = ((x-center)/scale).clip(-4, 4)
    # Binary cross-entropy with one hidden layer and momentum updates.
    a = rng.normal(0, 0.22, (x.shape[1], 12))
    b, c, d = np.zeros(12), rng.normal(0, 0.2, 12), np.zeros(1)
    params = [a, b, c, d]
    velocity = [np.zeros_like(p) for p in params]
    for _ in range(55):
        order = rng.permutation(len(labels))
        for i in range(0, len(labels), 64):
            ids = order[i:i+64]
            hidden = np.tanh(x[ids] @ a + b)
            err = (1/(1+np.exp(-(hidden @ c + d))) - labels[ids])/len(ids)
            delta = err[:, None]*c*(1-hidden**2)
            grads = [x[ids].T @ delta, delta.sum(0), hidden.T @ err, err.sum()]
            for j, g in enumerate(grads):
                velocity[j] = 0.88*velocity[j] + 0.06*g
                params[j] -= velocity[j]
    model = dict(center=center, scale=scale, hidden=a.T, bias=b, output=c, offset=d[0])
    return {k:np.round(v, 7).tolist() for k, v in model.items()}


if __name__ == "__main__":
    model = train(*samples(3600))
    encoded = json.dumps(model, separators=(",", ":"))
    source = TARGET.read_text(encoding="utf-8")
    revised, count = re.subn(r"  const learned = .*?;", "  const learned = " + encoded + ";", source)
    if count != 1:
        raise RuntimeError("Missing unique weight declaration")
    TARGET.write_text(revised, encoding="utf-8", newline="\n")
    predicted, labels = samples(1000, held=True)
    for label in [0, 1]:
        subset = predicted[labels == label]
        print(f"Class {label} had {subset.sum()} accepted masks out of {subset.size}")
