'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = fs.realpathSync(path.resolve(__dirname, '..'));
const output = path.join(root, 'dist');

// Include only public assets. Never copy a directory or infer inputs from extensions.
const publicFiles = [
  'index.html',
  'studio/style.css',
  'studio/app.js',
  'studio/hit.js',
  'studio/fit.js',
  'studio/old-model.js',
  'studio/drop-model.js',
  'studio/hoop.js',
  'studio/links.js',
  'studio/trimap.js',
  'studio/fringe.js',
  'studio/segment.js',
  'studio/lama-store.js',
  'studio/lama-assets.js',
  'studio/lama.js',
  'studio/assets/lama/worker.js',
  'studio/assets/lama/NOTICE.txt',
  'studio/assets/lama/LICENSE.txt',
  'studio/assets/lama/manifest.json',
  ...['encode', 'block', 'decode'].flatMap(stage =>
    [160, 256].map(side => 'studio/assets/lama/' + stage + '-' + side + '.onnx')),
  'studio/assets/lama/encode.bin',
  'studio/assets/lama/decode.bin',
  ...Array.from({length: 6}, (_, i) => 'studio/assets/lama/block-' + i + '.bin'),
  'studio/assets/segmentation/worker.js',
  'studio/assets/segmentation/ort.wasm.bundle.min.js',
  'studio/assets/segmentation/ort-wasm-simd-threaded.wasm',
  'studio/assets/segmentation/u2netp.onnx',
  'studio/assets/segmentation/NOTICE.txt',
  'studio/assets/segmentation/LICENSE-ONNX-RUNTIME.txt',
  'studio/assets/segmentation/LICENSE-U2NET.txt',
  'studio/assets/segmentation/LICENSE-REMBG.txt',
  'studio/assets/segmentation/ThirdPartyNotices.txt',
  'studio/placement.js',
  'studio/removal.js',
  'studio/audit.js',
  'studio/box-backup.js',
  'studio/box-photo.js',
  'studio/box-transfer.js',
  'studio/box-store.js',
  'studio/box.js',
  'studio/assets/vision/blaze_face_short_range.tflite',
  'studio/assets/vision/LICENSE.txt',
  'studio/assets/vision/NOTICE.txt',
  'studio/cutout.js',
  'studio/subject.js',
  'studio/quality.js',
  'studio/locator.js',
  'studio/engine.js',
  'studio/product.js',
  'studio/tools.js',
  'studio/icons.js',
  'studio/export.js',
  'studio/assets/portrait.webp',
  'studio/assets/collection.webp',
];

function checkedPath(base, name) {
  const target = path.resolve(base, name);
  const relative = path.relative(base, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Invalid asset path: ' + name);
  }
  return target;
}

function existsSafely(file, directory = false) {
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return false;
  const valid = directory ? entry.isDirectory() : entry.isFile() && entry.nlink === 1;
  if (!valid || entry.isSymbolicLink() || path.relative(file, fs.realpathSync(file)) !== '') {
    throw new Error('Refusing linked or unexpected path: ' + file);
  }
  return true;
}

const assets = new Map();
const directories = new Set(['.']);
for (const name of publicFiles) {
  const source = checkedPath(root, name);
  if (!existsSafely(source)) throw new Error('Missing required file: ' + name);
  assets.set(name, source);
  for (let dir = path.posix.dirname(name); dir !== '.'; dir = path.posix.dirname(dir)) {
    directories.add(dir);
  }
}
if (!assets.has('index.html')) throw new Error('Missing index.html at the repository root.');

// Validate the entire existing output before writing. Preserve unexpected files
// and fail the build rather than publishing them or recursively deleting them.
function inspectOutput(dir, name = '.') {
  if (!existsSafely(dir, true)) return;
  for (const child of fs.readdirSync(dir)) {
    const relative = path.posix.join(name, child);
    const target = checkedPath(output, relative);
    if (directories.has(relative)) inspectOutput(target, relative);
    else if (assets.has(relative)) existsSafely(target);
    else throw new Error('Unexpected output: ' + relative + '. Move dist aside and build again.');
  }
}

// Supply the small model inventory with the page scripts. Opening the help
// panel can now calculate remaining bytes without fetching any model files.
const loader = 'studio/lama-assets.js';
const manifest = fs.readFileSync(assets.get('studio/assets/lama/manifest.json'), 'utf8');
const version = createHash('sha256').update(manifest).digest('hex');
if (!fs.readFileSync(assets.get('studio/lama.js'), 'utf8').includes(version)) {
  throw new Error('Model manifest and client version do not match.');
}
const sourceLoader = fs.readFileSync(assets.get(loader), 'utf8');
const builtLoader = sourceLoader.replace('const embedded = null;', 'const embedded = ' + JSON.stringify(manifest) + ';');
if (sourceLoader === builtLoader) throw new Error('Failed to embed the model inventory.');

inspectOutput(output);
for (const [name, source] of assets) {
  const target = checkedPath(output, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (name === 'index.html') {
    // Older WebViews can retain individual scripts between deployments.
    // Pin every script and stylesheet to the bytes in this release.
    const page = fs.readFileSync(source, 'utf8').replace(
      /(?:src|href)="(studio\/[\w./-]+\.(?:css|js))"/g, (attribute, file) => {
        if (!assets.has(file)) throw new Error('Missing page asset: ' + file);
        const hash = createHash('sha256').update(file === loader ? builtLoader : fs.readFileSync(assets.get(file)));
        // The parent script forwards its version to its lazy worker.
        if (file === 'studio/lama.js') hash.update(fs.readFileSync(assets.get('studio/assets/lama/worker.js')));
        const digest = hash.digest('hex');
        return attribute.slice(0, -1) + '?v=' + digest.slice(0, 12) + '"';
      });
    fs.writeFileSync(target, page);
  } else if (name === loader) {
    fs.writeFileSync(target, builtLoader);
  } else {
    fs.copyFileSync(source, target);
  }
}
console.log('Prepared ' + assets.size + ' public files in dist/.');
