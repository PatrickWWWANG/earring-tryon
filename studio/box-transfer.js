'use strict';
// Own each download URL for the lifetime of the current collection snapshot.
window.BoxTransfer = ({current, run, progress, message, size, preview}) => {
  const $ = id => document.getElementById(id);
  const link = $('downloadBox'), photo = $('backupPhoto'), result = $('verifyResult');
  const mobile = /MicroMessenger|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let snapshot, album, page, downloadURL, photoURL, backupFile, photoFile, readPhotos;

  function reset() {
    if (downloadURL) URL.revokeObjectURL(downloadURL);
    if (photoURL) URL.revokeObjectURL(photoURL);
    downloadURL = photoURL = backupFile = photoFile = album = snapshot = readPhotos = null;
    link.removeAttribute('href');
    photo.removeAttribute('src');
    $('backupReady').hidden = $('importChoices').hidden = $('backupAlbum').hidden = true;
    $('importBox').setAttribute('aria-expanded', 'false');
    $('showBackupPhoto').setAttribute('aria-expanded', 'false');
    result.textContent = '';
  }
  function controls(locked) {
    for (const el of document.querySelectorAll('#backupReady button, .box-picker input')) el.disabled = locked;
    $('prevPhoto').disabled = locked || !page;
    $('nextPhoto').disabled = locked || !album || page + 1 >= album.pages;
  }

  function shareable(blob, name) {
    try {
      if (navigator.share && navigator.canShare) {
        const file = new File([blob], name, {type:blob.type});
        if (navigator.canShare({files:[file]})) return file;
      }
    } catch { /* Some WebViews only support sharing links. */ }
    return null;
  }

  // Call share synchronously in a fresh tap. File preparation can take longer
  // than WebKit keeps the initial export gesture active.
  async function share(file) {
    if (!file) return;
    const original = snapshot;
    try {
      await navigator.share({files:[file]});
      if (current() && original === snapshot) message('请确认已保存，再点「核验已存备份」选回文件或整组原图。');
    } catch (error) {
      if (!current() || original !== snapshot) return;
      message(error.name === 'AbortError' ? '未确认保存。请检查文件或相册，也可以重试。'
        : '未能打开系统分享。可改用相册备份，长按保存原图。', true);
    }
  }
  $('shareBox').onclick = () => share(backupFile);
  $('sharePhoto').onclick = () => share(photoFile);

  async function render(index) {
    message('正在生成备份图…');
    const images = album || await BoxPhoto.prepare(snapshot.blob, snapshot.count);
    const blob = await images.render(index);
    if (!current()) return;
    album = images;
    page = index;
    if (photoURL) URL.revokeObjectURL(photoURL);
    photoURL = URL.createObjectURL(blob);
    photo.src = photoURL;
    const number = (page + 1) + ' / ' + album.pages;
    photo.alt = '首饰盒备份图 '+number+'，长按保存原图';
    photoFile = shareable(blob, link.download + '-' + (page + 1) + '.png');
    $('sharePhoto').hidden = !photoFile;
    $('albumPage').textContent = number;
    $('albumPages').hidden = album.pages === 1;
    $('albumHint').textContent = (album.pages === 1 ? '长按下图保存原图。' :
      '共 '+album.pages+' 张，请逐张长按保存，缺一张就无法恢复。') +
      '请勿截图、裁剪或压缩。保存后请核验。';
    $('backupAlbum').hidden = false;
    $('showBackupPhoto').setAttribute('aria-expanded','true');
    message('图中的彩色纹理是收藏数据，请勿公开分享。');
    $('backupAlbum').scrollIntoView({block:'nearest'});
  }
  $('showBackupPhoto').onclick = () => {
    if ($('backupAlbum').hidden) return run(() => render(album ? page : 0));
    $('backupAlbum').hidden = true;
    $('showBackupPhoto').setAttribute('aria-expanded','false');
    message('请核验已保存的备份，再清除本机数据。');
  };
  $('prevPhoto').onclick = () => run(() => render(page - 1));
  $('nextPhoto').onclick = () => run(() => render(page + 1));

  $('exportBox').onclick = () => run(async () => {
    reset();
    const saved = await BoxStore.backup(progress('正在生成备份'));
    if (!current()) return;
    snapshot = saved;
    const {blob, count} = saved;
    downloadURL = URL.createObjectURL(blob);
    link.href = downloadURL;
    link.download = 'eryubox-' + new Date().toISOString().replace(/[:.]/g,'-') + '.eryubox';
    backupFile = shareable(blob, link.download);
    $('shareBox').hidden = !backupFile;
    $('backupReady').classList.toggle('on-mobile',mobile);
    $('backupReady').hidden = false;
    const ready = '已生成 '+count+' 款备份（'+size(blob.size)+'）。';
    if (mobile) {
      // A WebView may navigate to a blob instead of downloading it.
      link.target = '_blank';
      link.rel = 'noopener';
      message(ready + (backupFile ? '点「系统分享」，再选「存储到文件」。也可用相册备份。'
        : '建议点「相册备份」，长按保存原图。'));
    } else {
      message(ready + '请确认 .eryubox 文件已保存。若未开始下载，请点「下载文件」。');
      link.click();
    }
  });

  $('importBox').onclick = () => {
    const opening = $('importChoices').hidden;
    reset();
    $('importChoices').hidden = !opening;
    $('importBox').setAttribute('aria-expanded', String(opening));
    message('');
  };

  // Compare the chosen bytes with the exact export, even if two saved pieces
  // happen to be identical. Verification never starts a write transaction.
  async function verify(input) {
    const expected = snapshot.blob;
    const chunk = 1024 ** 2;
    if (input.size !== expected.size) return false;
    for (let i = 0; i < input.size; i += chunk) {
      if (!current()) return false;
      const read = file => file.slice(i, i + chunk).arrayBuffer();
      const [a,b] = await Promise.all([read(expected),read(input)]);
      const left = new Uint8Array(a), right = new Uint8Array(b);
      if (left.length !== right.length) return false;
      for (let j=0; j<left.length; j++) if (left[j] !== right[j]) return false;
    }
    return true;
  }

  // Use native file controls directly. Read the FileList before clearing it,
  // and recognize a renamed .eryubox or PNG by its bytes rather than its MIME.
  for (const id of ['importFile','backupPhotoFile','verifyBoxFile']) {
    const input = $(id);
    input.onchange = () => {
      const files = Array.from(input.files);
      if (!files.length || input.disabled) return;
      run(async () => {
        const checking = id === 'verifyBoxFile';
        result.textContent = '';
        try {
          const header = new Uint8Array(await files[0].slice(0,4).arrayBuffer());
          const image = id === 'backupPhotoFile' || files.length > 1 || header[0] === 137 ||
            (files[0].type.startsWith('image/') && header[0] !== 69);
          let file = files[0];
          if (image) {
            if (!readPhotos) readPhotos = BoxPhoto.reader();
            const part = await readPhotos(files, progress('正在读取备份图'));
            if (!current()) return;
            if (!part.blob) {
              const action = checking ? '核验已存备份' : '选备份图';
              message('已读取 '+part.received+' / '+part.pages+' 张。再点「'+action+'」，补选第 '+part.missing+' 张。');
              $('boxMessage').scrollIntoView({block:'nearest'});
              return;
            }
            file = part.blob;
          }
          readPhotos = null;
          if (!current()) return;
          if (checking) {
            message('正在核验备份…');
            const same = await verify(file);
            if (!current()) return;
            message('');
            result.toggleAttribute('data-warning', !same);
            result.textContent = same ? '核验通过，已保存的备份与本次导出的 '+snapshot.count+' 款完全一致。'
              : '与本次导出的备份不一致。请重新选取，暂勿清除本机数据。';
            result.scrollIntoView({block:'nearest'});
          } else {
            await preview(file);
          }
        } catch (error) {
          readPhotos = null;
          throw error;
        } finally {
          if (current()) input.value = '';
        }
      });
    };
  }
  function dispose() {
    reset();
    for (const input of document.querySelectorAll('.box-picker input')) input.onchange = null;
  }
  return {controls, reset, dispose};
};
