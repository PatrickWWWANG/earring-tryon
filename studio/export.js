/* Encode in the portrait's pixel grid, then verify the PNG that will actually be saved. */
(function (root) {
  'use strict';

  const canvasSpace = 'srgb';
  if (typeof module === 'object' && module.exports) {
    module.exports = { tagCanvasSrgb };
    return;
  }

  const box = document.getElementById('resultBox');
  const photo = document.getElementById('resultImg');
  const difference = document.getElementById('difference');
  const button = document.getElementById('diffButton');
  const download = document.getElementById('download');
  const bundleLink = document.getElementById('auditDownload');
  const note = document.getElementById('auditNote');
  const verified = document.getElementById('verified');
  const progress = document.querySelector('#busy span');
  const waitForPaint = () => new Promise(resolve => setTimeout(resolve, 20));
  const canvasError = '设备无法处理完整尺寸的图片，请换用较小的人像。';
  let saving = false, objectURL = '', report = '', legend = '';
  let bundle = null;

  async function requestBundle(event) {
    if (bundle?.url) return;
    event.preventDefault();
    if (!bundle || bundle.building) return;
    const current = bundle;
    current.building = true;
    bundleLink.setAttribute('aria-disabled', 'true');
    const active = () => current === bundle && box.open;
    try {
      const zip = await root.TryAudit.build(current.base, current.masks, current.expected,
        (i, count) => { bundleLink.textContent = '正在生成校验包 ' + i + '/' + count; }, active);
      if (!active()) return;
      current.url = URL.createObjectURL(zip);
      current.base = current.masks = current.expected = null;
      bundleLink.href = current.url;
      bundleLink.textContent = '下载校验包（' + (zip.size / 1048576).toFixed(1) + ' MB）';
      note.textContent = '校验包包含原始人像、试戴图和蒙版，请妥善保管。';
    } catch (error) {
      if (!active()) return;
      bundleLink.textContent = '重新生成校验包';
      note.textContent = /[\u4e00-\u9fff]/.test(error.message) ? error.message :
        '暂时无法生成校验包。可尝试在电脑上打开，试戴图仍可单独下载。';
    } finally {
      current.building = false;
      if (active()) bundleLink.removeAttribute('aria-disabled');
    }
  }

  function showChanges(visible) {
    photo.hidden = visible;
    difference.hidden = !visible;
    button.setAttribute('aria-pressed', String(visible));
    button.querySelector('span').textContent = visible ? '查看照片' : '查看改动';
    verified.textContent = visible ? legend : report;
  }

  function release() {
    photo.removeAttribute('src');
    download.removeAttribute('href');
    if (objectURL) URL.revokeObjectURL(objectURL);
    if (bundle?.url) URL.revokeObjectURL(bundle.url);
    bundle = null;
    bundleLink.href = '#';
    bundleLink.removeAttribute('aria-disabled');
    bundleLink.textContent = '生成校验包';
    note.textContent = '';
    objectURL = report = legend = '';
    difference.width = difference.height = 0;
    showChanges(false);
  }

  button.addEventListener('click', () => showChanges(difference.hidden));
  bundleLink.addEventListener('click', requestBundle);
  box.addEventListener('close', release);

  function context(canvas, width, height, opaque = false) {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', {
      alpha: !opaque, colorSpace: canvasSpace, willReadFrequently: true
    });
    if (!ctx || canvas.width !== width || canvas.height !== height) throw new Error(canvasError);
    return ctx;
  }

  // Some WebKit builds round individual channels when decoding their own
  // canvas ICC profile. Use the equivalent standard sRGB tag on our freshly
  // encoded canvas only. Keep the exact IDAT bytes and audit the final Blob.
  async function tagCanvasSrgb(png, ctx) {
    try {
      // Older canvases use the default sRGB space without exposing it.
      const space = ctx.getContextAttributes?.()?.colorSpace ?? canvasSpace;
      if (space !== 'srgb' || !png.arrayBuffer) return png;
      const header = new Uint8Array(await png.slice(0, 65536).arrayBuffer());
      const view = new DataView(header.buffer);
      if (header.length < 33 || view.getUint32(0) !== 0x89504e47 ||
          view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(8) !== 13 ||
          view.getUint32(12) !== 0x49484452 || header[24] !== 8 ||
          (header[25] !== 2 && header[25] !== 6)) return png;
      let start = 0, end = 0;
      for (let i = 33; i + 8 <= header.length;) {
        const size = view.getUint32(i);
        const next = i + 12 + size;
        if (next > png.size) return png;
        const tag = String.fromCharCode(...header.subarray(i + 4, i + 8));
        if (tag === 'IDAT') {
          if (!start) return png;
          // Length, sRGB, perceptual intent (0), CRC.
          const srgb = Uint8Array.of(0, 0, 0, 1, 115, 82, 71, 66, 0, 174, 206, 28, 233);
          return new Blob([png.slice(0, start), srgb, png.slice(end)], { type: 'image/png' });
        }
        if (tag === 'iCCP') {
          if (start || size < 4) return png;
          start = i;
          end = next;
        } else if (tag !== 'sBIT' && tag !== 'pHYs') return png;
        i = next;
      }
    } catch {
      // Keep the original encoder output and full verification on older WebViews.
    }
    return png;
  }

  async function encode(rendered) {
    const { width, height } = rendered;
    const canvas = document.createElement('canvas');
    try {
      const ctx = context(canvas, width, height, true);
      ctx.putImageData(new ImageData(rendered.data, width, height), 0, 0);
      // No full-size render buffer is needed during PNG encoding or verification.
      rendered.data = null;
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!png || png.type !== 'image/png' || !png.size) throw new Error(canvasError);
      return tagCanvasSrgb(png, ctx);
    } finally {
      canvas.width = canvas.height = 0;
    }
  }

  // Only keep the expected colors of authorized pixels for the second pass.
  // Unedited pixels will be compared directly to the original portrait.
  function packEdits(rendered) {
    const { allowed, data } = rendered;
    let count = 0;
    for (let i = 0; i < allowed.length; i++) count += allowed[i];
    const edited = new Uint32Array(count);
    const pixels = new Uint32Array(data.buffer, data.byteOffset, allowed.length);
    for (let i = 0, j = 0; i < allowed.length; i++) {
      if (allowed[i]) edited[j++] = pixels[i];
    }
    return edited;
  }

  function asDataURL(png) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('无法生成长按保存用的 PNG。'));
      reader.readAsDataURL(png);
    });
  }

  function loadPhoto(src) {
    return new Promise((resolve, reject) => {
      photo.onload = () => {
        photo.onload = photo.onerror = null;
        resolve();
      };
      photo.onerror = () => {
        photo.onload = photo.onerror = null;
        reject(new Error('无法重新读取生成的 PNG 进行像素校验。'));
      };
      photo.src = src;
    });
  }

  async function preparePhoto(png) {
    objectURL = URL.createObjectURL(png);
    // WeChat can use a data URL for long-press saving. Avoid the extra base64
    // allocation on large exports and keep the original Blob for downloads.
    if (/MicroMessenger/i.test(navigator.userAgent) && png.size <= 8 * 1024 * 1024) {
      try {
        await loadPhoto(await asDataURL(png));
        return;
      } catch {
        // Memory-constrained webviews may reject a large inline image.
      }
    }
    await loadPhoto(objectURL);
  }

  function drawChanges(marks) {
    const { width, height } = difference;
    const ctx = difference.getContext('2d');
    if (!ctx) throw new Error(canvasError);
    ctx.drawImage(photo, 0, 0, width, height);
    ctx.fillStyle = 'rgba(24, 16, 20, 0.72)';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#ffce58';
    for (let y = 0; y < height; y++) {
      const start = y * width;
      for (let x = 0; x < width; x++) {
        if (!marks[start + x]) continue;
        const from = x;
        while (x + 1 < width && marks[start + x + 1]) x++;
        ctx.fillRect(from, y, x - from + 1, 1);
      }
    }
  }

  async function audit(base, allowed, expected, footprints) {
    const { width, height } = base;
    if (photo.naturalWidth !== width || photo.naturalHeight !== height) {
      throw new Error('PNG 尺寸与原图不一致，已停止导出。');
    }
    // The difference visualization is a thumbnail. Audit every original pixel
    // first and keep a mark even if only one pixel in a thumbnail cell differs.
    const scale = Math.min(1, 1280 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    difference.width = w;
    difference.height = h;
    const marks = new Uint8Array(w * h);
    const scratch = document.createElement('canvas');
    const rows = Math.max(1, Math.min(height, Math.floor(524288 / width)));
    let changed = 0, read = 0, jewelryVisible = false;
    let lastFrame = performance.now();
    try {
      const ctx = context(scratch, width, rows);
      ctx.imageSmoothingEnabled = false;
      for (let y = 0; y < height; y += rows) {
        const size = Math.min(rows, height - y);
        const start = y * width, end = start + size * width;
        ctx.clearRect(0, 0, width, rows);
        ctx.drawImage(photo, 0, y, width, size, 0, 0, width, size);
        const decoded = ctx.getImageData(0, 0, width, size);
        const source = { width, height: size, data: base.data.subarray(4 * start, 4 * end) };
        const stats = root.TryEngine.verify(source, decoded, allowed.subarray(start, end));
        if (stats.changedOutside) {
          throw new Error('修改范围外的像素发生了变化，已停止导出。');
        }
        changed += stats.changedInside;
        const rgba = new Uint32Array(decoded.data.buffer, decoded.data.byteOffset, end - start);
        for (let p = start; p < end; p++) {
          if (!allowed[p]) continue;
          if (rgba[p - start] !== expected[read++]) {
            throw new Error('PNG 中的耳饰或修补颜色与合成结果不一致，已停止导出。');
          }
          const src = p * 4, dst = (p - start) * 4;
          if (base.data[src] === decoded.data[dst] &&
              base.data[src + 1] === decoded.data[dst + 1] &&
              base.data[src + 2] === decoded.data[dst + 2]) continue;
          // The standalone verifier also requires an actual difference
          // from the portrait on the final visible jewelry, beyond repairs.
          if (!jewelryVisible) {
            const x = p % width, y = Math.floor(p / width);
            jewelryVisible = footprints.some(m => x >= m.x && y >= m.y &&
              x < m.x + m.width && y < m.y + m.height &&
              m.data[(y - m.y) * m.width + x - m.x] > 0);
          }
          const px = Math.floor((p % width + 0.5) * w / width);
          const py = Math.floor((Math.floor(p / width) + 0.5) * h / height);
          marks[py * w + px] = 1;
        }
        if (performance.now() - lastFrame > 80) {
          progress.textContent = '正在校验像素… ' + Math.floor(end * 100 / allowed.length) + '%';
          await waitForPaint();
          lastFrame = performance.now();
        }
      }
    } finally {
      scratch.width = scratch.height = 0;
    }
    if (!changed || !jewelryVisible || read !== expected.length) {
      throw new Error('没有检测到有效改动，请调整耳饰后重试。');
    }
    drawChanges(marks);
    return changed;
  }

  async function run(base, layers, repairMask, hideMask, optionalPatch, protectMask, zoneMask) {
    if (saving || box.open) throw new Error('请先关闭当前导出窗口。');
    saving = true;
    try {
      progress.textContent = '正在按原图尺寸合成…';
      await waitForPaint();
      const result = root.TryEngine.render(base, layers, repairMask, hideMask, optionalPatch,
        protectMask, zoneMask);
      if (!result.changedOnJewelry) {
        throw new Error('未检测到可见的耳饰，请检查佩戴位置、遮挡笔迹或抠图。');
      }
      progress.textContent = '正在生成 PNG…';
      await waitForPaint();
      const expected = packEdits(result);
      const png = await encode(result);
      progress.textContent = '正在校验像素…';
      await preparePhoto(png);
      const changed = await audit(base, result.allowed, expected, result.masks.footprints);
      const area = result.repairedPixels ? '耳饰和修补区' : '耳饰';
      report = '校验通过 · ' + area + '以外有 0 个像素发生变化';
      legend = '金色标记了 ' + changed.toLocaleString('zh-CN') + ' 个实际变化的像素';
      document.getElementById('resolution').textContent = base.width + ' × ' + base.height + ' 像素';
      difference.setAttribute('role', 'img');
      difference.setAttribute('aria-label', legend);
      download.href = objectURL;
      bundle = { base, masks: result.masks, expected };
      note.textContent = (zoneMask ? '已检查手动指定的允许区域。' :
        '允许区域按耳饰和修补区的外框自动生成，未经手动确认。') +
        (protectMask ? '已避开保护区。' : '') + '校验包内含人像，仅在本机生成。';
      showChanges(false);
      box.showModal();
      return { changedInside: changed, changedOutside: 0, repairedPixels: result.repairedPixels };
    } catch (error) {
      release();
      if (error instanceof RangeError || error instanceof DOMException) throw new Error(canvasError);
      if (/[\u4e00-\u9fff]/.test(error.message)) throw error;
      throw new Error('无法完成导出，请重新选择图片后再试。');
    } finally {
      saving = false;
    }
  }

  root.TryExport = Object.freeze({ run });
})(globalThis);
