'use strict';
// Store only explicitly saved, cropped pieces. Portraits and comparison frames
// live in this tab's memory and never enter the database.
window.TryBox = (() => {
  const $ = id => document.getElementById(id);
  const {makeCanvas} = Studio;
  const looks = [];
  const pageSize = 6;
  const button = (label,handler) => {
    const b=document.createElement('button');
    b.textContent=label;
    b.onclick=handler;
    return b;
  };
  function thumbnail(piece) {
    const full=makeCanvas(piece.image);
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=110;
    const ratio=100/Math.max(full.width,full.height);
    const w=full.width*ratio, h=full.height*ratio;
    canvas.getContext('2d').drawImage(full,(110-w)/2,(110-h)/2,w,h);
    full.width=full.height=0;
    return canvas;
  }
  function size(bytes) {
    if (bytes < 1024 * 1024) return Math.ceil(bytes/1024)+' KB';
    return bytes < 1024 ** 3 ? (bytes/1024 ** 2).toFixed(1)+' MB' : (bytes/1024 ** 3).toFixed(1)+' GB';
  }

  // Every open dialog owns its pending preview, download URL and event handlers.
  // Never let an old read finish into a newly opened dialog.
  let active;
  function closet(design,choose) {
    const dialog=$('closetBox'), list=$('savedPieces'), save=$('savePiece');
    const field=$('pieceName'), fileInput=$('importFile'), link=$('downloadBox');
    const grant=$('requestPersistence'), storage=navigator.storage;
    const transfers=!!(window.crypto?.subtle && Blob.prototype.arrayBuffer);
    let ids=[], page=0, busy=false, ready=false, pending=null, url=null, shareFile=null;
    let granted=false, free=null, low=false;
    const session = {};
    active=session;
    const current=()=>active===session && dialog.open;
    function message(text,warning=false) {
      $('boxMessage').textContent=text;
      $('boxMessage').toggleAttribute('data-warning',warning);
    }
    function resetTransfer() {
      if (url) URL.revokeObjectURL(url);
      url=shareFile=pending=null;
      link.removeAttribute('href');
      $('backupReady').hidden=$('importReview').hidden=true;
      fileInput.value='';
    }
    function controls() {
      const locked=busy || !!pending;
      const blocked=locked || !ready;
      const full=ids.length>=BoxBackup.LIMIT;
      field.disabled=save.disabled=blocked || full;
      $('exportBox').disabled=blocked || !ids.length || !transfers;
      $('importBox').disabled=blocked || !transfers;
      $('prevPieces').disabled=blocked || !page;
      $('nextPieces').disabled=blocked || (page+1)*pageSize>=ids.length;
      grant.disabled=locked;
      $('confirmImport').disabled=$('cancelImport').disabled=busy || !pending;
      $('shareBox').disabled=busy;
      for (const b of list.querySelectorAll('button')) b.disabled=blocked;
      const warning=[];
      if (!transfers) warning.push('此浏览器无法校验备份，请使用支持安全连接的浏览器。');
      if (full) warning.push('首饰盒已满，请先移除一款再收藏。');
      if (low || (pending && free!==null && pending.bytes>free)) {
        warning.push('网站存储空间可能不足，建议先备份并腾出空间。');
      }
      $('boxWarning').textContent=warning.join(' ');
      dialog.setAttribute('aria-busy',String(busy));
    }

    function showProtection(value) {
      granted=value;
      $('persistence').toggleAttribute('data-granted',value);
      const supported=typeof storage?.persist==='function';
      $('persistence').textContent=value ? '已获长期保存权限' : supported ? '本机普通存储' : '浏览器未提供存储保护';
      grant.hidden=value || !supported;
    }
    async function checkStorage() {
      try {
        const {usage,quota}=await storage.estimate();
        if (!current() || !(quota>0) || !Number.isFinite(usage)) return;
        free=Math.max(0,quota-usage);
        low=free<16*1024**2 || usage>=quota*.9;
        $('boxSpace').textContent='本站约用 '+size(usage)+' / 配额约 '+size(quota);
        controls();
      } catch { /* Estimates are optional in embedded browsers. */ }
    }

    async function refresh() {
      const keys=await BoxStore.keys();
      if (!current()) return;
      ids=keys.reverse();
      const pages=Math.ceil(ids.length/pageSize);
      page=Math.max(0,Math.min(page,pages-1));
      $('boxCount').textContent=ids.length+' / '+BoxBackup.LIMIT+' 款';
      field.placeholder=ids.length>=BoxBackup.LIMIT ? '已满' : '我的耳饰 '+(ids.length+1);
      $('piecePages').hidden=pages<=1;
      $('piecePage').textContent=(page+1)+' / '+pages;
      const fragment=document.createDocumentFragment();
      if (!ids.length) fragment.append('还没有收藏。上传耳饰并完成抠图后，可在这里保存。');
      for (const id of ids.slice(page*pageSize,(page+1)*pageSize)) {
        const piece=await BoxStore.get(id);
        if (!current()) return;
        const row=document.createElement('div');
        row.className='line';
        const apply=button(piece.name+(piece.lengthMm ? ' · '+piece.lengthMm+' 毫米':''),()=>run(async()=>{
          const item=await BoxStore.get(id);
          if (!current()) return;
          dialog.close();
          choose({...item,source:item.image,editState:null});
        }));
        try { apply.prepend(thumbnail(piece)); }
        catch { /* Keep the named item and backup available if a canvas allocation fails. */ }
        const remove=button('移除',()=>{
          if (!window.confirm('从本机首饰盒移除这款耳饰？')) return;
          run(async()=>{
            resetTransfer();
            await BoxStore.remove(id);
            if (!current()) return;
            await afterWrite('已从本机移除');
          });
        });
        remove.setAttribute('aria-label','移除'+piece.name);
        row.append(apply,remove);
        fragment.append(row);
      }
      list.replaceChildren(fragment);
      ready=true;
      checkStorage();
    }
    async function afterWrite(result) {
      try {
        await refresh();
        if (current()) message(result);
      } catch {
        // A failed redraw must not tell users to repeat a committed write.
        if (!current()) return;
        ready=false;
        $('boxCount').textContent='';
        list.replaceChildren();
        message(result+'。列表刷新失败，请重新打开首饰盒。',true);
      }
    }
    async function run(task) {
      if (!current() || busy) return;
      busy=true;
      controls();
      try { await task(); }
      catch (error) {
        if (!current()) return;
        resetTransfer();
        const reason={
          BadBackup:'文件格式不支持或内容已损坏。请选择完整的 .eryubox 备份，原收藏未变。',
          QuotaExceededError:'本机存储空间不足，操作未完成。请先导出备份并腾出空间。',
          BoxFull:'合并后会超过 '+BoxBackup.LIMIT+' 款，本次未写入。请先备份并整理收藏。',
          BoxChanged:'其他页面更改了首饰盒，已停止操作。请检查最新收藏后重试。'
        }[error?.name];
        if (!ready) list.textContent='本机存储不可用，仍可在当前页面试戴。';
        message(reason || '操作未完成，请检查本机存储权限和剩余空间后重试。',true);
        if (error?.name==='BoxChanged' || error?.name==='BoxFull') {
          page=0;
          try { await refresh(); } catch { /* Keep the original message. */ }
        }
      } finally {
        busy=false;
        if (current()) controls();
      }
    }
    function progress(label) {
      return (i,total)=>{
        if (!current()) throw new DOMException('Closed','AbortError');
        message(label+'… '+i+' / '+total);
      };
    }

    $('saveRow').hidden=!design?.source;
    field.value='';
    list.textContent='正在读取…';
    $('boxCount').textContent=$('boxSpace').textContent='';
    $('piecePages').hidden=true;
    message('');
    resetTransfer();
    showProtection(false);
    dialog.showModal();
    dialog.scrollTop=0;
    if (typeof storage?.persisted==='function') {
      storage.persisted().then(value=>{
        if (current() && !granted) showProtection(value);
      }).catch(()=>{});
    }
    grant.onclick=()=>run(async()=>{
      let allowed;
      try { allowed=await storage.persist(); }
      catch { allowed=false; }
      if (!current()) return;
      showProtection(allowed);
      message(allowed ? '可降低自动清理的风险。手动清除网站数据仍会删除收藏，请定期备份。'
        : '浏览器未授予长期保存权限。仍能在本机收藏，请定期备份。',!allowed);
    });
    save.onclick=()=>run(async()=>{
      if (!design?.source) return;
      resetTransfer();
      await BoxStore.add(field.value.trim() || field.placeholder,design);
      if (!current()) return;
      field.value='';
      page=0;
      await afterWrite('耳饰已收藏到本机');
    });
    function turn(delta) {
      run(async()=>{
        page+=delta;
        await refresh();
        if (current()) list.scrollIntoView({block:'nearest'});
      });
    }
    $('prevPieces').onclick=()=>turn(-1);
    $('nextPieces').onclick=()=>turn(1);
    $('exportBox').onclick=()=>run(async()=>{
      resetTransfer();
      const {blob,count}=await BoxStore.backup(progress('正在生成备份'));
      if (!current()) return;
      const name='eryubox-'+new Date().toISOString().replace(/[:.]/g,'-')+'.eryubox';
      url=URL.createObjectURL(blob);
      link.href=url;
      link.download=name;
      try {
        if (navigator.share && navigator.canShare) {
          const file=new File([blob],name,{type:blob.type});
          if (navigator.canShare({files:[file]})) shareFile=file;
        }
      } catch { /* A browser may support sharing links but not files. */ }
      $('shareBox').hidden=!shareFile;
      $('backupReady').hidden=false;
      message('已生成 '+count+' 款备份（'+size(blob.size)+'）。请确认 .eryubox 文件已保存。若未开始下载，可点下方按钮重试。');
      link.click();
    });
    $('shareBox').onclick=async()=>{
      if (!shareFile) return;
      try { await navigator.share({files:[shareFile]}); }
      catch (error) {
        if (current() && error.name!=='AbortError') message('无法分享此文件，请尝试下载备份。',true);
      }
    };
    $('importBox').onclick=()=>{
      message('请选择之前导出的 .eryubox 文件。');
      fileInput.click();
    };
    fileInput.onchange=()=>{
      const file=fileInput.files[0];
      if (!file || busy || pending) return;
      run(async()=>{
        resetTransfer();
        const label=file.size>=128*1024**2 ? '文件较大，请留在本页。正在核对收藏' : '正在核对收藏';
        const plan=await BoxStore.preview(file,progress(label));
        if (!current()) return;
        if (!plan.commit) {
          message('需新增 '+plan.added+' 款，只剩 '+plan.available+' 个位置。未导入任何耳饰，请先备份并整理收藏。',true);
          return;
        }
        if (!plan.added) return message('全部 '+plan.count+' 款已在首饰盒中，无需重复导入。');
        pending=plan;
        message('将新增 '+plan.added+' 款（'+size(plan.bytes)+'），跳过 '+(plan.count-plan.added)+' 款重复收藏。原收藏不会被覆盖。');
        $('importReview').hidden=false;
        checkStorage();
      });
    };
    $('cancelImport').onclick=()=>{
      resetTransfer();
      message('已取消导入，原收藏未变。');
      controls();
    };
    $('confirmImport').onclick=()=>run(async()=>{
      const plan=pending;
      resetTransfer();
      message('正在导入…');
      await plan.commit();
      if (!current()) return;
      page=0;
      await afterWrite('已导入 '+plan.added+' 款，跳过 '+(plan.count-plan.added)+' 款重复收藏');
    });
    dialog.onclose=()=>{
      if (dialog.open || active!==session) return;
      active=null;
      resetTransfer();
      list.replaceChildren();
      for (const control of dialog.querySelectorAll('button:not([data-close])')) control.onclick=null;
      fileInput.onchange=dialog.onclose=null;
    };
    return run(refresh);
  }

  function compare(snapshot,thumbnail,apply) {
    const dialog=$('looksBox'),list=$('lookList');
    function refresh() {
      list.replaceChildren();
      for (const look of looks) {
        const card=document.createElement('div');
        const select=button(look.label,()=>{
          dialog.close();
          apply(look.state);
        });
        select.prepend(look.image);
        const remove=button('',()=>{
          looks.splice(looks.indexOf(look),1);
          refresh();
        });
        remove.setAttribute('aria-label','移除此搭配');
        remove.innerHTML=icon('close');
        card.append(select,remove);
        list.append(card);
      }
      $('keepLook').disabled=looks.length>=4;
    }
    $('keepLook').onclick=()=>{
      const state=snapshot();
      const label=[...new Set(state.items.map(item=>item.design.name))].join(' / ');
      looks.push({state,label,image:thumbnail()});
      refresh();
    };
    refresh();
    dialog.showModal();
    dialog.onclose=()=>{ list.replaceChildren();$('keepLook').onclick=null; };
  }
  return {closet,compare,clear(){ looks.length=0; }};
})();
