'use strict';
// Store only explicitly saved, cropped pieces. Portraits and comparison frames
// live in this tab's memory and never enter the database.
window.TryBox = (() => {
  const $ = id => document.getElementById(id);
  const {notify,makeCanvas} = Studio;
  let connection;
  const looks = [];
  const open = () => {
    if (!connection) connection = new Promise((resolve,reject) => {
      const request = indexedDB.open('earring-box',1);
      request.onupgradeneeded = () => request.result.createObjectStore('pieces',{keyPath:'id',autoIncrement:true});
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => reject(request.error);
    });
    return connection;
  };
  async function query(action,write=false) {
    const db = await open();
    return new Promise((resolve,reject) => {
      const tx = db.transaction('pieces',write ? 'readwrite':'readonly');
      const request = action(tx.objectStore('pieces'));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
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
  function failed() {
    notify('无法读写首饰盒。请检查浏览器的本机存储权限和剩余空间。');
  }
  async function closet(design,choose) {
    const dialog=$('closetBox');
    const list=$('savedPieces'), save=$('savePiece');
    const field=$('pieceName');
    $('saveRow').hidden=!design?.source;
    field.value='';
    list.textContent='正在读取…';
    dialog.showModal();
    save.disabled=true;
    async function refresh() {
      const ids=await query(store=>store.getAllKeys());
      save.disabled=ids.length>=16;
      field.placeholder='我的耳饰 '+(ids.length+1);
      list.replaceChildren();
      if (!ids.length) list.textContent='还没有收藏。上传耳饰并完成抠图后，可在这里保存。';
      if (save.disabled) list.append('首饰盒已满，请先移除一款再收藏。');
      // Read one image at a time. No need to retain all originals for the list.
      for (const id of ids.reverse()) {
        const piece=await query(store=>store.get(id));
        if (!dialog.open) break;
        if (!piece) continue;
        const row=document.createElement('div');
        row.className='line';
        const apply=button(piece.name+(piece.lengthMm ? ' · '+piece.lengthMm+' 毫米':''),async()=>{
          try {
            const item=await query(store=>store.get(id));
            if (!item) return refresh();
            dialog.close();
            choose({...item,source:item.image,editState:null});
          } catch { failed(); }
        });
        apply.prepend(thumbnail(piece));
        const remove=button('移除',async()=>{
          if (!window.confirm('从本机首饰盒移除这款耳饰？')) return;
          try {
            await query(store=>store.delete(id),true);
            await refresh();
          } catch { failed(); }
        });
        row.append(apply,remove);
        list.append(row);
      }
    }
    save.onclick=async()=>{
      if (!design?.source || save.disabled) return;
      save.disabled=true;
      try {
        const {image,ratio,anchorX,anchorY,lengthMm}=design;
        const name=field.value.trim() || field.placeholder;
        await query(store=>store.add({name,image,ratio,anchorX,anchorY,lengthMm}),true);
        field.value='';
        await refresh();
        notify('耳饰已收藏到本机');
      } catch { save.disabled=false; failed(); }
    };
    dialog.onclose=()=>{ list.replaceChildren();save.onclick=null; };
    try { await refresh(); }
    catch { list.textContent='本机存储不可用，仍可在当前页面试戴。'; failed(); }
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
