'use strict';
(() => {
  const paths = {
    help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M9 9a3 3 0 1 1 4.9 2.35c-1.6 1.15-1.9 1.4-1.9 2.7M12 17h.01',
    undo:'M8 4 3 9l5 5 M4 9h10a6 6 0 0 1 0 12h-4',
    redo:'m16 4 5 5-5 5M20 9H10a6 6 0 0 0 0 12h4',
    download:'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
    upload:'M12 16V3M7 8l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
    photo:'M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M16 5h6m-3-3v6M3 18l5-5 3 3 5-5 4 4M10 9a1.5 1.5 0 1 0-3 0 1.5 1.5 0 1 0 3 0',
    compare:'M12 2v20M8 5H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4M16 5h4a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-4',
    plus:'M5 12h14M12 5v14',minus:'M5 12h14',close:'m6 6 12 12M6 18 18 6',
    hand:'M8 12V5a1.55 1.55 0 0 1 3.1 0v6-8a1.55 1.55 0 0 1 3.1 0v8-6a1.55 1.55 0 0 1 3.1 0v7-4a1.55 1.55 0 0 1 3.1 0v7q0 7-7 7H12c-3 0-5-3-6-5l-3-5q0-3 2.5-1L8 14v-2',
    brush:'M9 13 18 3c2-2 5 1 3 3l-10 9M11 17q0 5-9 4c3-2 1-6 4-7a3.6 3.6 0 0 1 5 3Z',
    move:'M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3m14-6 3 3-3 3',
    lock:'M7 10V7a5 5 0 0 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2M12 14v3',
    reset:'M4 4v6h6 M4 10a8.5 8.5 0 1 1 .6 6',
    scale:'M3 9h6V3 M9 9 2.5 2.5 M21 15h-6v6M15 15l6.5 6.5',
    flip:'M12 2v20M8 6v12H2Zm8 0v12h6Z',
    pair:'M11 13a5 7 0 1 1-10 0 5 7 0 1 1 10 0 M23 13a5 7 0 1 1-10 0 5 7 0 1 1 10 0M6 3v4M18 3v4',
    delete:'M3 6h18M9 6V3h6v3M5 6l1 14q0 1 2 1h8q2 0 2-1l1-14M10 10v7m4-7v7',
    check:'m4 12 5 5L20 6',
    repair:'m4 15 11-11c4-4 9 1 5 5L9 20c-4 4-9-1-5-5Zm4-4 5 5M11 8l5 5M12 12h.01M4 4h.01M20 20h.01',
    layers:'M2 8 12 3l10 5-10 5ZM2 12l10 5 10-5M2 16l10 5 10-5',
    eraser:'m4 13 10-10q1-1 2 0l5 5q1 1 0 2L10 21H8l-5-5q-1-1 1-3ZM8 9l7 7M9 21h12',
    contrast:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v18M15 4v16m3-14v12',
    target:'M12 2v5m0 10v5M2 12h5m10 0h5M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M12 12h.01',
    crop:'M6 2v14q0 2 2 2h14M2 6h14q2 0 2 2v14M11 13 21 3',
    dropper:'m14 5 5 5m-4-4 3-3a2.1 2.1 0 0 1 3 3l-3 3M14 6l-10 10-1 5 5-1L18 10',
    shield:'M12 2 3.5 5v6c0 6 5 9 8.5 11 3.5-2 8.5-5 8.5-11V5ZM8 12l3 3 5-6'
  };
  window.icon = name => '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[name]+'"/></svg>';
  document.querySelectorAll('i[data-icon]').forEach(e => { e.outerHTML = icon(e.dataset.icon); });
})();
