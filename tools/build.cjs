'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = fs.realpathSync(path.resolve(__dirname, '..'));
const output = path.join(root, 'dist');

// Include only public assets. Never copy a directory or infer inputs from extensions.
const publicFiles = [
  'index.html',
  'studio/style.css',
  'studio/app.js',
  'studio/placement.js',
  'studio/audit.js',
  'studio/box.js',
  'studio/assets/vision/blaze_face_short_range.tflite',
  'studio/assets/vision/LICENSE.txt',
  'studio/assets/vision/NOTICE.txt',
  'studio/cutout.js',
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

inspectOutput(output);
for (const [name, source] of assets) {
  const target = checkedPath(output, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}
console.log('Prepared ' + assets.size + ' public files in dist/.');
