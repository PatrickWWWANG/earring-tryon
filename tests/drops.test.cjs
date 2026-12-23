'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../studio/removal.js');

// All dimensions except the clasp are relative to face width. Draw the star
// from vertices so its outline is independent of the detector's thresholds.
const star = Array.from({ length: 10 }, (_, i) => {
  const angle = i * Math.PI / 5 - Math.PI / 2;
  const radius = i % 2 ? 0.022 : 0.042;
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
});

function inStar(x, y) {
  if (Math.abs(x) > 0.042 || Math.abs(y) > 0.042) return false;
  let inside = false;
  for (let i = 0, j = 9; i < 10; j = i++) {
    const [ax, ay] = star[i], [bx, by] = star[j];
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
  }
  return inside;
}

function scene(face, clasp, drop = 0, compressed = false) {
  const width = face, height = Math.round(face * 0.85);
  const pin = { x: Math.floor(width * 0.64), y: Math.floor(face * 0.30) };
  const data = new Uint8ClampedArray(width * height * 4);
  const parts = new Uint8Array(width * height);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const u = (x - pin.x) / face, v = (y - pin.y) / face;
      // A soft cheek shadow leads into dark, slightly textured hair.
      const skin = Math.max(0, Math.min(1, (-0.014 - v - u * 0.16) / 0.036));
      const shade = 5 * Math.sin(x * 0.31 + y * 0.06) - 21 * skin * Math.exp(-120 * (u + 0.07) ** 2);
      let r = 34 + 166 * skin + shade, g = 25 + 114 * skin + shade, b = 22 + 76 * skin + shade;
      if (clasp) {
        const dy = v - drop;
        const head = u * u + (dy - 0.076) ** 2 <= 0.015 ** 2;
        const body = (u / 0.0375) ** 2 + ((dy - 0.158) / 0.073) ** 2 <= 1;
        const hole = (u / 0.019) ** 2 + ((dy - 0.158) / 0.041) ** 2 < 1;
        if (inStar(u, dy)) parts[p] = 1;
        else if (head || (body && !hole)) parts[p] = 3;
        else if (dy > 0 && dy < 0.07 && Math.abs(x - pin.x + (clasp % 2 ? 0 : 0.5)) < clasp / 2) {
          parts[p] = 2;
        }
        // Simulate a missing fine link and reduced chroma on a small face.
        if (compressed && parts[p] === 2) parts[p] = 0;
        if (parts[p]) {
          const tone = 13 * Math.sin(83 * u + 16 * dy) + 7 * Math.cos(95 * dy);
          r = 215 + tone;
          g = 158 + tone + 2 * Math.cos(100 * u);
          b = 93 + tone;
          if (compressed) {
            r = 184 + tone;
            g = 148 + tone;
            b = 116 + tone;
          }
        }
      }
      data[p * 4] = r;
      data[p * 4 + 1] = g;
      data[p * 4 + 2] = b;
      data[p * 4 + 3] = 255;
    }
  }
  return { image: { width, height, data }, parts, pin };
}

function marked(mask, x, y) {
  x -= mask.x;
  y -= mask.y;
  return x >= 0 && y >= 0 && x < mask.width && y < mask.height && mask.data[y * mask.width + x] > 0;
}

for (const [face, clasp, error] of [[320, 1, 0], [480, 2, 0.055], [720, 3, 0.095]]) {
  test(`Matte gold drop with a ${clasp}px clasp and a ${error} face-width lobe offset`, () => {
    const { image, parts, pin } = scene(face, clasp);
    const original = image.data.slice();
    const estimate = { x: pin.x + 0.007 * face, y: pin.y - error * face };
    const result = detect(image, [estimate], face);
    assert.ok(result, 'recover the drop below the estimated lobe');
    const { mask, pins } = result;
    assert.equal(pins.length, 1);
    assert.ok(pins[0] && Math.hypot(pins[0].x - pin.x, pins[0].y - pin.y) < 0.018 * face,
      'anchor the replacement to the star');
    const at = (x, y) => marked(mask, pin.x + Math.round(x * face), pin.y + Math.round(y * face));
    assert.ok(at(0, 0) && at(0, 0.046) && at(0, 0.076) && at(0, 0.217),
      'include the star, narrow clasp, head and bottom of the drop');
    assert.ok(!at(0, 0.14) && !at(0, 0.158) && !at(0, 0.178), 'preserve the opening');
    assert.ok(!at(0, -0.08) && !at(-0.045, -0.06), 'leave the cheek unmarked');
    assert.ok(mask.x >= pin.x - face * 0.055 && mask.x + mask.width <= pin.x + face * 0.055 &&
      mask.y >= pin.y - face * 0.055 && mask.y + mask.height <= pin.y + face * 0.245,
      'no distant face or hair pixels enter the repair mask');
    const total = [0, 0, 0, 0], found = [0, 0, 0, 0];
    for (let i = 0; i < parts.length; i++) {
      total[parts[i]]++;
      if (marked(mask, i % image.width, Math.floor(i / image.width))) found[parts[i]]++;
    }
    for (const [part, name] of [[1, 'star'], [2, 'clasp'], [3, 'pendant']]) {
      assert.ok(found[part] / total[part] > 0.85, 'cover the visible pixels of the ' + name);
    }
    assert.ok(found[0] < 0.15 * (found[1] + found[2] + found[3]), 'avoid erasing the surrounding hair');
    assert.deepEqual(image.data, original);
  });
}

test('A shadowed cheek and a distant ornament on the hair do not trigger repair', () => {
  for (const [clasp, drop] of [[0, 0], [2, 0.22]]) {
    const { image, pin } = scene(480, clasp, drop);
    assert.equal(detect(image, [pin], 480), null);
  }
});

test('Small faces retain a low-chroma drop even when the clasp vanishes', () => {
  for (const face of [108, 126, 158, 201]) {
    const { image, pin } = scene(face, 1, 0, true);
    const result = detect(image, [pin], face);
    assert.ok(result?.pins[0], 'attach to the upper ornament at width ' + face);
    const { pins, mask } = result;
    assert.ok(Math.hypot(pins[0].x - pin.x, pins[0].y - pin.y) < face * 0.02);
    assert.ok(marked(mask, pin.x, pin.y));
    assert.ok(marked(mask, pin.x, pin.y + Math.round(0.21 * face)));
    assert.ok(!marked(mask, pin.x, pin.y - Math.round(0.08 * face)));
    assert.equal(detect(scene(face, 0).image, [pin], face), null);
  }
});

test('A warm collar below a bare ear does not trigger automatic repair', () => {
  for (const face of [108, 201, 480]) {
    const { image, pin } = scene(face, 0);
    for (let y = pin.y; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (y < pin.y + 0.09 * face + Math.abs(x - pin.x) * 0.7) continue;
        const shade = 12 * Math.sin(x * 0.21 + y * 0.32);
        image.data.set([213 + shade, 163 + shade, 92 + shade, 255], 4 * (y * image.width + x));
      }
    }
    assert.equal(detect(image, [pin], face), null);
  }
});
