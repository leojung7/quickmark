(() => {
  'use strict';

  const MAX_PIXELS = 16_000_000;
  const MAX_URL_BYTES = 25 * 1024 * 1024;
  const URL_TIMEOUT_MS = 15_000;
  const MAX_HISTORY = 60;
  const MIN_CROP_PX = 32;
  const MIN_OUT_DIM = 32;
  const MAX_OUT_DIM = 8192;
  const DB_NAME = 'quickmark_v2';
  const DB_STORE = 'sessions';
  const DB_KEY = 'current';
  const LEGACY_DB = 'quickmark';
  const THEME_KEY = 'quickmark_theme';
  const CUSTOM_COLOR_KEY = 'quickmark_custom_color';
  const TAB_LOCK_KEY = 'quickmark_tab_heartbeat';
  const HIGHLIGHT_ALPHA = 0.35;

  const COLORS = ['#e5232b', '#1557d6', '#ffd60a', '#16a34a', '#111827', '#ffffff'];
  const PRESET_COLOR_SET = new Set(COLORS.map((c) => c.toLowerCase()));
  const MORE_TOOLS = new Set(['text', 'highlight', 'eraser', 'redact', 'rect', 'line']);
  const THICK_TOOLS = new Set(['circle', 'rect', 'arrow', 'line', 'pen', 'highlight']);
  const TOOL_LABELS = {
    select: 'Select',
    circle: 'Circle',
    note: 'Note',
    text: 'Text',
    redact: 'Redact',
    pen: 'Pen',
    highlight: 'Highlight',
    eraser: 'Eraser',
    rect: 'Rectangle',
    arrow: 'Arrow',
    line: 'Line'
  };

  const $ = (id) => document.getElementById(id);
  const cv = $('c');
  const ctx = cv.getContext('2d');
  const stage = $('stage');

  // --- App State ---
  let imgCanvas = null; // Base decoded image canvas (EXIF-normalized, capped to MAX_PIXELS)
  let imgBlob = null;
  let originalImportBlob = null; // in-memory pre-normalization source; not persisted
  let originalImportAvailable = false;
  let imageSourceInfo = {sourceType:'unknown', videoFrameTime:null};   // Blob stored in IndexedDB (matches imgCanvas)
  let session = createEmptySession();
  let past = [];
  let future = [];
  let selId = null;

  let tool = 'select';
  let color = '#e5232b';
  let customColor = '#ff5500';
  let customColorTarget = 'main'; // 'main' | 'editor'
  let customColorDraft = '#ff5500';
  let thickness = 'med'; // 'thin' | 'med' | 'thick'

  // Restore last selected custom color
  try {
    const savedCustom = normalizeHex(localStorage.getItem(CUSTOM_COLOR_KEY));
    if (savedCustom) customColor = savedCustom;
  } catch {}

  let view = { s: 1, x: 0, y: 0 };
  let prevStageW = 0;
  let prevStageH = 0;
  let fitScaleRef = 1;
  let isFitted = true;

  // Crop mode state
  let cropMode = false;
  let cropDraft = null;
  let cropDrag = null;

  // Interaction state
  const pts = new Map();
  let drag = null;
  let pinch = null;
  let eraserCursor = null;
  let pickerActive = false, pickerMode = 'point', pickerPrevTool = 'select';
  let pickerDrag = null, pickerCanvas = null, pickerJob = 0, pickerResult = null;

  // Async guards & persistence
  let loadSeq = 0;
  let importReqSeq = 0;
  let activeUrlCtrl = null;
  let activeUrlUi = null;
  let activeImport = null; // Tracks decoding and confirmation as well as downloads
  let clearGeneration = 0;
  let renderSeq = 0;
  let readyBlob = null;
  let readyBlobKey = -1;
  let readyTimer = null;
  let saveTimer = null;
  let previewUrl = null;
  let db = null;
  let dbReady = null;
  let restoreFailed = false;
  let dirty = false;
  let quotaErrorShown = false;
  let isSecondaryTab = false;
  let hasActiveEdit = false;

  // Editor state
  let noteBefore = null;
  let noteIsNew = false;
  let noteTargetId = null;

  // Multi-tab coordination. A fresh ID per page load: duplicated tabs copy sessionStorage
  const tabId = uid();
  let tabChannel = null;

  function uid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
  }

  function createEmptySession() {
    return {
      id: uid(),
      rev: 0,
      baseW: 0,
      baseH: 0,
      transform: { rot: 0, crop: { x: 0, y: 0, w: 0, h: 0 }, outW: null, outH: null },
      objs: [],
      origSizeWarning: null,
      updatedAt: Date.now()
    };
  }

  function rotSize(w, h, rot) {
    return (rot & 1) ? { w: h, h: w } : { w, h };
  }

  function curRotSize() {
    return rotSize(session.baseW, session.baseH, session.transform.rot);
  }

  function curOutSize() {
    const c = session.transform.crop;
    return {
      w: Math.max(1, Math.round(session.transform.outW || c.w || 1)),
      h: Math.max(1, Math.round(session.transform.outH || c.h || 1))
    };
  }

  function shortSide() {
    return Math.max(1, Math.min(session.baseW || 1, session.baseH || 1));
  }

  function strokeWidthFor(preset, isHighlight = false) {
    const u = shortSide();
    let base;
    if (preset === 'thin') base = Math.max(2, u * 0.004);
    else if (preset === 'thick') base = Math.max(7, u * 0.013);
    else base = Math.max(4, u * 0.007);
    return isHighlight ? base * 3.6 : base;
  }

  function defaultFontSize() {
    return Math.max(14, Math.round(shortSide() * 0.042));
  }

  function getSelected() {
    if (!selId) return null;
    return session.objs.find((o) => o.id === selId) || null;
  }

  function snap() {
    return JSON.stringify({ objs: session.objs, transform: session.transform });
  }

  function restoreSnap(str) {
    const parsed = JSON.parse(str);
    session.objs = parsed.objs;
    session.transform = parsed.transform;
    if (selId && !session.objs.some((o) => o.id === selId)) selId = null;
  }

  // --- Toast & Confirm ---
  let toastTimer = null;
  function toast(msg, ms = 3600) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function askConfirm(title, body, okLabel = 'Confirm', danger = false) {
    closeMorePanel();
    return new Promise((resolve) => {
      const sheet = $('confirmSheet');
      const yes = $('btnConfirmYes');
      const no = $('btnConfirmNo');
      $('confirmTitle').textContent = title;
      $('confirmBody').textContent = body;
      yes.textContent = okLabel;
      yes.className = danger ? 'danger-btn' : 'go';
      sheet.hidden = false;
      yes.focus();

      const cleanup = (val) => {
        sheet.hidden = true;
        yes.onclick = null;
        no.onclick = null;
        sheet.onkeydown = null;
        resolve(val);
      };
      yes.onclick = () => cleanup(true);
      no.onclick = () => cleanup(false);
      sheet.onkeydown = (e) => {
        if (e.key === 'Escape') {
      e.preventDefault(); cleanup(false); }
      };
    });
  }

  // --- Theme ---
  function applyTheme(mode) {
    if (mode === 'light' || mode === 'dark') {
      document.documentElement.setAttribute('data-theme', mode);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme');
    const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
    let next;
    if (!cur) next = prefersDark ? 'light' : 'dark';
    else if (cur === 'dark') next = 'light';
    else next = 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch {}
    toast(next === 'dark' ? 'Dark theme enabled' : 'Light theme enabled', 1800);
  }

  try {
    const savedTheme = localStorage.getItem(THEME_KEY);
    if (savedTheme === 'light' || savedTheme === 'dark') applyTheme(savedTheme);
  } catch {}

  // --- Multi-Tab Protection ---
  function initTabLock() {
    let peerSeen = false; // true once a live tab has actually answered
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        tabChannel = new BroadcastChannel('quickmark-tab-lock');
        tabChannel.onmessage = (ev) => {
          const d = ev.data;
          if (!d || d.tabId === tabId) return;
          if (d.type === 'alive' || d.type === 'claim') peerSeen = true;
          if (d.type === 'bye') peerSeen = false;
          if (d.type === 'hello' && !isSecondaryTab) {
            tabChannel.postMessage({ type: 'alive', tabId });
          } else if (d.type === 'alive' && !hasActiveEdit) {
            setSecondaryTab(true);
          } else if (d.type === 'claim') {
            setSecondaryTab(true);
          } else if (d.type === 'bye') {
            // Peer tab closed cleanly
          }
        };
        tabChannel.postMessage({ type: 'hello', tabId });
      } catch {}
    }

    // Fallback check using localStorage heartbeat
    try {
      const raw = localStorage.getItem(TAB_LOCK_KEY);
      if (raw) {
        const hb = JSON.parse(raw);
        if (hb && hb.tabId !== tabId && Date.now() - hb.ts < 8000) {
          setSecondaryTab(true);
        }
      }
      const beat = () => {
        // A tab killed by the phone leaves a heartbeat behind; release the lock once it goes stale
        if (isSecondaryTab && !peerSeen) {
          try {
            const hb = JSON.parse(localStorage.getItem(TAB_LOCK_KEY) || 'null');
            if (!hb || Date.now() - hb.ts >= 8000) setSecondaryTab(false);
          } catch {}
        }
        if (!isSecondaryTab) {
          try { localStorage.setItem(TAB_LOCK_KEY, JSON.stringify({ tabId, ts: Date.now() })); } catch {}
        }
      };
      beat();
      setInterval(beat, 3000);
      addEventListener('storage', (e) => {
        if (e.key !== TAB_LOCK_KEY || !e.newValue) return;
        try {
          const hb = JSON.parse(e.newValue);
          if (hb && hb.tabId !== tabId && hb.claim) setSecondaryTab(true);
        } catch {}
      });
      addEventListener('pagehide', () => {
        try {
          tabChannel?.postMessage({ type: 'bye', tabId });
          const cur = JSON.parse(localStorage.getItem(TAB_LOCK_KEY) || 'null');
          if (cur && cur.tabId === tabId) localStorage.removeItem(TAB_LOCK_KEY);
        } catch {}
      });
    } catch {}
  }

  function setSecondaryTab(flag) {
    isSecondaryTab = flag;
    $('tabBanner').hidden = !flag;
  }

  $('btnTakeOver').onclick = () => {
    setSecondaryTab(false);
    hasActiveEdit = true;
    try { tabChannel?.postMessage({ type: 'claim', tabId }); } catch {}
    try { localStorage.setItem(TAB_LOCK_KEY, JSON.stringify({ tabId, ts: Date.now(), claim: true })); } catch {}
    if (imgCanvas && imgBlob) scheduleSave(true);
    toast('Autosave is now active in this tab.');
  };

  $('btnDismissQuota').onclick = () => { $('quotaBanner').hidden = true; };

  // --- IndexedDB Persistence (Atomic single record) ---
  function openDB() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains(DB_STORE)) d.createObjectStore(DB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function readRecord(database) {
    return new Promise((resolve) => {
      if (!database) return resolve(null);
      try {
        const tx = database.transaction(DB_STORE, 'readonly');
        const req = tx.objectStore(DB_STORE).get(DB_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function readLegacyRecord() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      try {
        const req = indexedDB.open(LEGACY_DB, 1);
        req.onupgradeneeded = (e) => {
          // Do not leave an empty legacy DB around
          try { e.target.transaction.abort(); } catch {}
          done(null);
        };
        req.onsuccess = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains('s')) { d.close(); return done(null); }
          try {
            const tx = d.transaction('s', 'readonly');
            const s = tx.objectStore('s');
            const a = s.get('img');
            const b = s.get('doc');
            tx.oncomplete = () => {
              d.close();
              if (a.result) done({ blob: a.result, objs: b.result?.objs || [] });
              else done(null);
            };
            tx.onerror = () => { d.close(); done(null); };
          } catch {
            d.close();
            done(null);
          }
        };
        req.onerror = () => done(null);
      } catch {
        done(null);
      }
    });
  }

  function writeRecordNow() {
    if (isSecondaryTab || !imgCanvas || !imgBlob) return Promise.resolve(false);
    if (!db) return dbReady.then((d) => (d ? writeRecordNow() : false));
    const record = {
      schema: 2,
      sessionId: session.id,
      rev: session.rev,
      savedAt: Date.now(),
      blob: imgBlob,
      origSizeWarning: session.origSizeWarning,
      sourceInfo: imageSourceInfo,
      baseW: session.baseW,
      baseH: session.baseH,
      transform: session.transform,
      objs: session.objs
    };
    const savingRev = session.rev;
    const savingId = session.id;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(record, DB_KEY);
        tx.oncomplete = () => {
          if (session.id === savingId && session.rev === savingRev) dirty = false;
          quotaErrorShown = false;
          resolve(true);
        };
        tx.onabort = tx.onerror = () => {
          const err = tx.error;
          const isQuota = err && (err.name === 'QuotaExceededError' || err.code === 22);
          if (!quotaErrorShown) {
            quotaErrorShown = true;
            $('quotaText').textContent = isQuota
              ? 'Device storage is full — autosave paused. Download or export your PNG to keep your edits.'
              : 'Autosave failed in this browser. Export or download your PNG to keep your work.';
            $('quotaBanner').hidden = false;
          }
          resolve(false);
        };
      } catch {
        resolve(false);
      }
    });
  }

  function clearDB() {
    dirty = false;
    clearTimeout(saveTimer);
    // Queued behind any earlier put: same-store readwrite transactions run in creation order
    dbReady.then((d) => {
      if (!d) return;
      const failed = () => toast('Could not delete the saved copy. Try Clear again.', 6000);
      try {
        const tx = d.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).delete(DB_KEY);
        tx.onabort = failed;
      } catch { failed(); }
    });
    try { indexedDB.deleteDatabase(LEGACY_DB); } catch {}
  }

  function scheduleSave(immediate = false) {
    if (!imgCanvas || !imgBlob || isSecondaryTab) return;
    dirty = true;
    clearTimeout(saveTimer);
    if (immediate) {
      writeRecordNow();
    } else {
      saveTimer = setTimeout(() => { writeRecordNow(); }, 350);
    }
  }

  async function restoreSession() {
    const mySeq = loadSeq;
    await dbReady;
    if (mySeq !== loadSeq || imgCanvas) return;

    let rec = await readRecord(db);
    if (mySeq !== loadSeq || imgCanvas) return;

    let migratedLegacy = false;
    if (!rec) {
      const legacy = await readLegacyRecord();
      if (mySeq !== loadSeq || imgCanvas) return;
      if (legacy?.blob) {
        rec = {
          schema: 1,
          sessionId: uid(),
          rev: 1,
          blob: legacy.blob,
          objs: migrateLegacyObjs(legacy.objs),
          transform: null,
          origSizeWarning: null
        };
        migratedLegacy = true;
      }
    }

    if (!rec?.blob) return;
    try {
      const decoded = await decodeBlob(rec.blob);
      if (mySeq !== loadSeq || imgCanvas) {
        releaseCanvas(decoded.canvas);
        return;
      }
      imgCanvas = decoded.canvas;
      imgBlob = rec.blob; originalImportBlob = rec.blob; originalImportAvailable = false;
    imageSourceInfo = rec.sourceInfo && typeof rec.sourceInfo === 'object' ? {sourceType:String(rec.sourceInfo.sourceType||'restored'),videoFrameTime:Number.isFinite(rec.sourceInfo.videoFrameTime)?rec.sourceInfo.videoFrameTime:null} : {sourceType:'restored',videoFrameTime:null};
      session = {
        id: rec.sessionId || uid(),
        rev: rec.rev || 1,
        baseW: decoded.canvas.width,
        baseH: decoded.canvas.height,
        transform: validateTransform(rec.transform, decoded.canvas.width, decoded.canvas.height),
        objs: validateObjs(rec.objs || []),
        origSizeWarning: rec.origSizeWarning || (decoded.downscaled ? {
          origW: decoded.origW, origH: decoded.origH, w: decoded.canvas.width, h: decoded.canvas.height
        } : null),
        updatedAt: rec.savedAt || Date.now()
      };
      past = [];
      future = [];
      selId = null;
      dirty = false;
      fit();
      scheduleRenderReady();
      draw();
      updateUIState();
      if (migratedLegacy) scheduleSave(true);
      toast('Restored your previous session.', 2800);
    } catch {
      // Keep the saved copy: decoding can fail temporarily (e.g. low memory)
      restoreFailed = true;
      toast('Could not restore your saved image. Reload to try again.', 5000);
    }
  }

  function migrateLegacyObjs(list) {
    if (!Array.isArray(list)) return [];
    return list.map((o) => {
      const copy = { ...o, id: o.id || uid() };
      if (!copy.th) copy.th = 'med';
      return copy;
    });
  }

  function validateTransform(t, w, h) {
    const def = { rot: 0, crop: { x: 0, y: 0, w, h }, outW: null, outH: null };
    if (!t || typeof t !== 'object') return def;
    const rot = Number.isInteger(t.rot) ? ((t.rot % 4) + 4) % 4 : 0;
    const rs = rotSize(w, h, rot);
    let c = t.crop;
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.w) || !Number.isFinite(c.h)) {
      c = { x: 0, y: 0, w: rs.w, h: rs.h };
    } else {
      const x = clamp(Math.round(c.x), 0, Math.max(0, rs.w - MIN_CROP_PX));
      const y = clamp(Math.round(c.y), 0, Math.max(0, rs.h - MIN_CROP_PX));
      const cw = clamp(Math.round(c.w), Math.min(MIN_CROP_PX, rs.w), rs.w - x);
      const ch = clamp(Math.round(c.h), Math.min(MIN_CROP_PX, rs.h), rs.h - y);
      c = { x, y, w: cw, h: ch };
    }
    let outW = Number.isFinite(t.outW) && t.outW >= MIN_OUT_DIM ? Math.round(t.outW) : null;
    let outH = Number.isFinite(t.outH) && t.outH >= MIN_OUT_DIM ? Math.round(t.outH) : null;
    if (outW && outH && outW * outH > MAX_PIXELS) {
      outW = null;
      outH = null;
    }
    return { rot, crop: c, outW, outH };
  }

  function validateObjs(list) {
    if (!Array.isArray(list)) return [];
    const validTypes = new Set(['circle', 'rect', 'redact', 'arrow', 'line', 'pen', 'highlight', 'note', 'text']);
    return list.filter((o) => o && validTypes.has(o.t)).map((o) => {
      const copy = { ...o, id: o.id || uid() };
      if (!copy.c) copy.c = '#e5232b';
      if (THICK_TOOLS.has(copy.t) && !['thin', 'med', 'thick'].includes(copy.th)) copy.th = 'med';
      if (copy.t === 'circle' || copy.t === 'rect' || copy.t === 'redact') {
        normalizeBox(copy);
      }
      if ((copy.t === 'pen' || copy.t === 'highlight') && !Array.isArray(copy.pts)) copy.pts = [];
      if ((copy.t === 'note' || copy.t === 'text') && typeof copy.text !== 'string') copy.text = '';
      return copy;
    });
  }

  // --- Image Decoding & Memory Cleanup ---
  function releaseCanvas(c) {
    if (!c) return;
    c.width = 0;
    c.height = 0;
  }

  function isHeicFile(fileOrBlob, name = '') {
    const type = (fileOrBlob?.type || '').toLowerCase();
    const n = name.toLowerCase();
    return type.includes('heic') || type.includes('heif') || /\.heic$|\.heif$/.test(n);
  }

  async function decodeBlob(blob) {
    let source = null;
    let origW = 0;
    let origH = 0;
    let isBitmap = false;

    try {
      if (typeof createImageBitmap === 'function') {
        try {
          source = await createImageBitmap(blob, { imageOrientation: 'from-image' });
          origW = source.width;
          origH = source.height;
          isBitmap = true;
        } catch {
          source = null;
        }
      }
      if (!source) {
        const url = URL.createObjectURL(blob);
        const im = new Image();
        im.decoding = 'async';
        im.src = url;
        try {
          await im.decode();
        } finally {
          URL.revokeObjectURL(url);
        }
        source = im;
        origW = im.naturalWidth || im.width;
        origH = im.naturalHeight || im.height;
      }

      if (!origW || !origH) throw new Error('Invalid dimensions');

      const pixels = origW * origH;
      const scale = pixels > MAX_PIXELS ? Math.sqrt(MAX_PIXELS / pixels) : 1;
      const w = Math.max(1, Math.floor(origW * scale));
      const h = Math.max(1, Math.floor(origH * scale));

      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(source, 0, 0, w, h);

      return { canvas: c, origW, origH, downscaled: scale < 1 };
    } finally {
      if (isBitmap && source && typeof source.close === 'function') {
        try { source.close(); } catch {}
      }
    }
  }

  function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png');
      } catch (e) {
        reject(e);
      }
    });
  }

  const IMPORT_FALLBACK_HINT = 'Try: 1) take a screenshot, 2) save it to Photos or Files, 3) import it here.';

  function setImportMsg(el, text, kind = '') {
    if (!el) return;
    el.textContent = text;
    el.className = 'import-msg' + (kind ? ' ' + kind : '');
    el.hidden = !text;
  }

  function isSafeImageLink(raw) {
    const u = String(raw || '').trim();
    if (!u) return false;
    if (/^data:image\/(png|jpeg|jpg|webp);/i.test(u)) return true;
    try {
      const p = new URL(u);
      return p.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function extractImgSrcFromHtml(html) {
    if (!html || typeof html !== 'string' || typeof DOMParser === 'undefined') return null;
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const imgs = doc.querySelectorAll('img[src]');
      for (const im of imgs) {
        const src = (im.getAttribute('src') || '').trim();
        if (isSafeImageLink(src)) return src;
      }
    } catch {}
    return null;
  }

  function cancelActiveUrlLoad(message = '') {
    importReqSeq++; // also drops clipboard reads still in flight
    if (!activeUrlCtrl && !activeImport) return;
    const ctrl = activeUrlCtrl;
    const ui = activeUrlUi || activeImport?.ui;
    activeUrlCtrl = null;
    activeUrlUi = null;
    activeImport = null;
    try { ctrl?.abort(); } catch {}
    if (!$('confirmSheet').hidden && $('confirmTitle').textContent === 'Replace current image?') $('btnConfirmNo').click();
    if (ui) {
      ui.setLoading(false);
      if (message) setImportMsg(ui.statusEl, message, '');
    }
  }

  function endImport(id) {
    if (activeImport?.id !== id) return;
    activeImport.ui?.setLoading(false);
    activeImport = null;
  }

  let aiSourceUserSelected = false;
  let aiSourceSelectionSession = null;
  let ctxbarExplicit = false;
  // Reserved for explicit options-bar toggles; never sticky across new image sessions.
  async function importBlob(blob, name, ui, statusEl, sourceInfo = null, options = {}) {
    cancelActiveUrlLoad();
    const id = ++importReqSeq;
    activeImport = { ui, id };
    ui?.setLoading(true);
    try {
      const ok = await loadImageBlob(blob, name, { statusEl, reqSeq: id, sourceInfo });
      if (ok && options.openAiOnSuccess) openAiCheck();
      return ok;
    }
    finally { endImport(id); }
  }

  async function loadImageBlob(blob, filename = '', opts = {}) {
    const statusEl = opts.statusEl || null;
    const reqSeq = opts.reqSeq !== undefined ? opts.reqSeq : null;
    const generation = clearGeneration;
    const isStale = () => (reqSeq !== null && reqSeq !== importReqSeq) || generation !== clearGeneration;

    if (!blob || isStale()) return false;
    const type = (blob.type || '').toLowerCase();
    const fail = (msg) => {
      if (statusEl) setImportMsg(statusEl, msg, 'err');
      toast(msg, 5200);
      return false;
    };

    if (type === 'image/svg+xml' || /\.svg$/i.test(filename)) {
      return fail(`SVG files are not supported. ${IMPORT_FALLBACK_HINT}`);
    }
    if (type && !type.startsWith('image/') && !/\.(png|jpe?g|webp|heic|heif)$/i.test(filename)) {
      return fail(`Unsupported file format (${type}). Use PNG, JPEG, or WebP. ${IMPORT_FALLBACK_HINT}`);
    }

    // Decode BEFORE touching the current session, undo history, timers, or confirmation prompt.
    // A failed, cancelled, or outdated import must never alter existing work.
    if (statusEl) setImportMsg(statusEl, 'Decoding image…', 'loading');
    else toast('Opening image…', 6000);

    let decoded;
    try {
      decoded = await decodeBlob(blob);
    } catch {
      if (isStale()) return false;
      if (isHeicFile(blob, filename)) {
        return fail(`HEIC is not supported in this browser. ${IMPORT_FALLBACK_HINT}`);
      }
      return fail(`Could not decode this image file. ${IMPORT_FALLBACK_HINT}`);
    }

    if (isStale()) {
      releaseCanvas(decoded.canvas);
      return false;
    }

    // Convert to PNG blob for storage if downscaled or exotic type — still before replacing!
    let storedBlob = blob;
    if (decoded.downscaled || !blob.type || !['image/png', 'image/jpeg', 'image/webp'].includes(type)) {
      try {
        storedBlob = await canvasToPngBlob(decoded.canvas);
      } catch {
        storedBlob = blob;
      }
      if (isStale()) {
        releaseCanvas(decoded.canvas);
        return false;
      }
    }

    if (imgCanvas || restoreFailed) {
        if (statusEl) setImportMsg(statusEl, 'Ready to replace. Awaiting confirmation…', 'loading');
        const ok = await askConfirm(
        'Replace current image?',
        'This will clear your current image, annotations, and undo history.',
        'Replace',
        true
      );
      if (!ok || isStale()) {
        releaseCanvas(decoded.canvas);
        if (statusEl && !isStale()) setImportMsg(statusEl, '', '');
        return false;
      }
    }

    if (pickerActive) closePicker();
    // Atomic session commit — only reached after decode succeeded and user confirmed
    resetAiState();
    restoreFailed = false;
    loadSeq++;
    renderSeq++;
    readyBlob = null;
    readyBlobKey = -1;
    clearTimeout(readyTimer);
    clearTimeout(saveTimer);

    releaseCanvas(imgCanvas);
    imgCanvas = decoded.canvas;
    imgBlob = storedBlob;
    originalImportBlob = blob; originalImportAvailable = true;
    imageSourceInfo = opts.sourceInfo || {sourceType:'image',videoFrameTime:null};
    hasActiveEdit = true;
    cropMode = false;
    cropDraft = null;
    cropDrag = null;
    resetPointers();

    session = {
      id: uid(),
      rev: 1,
      baseW: decoded.canvas.width,
      baseH: decoded.canvas.height,
      transform: {
        rot: 0,
        crop: { x: 0, y: 0, w: decoded.canvas.width, h: decoded.canvas.height },
        outW: null,
        outH: null
      },
      objs: [],
      origSizeWarning: decoded.downscaled ? {
        origW: decoded.origW, origH: decoded.origH, w: decoded.canvas.width, h: decoded.canvas.height
      } : null,
      updatedAt: Date.now()
    };
    past = [];
    future = [];
    selId = null;
    setTool('select');
    closeMorePanel();
    closeAllSheets();
    if (statusEl) setImportMsg(statusEl, '', '');

    fit();
    updateUIState();
    draw();
    scheduleRenderReady();
    scheduleSave(true);

    if (decoded.downscaled) {
      toast(
        `Large image (${decoded.origW}×${decoded.origH}) resized to ${decoded.canvas.width}×${decoded.canvas.height} px for smooth editing.`,
        5200
      );
    } else {
      $('toast').hidden = true;
    }
    return true;
  }

  // --- External URL Import (validated, capped, timeout, cancelable, persistent errors) ---
  async function loadFromUrl(raw, ui) {
    const statusEl = ui?.statusEl || $('urlStatus');
    const u = String(raw || '').trim();
    if (activeImport) return; // Prevent duplicate concurrent requests

    if (!u) {
      setImportMsg(statusEl, `Enter an https:// image link first. ${IMPORT_FALLBACK_HINT}`, 'err');
      return;
    }

    if (/^data:image\//i.test(u)) {
      if (!/^data:image\/(png|jpeg|jpg|webp);/i.test(u)) {
        setImportMsg(statusEl, `Unsupported image data format (only PNG, JPEG, or WebP). ${IMPORT_FALLBACK_HINT}`, 'err');
        return;
      }
      const myReq = ++importReqSeq;
        activeImport = { ui, id: myReq };
        try {
          const res = dataUrlToBlob(u);
        if (res.size > MAX_URL_BYTES) {
          setImportMsg(statusEl, `That embedded image is larger than 25 MB. ${IMPORT_FALLBACK_HINT}`, 'err');
          return;
        }
        ui?.setLoading(true);
        setImportMsg(statusEl, 'Opening embedded image…', 'loading');
        await loadImageBlob(res, 'pasted-image', { statusEl, reqSeq: myReq });
      } catch {
        if (myReq === importReqSeq) setImportMsg(statusEl, `Could not decode that image data link. ${IMPORT_FALLBACK_HINT}`, 'err');
      } finally {
        endImport(myReq);
        }
        return;
    }

    let parsed;
    try {
      parsed = new URL(u);
    } catch {
      setImportMsg(statusEl, `Invalid link. Paste a full https:// image address. ${IMPORT_FALLBACK_HINT}`, 'err');
      return;
    }
    if (parsed.protocol !== 'https:') {
      setImportMsg(statusEl, `Only https:// image links are allowed for security. ${IMPORT_FALLBACK_HINT}`, 'err');
      return;
    }

    const myReq = ++importReqSeq;
    const ac = new AbortController();
    let timedOut = false;
    activeUrlCtrl = ac;
    activeUrlUi = ui || null;
      activeImport = { ui, id: myReq };
      ui?.setLoading(true);
    setImportMsg(statusEl, 'Loading image from link…', 'loading');

    const tId = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, URL_TIMEOUT_MS);

    try {
      const resp = await fetch(parsed.href, {
        referrerPolicy: 'no-referrer',
        signal: ac.signal,
        credentials: 'omit'
      });
      if (myReq !== importReqSeq) return;

      if (!resp.ok) {
        if (resp.status === 403) {
          setImportMsg(statusEl, `Access denied (403). The site may block direct access or require sign-in. ${IMPORT_FALLBACK_HINT}`, 'err');
        } else if (resp.status === 404) {
          setImportMsg(statusEl, `Image not found (404). Check the link or tap Open to retry. ${IMPORT_FALLBACK_HINT}`, 'err');
        } else if (resp.status === 429) {
          setImportMsg(statusEl, `Too many requests (429). Wait a moment and tap Open to retry. ${IMPORT_FALLBACK_HINT}`, 'err');
        } else {
          setImportMsg(statusEl, `Server returned HTTP ${resp.status}. ${IMPORT_FALLBACK_HINT}`, 'err');
        }
        return;
      }

      const mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (mime === 'image/svg+xml') {
        setImportMsg(statusEl, `SVG links are not supported. ${IMPORT_FALLBACK_HINT}`, 'err');
        return;
      }
      if (mime && !mime.startsWith('image/')) {
        setImportMsg(statusEl, `That link returned ${mime} (not an image). Copy the direct image address instead. ${IMPORT_FALLBACK_HINT}`, 'err');
        return;
      }

      const len = Number(resp.headers.get('content-length') || 0);
      if (len > MAX_URL_BYTES) {
        setImportMsg(statusEl, `Image is larger than 25 MB. ${IMPORT_FALLBACK_HINT}`, 'err');
        return;
      }

      const blob = await readResponseWithCap(resp, MAX_URL_BYTES, mime);
      if (myReq !== importReqSeq) return;

      clearTimeout(tId); // the 15 s limit covers the network only
      // Retain activeImport so Cancel still invalidates decoding/confirmation.
        activeUrlCtrl = null;
        await loadImageBlob(blob, parsed.pathname.split('/').pop() || 'link-image', { statusEl, reqSeq: myReq });
    } catch (e) {
      if (myReq !== importReqSeq) return;
      if (e && e.name === 'AbortError') {
        if (timedOut) {
          setImportMsg(statusEl, `Loading timed out. Tap Open to retry. ${IMPORT_FALLBACK_HINT}`, 'err');
        } else {
          setImportMsg(statusEl, 'Loading cancelled.', '');
        }
      } else if (e && e.message === 'TOO_LARGE') {
        setImportMsg(statusEl, `Image exceeded the 25 MB limit. ${IMPORT_FALLBACK_HINT}`, 'err');
      } else {
        setImportMsg(
          statusEl,
          `Could not load this link. The site may block direct access or the network request failed. ${IMPORT_FALLBACK_HINT}`,
          'err'
        );
      }
    } finally {
      clearTimeout(tId);
      if (activeUrlCtrl === ac) {
        activeUrlCtrl = null;
        activeUrlUi = null;
      }
      if (myReq === importReqSeq) { ui?.setLoading(false); activeImport = null; activeUrlUi = null; }
      }
    }
    function dataUrlToBlob(dataUrl) {
    const idx = dataUrl.indexOf(',');
    if (idx === -1) throw new Error('bad data url');
    const meta = dataUrl.slice(0, idx);
    const body = dataUrl.slice(idx + 1);
    const mimeMatch = /^data:([^;,]+)/i.exec(meta);
    const mime = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/png';
    if (/;base64/i.test(meta)) {
      const bin = atob(body);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
  }

  async function readResponseWithCap(resp, maxBytes, mime) {
    if (!resp.body || !resp.body.getReader) {
      const b = await resp.blob();
      if (b.size > maxBytes) throw new Error('TOO_LARGE');
      return b;
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { reader.cancel(); } catch {}
        throw new Error('TOO_LARGE');
      }
      chunks.push(value);
    }
    return new Blob(chunks, { type: mime || resp.headers.get('content-type') || 'image/png' });
  }

  // --- Geometry & Rendering Helpers ---
  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function normalizeBox(o) {
    if (o.t === 'circle' || o.t === 'rect' || o.t === 'redact') {
      if (!Number.isFinite(o.x)) o.x = 0;
      if (!Number.isFinite(o.y)) o.y = 0;
      if (!Number.isFinite(o.w)) o.w = 0;
      if (!Number.isFinite(o.h)) o.h = 0;
      if (o.w < 0) { o.x += o.w; o.w = -o.w; }
      if (o.h < 0) { o.y += o.h; o.h = -o.h; }
    }
  }

  function wrapLines(o, g) {
    g.font = `700 ${o.fs}px system-ui, -apple-system, sans-serif`;
    const maxW = Math.max(o.fs * 2, o.w - o.fs);
    const out = [];
    const paras = String(o.text || '').split('\n');
    for (const p of paras) {
      if (!p) { out.push(''); continue; }
      let line = '';
      for (const ch of p) {
        const test = line + ch;
        if (line && g.measureText(test).width > maxW) {
          const sp = line.lastIndexOf(' ');
          if (sp > 0) {
            out.push(line.slice(0, sp));
            line = line.slice(sp + 1) + ch;
          } else {
            out.push(line);
            line = ch;
          }
        } else {
          line = test;
        }
      }
      out.push(line);
    }
    return out.length ? out : [''];
  }

  function box(o, g = ctx) {
    if (o.t === 'pen' || o.t === 'highlight') {
      if (!o.pts.length) return [0, 0, 0, 0];
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of o.pts) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      return [minX, minY, maxX - minX, maxY - minY];
    }
    if (o.t === 'note') {
      const ls = wrapLines(o, g);
      return [o.x, o.y, Math.max(o.w, o.fs * 2.5), (ls.length * 1.28 + 0.65) * o.fs];
    }
    if (o.t === 'text') {
      const ls = wrapLines(o, g);
      g.font = `700 ${o.fs}px system-ui, -apple-system, sans-serif`;
      let widest = o.fs * 2;
      for (const l of ls) widest = Math.max(widest, g.measureText(l).width + o.fs * 0.4);
      const w = Math.max(o.w, widest);
      return [o.x, o.y, w, (ls.length * 1.24 + 0.3) * o.fs];
    }
    return [
      Math.min(o.x, o.x + o.w),
      Math.min(o.y, o.y + o.h),
      Math.abs(o.w),
      Math.abs(o.h)
    ];
  }

  function normalizeHex(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(s)) {
      return ('#' + s[0] + s[0] + s[1] + s[1] + s[2] + s[2]).toLowerCase();
    }
    if (/^[0-9a-f]{6}$/i.test(s)) {
      return '#' + s.toLowerCase();
    }
    return null;
  }

  function hexToRgb(hex) {
    const h = normalizeHex(hex) || '#000000';
    return {
      r: parseInt(h.slice(1, 3), 16),
      g: parseInt(h.slice(3, 5), 16),
      b: parseInt(h.slice(5, 7), 16)
    };
  }

  function rgbToHex(r, g, b) {
    const h = (n) => clamp(Math.round(Number(n) || 0), 0, 255).toString(16).padStart(2, '0');
    return '#' + h(r) + h(g) + h(b);
  }

  function isLightColor(hex) {
    const { r, g, b } = hexToRgb(hex);
    const lin = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    return lum > 0.42;
  }

  function contrastInk(hex) {
    return isLightColor(hex) ? '#111827' : '#ffffff';
  }

  function drawRotatedBaseImage(g) {
    const rot = session.transform.rot;
    const bw = session.baseW;
    const bh = session.baseH;
    g.save();
    if (rot === 1) {
      g.translate(bh, 0);
      g.rotate(Math.PI / 2);
    } else if (rot === 2) {
      g.translate(bw, bh);
      g.rotate(Math.PI);
    } else if (rot === 3) {
      g.translate(0, bw);
      g.rotate(-Math.PI / 2);
    }
    g.drawImage(imgCanvas, 0, 0);
    g.restore();
  }

  function traceSmoothPath(g, points) {
    if (!points.length) return;
    g.beginPath();
    if (points.length === 1) {
      g.moveTo(points[0][0], points[0][1]);
      g.lineTo(points[0][0] + 0.01, points[0][1]);
      return;
    }
    g.moveTo(points[0][0], points[0][1]);
    if (points.length === 2) {
      g.lineTo(points[1][0], points[1][1]);
      return;
    }
    for (let i = 1; i < points.length - 1; i++) {
      const mx = (points[i][0] + points[i + 1][0]) / 2;
      const my = (points[i][1] + points[i + 1][1]) / 2;
      g.quadraticCurveTo(points[i][0], points[i][1], mx, my);
    }
    const last = points[points.length - 1];
    g.lineTo(last[0], last[1]);
  }

  function paintAllObjects(g) {
    // Draw translucent highlighter strokes underneath opaque ink, shapes, notes, and redactions
    for (const o of session.objs) {
      if (o.t === 'highlight') paintObject(g, o);
    }
    for (const o of session.objs) {
      if (o.t !== 'highlight') paintObject(g, o);
    }
  }

  function paintObject(g, o) {
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';

    if (o.t === 'circle') {
      const [a, b, w, h] = box(o, g);
      const rx = Math.max(w / 2, 0.5);
      const ry = Math.max(h / 2, 0.5);
      if (Number.isFinite(a + b + rx + ry) && (w > 0 || h > 0)) {
        g.strokeStyle = o.c;
        g.lineWidth = strokeWidthFor(o.th);
        g.beginPath();
        g.ellipse(a + w / 2, b + h / 2, rx, ry, 0, 0, Math.PI * 2);
        g.stroke();
      }
    } else if (o.t === 'rect') {
      const [a, b, w, h] = box(o, g);
      g.strokeStyle = o.c;
      g.lineWidth = strokeWidthFor(o.th);
      g.strokeRect(a, b, w, h);
    } else if (o.t === 'redact') {
      const [a, b, w, h] = box(o, g);
      g.globalAlpha = 1;
      const m = g.getTransform();
      const p = m.transformPoint(new DOMPoint(a, b));
      const q = m.transformPoint(new DOMPoint(a + w, b + h));
      const x = Math.floor(p.x), y = Math.floor(p.y);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = '#000000';
      g.fillRect(x, y, Math.ceil(q.x) - x, Math.ceil(q.y) - y);
    } else if (o.t === 'pen') {
      if (o.pts.length) {
        g.strokeStyle = o.c;
        g.lineWidth = strokeWidthFor(o.th);
        traceSmoothPath(g, o.pts);
        g.stroke();
      }
    } else if (o.t === 'highlight') {
      if (o.pts.length) {
        g.globalAlpha = HIGHLIGHT_ALPHA;
        g.strokeStyle = o.c;
        g.lineWidth = strokeWidthFor(o.th, true);
        traceSmoothPath(g, o.pts);
        g.stroke();
      }
    } else if (o.t === 'line') {
      g.strokeStyle = o.c;
      g.lineWidth = strokeWidthFor(o.th);
      g.beginPath();
      g.moveTo(o.x, o.y);
      g.lineTo(o.x + o.w, o.y + o.h);
      g.stroke();
    } else if (o.t === 'arrow') {
      const lw = strokeWidthFor(o.th);
      const ex = o.x + o.w;
      const ey = o.y + o.h;
      const ang = Math.atan2(o.h, o.w);
      const headLen = Math.max(lw * 4.4, Math.min(Math.hypot(o.w, o.h) * 0.45, lw * 6));
      g.strokeStyle = o.c;
      g.lineWidth = lw;
      g.beginPath();
      g.moveTo(o.x, o.y);
      g.lineTo(ex, ey);
      if (Math.hypot(o.w, o.h) > 1) {
        g.moveTo(ex, ey);
        g.lineTo(ex - headLen * Math.cos(ang - 0.52), ey - headLen * Math.sin(ang - 0.52));
        g.moveTo(ex, ey);
        g.lineTo(ex - headLen * Math.cos(ang + 0.52), ey - headLen * Math.sin(ang + 0.52));
      }
      g.stroke();
    } else if (o.t === 'note') {
      const [a, b, w, h] = box(o, g);
      const rad = Math.min(o.fs * 0.35, 16);
      g.globalAlpha = 1;
      g.fillStyle = o.c;
      roundRect(g, a, b, w, h, rad);
      g.fill();
      if (isLightColor(o.c)) {
        g.strokeStyle = 'rgba(17,24,39,0.28)';
        g.lineWidth = Math.max(1.5, o.fs * 0.05);
        g.stroke();
      }
      g.fillStyle = contrastInk(o.c);
      g.textBaseline = 'top';
      const ls = wrapLines(o, g);
      ls.forEach((l, i) => {
        g.fillText(l, a + o.fs * 0.5, b + o.fs * (0.34 + i * 1.28));
      });
    } else if (o.t === 'text') {
      const [a, b] = box(o, g);
      const ls = wrapLines(o, g);
      g.textBaseline = 'top';
      g.lineWidth = Math.max(3, o.fs * 0.16);
      g.strokeStyle = isLightColor(o.c) ? 'rgba(15,23,42,0.88)' : 'rgba(255,255,255,0.92)';
      g.fillStyle = o.c;
      ls.forEach((l, i) => {
        const ty = b + o.fs * (0.15 + i * 1.24);
        g.strokeText(l, a + o.fs * 0.15, ty);
        g.fillText(l, a + o.fs * 0.15, ty);
      });
    }

    g.restore();
  }

  function roundRect(g, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + rad, y);
    g.arcTo(x + w, y, x + w, y + h, rad);
    g.arcTo(x + w, y + h, x, y + h, rad);
    g.arcTo(x, y + h, x, y, rad);
    g.arcTo(x, y, x + w, y, rad);
    g.closePath();
  }

  // --- Handles & Hit Testing ---
  function getHandles(o) {
    if (o.t === 'pen' || o.t === 'highlight') return [];
    if (o.t === 'arrow' || o.t === 'line') {
      return [
        { k: 'start', x: o.x, y: o.y },
        { k: 'end', x: o.x + o.w, y: o.y + o.h }
      ];
    }
    const [a, b, w, h] = box(o);
    return [
      { k: 'nw', x: a, y: b },
      { k: 'ne', x: a + w, y: b },
      { k: 'sw', x: a, y: b + h },
      { k: 'se', x: a + w, y: b + h }
    ];
  }

  function hitHandle(o, p) {
    const rad = 24 / view.s;
    let best = null;
    let bestD = rad;
    for (const h of getHandles(o)) {
      const d = Math.hypot(p[0] - h.x, p[1] - h.y);
      if (d <= bestD) { bestD = d; best = h; }
    }
    return best;
  }

  function distToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(px - x1, py - y1);
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function hitObject(o, p, padPx = 14) {
    const pad = padPx / view.s;
    if (o.t === 'redact' || o.t === 'note' || o.t === 'text') {
      const [a, b, w, h] = box(o);
      return p[0] >= a - pad && p[0] <= a + w + pad && p[1] >= b - pad && p[1] <= b + h + pad;
    }
    if (o.t === 'line' || o.t === 'arrow') {
      const lw = strokeWidthFor(o.th) / 2;
      return distToSeg(p[0], p[1], o.x, o.y, o.x + o.w, o.y + o.h) <= lw + pad;
    }
    if (o.t === 'pen' || o.t === 'highlight') {
      const lw = strokeWidthFor(o.th, o.t === 'highlight') / 2;
      for (let i = 0; i < o.pts.length; i++) {
        if (i === 0) {
          if (Math.hypot(p[0] - o.pts[0][0], p[1] - o.pts[0][1]) <= lw + pad) return true;
        } else if (distToSeg(p[0], p[1], o.pts[i - 1][0], o.pts[i - 1][1], o.pts[i][0], o.pts[i][1]) <= lw + pad) {
          return true;
        }
      }
      return false;
    }
    if (o.t === 'rect') {
      const [a, b, w, h] = box(o);
      const tol = strokeWidthFor(o.th) / 2 + pad;
      const onLeft = distToSeg(p[0], p[1], a, b, a, b + h) <= tol;
      const onRight = distToSeg(p[0], p[1], a + w, b, a + w, b + h) <= tol;
      const onTop = distToSeg(p[0], p[1], a, b, a + w, b) <= tol;
      const onBot = distToSeg(p[0], p[1], a, b + h, a + w, b + h) <= tol;
      return onLeft || onRight || onTop || onBot;
    }
    if (o.t === 'circle') {
      const [a, b, w, h] = box(o);
      const rx = Math.max(w / 2, 1);
      const ry = Math.max(h / 2, 1);
      const cx = a + w / 2;
      const cy = b + h / 2;
      const tol = strokeWidthFor(o.th) / 2 + pad;
      // Approximate distance to ellipse perimeter
      const nx = (p[0] - cx) / rx;
      const ny = (p[1] - cy) / ry;
      const d = Math.hypot(nx, ny);
      if (d === 0) return Math.min(rx, ry) <= tol;
      const approxDist = Math.abs(d - 1) * Math.hypot((p[0] - cx) / d, (p[1] - cy) / d);
      return approxDist <= tol;
    }
    return false;
  }

  function findTopHit(p, padPx = 14) {
    for (let i = session.objs.length - 1; i >= 0; i--) {
      if (hitObject(session.objs[i], p, padPx)) return session.objs[i];
    }
    return null;
  }

  function findAllHits(p, padPx = 14) {
    const out = [];
    for (let i = session.objs.length - 1; i >= 0; i--) {
      if (hitObject(session.objs[i], p, padPx)) out.push(session.objs[i]);
    }
    return out;
  }

  // --- Viewport & Coordinate Conversion ---
  function activeFrame() {
    if (cropMode) {
      const rs = curRotSize();
      return { x: 0, y: 0, w: rs.w, h: rs.h };
    }
    return session.transform.crop;
  }

  function fit() {
    if (!imgCanvas) return;
    const W = cv.clientWidth || stage.clientWidth || 320;
    const H = cv.clientHeight || stage.clientHeight || 320;
    const f = activeFrame();
    if (!f.w || !f.h) return;
    const pad = cropMode ? 0.88 : 0.95;
    view.s = Math.min(W / f.w, H / f.h) * pad;
    fitScaleRef = view.s;
    view.x = (W - f.w * view.s) / 2;
    view.y = (H - f.h * view.s) / 2;
    isFitted = true;
    prevStageW = W;
    prevStageH = H;
    updateZoomPill();
  }

  function clampView() {
    if (!imgCanvas) return;
    const W = cv.clientWidth;
    const H = cv.clientHeight;
    if (W <= 0 || H <= 0) return;
    const f = activeFrame();
    const imgW = f.w * view.s;
    const imgH = f.h * view.s;
    const keep = 48;
    const minX = Math.min(keep - imgW, W - keep);
    const maxX = Math.max(keep - imgW, W - keep);
    const minY = Math.min(keep - imgH, H - keep);
    const maxY = Math.max(keep - imgH, H - keep);
    view.x = clamp(view.x, minX, maxX);
    view.y = clamp(view.y, minY, maxY);
  }

  function canvasPt(e) {
    const r = cv.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  function toRot(cp) {
    const f = activeFrame();
    return [(cp[0] - view.x) / view.s + f.x, (cp[1] - view.y) / view.s + f.y];
  }

  function updateZoomPill() {
    const pill = $('zoomPill');
    if (!imgCanvas || cropMode) {
      pill.hidden = true;
      return;
    }
    const pct = Math.round((view.s / Math.max(fitScaleRef, 0.0001)) * 100);
    if (Math.abs(pct - 100) <= 2) {
      pill.hidden = true;
    } else {
      pill.textContent = `${pct}% · Fit`;
      pill.hidden = false;
    }
  }

  // --- Main Render Loop ---
  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = cv.clientWidth;
    const H = cv.clientHeight;
    if (W <= 0 || H <= 0) return;

    const pw = Math.round(W * dpr);
    const ph = Math.round(H * dpr);
    if (cv.width !== pw || cv.height !== ph) {
      cv.width = pw;
      cv.height = ph;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);

    if (!imgCanvas) return;

    const f = activeFrame();
    ctx.save();
    ctx.setTransform(dpr * view.s, 0, 0, dpr * view.s, dpr * (view.x - f.x * view.s), dpr * (view.y - f.y * view.s));

    // Drop shadow behind image frame
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.22)';
    ctx.shadowBlur = 16 / view.s;
    ctx.fillStyle = '#fff';
    ctx.fillRect(f.x, f.y, f.w, f.h);
    ctx.restore();

    if (!cropMode) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(f.x, f.y, f.w, f.h);
      ctx.clip();
      drawRotatedBaseImage(ctx);
      paintAllObjects(ctx);
      ctx.restore();
    } else {
      drawRotatedBaseImage(ctx);
      paintAllObjects(ctx);
      drawCropOverlay(ctx);
    }

    // Selection outline & touch handles
    if (!cropMode) {
      const sel = getSelected();
      if (sel) {
        const [a, b, w, h] = box(sel);
        const lw = 2 / view.s;
        ctx.strokeStyle = '#1557d6';
        ctx.lineWidth = lw;
        ctx.setLineDash([6 / view.s, 5 / view.s]);
        ctx.strokeRect(a - 2 / view.s, b - 2 / view.s, w + 4 / view.s, h + 4 / view.s);
        ctx.setLineDash([]);

        const hr = 9 / view.s;
        for (const hd of getHandles(sel)) {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#1557d6';
          ctx.lineWidth = 2.5 / view.s;
          ctx.beginPath();
          ctx.arc(hd.x, hd.y, hr, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      if (tool === 'eraser' && eraserCursor) {
        ctx.strokeStyle = 'rgba(229,35,43,0.9)';
        ctx.fillStyle = 'rgba(229,35,43,0.12)';
        ctx.lineWidth = 2 / view.s;
        ctx.beginPath();
        ctx.arc(eraserCursor[0], eraserCursor[1], 18 / view.s, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    if (pickerActive && pickerDrag?.kind === 'area') {
        const a = pickerDrag.start, b = pickerDrag.end;
        ctx.save(); ctx.strokeStyle = '#00d4ff'; ctx.lineWidth = 2 / view.s;
        ctx.setLineDash([6 / view.s, 4 / view.s]);
        ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0]-a[0]), Math.abs(b[1]-a[1]));
        ctx.restore();
      }
      ctx.restore();
      updateZoomPill();
    }
    function cropHandles(c) {
    return [
      { k: 'nw', x: c.x, y: c.y },
      { k: 'n', x: c.x + c.w / 2, y: c.y },
      { k: 'ne', x: c.x + c.w, y: c.y },
      { k: 'e', x: c.x + c.w, y: c.y + c.h / 2 },
      { k: 'se', x: c.x + c.w, y: c.y + c.h },
      { k: 's', x: c.x + c.w / 2, y: c.y + c.h },
      { k: 'sw', x: c.x, y: c.y + c.h },
      { k: 'w', x: c.x, y: c.y + c.h / 2 }
    ];
  }

  function drawCropOverlay(g) {
    const rs = curRotSize();
    const c = cropDraft;
    g.save();
    g.fillStyle = 'rgba(10, 14, 22, 0.56)';
    // Four scrim rects around crop
    g.fillRect(0, 0, rs.w, c.y);
    g.fillRect(0, c.y + c.h, rs.w, rs.h - (c.y + c.h));
    g.fillRect(0, c.y, c.x, c.h);
    g.fillRect(c.x + c.w, c.y, rs.w - (c.x + c.w), c.h);

    // Border & rule of thirds
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2.5 / view.s;
    g.strokeRect(c.x, c.y, c.w, c.h);

    g.strokeStyle = 'rgba(255,255,255,0.4)';
    g.lineWidth = 1 / view.s;
    for (let i = 1; i <= 2; i++) {
      g.beginPath();
      g.moveTo(c.x + (c.w * i) / 3, c.y);
      g.lineTo(c.x + (c.w * i) / 3, c.y + c.h);
      g.moveTo(c.x, c.y + (c.h * i) / 3);
      g.lineTo(c.x + c.w, c.y + (c.h * i) / 3);
      g.stroke();
    }

    // Large touch-friendly handles
    const r = 10 / view.s;
    for (const h of cropHandles(c)) {
      g.fillStyle = '#ffffff';
      g.strokeStyle = '#1557d6';
      g.lineWidth = 2.5 / view.s;
      g.beginPath();
      g.arc(h.x, h.y, r, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    g.restore();
    $('cropDims').textContent = `${Math.round(c.w)} × ${Math.round(c.h)} px`;
  }

  // --- Offscreen Export Renderer ---
  async function renderExportBlob() {
    if (!imgCanvas) throw new Error('No image loaded');
    const c = session.transform.crop;
    const out = curOutSize();
    const off = document.createElement('canvas');
    off.width = out.w;
    off.height = out.h;
    const g = off.getContext('2d');
    if (!g) {
      releaseCanvas(off);
      throw new Error('Could not initialize export canvas');
    }
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.scale(out.w / c.w, out.h / c.h);
    g.translate(-c.x, -c.y);
    drawRotatedBaseImage(g);
    paintAllObjects(g);
    try {
      return await canvasToPngBlob(off);
    } finally {
      releaseCanvas(off);
    }
  }

  function scheduleRenderReady() {
    if (!imgCanvas) return;
    const mySeq = ++renderSeq;
    readyBlob = null;
    clearTimeout(readyTimer);
    readyTimer = setTimeout(async () => {
      try {
        const blob = await renderExportBlob();
        if (mySeq !== renderSeq) return;
        readyBlob = blob;
        readyBlobKey = mySeq;
        if (!$('exportSheet').hidden) updateExportPreviewMeta();
      } catch {
        // Export button will retry directly if needed
      }
    }, 180);
  }

  // --- History / Mutations ---
  function markChanged(saveImmediately = false) {
    session.rev++;
    session.updatedAt = Date.now();
    hasActiveEdit = true;
    scheduleRenderReady();
    scheduleSave(saveImmediately);
    syncAiHighlight();
    updateUIState();
    draw();
  }

  function commitChange(beforeStr, saveImmediately = false) {
    const afterStr = snap();
    if (beforeStr !== afterStr) {
      past.push(beforeStr);
      if (past.length > MAX_HISTORY) past.shift();
      future = [];
      markChanged(saveImmediately);
    } else {
      draw();
      updateUIState();
    }
  }

  function undo() {
    if (!past.length || cropMode) return;
    if (pickerActive) closePicker();
    future.push(snap());
    restoreSnap(past.pop());
    selId = null;
    fitIfTransformMismatch();
    markChanged(false);
  }

  function redo() {
    if (!future.length || cropMode) return;
    if (pickerActive) closePicker();
    past.push(snap());
    restoreSnap(future.pop());
    selId = null;
    fitIfTransformMismatch();
    markChanged(false);
  }

  let lastRotShown = 0;
  let lastCropKey = '';
  function fitIfTransformMismatch() {
    const key = `${session.transform.rot}:${session.transform.crop.x},${session.transform.crop.y},${session.transform.crop.w},${session.transform.crop.h}`;
    if (session.transform.rot !== lastRotShown || key !== lastCropKey) {
      lastRotShown = session.transform.rot;
      lastCropKey = key;
      fit();
    }
  }

  function hasEdits() {
    const t = session.transform;
    return session.objs.length > 0 ||
      JSON.stringify(t) !== JSON.stringify(validateTransform(null, session.baseW, session.baseH));
  }

  // Back to the imported image. It is one history step, so Undo brings everything back.
  function clearAllEdits() {
    if (!imgCanvas || cropMode || !hasEdits()) return;
    if (pickerActive) closePicker();
    closeMorePanel();
    const before = snap();
    session.objs = [];
    session.transform = validateTransform(null, session.baseW, session.baseH);
    selId = null;
    fitIfTransformMismatch();
    commitChange(before, true);
    toast('Cleared all edits. Tap Undo to restore them.');
  }

  // --- Rotate / Crop / Resize ---
  function rotatePt(px, py, dir, oldW, oldH) {
    return dir === 1 ? [oldH - py, px] : [py, oldW - px];
  }

  function rotateImage(dir) {
    if (!imgCanvas || cropMode) return;
    if (pickerActive) closePicker();
    const before = snap();
    const oldRs = curRotSize();
    session.transform.rot = (session.transform.rot + dir + 4) % 4;

    // Rotate crop box
    const c = session.transform.crop;
    const p1 = rotatePt(c.x, c.y, dir, oldRs.w, oldRs.h);
    const p2 = rotatePt(c.x + c.w, c.y + c.h, dir, oldRs.w, oldRs.h);
    session.transform.crop = {
      x: Math.min(p1[0], p2[0]),
      y: Math.min(p1[1], p2[1]),
      w: Math.abs(p2[0] - p1[0]),
      h: Math.abs(p2[1] - p1[1])
    };
    if (session.transform.outW && session.transform.outH) {
      const tmp = session.transform.outW;
      session.transform.outW = session.transform.outH;
      session.transform.outH = tmp;
    }

    // Rotate all annotations so they stay aligned with image pixels
    for (const o of session.objs) {
      if (o.t === 'pen' || o.t === 'highlight') {
        o.pts = o.pts.map((pt) => rotatePt(pt[0], pt[1], dir, oldRs.w, oldRs.h));
      } else if (o.t === 'arrow' || o.t === 'line') {
        const s = rotatePt(o.x, o.y, dir, oldRs.w, oldRs.h);
        const e = rotatePt(o.x + o.w, o.y + o.h, dir, oldRs.w, oldRs.h);
        o.x = s[0]; o.y = s[1]; o.w = e[0] - s[0]; o.h = e[1] - s[1];
      } else if (o.t === 'circle' || o.t === 'rect' || o.t === 'redact') {
        const a = rotatePt(o.x, o.y, dir, oldRs.w, oldRs.h);
        const b = rotatePt(o.x + o.w, o.y + o.h, dir, oldRs.w, oldRs.h);
        o.x = Math.min(a[0], b[0]);
        o.y = Math.min(a[1], b[1]);
        o.w = Math.abs(b[0] - a[0]);
        o.h = Math.abs(b[1] - a[1]);
      } else if (o.t === 'note' || o.t === 'text') {
        const [bx, by, bw, bh] = box(o);
        const [ncx, ncy] = rotatePt(bx + bw / 2, by + bh / 2, dir, oldRs.w, oldRs.h);
        const newW = oldRs.h;
        const newH = oldRs.w;
        o.x = clamp(ncx - bw / 2, 0, Math.max(0, newW - bw));
        o.y = clamp(ncy - bh / 2, 0, Math.max(0, newH - bh));
      }
    }

    lastRotShown = session.transform.rot;
    lastCropKey = `${session.transform.rot}:${session.transform.crop.x},${session.transform.crop.y},${session.transform.crop.w},${session.transform.crop.h}`;
    fit();
    commitChange(before, true);
    toast(dir === 1 ? 'Rotated 90° clockwise' : 'Rotated 90° counterclockwise', 1800);
  }

  function enterCropMode() {
    if (!imgCanvas) return;
    if (pickerActive) closePicker();
    closeMorePanel();
    selId = null;
    cropMode = true;
    cropDraft = { ...session.transform.crop };
    $('cropBar').hidden = false;
    $('toolbar').hidden = true;
    $('ctxbar').hidden = true;
    fit();
    draw();
  }

  function exitCropMode(apply) {
    if (apply && cropDraft) {
      const before = snap();
      const rs = curRotSize();
      const x = clamp(Math.round(cropDraft.x), 0, Math.max(0, rs.w - MIN_CROP_PX));
      const y = clamp(Math.round(cropDraft.y), 0, Math.max(0, rs.h - MIN_CROP_PX));
      const w = clamp(Math.round(cropDraft.w), Math.min(MIN_CROP_PX, rs.w), rs.w - x);
      const h = clamp(Math.round(cropDraft.h), Math.min(MIN_CROP_PX, rs.h), rs.h - y);
      session.transform.crop = { x, y, w, h };
      session.transform.outW = null;
      session.transform.outH = null;
      lastCropKey = `${session.transform.rot}:${x},${y},${w},${h}`;
      cropMode = false;
      cropDraft = null;
      cropDrag = null;
      $('cropBar').hidden = true;
      updateUIState();
      fit();
      commitChange(before, true);
      toast(`Cropped to ${w} × ${h} px`, 2000);
      return;
    }
    cropMode = false;
    cropDraft = null;
    cropDrag = null;
    $('cropBar').hidden = true;
    updateUIState();
    fit();
    draw();
  }

  function openResizeSheet() {
    if (!imgCanvas) return;
    closeMorePanel();
    const c = session.transform.crop;
    const out = curOutSize();
    $('resizeOrigInfo').textContent = `Current crop: ${Math.round(c.w)} × ${Math.round(c.h)} px`;
    $('resizeW').value = out.w;
    $('resizeH').value = out.h;
    $('resizeLock').checked = true;
    updateResizePreview();
    $('resizeSheet').hidden = false;
  }

  function updateResizePreview() {
    const c = session.transform.crop;
    const w = clamp(Math.round(Number($('resizeW').value) || c.w), MIN_OUT_DIM, MAX_OUT_DIM);
    const h = clamp(Math.round(Number($('resizeH').value) || c.h), MIN_OUT_DIM, MAX_OUT_DIM);
    const mp = ((w * h) / 1e6).toFixed(2);
    const warn = w * h > MAX_PIXELS ? ' (too large — will cap to 16 MP)' : '';
    $('resizePreview').textContent = `Export size: ${w} × ${h} px (${mp} MP)${warn}`;
  }

    // --- Image pixel sampler: never read annotation overlays or redacted source pixels ---
    function pickerStatus(msg) { $('pickerStatus').textContent = msg; }
    // One boundary rule for both modes: any pixel a redaction can visibly touch is excluded.
    // The margin covers outward rounding on screen and in resized exports.
    function redactionRects() {
      const outScale = curOutSize().w / session.transform.crop.w;
      const m = Math.max(1, Math.ceil(1 / Math.min(view.s * (window.devicePixelRatio || 1), outScale)));
      return session.objs.filter(o => o.t === 'redact').map(o => {
        const [a,b,w,h] = box(o);
        return [Math.floor(a) - m, Math.floor(b) - m, Math.ceil(a+w) + m, Math.ceil(b+h) + m];
      });
    }
    function pickerRedacted(x, y) {
      return redactionRects().some(([l,t,r,b]) => x >= l && x < r && y >= t && y < b);
    }
    function pickerInFrame(x, y) {
      const f = session.transform.crop;
      return x >= f.x && y >= f.y && x < f.x+f.w && y < f.y+f.h;
    }
    // Reads one small region of the rotated image through a reused buffer (no full-size copy)
    function readRegion(x, y, w, h) {
      if (!pickerCanvas) pickerCanvas = document.createElement('canvas');
      if (pickerCanvas.width < w || pickerCanvas.height < h) { pickerCanvas.width = w; pickerCanvas.height = h; }
      const g = pickerCanvas.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = false;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, pickerCanvas.width, pickerCanvas.height);
      g.setTransform(1, 0, 0, 1, -x, -y);
      drawRotatedBaseImage(g);
      return g.getImageData(0, 0, w, h).data;
    }
    function releasePickerSource() { if (pickerCanvas) releaseCanvas(pickerCanvas); pickerCanvas = null; }
    function resetPickerResult() {
      ++pickerJob; pickerResult = null;
      $('pickerResult').hidden = true;
      $('pickerHex').value = $('pickerRgb').value = '';
      $('pickerSwatch').style.background = '';
    }
    function showPickerResult(r,g,b) {
      const hex = rgbToHex(r,g,b).toUpperCase();
      pickerResult = hex;
      $('pickerSwatch').style.background = hex;
      $('pickerHex').value = hex;
      $('pickerRgb').value = `rgb(${r}, ${g}, ${b})`;
      $('pickerResult').hidden = false;
      pickerStatus('');
    }
    function samplePoint(p) {
      if (!pickerActive || !imgCanvas) return;
      const x = Math.floor(p[0]), y = Math.floor(p[1]);
      if (!pickerInFrame(x,y)) { pickerStatus('Touch inside the image.'); return; }
      if (pickerRedacted(x,y)) { resetPickerResult(); pickerStatus('Redacted area'); return; }
      try {
        const d = readRegion(x,y,1,1);
        if (!d[3]) { resetPickerResult(); pickerStatus('Transparent pixel'); return; }
        showPickerResult(d[0],d[1],d[2]);
      } catch { pickerStatus('Unable to read image pixels in this browser.'); }
    }
    async function sampleArea(a,b) {
      const job = ++pickerJob;
      const f = session.transform.crop;
      const x0 = Math.max(f.x, Math.floor(Math.min(a[0],b[0])));
      const y0 = Math.max(f.y, Math.floor(Math.min(a[1],b[1])));
      const x1 = Math.min(f.x+f.w, Math.ceil(Math.max(a[0],b[0])));
      const y1 = Math.min(f.y+f.h, Math.ceil(Math.max(a[1],b[1])));
      if (x1<=x0 || y1<=y0) { pickerStatus('Drag a rectangle inside the image.'); return; }
      pickerStatus('Calculating average…');
      let sr=0,sg=0,sb=0,weight=0;
      try {
        const rects = redactionRects();
        const TW = 512, TH = 128, blocked = new Uint8Array(TW * TH);
        for (let y = y0; y < y1; y += TH) for (let x = x0; x < x1; x += TW) {
          if (job !== pickerJob || !pickerActive) return;
          const w = Math.min(TW, x1 - x), h = Math.min(TH, y1 - y), data = readRegion(x, y, w, h);
          blocked.fill(0);
          for (const [l,t,r,b] of rects) {
            const from = Math.max(0, l - x), to = Math.min(w, r - x);
            if (to <= from) continue;
            for (let row = Math.max(0, t - y); row < Math.min(h, b - y); row++) blocked.fill(1, row * w + from, row * w + to);
          }
          for (let n = 0; n < w * h; n++) {
            const i = n * 4, alpha = data[i+3] / 255;
            if (blocked[n] || !alpha) continue;
            sr += data[i] * alpha; sg += data[i+1] * alpha; sb += data[i+2] * alpha; weight += alpha;
          }
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        if(job!==pickerJob || !pickerActive) return;
        if(!weight) { resetPickerResult(); pickerStatus('No available colors to sample.'); return; }
        showPickerResult(Math.round(sr/weight),Math.round(sg/weight),Math.round(sb/weight));
      } catch { pickerStatus('Unable to calculate colors in this browser.'); }
    }
    function closePicker() {
      resetPickerResult(); pickerActive=false; pickerDrag=null; releasePickerSource();
      $('pickerPanel').hidden=true; $('btnPicker').classList.remove('on');
      setTool(pickerPrevTool); draw();
    }
    function openPicker() {
      if(!imgCanvas) { toast('Import an image first.'); return; }
      closeMorePanel(); pickerPrevTool=tool; setTool('select');
      pickerActive=true; pickerMode='point'; pickerDrag=null; resetPickerResult();
      $('pickerPanel').hidden=false;
      $('pickerPoint').setAttribute('aria-pressed','true');
      $('pickerArea').setAttribute('aria-pressed','false');
      pickerStatus('Tap the image to sample a pixel.');
    }
    $('btnPicker').onclick=openPicker;
    $('btnPickerClose').onclick=closePicker;
    for(const [id,mode] of [['pickerPoint','point'],['pickerArea','area']]) {
      $(id).onclick=()=>{ pickerMode=mode; resetPickerResult(); pickerDrag=null;
        $('pickerPoint').setAttribute('aria-pressed',String(mode==='point'));
        $('pickerArea').setAttribute('aria-pressed',String(mode==='area'));
        pickerStatus(mode==='point'?'Tap or drag to sample a pixel.':'Drag a rectangle to average colors.'); draw(); };
    }
    async function copyPickerValue(id) {
      if(!pickerResult) return;
      const text=$(id).value;
      try { await navigator.clipboard.writeText(text); pickerStatus('Copied '+text); }
      catch { $(id).focus(); $(id).select(); pickerStatus('Copy blocked. Select and copy the value manually.'); }
    }
    $('pickerCopyHex').onclick=()=>copyPickerValue('pickerHex');
    $('pickerCopyRgb').onclick=()=>copyPickerValue('pickerRgb');
    $('pickerUse').onclick=()=>{
      if(!pickerResult) return;
      color=customColor=customColorDraft=pickerResult.toLowerCase();
      try { localStorage.setItem(CUSTOM_COLOR_KEY,customColor); } catch {}
      // Never recolor an existing selection.
      closePicker(); selId=null; updateUIState(); draw();
    };
  // --- Pointer Event Arbitration ---
  function twoPointers() {
    const arr = [...pts.values()];
    const a = arr[0];
    const b = arr[1];
    return {
      d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1,
      m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    };
  }

  function applyCornerResize(m, orig, kind, p) {
    if (m.t === 'arrow' || m.t === 'line') {
      if (kind === 'start') {
        const ex = orig.x + orig.w;
        const ey = orig.y + orig.h;
        m.x = p[0];
        m.y = p[1];
        m.w = ex - p[0];
        m.h = ey - p[1];
      } else {
        m.w = p[0] - orig.x;
        m.h = p[1] - orig.y;
      }
      return;
    }

    const [obx, oby, obw, obh] = box(orig);
    if (m.t === 'note' || m.t === 'text') {
      const anchorX = (kind === 'nw' || kind === 'sw') ? obx + obw : obx;
      const newW = Math.max(orig.fs * 3, Math.abs(p[0] - anchorX));
      const scale = clamp(newW / Math.max(orig.w, 1), 0.35, 3.5);
      m.w = orig.w * scale;
      m.fs = clamp(orig.fs * scale, Math.max(10, shortSide() * 0.015), shortSide() * 0.22);
      if (kind === 'nw' || kind === 'sw') m.x = anchorX - m.w;
      if (kind === 'nw' || kind === 'ne') {
        const [, , , nh] = box(m);
        m.y = (oby + obh) - nh;
      }
      return;
    }

    // circle, rect, redact: anchor opposite corner!
    const ax = (kind === 'nw' || kind === 'sw') ? obx + obw : obx;
    const ay = (kind === 'nw' || kind === 'ne') ? oby + obh : oby;
    m.x = Math.min(ax, p[0]);
    m.y = Math.min(ay, p[1]);
    m.w = Math.abs(p[0] - ax);
    m.h = Math.abs(p[1] - ay);
  }

  function cancelActiveDrag() {
    if (drag?.before) {
      restoreSnap(drag.before);
      selId = drag.prevSelId ?? null;
    }
    drag = null;
    cropDrag = null;
    cv.classList.remove('panning', 'moving-obj');
  }

  // Optional iOS diagnostic overlay (?debug=1 in URL only — hidden in normal use)
  const DEBUG_PTR = (() => {
    try { return new URLSearchParams(location.search).has('debug'); } catch { return false; }
  })();
  let debugHud = null;
  function logPtr(evName, detail = '') {
    if (!DEBUG_PTR) return;
    if (!debugHud) {
      debugHud = document.createElement('div');
      debugHud.style.cssText = 'position:fixed;left:8px;top:62px;z-index:50;padding:4px 8px;border-radius:6px;background:rgba(0,0,0,.78);color:#fff;font:11px/1.3 ui-monospace,monospace;pointer-events:none;max-width:92vw;white-space:pre-wrap';
      document.body.appendChild(debugHud);
    }
    debugHud.textContent = `${evName} t=${tool} pts=${pts.size} d=${drag?.kind || '-'} v=(${Math.round(view.x)},${Math.round(view.y)},${view.s.toFixed(2)}) ${detail}`;
  }

  function resetPointers() {
    pts.clear();
    ptrMeta.clear();
    pinch = null;
    if (drag) cancelActiveDrag();
      if(pickerActive) { pickerDrag=null; ++pickerJob; }
    }
    // Track pointer types so ghost touch IDs left behind by iOS WebKit interruptions can be purged safely
  const ptrMeta = new Map();

  // Gold-standard iOS Safari guard: non-passive touchstart/touchmove prevent Safari from hijacking
  // single-finger drags as rubber-band scroll/bounce and firing premature pointercancel.
  cv.addEventListener('touchstart', (e) => {
    if (!imgCanvas) return;
    e.preventDefault();
  }, { passive: false });

  cv.addEventListener('touchmove', (e) => {
    if (!imgCanvas) return;
    e.preventDefault();
  }, { passive: false });

  cv.addEventListener('pointerdown', (e) => {
    if (!imgCanvas) return;
    if (e.button !== undefined && e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    // NOTE: Do NOT call cv.setPointerCapture() here on touch — iOS Safari frequently fires
    // premature lostpointercapture on <canvas>, which killed active Move drags. Instead we
    // track pointermove/pointerup/pointercancel directly on window so drags survive anywhere.
    const cp = canvasPt(e);
    // A new primary pointer means no other of its type is still down, so anything left over is stale
    if (e.isPrimary) {
      for (const [id, meta] of [...ptrMeta.entries()]) {
        if (meta.type === e.pointerType && id !== e.pointerId) {
          pts.delete(id);
          ptrMeta.delete(id);
          pinch = null;
          if (drag) cancelActiveDrag();
        }
      }
    }
    pts.set(e.pointerId, cp);
    ptrMeta.set(e.pointerId, { type: e.pointerType || 'touch' });
    logPtr('pdown', `id=${e.pointerId} ${e.pointerType}`);

    // Late second finger cancels stroke/drag and transitions smoothly to pinch/pan
    if (pts.size === 2) {
      cancelActiveDrag();
        if(pickerActive) { pickerDrag=null; ++pickerJob; }
        pinch = twoPointers();
      logPtr('pinch:start');
      draw();
      return;
    }
    if (pts.size > 2) return;

    const p = toRot(cp);
      if (pickerActive) {
        resetPickerResult();
        pickerDrag = {kind:pickerMode, start:p, end:p};
        if(pickerMode==='point') samplePoint(p);
        else draw();
        return;
      }
      // Crop mode handling
    if (cropMode && cropDraft) {
      const rs = curRotSize();
      const hit = cropHandles(cropDraft).find((h) => Math.hypot(p[0] - h.x, p[1] - h.y) <= 28 / view.s);
      if (hit) {
        cropDrag = { k: hit.k, start: p, orig: { ...cropDraft }, rs };
      } else if (p[0] >= cropDraft.x && p[0] <= cropDraft.x + cropDraft.w && p[1] >= cropDraft.y && p[1] <= cropDraft.y + cropDraft.h) {
        cropDrag = { k: 'move', start: p, orig: { ...cropDraft }, rs };
      } else {
        cropDrag = { k: 'pan', lastCp: cp };
      }
      return;
    }

    const before = snap();
    const prevSelId = selId;

    if (tool === 'eraser') {
      eraserCursor = p;
      const erased = new Set();
      const hit = findTopHit(p, 16);
      if (hit) {
        session.objs = session.objs.filter((o) => o.id !== hit.id);
        erased.add(hit.id);
        if (selId === hit.id) selId = null;
      }
      drag = { kind: 'erase', before, prevSelId, erased };
      draw();
      return;
    }

    // Combined Select tool:
    // - Resize handle drag resizes only the selected annotation
    // - Annotation body drag moves only that annotation (tap cycles overlapping objects)
    // - Empty canvas tap deselects; empty canvas drag pans the entire image
    if (tool === 'select') {
      const sel = getSelected();
      if (sel) {
        const hd = hitHandle(sel, p);
        if (hd) {
          drag = { kind: 'resize', id: sel.id, handle: hd.k, orig: JSON.parse(JSON.stringify(sel)), before, prevSelId };
          return;
        }
      }
      const hits = findAllHits(p, 14);
      if (hits.length) {
        const alreadyIdx = hits.findIndex((o) => o.id === selId);
        // If user taps an already-selected object, drag moves THAT object; if they tap without moving,
        // finishPointer cycles to the next overlapping object underneath.
        const target = alreadyIdx >= 0 ? hits[alreadyIdx] : hits[0];
        selId = target.id;
        drag = {
          kind: 'move',
          id: target.id,
          start: p,
          startCp: cp,
          orig: JSON.parse(JSON.stringify(target)),
          hits: hits.map((o) => o.id),
          tappedAlreadySelected: alreadyIdx >= 0,
          before,
          prevSelId
        };
        cv.classList.add('moving-obj');
        updateUIState();
        draw();
        return;
      }
      selId = null;
      drag = { kind: 'pan', lastCp: cp };
      cv.classList.add('panning');
      updateUIState();
      draw();
      return;
    }

    // In drawing tools: allow resizing/moving the *currently selected* object directly
    const sel = getSelected();
    if (sel) {
      const hd = hitHandle(sel, p);
      if (hd) {
        drag = { kind: 'resize', id: sel.id, handle: hd.k, orig: JSON.parse(JSON.stringify(sel)), before, prevSelId };
        return;
      }
      if (hitObject(sel, p, 8)) {
        drag = { kind: 'move', id: sel.id, start: p, startCp: cp, orig: JSON.parse(JSON.stringify(sel)), before, prevSelId };
        return;
      }
    }

    // Create new annotation (do not steal clicks from unselected shapes while dragging!)
    if (tool === 'note' || tool === 'text') {
      const rs = curRotSize();
      const fs = defaultFontSize();
      const w = tool === 'note' ? shortSide() * 0.56 : shortSide() * 0.48;
      const obj = {
        id: uid(),
        t: tool,
        c: color,
        x: clamp(p[0], 0, Math.max(0, rs.w - w)),
        y: clamp(p[1], 0, Math.max(0, rs.h - fs * 2)),
        w,
        fs,
        text: ''
      };
      session.objs.push(obj);
      selId = obj.id;
      drag = { kind: 'newText', id: obj.id, startCp: cp, start: p, before, prevSelId };
      draw();
      return;
    }

    selId = null;
    const obj = (tool === 'pen' || tool === 'highlight')
      ? { id: uid(), t: tool, c: color, th: thickness, pts: [p] }
      : { id: uid(), t: tool, c: tool === 'redact' ? '#000000' : color, th: thickness, x: p[0], y: p[1], w: 0, h: 0 };
    if (tool === 'redact') delete obj.th;
    session.objs.push(obj);
    drag = { kind: 'make', id: obj.id, startCp: cp, start: p, before, prevSelId, moved: false };
    draw();
  });

  window.addEventListener('pointermove', (e) => {
    if (!imgCanvas) return;
    if (!pts.has(e.pointerId)) {
      if (tool === 'eraser' && e.pointerType === 'mouse' && e.target === cv) {
        eraserCursor = toRot(canvasPt(e));
        draw();
      }
      return;
    }
    e.preventDefault();
    const cp = canvasPt(e);
    pts.set(e.pointerId, cp);

    if (pts.size >= 2) {
      if (!pinch) {
        cancelActiveDrag();
        pinch = twoPointers();
      }
      const next = twoPointers();
      const f = activeFrame();
      const imgMidX = (pinch.m[0] - view.x) / view.s + f.x;
      const imgMidY = (pinch.m[1] - view.y) / view.s + f.y;
      const minScale = Math.min(0.05, fitScaleRef * 0.4);
      view.s = clamp(view.s * (next.d / pinch.d), minScale, 12);
      view.x = next.m[0] - (imgMidX - f.x) * view.s;
      view.y = next.m[1] - (imgMidY - f.y) * view.s;
      isFitted = false;
      clampView();
      pinch = next;
      draw();
      return;
    }

    const p = toRot(cp);
      if (pickerActive && pickerDrag) {
        pickerDrag.end=p;
        if(pickerMode==='point') samplePoint(p); else draw();
        return;
      }
      if (cropMode && cropDrag) {
      const { k, orig, start, rs } = cropDrag;
      if (k === 'pan') {
        view.x += cp[0] - cropDrag.lastCp[0];
        view.y += cp[1] - cropDrag.lastCp[1];
        cropDrag.lastCp = cp;
        clampView();
        draw();
        return;
      }
      const dx = p[0] - start[0];
      const dy = p[1] - start[1];
      let { x, y, w, h } = orig;
      if (k === 'move') {
        x = clamp(orig.x + dx, 0, rs.w - orig.w);
        y = clamp(orig.y + dy, 0, rs.h - orig.h);
      } else {
        let l = x, t = y, r = x + w, b = y + h;
        const minC = Math.min(MIN_CROP_PX, rs.w, rs.h);
        if (k.includes('w')) l = clamp(orig.x + dx, 0, r - minC);
        if (k.includes('e')) r = clamp(orig.x + orig.w + dx, l + minC, rs.w);
        if (k.includes('n')) t = clamp(orig.y + dy, 0, b - minC);
        if (k.includes('s')) b = clamp(orig.y + orig.h + dy, t + minC, rs.h);
        x = l; y = t; w = r - l; h = b - t;
      }
      cropDraft = { x, y, w, h };
      draw();
      return;
    }

    if (!drag) return;

    if (drag.kind === 'pan') {
      view.x += cp[0] - drag.lastCp[0];
      view.y += cp[1] - drag.lastCp[1];
      drag.lastCp = cp;
      isFitted = false;
      clampView();
      logPtr('pan', `id=${e.pointerId}`);
      draw();
      return;
    }

    if (drag.kind === 'erase') {
      eraserCursor = p;
      const hit = findTopHit(p, 16);
      if (hit && !drag.erased.has(hit.id)) {
        session.objs = session.objs.filter((o) => o.id !== hit.id);
        drag.erased.add(hit.id);
        if (selId === hit.id) selId = null;
      }
      draw();
      return;
    }

    const m = session.objs.find((o) => o.id === drag.id);
    if (!m) return;

    if (drag.kind === 'make') {
      if (Math.hypot(cp[0] - drag.startCp[0], cp[1] - drag.startCp[1]) > 5) drag.moved = true;
      if (m.t === 'pen' || m.t === 'highlight') {
        const last = m.pts[m.pts.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1.5 / view.s) {
          m.pts.push(p);
        }
      } else {
        m.w = p[0] - drag.start[0];
        m.h = p[1] - drag.start[1];
      }
      draw();
      return;
    }

    if (drag.kind === 'move') {
      // Ignore finger wobble until the pointer has really moved
      if (!drag.moved && Math.hypot(cp[0] - drag.startCp[0], cp[1] - drag.startCp[1]) < 6) return;
      drag.moved = true;
      const dx = p[0] - drag.start[0];
      const dy = p[1] - drag.start[1];
      const orig = drag.orig;
      if (m.t === 'pen' || m.t === 'highlight') {
        m.pts = orig.pts.map((pt) => [pt[0] + dx, pt[1] + dy]);
      } else {
        m.x = orig.x + dx;
        m.y = orig.y + dy;
      }
      draw();
      return;
    }

    if (drag.kind === 'resize') {
      applyCornerResize(m, drag.orig, drag.handle, p);
      draw();
    }
  }, { passive: false });

  function finishPointer(e, isCancel) {
    pts.delete(e.pointerId);
    ptrMeta.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
      if(pickerActive && pickerDrag) {
        const d=pickerDrag; pickerDrag=null;
        if(!isCancel && d.kind==='area') sampleArea(d.start,d.end);
        draw(); return;
      }
    if (!pts.size) requestAnimationFrame(onStageResize);
    logPtr(isCancel ? 'pcancel' : 'pup', `id=${e.pointerId}`);

    if (cropDrag) {
      cropDrag = null;
      return;
    }
    if (!drag) return;

    const d = drag;
    drag = null;
    cv.classList.remove('panning', 'moving-obj');
    if (tool === 'eraser' && e.pointerType !== 'mouse') eraserCursor = null;

    if (isCancel) {
      if (d.kind === 'pan') {
        // Keep the current pan position on cancel rather than snapping backwards unexpectedly
        return;
      }
      if (d.before) {
        restoreSnap(d.before);
        selId = d.prevSelId ?? null;
      }
      updateUIState();
      draw();
      return;
    }

    if (d.kind === 'pan') return;

    if (d.kind === 'newText') {
      // Quick tap on an existing note/text selects it instead of stacking a blank one on top
      const curCp = canvasPt(e);
      if (Math.hypot(curCp[0] - d.startCp[0], curCp[1] - d.startCp[1]) < 8) {
        const hitExisting = session.objs.slice(0, -1).reverse().find((o) => (o.t === 'note' || o.t === 'text') && hitObject(o, d.start, 10));
        if (hitExisting) {
          session.objs.pop();
          selId = hitExisting.id;
          updateUIState();
          draw();
          return;
        }
      }
      openEditor(d.id, d.before, true);
      return;
    }

    if (d.kind === 'make') {
      const m = session.objs.find((o) => o.id === d.id);
      if (m) {
        if (m.t === 'pen' || m.t === 'highlight') {
          if (!d.moved && m.pts.length === 1) {
            // Keep single dot tap for pen/highlight? Check if user tapped an object
            const hit = session.objs.slice(0, -1).reverse().find((o) => hitObject(o, d.start, 10));
            if (hit) {
              session.objs.pop();
              selId = hit.id;
              updateUIState();
              draw();
              return;
            }
          }
          selId = null;
        } else {
          const distPx = Math.hypot(m.w, m.h) * view.s;
          if (distPx < 5) {
            session.objs.pop();
            const hit = findTopHit(d.start, 12);
            selId = hit ? hit.id : null;
            updateUIState();
            draw();
            return;
          }
          normalizeBox(m);
          selId = m.id;
        }
      }
      commitChange(d.before);
      return;
    }

    if (d.kind === 'resize') {
      const m = session.objs.find((o) => o.id === d.id);
      if (m) normalizeBox(m);
      commitChange(d.before);
      return;
    }

    if (d.kind === 'move') {
      // Quick tap on an already-selected overlapping object cycles selection to the object underneath
      if (d.tappedAlreadySelected && d.hits && d.hits.length > 1 && !d.moved) {
        const curIdx = d.hits.indexOf(d.id);
        const nextId = d.hits[(curIdx + 1) % d.hits.length];
        selId = nextId;
        updateUIState();
        draw();
        return;
      }
      commitChange(d.before);
      return;
    }

    if (d.kind === 'erase') {
      commitChange(d.before);
    }
  }

  window.addEventListener('pointerup', (e) => {
    if (pts.has(e.pointerId) || drag || cropDrag) finishPointer(e, false);
  });
  window.addEventListener('pointercancel', (e) => {
    if (pts.has(e.pointerId) || drag || cropDrag) finishPointer(e, true);
  });
  window.addEventListener('blur', resetPointers);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') resetPointers();
  });

  // Mouse wheel / Trackpad zoom
  cv.addEventListener('wheel', (e) => {
    if (!imgCanvas) return;
    e.preventDefault();
    const cp = canvasPt(e);
    const f = activeFrame();
    const imgX = (cp[0] - view.x) / view.s + f.x;
    const imgY = (cp[1] - view.y) / view.s + f.y;
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
    const minScale = Math.min(0.05, fitScaleRef * 0.4);
    view.s = clamp(view.s * factor, minScale, 12);
    view.x = cp[0] - (imgX - f.x) * view.s;
    view.y = cp[1] - (imgY - f.y) * view.s;
    isFitted = false;
    clampView();
    draw();
  }, { passive: false });

  // Preserve manual zoom & anchor center across viewport / mobile URL bar / keyboard resizes;
  // auto-refit only when user was already at Fit to Screen.
  function onStageResize() {
    if (!imgCanvas) return;
    const W = cv.clientWidth;
    const H = cv.clientHeight;
    if (W <= 0 || H <= 0) return;
    // While a finger is down, leave the view alone so the image doesn't move under it
    // (selecting an object makes the bottom bar taller). Catch up when the gesture ends.
    if (pts.size) {
      draw();
      return;
    }
    if (prevStageW <= 0 || prevStageH <= 0 || isFitted) {
      fit();
    } else if (Math.abs(W - prevStageW) > 0.5 || Math.abs(H - prevStageH) > 0.5) {
      view.x += (W - prevStageW) / 2;
      view.y += (H - prevStageH) / 2;
      prevStageW = W;
      prevStageH = H;
      const f = activeFrame();
      fitScaleRef = Math.min(W / f.w, H / f.h) * (cropMode ? 0.88 : 0.95);
      clampView();
    }
    draw();
  }
  new ResizeObserver(onStageResize).observe(stage);

  // --- Note / Text Editor Sheet (Mobile keyboard safe) ---
  function openEditor(id, beforeStr, isNew = false) {
    closeMorePanel();
    const obj = session.objs.find((o) => o.id === id);
    if (!obj) return;
    noteTargetId = id;
    noteBefore = beforeStr;
    noteIsNew = isNew;
    $('editorTitle').textContent = obj.t === 'note' ? 'Sticky note' : 'Text label';
    $('noteInput').value = obj.text || '';
    $('btnEditorDelete').hidden = isNew;
    document.querySelectorAll('[data-ec]').forEach((b) => {
      b.classList.toggle('on', b.dataset.ec.toLowerCase() === obj.c.toLowerCase());
    });
    $('editorSheet').hidden = false;
    syncEditorColorButtons(obj.c);
    syncEditorViewport();
    setTimeout(() => { $('noteInput').focus(); }, 30);
  }

  function syncEditorColorButtons(activeHex) {
    const norm = (activeHex || '').toLowerCase();
    document.querySelectorAll('[data-ec]').forEach((b) => {
      b.classList.toggle('on', b.dataset.ec.toLowerCase() === norm);
    });
    const ecBtn = $('btnEditorCustomColor');
    ecBtn.style.setProperty('--sw', customColor);
    ecBtn.classList.toggle('on', !PRESET_COLOR_SET.has(norm));
  }

  function closeEditorSheet() {
    $('editorSheet').hidden = true;
    $('editorSheet').style.paddingBottom = '';
    noteTargetId = null;
    noteBefore = null;
    noteIsNew = false;
    try { window.scrollTo(0, 0); } catch {}
  }

  function syncEditorViewport() {
    if ($('editorSheet').hidden || !window.visualViewport) return;
    const vv = window.visualViewport;
    const keyboardH = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    $('editorSheet').style.paddingBottom = `${Math.max(10, keyboardH + 10)}px`;
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncEditorViewport);
    window.visualViewport.addEventListener('scroll', syncEditorViewport);
  }

  document.querySelectorAll('[data-ec]').forEach((b) => {
    b.onclick = () => {
      const obj = session.objs.find((o) => o.id === noteTargetId);
      if (!obj) return;
      obj.c = b.dataset.ec;
      color = b.dataset.ec;
      syncEditorColorButtons(obj.c);
      updateUIState();
      draw();
    };
  });

  // --- Custom Color Picker Sheet ---
  function syncColorSheetPreview(hex) {
    const norm = normalizeHex(hex) || customColor;
    customColorDraft = norm;
    const { r, g, b } = hexToRgb(norm);
    const pv = $('colorPreview');
    pv.style.background = norm;
    pv.style.color = contrastInk(norm);
    $('colorPreviewHex').textContent = norm.toUpperCase();
    $('colorPreviewRgb').textContent = `rgb(${r}, ${g}, ${b})`;
    $('nativeColor').value = norm;
    $('hexError').hidden = true;
  }

  function openColorSheet(target = 'main') {
    closeMorePanel();
    customColorTarget = target;
    let seed = customColor;
    if (target === 'editor') {
      const obj = session.objs.find((o) => o.id === noteTargetId);
      if (obj?.c) seed = normalizeHex(obj.c) || customColor;
    } else {
      const sel = getSelected();
      if (sel && sel.t !== 'redact' && sel.c) seed = normalizeHex(sel.c) || customColor;
      else seed = normalizeHex(color) || customColor;
    }
    syncColorSheetPreview(seed);
    const { r, g, b } = hexToRgb(seed);
    $('hexInput').value = seed;
    $('rgbR').value = r;
    $('rgbG').value = g;
    $('rgbB').value = b;
    $('colorSheet').hidden = false;
  }

  function closeColorSheet() {
    $('colorSheet').hidden = true;
    $('hexError').hidden = true;
  }

  function applyCustomColor() {
    const norm = normalizeHex($('hexInput').value);
    if (!norm) {
      $('hexError').hidden = false;
      $('hexInput').focus();
      return;
    }
    customColor = norm;
    try { localStorage.setItem(CUSTOM_COLOR_KEY, customColor); } catch {}
    color = customColor;

    if (customColorTarget === 'editor') {
      const obj = session.objs.find((o) => o.id === noteTargetId);
      if (obj && obj.t !== 'redact') {
        obj.c = customColor;
        syncEditorColorButtons(obj.c);
      }
      closeColorSheet();
      updateUIState();
      draw();
      return;
    }

    const sel = getSelected();
    if (sel && sel.t !== 'redact') {
      const before = snap();
      sel.c = customColor;
      closeColorSheet();
      commitChange(before);
    } else {
      closeColorSheet();
      updateUIState();
    }
  }

  $('btnCustomColor').onclick = () => openColorSheet('main');
  $('btnEditorCustomColor').onclick = () => openColorSheet('editor');
  $('btnColorCancel').onclick = closeColorSheet;
  $('btnColorUseCancel').onclick = closeColorSheet;
  $('btnColorApply').onclick = applyCustomColor;

  $('nativeColor').oninput = (e) => {
    const norm = normalizeHex(e.target.value);
    if (!norm) return;
    const { r, g, b } = hexToRgb(norm);
    $('hexInput').value = norm;
    $('rgbR').value = r;
    $('rgbG').value = g;
    $('rgbB').value = b;
    syncColorSheetPreview(norm);
  };

  $('hexInput').oninput = (e) => {
    const norm = normalizeHex(e.target.value);
    if (!norm) {
      $('hexError').hidden = e.target.value.trim().length < 4;
      return;
    }
    const { r, g, b } = hexToRgb(norm);
    $('rgbR').value = r;
    $('rgbG').value = g;
    $('rgbB').value = b;
    syncColorSheetPreview(norm);
  };

  $('hexInput').onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); applyCustomColor(); }
  };

  const onRgbInput = () => {
    const r = clamp(Number($('rgbR').value) || 0, 0, 255);
    const g = clamp(Number($('rgbG').value) || 0, 0, 255);
    const b = clamp(Number($('rgbB').value) || 0, 0, 255);
    const hex = rgbToHex(r, g, b);
    $('hexInput').value = hex;
    syncColorSheetPreview(hex);
  };
  $('rgbR').oninput = onRgbInput;
  $('rgbG').oninput = onRgbInput;
  $('rgbB').oninput = onRgbInput;

  $('btnEditorDone').onclick = () => {
    const obj = session.objs.find((o) => o.id === noteTargetId);
    const before = noteBefore;
    if (obj) {
      obj.text = $('noteInput').value.trim();
      if (!obj.text) {
        session.objs = session.objs.filter((o) => o.id !== obj.id);
        selId = null;
      } else {
        selId = obj.id;
      }
    }
    closeEditorSheet();
    commitChange(before);
  };

  $('btnEditorCancel').onclick = () => {
    const before = noteBefore;
    if (noteIsNew && noteTargetId) {
      session.objs = session.objs.filter((o) => o.id !== noteTargetId);
      selId = null;
    } else if (before) {
      restoreSnap(before);
    }
    closeEditorSheet();
    draw();
    updateUIState();
  };

  $('btnEditorDelete').onclick = () => {
    const before = noteBefore;
    if (noteTargetId) {
      session.objs = session.objs.filter((o) => o.id !== noteTargetId);
      selId = null;
    }
    closeEditorSheet();
    commitChange(before);
  };

  // --- Export / Copy / Share / Download ---
  function clearPreviewUrl() {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = null;
    }
  }

  function setExportStatus(msg, kind = '') {
    const el = $('exportStatus');
    el.textContent = msg;
    el.className = 'export-status' + (kind ? ' ' + kind : '');
    el.hidden = !msg;
  }

  function updateExportPreviewMeta() {
    const out = curOutSize();
    const kb = readyBlob ? `${(readyBlob.size / 1024).toFixed(readyBlob.size > 1048576 ? 0 : 1)} KB` : 'preparing…';
    $('exportMeta').textContent = `${out.w} × ${out.h} px · PNG (${readyBlob ? kb : 'preparing…'})`;
    if (readyBlob) {
      clearPreviewUrl();
      previewUrl = URL.createObjectURL(readyBlob);
      $('exportPreview').src = previewUrl;
    }
  }

  async function openExportSheet() {
    if (!imgCanvas) return;
    if (cropMode) exitCropMode(false);
    closeMorePanel();
    setExportStatus('');
    $('fallbackTip').hidden = true;
    $('redactNote').hidden = !session.objs.some((o) => o.t === 'redact');
    $('exportSheet').hidden = false;

    const out = curOutSize();
    $('exportMeta').textContent = `${out.w} × ${out.h} px · PNG (preparing…)`;

    if (readyBlob && readyBlobKey === renderSeq) {
      updateExportPreviewMeta();
    } else {
      const mySeq = renderSeq;
      try {
        const b = await renderExportBlob();
        if (mySeq === renderSeq) {
          readyBlob = b;
          readyBlobKey = mySeq;
        }
        if (!$('exportSheet').hidden) {
          clearPreviewUrl();
          previewUrl = URL.createObjectURL(b);
          $('exportPreview').src = previewUrl;
          $('exportMeta').textContent = `${out.w} × ${out.h} px · PNG (${(b.size / 1024).toFixed(0)} KB)`;
        }
      } catch {
        setExportStatus('Could not render PNG preview. Try resizing smaller or reloading.', 'err');
      }
    }
  }

  function closeExportSheet() {
    $('exportSheet').hidden = true;
    clearPreviewUrl();
    $('exportPreview').removeAttribute('src');
  }

  function doCopyImage(fromQuickBtn = false) {
    if (!imgCanvas) return;
    const report = (msg, kind, showTip = false) => {
      if (fromQuickBtn) {
        if (kind === 'err') {
          openExportSheet().then(() => {
            setExportStatus(msg, 'err');
            $('fallbackTip').hidden = !showTip;
          });
        } else {
          toast(msg, 3200);
        }
      } else {
        setExportStatus(msg, kind);
        $('fallbackTip').hidden = !showTip;
      }
    };

    if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
      report('Direct clipboard copy is not supported in this browser. Use Share Image, Download PNG, or press and hold the preview.', 'err', true);
      return;
    }

    const seq = renderSeq;
    // Safari requires clipboard.write() with a Promise<Blob> to start synchronously inside the tap gesture!
    const dataPromise = (readyBlob && readyBlobKey === renderSeq)
      ? Promise.resolve(readyBlob)
      : renderExportBlob().then((b) => {
          if (seq === renderSeq) { readyBlob = b; readyBlobKey = seq; }
          return b;
        });

    try {
      const item = new ClipboardItem({ 'image/png': dataPromise });
      navigator.clipboard.write([item]).then(
        () => report('Copied PNG to clipboard. Open your chat and paste.', 'ok', false),
        () => report('Copying was blocked by this browser. Use Share Image, Download PNG, or press and hold the preview.', 'err', true)
      );
    } catch {
      // Fallback for older implementations that require a resolved Blob (not Promise)
      if (readyBlob && readyBlobKey === renderSeq) {
        try {
          const item = new ClipboardItem({ 'image/png': readyBlob });
          navigator.clipboard.write([item]).then(
            () => report('Copied PNG to clipboard. Open your chat and paste.', 'ok', false),
            () => report('Copying was blocked. Use Share Image, Download PNG, or press and hold the preview.', 'err', true)
          );
          return;
        } catch {}
      }
      report('Clipboard copy failed here. Use Share Image, Download PNG, or press and hold the preview.', 'err', true);
    }
  }

  async function doShareImage() {
    if (!imgCanvas) return;
    let blob = (readyBlob && readyBlobKey === renderSeq) ? readyBlob : null;
    if (!blob) {
      setExportStatus('Preparing PNG… Tap Share again if blocked.', '');
      try {
        const seq = renderSeq;
        blob = await renderExportBlob();
        if (seq === renderSeq) { readyBlob = blob; readyBlobKey = seq; }
      } catch {
        return setExportStatus('Could not prepare image for sharing. Try Download PNG.', 'err');
      }
    }
    const file = new File([blob], makeFilename(), { type: 'image/png' });
    if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
      setExportStatus('Native sharing is not supported in this browser. Use Copy Image or Download PNG.', 'err');
      $('fallbackTip').hidden = false;
      return;
    }
    try {
      await navigator.share({ files: [file] });
      setExportStatus('Share sheet opened.', 'ok');
    } catch (e) {
      if (e && e.name === 'AbortError') {
        setExportStatus('Sharing canceled.', '');
      } else {
        setExportStatus('Sharing failed. Try Copy Image or Download PNG.', 'err');
        $('fallbackTip').hidden = false;
      }
    }
  }

  async function doDownloadImage() {
    if (!imgCanvas) return;
    try {
      const blob = (readyBlob && readyBlobKey === renderSeq) ? readyBlob : await renderExportBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = makeFilename();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setExportStatus('PNG download started.', 'ok');
    } catch {
      setExportStatus('Download failed. Try press and hold on the preview image.', 'err');
      $('fallbackTip').hidden = false;
    }
  }

  function makeFilename() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `quickmark-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.png`;
  }

  // --- Accessible Annotations List ---
  function openListSheet() {
    if (!imgCanvas) return;
    closeMorePanel();
    const body = $('listBody');
    body.textContent = '';
    if (!session.objs.length) {
      const p = document.createElement('p');
      p.className = 'sheet-desc';
      p.textContent = 'No annotations yet. Pick a tool to mark up your image.';
      body.appendChild(p);
    } else {
      session.objs.forEach((o, i) => {
        const row = document.createElement('div');
        row.className = 'list-item';

        const dot = document.createElement('span');
        dot.className = 'list-dot';
        dot.style.background = o.t === 'redact' ? '#000' : o.c;

        const info = document.createElement('span');
        info.className = 'list-info';
        const label = TOOL_LABELS[o.t] || o.t;
        const snippet = (o.t === 'note' || o.t === 'text') ? `: ${o.text.slice(0, 32)}` : '';
        info.textContent = `${i + 1}. ${label}${snippet}`;

        const btnSel = document.createElement('button');
        btnSel.type = 'button';
        btnSel.textContent = 'Select';
        btnSel.onclick = () => {
          selId = o.id;
          $('listSheet').hidden = true;
          updateUIState();
          draw();
        };

        row.append(dot, info, btnSel);

        if (o.t === 'note' || o.t === 'text') {
          const btnEd = document.createElement('button');
          btnEd.type = 'button';
          btnEd.textContent = 'Edit';
          btnEd.onclick = () => {
            $('listSheet').hidden = true;
            selId = o.id;
            openEditor(o.id, snap(), false);
          };
          row.appendChild(btnEd);
        }

        const btnDel = document.createElement('button');
        btnDel.type = 'button';
        btnDel.className = 'danger-btn';
        btnDel.textContent = 'Del';
        btnDel.setAttribute('aria-label', `Delete ${label} ${i + 1}`);
        btnDel.onclick = () => {
          const before = snap();
          session.objs = session.objs.filter((x) => x.id !== o.id);
          if (selId === o.id) selId = null;
          commitChange(before);
          openListSheet();
        };
        row.appendChild(btnDel);

        body.appendChild(row);
      });
    }
    $('listSheet').hidden = false;
  }

  // --- UI State Sync ---
  function setTool(t) {
      if (pickerActive && t !== 'select') closePicker();
      // Safely cancel any unfinished gesture without resetting zoom/pan or completed annotations
    if (drag || cropDrag) cancelActiveDrag();
    pts.clear();
    ptrMeta.clear();
    pinch = null;
    if (t !== tool) selId = null;
    tool = t;
    if (t !== 'select') ctxbarExplicit = false;
    if (t !== 'eraser') eraserCursor = null;
    document.querySelectorAll('[data-t]').forEach((b) => {
      const on = b.dataset.t === t;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const inMore = MORE_TOOLS.has(t);
    $('btnMore').classList.toggle('on', inMore);
    $('moreLbl').textContent = inMore ? TOOL_LABELS[t] : 'More';
    $('btnMore').setAttribute('aria-label', inMore ? `More tools (${TOOL_LABELS[t]} active)` : 'More tools');
    cv.classList.toggle('select-mode', t === 'select');
    cv.classList.remove('panning', 'moving-obj');
    updateUIState();
    draw();
  }

  function closeMorePanel() {
    $('morePanel').hidden = true;
    $('btnMore').setAttribute('aria-expanded', 'false');
    $('rotateRow').hidden = true;
    $('btnRotateMenu').setAttribute('aria-expanded', 'false');
    $('btnRotateMenu').classList.remove('on');
  }

  function closeAllSheets() {
    aiClose();
    closeVideoPicker();
    $('editorSheet').hidden = true;
    $('resizeSheet').hidden = true;
    closeExportSheet();
    $('listSheet').hidden = true;
    $('colorSheet').hidden = true;
    $('importSheet').hidden = true;
      if(pickerActive) closePicker();
      $('confirmSheet').hidden = true;
  }

  function updateUIState() {
    const hasImg = !!imgCanvas;
    $('empty').hidden = hasImg;
    $('toolbar').hidden = !hasImg || cropMode;
    $('ctxbar').hidden = !hasImg || cropMode || !(new Set(['circle','note','text','pen','highlight','rect','line','arrow','redact']).has(tool) || !!getSelected() || ctxbarExplicit);
    $('btnUndo').disabled = !hasImg || !past.length || cropMode;
    $('btnRedo').disabled = !hasImg || !future.length || cropMode;
    $('btnFit').disabled = !hasImg;
    $('btnClearEdits').disabled = !hasImg || cropMode || !hasEdits();
    $('btnExport').disabled = !hasImg;
    $('btnQuickCopy').disabled = !hasImg;

    const sel = getSelected();
    $('selActions').hidden = !sel;
    $('btnEditText').hidden = !(sel && (sel.t === 'note' || sel.t === 'text'));

    const activeColor = (sel && sel.t !== 'redact') ? sel.c : color;
    const activeNorm = (activeColor || '').toLowerCase();
    const hideColor = (tool === 'redact' && !sel) || (tool === 'eraser' && !sel) || sel?.t === 'redact';
    $('colorGroup').hidden = hideColor;
    document.querySelectorAll('[data-c]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.c.toLowerCase() === activeNorm));
    });
    const ccBtn = $('btnCustomColor');
    ccBtn.style.setProperty('--sw', customColor);
    const isCustomActive = !PRESET_COLOR_SET.has(activeNorm);
    ccBtn.setAttribute('aria-pressed', String(isCustomActive));
    ccBtn.setAttribute('aria-label', isCustomActive ? `Custom color (${activeNorm.toUpperCase()} active)` : `Custom color (${customColor.toUpperCase()})`);

    const activeThick = (sel && THICK_TOOLS.has(sel.t)) ? sel.th : thickness;
    const showThick = (sel && THICK_TOOLS.has(sel.t)) || (!sel && THICK_TOOLS.has(tool));
    $('thickGroup').hidden = !showThick;
    document.querySelectorAll('[data-th]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.th === activeThick));
    });

    const hint = $('toolHint');
    if (tool === 'redact' && !sel) {
      hint.textContent = 'Solid black redaction (opaque)';
      hint.hidden = false;
    } else if (tool === 'highlight' && !sel) {
      hint.textContent = '35% highlighter';
      hint.hidden = false;
    } else if (tool === 'eraser') {
      hint.textContent = 'Drag or tap marks to remove';
      hint.hidden = false;
    } else if (tool === 'select' && !sel) {
      hint.textContent = 'Tap mark to edit · Drag empty area to pan';
      hint.hidden = false;
    } else if (tool === 'select' && sel) {
      hint.textContent = 'Drag mark to move · Drag corners to resize';
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }

    $('listCountLbl').textContent = session.objs.length ? `List (${session.objs.length})` : 'List';
    if (hasImg) {
      const out = curOutSize();
      const c = session.transform.crop;
      const resized = (session.transform.outW && session.transform.outW !== Math.round(c.w)) ||
                      (session.transform.outH && session.transform.outH !== Math.round(c.h));
      $('dimsBadge').textContent = resized
        ? `Output: ${out.w}×${out.h} px (crop ${Math.round(c.w)}×${Math.round(c.h)})`
        : `${out.w} × ${out.h} px`;
    } else {
      $('dimsBadge').textContent = '';
    }
  }

  // --- Wire Up UI Events ---
  document.querySelectorAll('[data-t]').forEach((b) => {
    b.onclick = () => {
      setTool(b.dataset.t);
      closeMorePanel();
    };
  });

  $('btnMore').onclick = () => {
    const opening = $('morePanel').hidden;
    $('morePanel').hidden = !opening;
    $('btnMore').setAttribute('aria-expanded', String(opening));
  };

  // Close More menu when tapping or clicking anywhere outside it (touch & mouse)
  document.addEventListener('pointerdown', (e) => {
    const panel = $('morePanel');
    if (panel.hidden) return;
    if (panel.contains(e.target) || $('btnMore').contains(e.target)) return;
    closeMorePanel();
  }, true);

  document.querySelectorAll('[data-c]').forEach((b) => {
    b.onclick = () => {
      color = b.dataset.c;
      const sel = getSelected();
      if (sel && sel.t !== 'redact') {
        const before = snap();
        sel.c = color;
        commitChange(before);
      } else {
        updateUIState();
      }
    };
  });

  document.querySelectorAll('[data-th]').forEach((b) => {
    b.onclick = () => {
      thickness = b.dataset.th;
      const sel = getSelected();
      if (sel && THICK_TOOLS.has(sel.t)) {
        const before = snap();
        sel.th = thickness;
        commitChange(before);
      } else {
        updateUIState();
      }
    };
  });

  $('btnEditText').onclick = () => {
    const sel = getSelected();
    if (sel && (sel.t === 'note' || sel.t === 'text')) {
      openEditor(sel.id, snap(), false);
    }
  };

  $('btnDeleteSel').onclick = () => {
    if (!selId) return;
    const before = snap();
    session.objs = session.objs.filter((o) => o.id !== selId);
    selId = null;
    commitChange(before);
  };

  $('btnUndo').onclick = undo;
  $('btnRedo').onclick = redo;
  $('btnClearEdits').onclick = clearAllEdits;
  $('btnFit').onclick = () => { if (imgCanvas) { fit(); draw(); } };
  $('zoomPill').onclick = () => { if (imgCanvas) { fit(); draw(); } };

  $('btnCrop').onclick = enterCropMode;
  $('btnCropReset').onclick = () => {
    const rs = curRotSize();
    cropDraft = { x: 0, y: 0, w: rs.w, h: rs.h };
    draw();
  };
  $('btnCropCancel').onclick = () => exitCropMode(false);
  $('btnCropApply').onclick = () => exitCropMode(true);

  $('btnRotateMenu').onclick = () => {
    const opening = $('rotateRow').hidden;
    $('rotateRow').hidden = !opening;
    $('btnRotateMenu').setAttribute('aria-expanded', String(opening));
    $('btnRotateMenu').classList.toggle('on', opening);
  };
  $('btnRotCCW').onclick = () => { rotateImage(-1); };
  $('btnRotCW').onclick = () => { rotateImage(1); };

  $('btnResize').onclick = openResizeSheet;
  $('btnResizeCancel').onclick = () => { $('resizeSheet').hidden = true; };
  $('resizeW').oninput = () => {
    const c = session.transform.crop;
    if ($('resizeLock').checked && c.w > 0) {
      const w = Number($('resizeW').value) || 0;
      $('resizeH').value = Math.max(MIN_OUT_DIM, Math.round((w * c.h) / c.w));
    }
    updateResizePreview();
  };
  $('resizeH').oninput = () => {
    const c = session.transform.crop;
    if ($('resizeLock').checked && c.h > 0) {
      const h = Number($('resizeH').value) || 0;
      $('resizeW').value = Math.max(MIN_OUT_DIM, Math.round((h * c.w) / c.h));
    }
    updateResizePreview();
  };
  document.querySelectorAll('[data-rp]').forEach((b) => {
    b.onclick = () => {
      const c = session.transform.crop;
      const pct = Number(b.dataset.rp);
      $('resizeW').value = Math.max(MIN_OUT_DIM, Math.round(c.w * pct));
      $('resizeH').value = Math.max(MIN_OUT_DIM, Math.round(c.h * pct));
      updateResizePreview();
    };
  });
  document.querySelectorAll('[data-rw]').forEach((b) => {
    b.onclick = () => {
      const c = session.transform.crop;
      const w = Number(b.dataset.rw);
      $('resizeW').value = w;
      $('resizeH').value = Math.max(MIN_OUT_DIM, Math.round((w * c.h) / c.w));
      updateResizePreview();
    };
  });
  $('btnResizeReset').onclick = () => {
    const c = session.transform.crop;
    $('resizeW').value = Math.round(c.w);
    $('resizeH').value = Math.round(c.h);
    updateResizePreview();
  };
  $('btnResizeApply').onclick = () => {
    const c = session.transform.crop;
    let w = clamp(Math.round(Number($('resizeW').value) || c.w), MIN_OUT_DIM, MAX_OUT_DIM);
    let h = clamp(Math.round(Number($('resizeH').value) || c.h), MIN_OUT_DIM, MAX_OUT_DIM);
    if (w * h > MAX_PIXELS) {
      const s = Math.sqrt(MAX_PIXELS / (w * h));
      w = Math.floor(w * s);
      h = Math.floor(h * s);
    }
    const before = snap();
    if (w === Math.round(c.w) && h === Math.round(c.h)) {
      session.transform.outW = null;
      session.transform.outH = null;
    } else {
      session.transform.outW = w;
      session.transform.outH = h;
    }
    $('resizeSheet').hidden = true;
    commitChange(before, true);
    toast(`Output size set to ${w} × ${h} px`, 2200);
  };

  $('btnList').onclick = openListSheet;
  $('btnListClose').onclick = () => { $('listSheet').hidden = true; };

  $('btnTheme').onclick = toggleTheme;
  $('btnEmptyTheme').onclick = toggleTheme;

  $('btnExport').onclick = openExportSheet;
  $('btnQuickCopy').onclick = () => doCopyImage(true);
  $('btnExportClose').onclick = closeExportSheet;
  $('btnCopyImg').onclick = () => doCopyImage(false);
  $('btnShareImg').onclick = doShareImage;
  $('btnDownloadImg').onclick = doDownloadImage;

  async function clearAllWork() {
    cancelActiveUrlLoad();
    const ok = await askConfirm(
      isSecondaryTab ? 'Clear this tab?' : 'Clear image and saved data?',
      isSecondaryTab ? 'The saved copy belongs to the other tab and will be kept.'
        : 'This deletes the current image, all annotations, and the locally saved copy.',
      'Clear all',
      true
    );
    if (!ok) return;
    resetAiState();
      if(pickerActive) closePicker();
      cancelActiveUrlLoad();
      importReqSeq++; clearGeneration++;
      loadSeq++;
    renderSeq++;
    clearTimeout(readyTimer);
    clearTimeout(saveTimer);
    releaseCanvas(imgCanvas);
    imgCanvas = null;
    imgBlob = null; originalImportBlob = null; originalImportAvailable = false;
    imageSourceInfo = {sourceType:'unknown',videoFrameTime:null};
    readyBlob = null;
    readyBlobKey = -1;
    session = createEmptySession();
    past = [];
    future = [];
    selId = null;
    cropMode = false;
    cropDraft = null;
    cropDrag = null;
    $('cropBar').hidden = true;
    closeMorePanel();
    closeAllSheets();
    if (!isSecondaryTab) clearDB();
    updateUIState();
    draw();
    toast(isSecondaryTab ? 'Cleared this tab.' : 'Cleared image and saved data.', 2400);
  }

  $('btnNew').onclick = clearAllWork;
  $('btnClearData').onclick = clearAllWork;

  // --- Import Panel Binding (shared by #empty and #importSheet) ---
  function bindImportPanel(cfg) {
    const {
      btnPaste, pasteBoxWrap, pasteBox, pasteStatus,
      filePhotos, fileDocs, form, input, btnClear, btnPasteUrl, btnOpen, btnCancel, statusEl
    } = cfg;

    const ui = {
      statusEl,
      setLoading(loading) {
        btnOpen.disabled = loading;
        btnPasteUrl.disabled = loading;
        btnClear.disabled = loading;
        btnCancel.hidden = !loading;
      }
    };

    // Select all on first focus, then allow normal cursor placement on subsequent taps
    let selectAllOnUp = false;
    input.addEventListener('focus', () => {
      if (input.value) {
        selectAllOnUp = true;
        try { input.setSelectionRange(0, input.value.length); } catch {}
      }
    });
    const keepFirstSelect = (e) => {
      if (selectAllOnUp) {
        selectAllOnUp = false;
        e.preventDefault();
      }
    };
    input.addEventListener('mouseup', keepFirstSelect);
    input.addEventListener('blur', () => { selectAllOnUp = false; });

    // Clear empties field and keeps focus
    btnClear.onclick = () => {
      input.value = '';
      setImportMsg(statusEl, '', '');
      input.focus();
    };

    // Paste Link replaces whole text and never starts loading
    btnPasteUrl.onclick = async () => {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        setImportMsg(statusEl, 'Paste Link is blocked here. Press and hold inside the link box, then choose Paste.', 'err');
        input.focus();
        return;
      }
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          input.value = text.trim();
          setImportMsg(statusEl, 'Link pasted. Tap Open to load it.', '');
        } else {
          setImportMsg(statusEl, 'No text link was returned. Press and hold inside the link box to paste manually.', '');
        }
      } catch {
        setImportMsg(statusEl, 'Clipboard access was denied. Press and hold inside the link box, then choose Paste.', 'err');
        input.focus();
      }
    };

    btnCancel.onclick = () => cancelActiveUrlLoad('Loading cancelled.');

    form.onsubmit = (e) => {
      e.preventDefault();
      loadFromUrl(input.value, ui);
    };

    const onFilePick = (e) => {
      const f = e.target.files?.[0];
      if (f) {
        importBlob(f, f.name, ui, statusEl);
      }
      e.target.value = '';
    };
    filePhotos.onchange = onFilePick;
    fileDocs.onchange = onFilePick;

    const showPasteBox = (msg) => {
      pasteBoxWrap.hidden = false;
      setImportMsg(pasteStatus, msg, msg ? 'err' : '');
      try { pasteBox.focus(); } catch {}
    };

    const handlePasteFromClipboardEvent = async (e, msgEl) => {
      const cd = e.clipboardData;
      if (!cd) {
        setImportMsg(msgEl, `No clipboard data received. ${IMPORT_FALLBACK_HINT}`, 'err');
        return;
      }
      const seenTypes = [];
      for (const t of (cd.types || [])) if (!seenTypes.includes(t)) seenTypes.push(t);
      const files = [...(cd.files || [])];
      for (const f of files) {
        const label = f.type || 'file';
        if (!seenTypes.includes(label)) seenTypes.push(label);
      }

      // 1. Direct image data
      const imgFile = files.find((f) => (f.type || '').startsWith('image/'));
      if (imgFile) {
        e.preventDefault();
        await importBlob(imgFile, imgFile.name || 'pasted.png', ui, msgEl);
        return;
      }

      // 2. Safe HTML <img> src extraction (DOMParser only — never executed or inserted into DOM)
      const html = cd.getData('text/html') || '';
      if (html) {
        const imgSrc = extractImgSrcFromHtml(html);
        if (imgSrc) {
          e.preventDefault();
          setImportMsg(msgEl, '', '');
          await loadFromUrl(imgSrc, ui);
          return;
        }
      }

      // 3. Plain-text image link
      const text = (cd.getData('text/plain') || cd.getData('text') || '').trim();
      if (isSafeImageLink(text)) {
        e.preventDefault();
        setImportMsg(msgEl, '', '');
        await loadFromUrl(text, ui);
        return;
      }

      e.preventDefault();
      const typesInfo = seenTypes.length ? ` (Types seen: ${seenTypes.join(', ')})` : '';
      setImportMsg(msgEl, `Nothing usable was found in that paste${typesInfo}. Try taking a screenshot first, then import from Photos or Files.`, 'err');
    };

    pasteBox.addEventListener('paste', (e) => {
      handlePasteFromClipboardEvent(e, pasteStatus);
      setTimeout(() => { pasteBox.textContent = ''; }, 0);
    });
    pasteBox.addEventListener('input', () => {
      if (pasteBox.textContent) pasteBox.textContent = '';
    });

    btnPaste.onclick = async () => {
      const openAiOnSuccess = btnPaste.dataset.aiNext === '1';
      delete btnPaste.dataset.aiNext;
      setImportMsg(pasteStatus, '', '');
      if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
        showPasteBox('Direct Paste Image is not supported here. Use the Paste box below (press and hold → Paste), or choose from Photos / Files.');
        return;
      }
      const seenTypes = [];
      const seq = importReqSeq;
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          for (const t of item.types) if (!seenTypes.includes(t)) seenTypes.push(t);
        }

        // 1. Image data
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const b = await item.getType(imgType);
            if (seq !== importReqSeq) return;
            await importBlob(b, 'clipboard.' + (imgType.split('/')[1] || 'png'), ui, statusEl, null, {openAiOnSuccess});
            return;
          }
        }

        // 2. HTML <img> source (safely parsed, never executed)
        for (const item of items) {
          if (item.types.includes('text/html')) {
            const html = await (await item.getType('text/html')).text();
            const src = extractImgSrcFromHtml(html);
            if (src) {
              if (seq !== importReqSeq) return;
              await loadFromUrl(src, ui);
              return;
            }
          }
        }

        // 3. Plain-text image link
        for (const item of items) {
          if (item.types.includes('text/plain')) {
            const text = (await (await item.getType('text/plain')).text()).trim();
            if (isSafeImageLink(text)) {
              if (seq !== importReqSeq) return;
              await loadFromUrl(text, ui);
              return;
            }
          }
        }

        const typesInfo = seenTypes.length ? ` (Types seen: ${seenTypes.join(', ')})` : '';
        showPasteBox(`No usable image or link was found${typesInfo}. Try taking a screenshot, or press and hold below to paste, or use Photos / Files.`);
      } catch {
        if (seq !== importReqSeq) return;
        const typesInfo = seenTypes.length ? ` (Types seen: ${seenTypes.join(', ')})` : '';
        showPasteBox(`Clipboard access was blocked or denied${typesInfo}. Press and hold inside the Paste box below, or use Photos / Files.`);
      }
    };

    return { ui, handlePasteFromClipboardEvent };
  }

  const emptyImport = bindImportPanel({
    btnPaste: $('btnPaste'),
    pasteBoxWrap: $('emptyPasteBoxWrap'),
    pasteBox: $('emptyPasteBox'),
    pasteStatus: $('emptyPasteStatus'),
    filePhotos: $('filePhotos'),
    fileDocs: $('fileDocs'),
    form: $('urlForm'),
    input: $('urlInput'),
    btnClear: $('btnClearUrl'),
    btnPasteUrl: $('btnPasteUrl'),
    btnOpen: $('btnOpenUrl'),
    btnCancel: $('btnCancelUrl'),
    statusEl: $('urlStatus')
  });

  const modalImport = bindImportPanel({
    btnPaste: $('impBtnPaste'),
    pasteBoxWrap: $('impPasteBoxWrap'),
    pasteBox: $('impPasteBox'),
    pasteStatus: $('impPasteStatus'),
    filePhotos: $('impFilePhotos'),
    fileDocs: $('impFileDocs'),
    form: $('impUrlForm'),
    input: $('impUrlInput'),
    btnClear: $('impBtnClearUrl'),
    btnPasteUrl: $('impBtnPasteUrl'),
    btnOpen: $('impBtnOpenUrl'),
    btnCancel: $('impBtnCancelUrl'),
    statusEl: $('impUrlStatus')
  });

  $('btnPasteAi').onclick = () => { $('btnPaste').dataset.aiNext = '1'; $('btnPaste').click(); };
  $('emptyVideo').onchange = (e) => chooseVideoForEditor(e);
  $('impVideo').onchange = (e) => chooseVideoForEditor(e);
  function openImportSheet() {
    closeMorePanel();
    $('importSheet').hidden = false;
  }

  function closeImportSheet() {
    cancelActiveUrlLoad();
    $('importSheet').hidden = true;
  }

  $('btnImportPanel').onclick = openImportSheet;
  $('btnImportClose').onclick = closeImportSheet;

  addEventListener('paste', (e) => {
    if (e.target && e.target.matches && e.target.matches('input,textarea,[contenteditable="true"]')) return;
    const panel = !$('importSheet').hidden ? modalImport : emptyImport;
    panel.handlePasteFromClipboardEvent(e, panel.ui.statusEl);
  });

  // Drag-and-drop file import on stage (desktop convenience)
  stage.addEventListener('dragover', (e) => { e.preventDefault(); });
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif)$/i.test(x.name));
    if (f) { importBlob(f, f.name, emptyImport.ui, null); }
  });

  // Keyboard shortcuts
  addEventListener('keydown', (e) => {
    if (e.target && e.target.matches && e.target.matches('input,textarea,[contenteditable="true"]')) return;
    const mod = e.metaKey || e.ctrlKey;

    if (e.key === 'Escape') {
      if (!$('videoPickerSheet').hidden) { closeVideoPicker(); return; }
      if (!$('aiSheet').hidden) { aiClose(); return; }
      if (!$('importSheet').hidden) { closeImportSheet(); return; }
      if (pickerActive) { closePicker(); return; }
        if (!$('colorSheet').hidden) { closeColorSheet(); return; }
      if (!$('editorSheet').hidden) { $('btnEditorCancel').click(); return; }
      if (!$('exportSheet').hidden) { closeExportSheet(); return; }
      if (!$('resizeSheet').hidden) { $('resizeSheet').hidden = true; return; }
      if (!$('listSheet').hidden) { $('listSheet').hidden = true; return; }
      if (!$('morePanel').hidden) { closeMorePanel(); return; }
      if (cropMode) { exitCropMode(false); return; }
      if (selId) { selId = null; updateUIState(); draw(); }
      return;
    }

    if (!imgCanvas) return;

    // No editing shortcuts behind an open dialog
    if (document.querySelector('.sheet:not([hidden])')) {
      if (mod && e.key.toLowerCase() === 's') e.preventDefault();
      return;
    }

    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      openExportSheet();
      return;
    }
    if (e.key === '0' && !mod) {
      fit();
      draw();
      return;
    }

    const sel = getSelected();
    if (sel && !cropMode) {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        $('btnDeleteSel').click();
        return;
      }
      const step = e.shiftKey ? 10 : 1;
      let dx = 0, dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      if (dx || dy) {
        e.preventDefault();
        const before = snap();
        if (sel.t === 'pen' || sel.t === 'highlight') sel.pts = sel.pts.map((p) => [p[0] + dx, p[1] + dy]);
        else { sel.x += dx; sel.y += dy; }
        commitChange(before);
      }
    }
  });

  // Flush pending autosave on hide/unload; warn if still dirty
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && dirty) {
      clearTimeout(saveTimer);
      writeRecordNow();
    }
  });
  addEventListener('pagehide', () => {
    if (dirty) {
      clearTimeout(saveTimer);
      writeRecordNow();
    }
  });
  addEventListener('beforeunload', (e) => {
    if (dirty && !isSecondaryTab) {
      clearTimeout(saveTimer);
      writeRecordNow();
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // AI check: file evidence is not a pixel classifier.
  let aiAbort = null;
  let aiVerifyAbort = null;
  let aiEpoch = 0;
  let aiRunSerial = 0;
  let aiTransformRevision = 0, aiObservedTransformKey = null;
  let aiOpenContext = null;
  let aiEvidenceScannedBytes = 0, aiEvidenceTruncated = false;
  const aiTransformKey = () => JSON.stringify({sessionId: imgCanvas ? session.id : null,
    rot: session.transform.rot, crop: session.transform.crop,
    outW: session.transform.outW, outH: session.transform.outH});
  function cancelAiRequest(reason = 'dismissed') {
    if (aiAbort) { aiAbort.abort(reason); aiAbort = null; }
    if (aiVerifyAbort) { aiVerifyAbort.abort(reason); aiVerifyAbort = null; }
  }
  const aiClose = () => { ++aiRunSerial; cancelAiRequest(); $('aiSheet').hidden = true; };
  function updateAiTarget() {
    const text = aiFrames.length ? aiFrames.length+' extracted video frames (batch)' : imgCanvas ? (imageSourceInfo.sourceType === 'video' ? 'Video frame at '+Number(imageSourceInfo.videoFrameTime || 0).toFixed(3)+'s in editor' : 'Current edited image ('+session.baseW+' x '+session.baseH+')') : 'No active image. Import or paste one, or choose a video.';
    $('aiActiveTarget').textContent = text;
  }
  function openAiCheck() {
    closeMorePanel();
    aiOpenContext = {sessionId: imgCanvas ? session.id : null, transformKey: aiTransformKey()};
    if (aiSourceSelectionSession !== session.id) { aiSourceUserSelected = false; aiSourceSelectionSession = session.id; }
    if (imageSourceInfo.sourceType === 'video' && !aiSourceUserSelected) { $('aiSource').value='video'; $('aiSource').dispatchEvent(new Event('change')); }
    syncAiHighlight();
    updateAiTarget();
    $('aiRun').disabled = false; $('aiCancel').hidden = true;
    $('aiSheet').hidden = false;
  }
  $('btnAiCheck').onclick = openAiCheck;
  $('btnAiStart').onclick = openAiCheck;
  $('aiClose').onclick = aiClose;
  $('aiSource').addEventListener('input', () => { aiSourceUserSelected = true; aiSourceSelectionSession = session.id; });
  $('aiSource').onchange = () => {
    const notes = {
      unknown: 'Source unknown. Do not interpret an uncertain result as proof.',
      photo: 'Photos may have been edited, filtered, or recompressed.',
      screenshot: 'Screenshots often remove provenance and may contain multiple mixed sources.',
      video: 'A captured video frame loses motion and timing evidence. Video compression, overlays and scaling can confuse image classifiers. A single frame cannot establish whether a video was AI-generated; multiple original frames or the source video are preferable.'
    };
    $('aiSourceNote').textContent = notes[$('aiSource').value] || notes.unknown;
  };
  let aiEvidenceDetails = {hasExifCamera:false,c2paStatus:'not_checked',sessionId:null,metadataHints:[]};
  const aiHashCache = new WeakMap();
  async function sha256Blob(blob) {
    if (!blob || !crypto?.subtle) return null;
    if (aiHashCache.has(blob)) return aiHashCache.get(blob);
    const digest = await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    const hash = [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
    aiHashCache.set(blob,hash); return hash;
  }
  function readAscii(bytes, start, count) {
    return String.fromCharCode(...bytes.subarray(start,start+count));
  }
  // Structured container hints, NOT C2PA signature validation.
  function inspectImageContainer(bytes) {
    const hints = new Set(); let exif=false, c2pa=false, iptc=false;
    const scan = (segment) => {
      const text = new TextDecoder('latin1').decode(segment.subarray(0,Math.min(segment.length,65536)));
      if (/Exif\0\0|Exif|tiff/i.test(text)) hints.add('EXIF/TIFF metadata');
      if (/xmp|adobe:ns:meta|http:\/\/ns.adobe.com\/xap/i.test(text)) hints.add('XMP metadata');
      if (/Photoshop 3.0|8BIM|IPTC/i.test(text)) { hints.add('IPTC/Photoshop resource'); iptc=true; }
      if (/c2pa|jumbf|content.credentials/i.test(text)) c2pa=true;
      if (/Make|Model|DateTimeOriginal|LensModel/i.test(text)) exif=true;
    };
    if (bytes.length >= 8 && readAscii(bytes,1,3)==='PNG') {
      hints.add('PNG'); let i=8;
      while(i+12<=bytes.length) {
        const n=(bytes[i]*16777216+bytes[i+1]*65536+bytes[i+2]*256+bytes[i+3])>>>0;
        if (n>bytes.length-i-12) break;
        const kind=readAscii(bytes,i+4,4);
        if (['eXIf','iTXt','tEXt','zTXt','caBX'].includes(kind)) { hints.add('PNG '+kind+' chunk'); if(kind==='eXIf') hints.add('EXIF chunk present; camera not verified'); if(kind==='caBX') c2pa=true; scan(bytes.subarray(i+8,i+8+n)); }
        i+=12+n; if(kind==='IEND') break;
      }
    } else if (bytes[0]===255 && bytes[1]===216) {
      hints.add('JPEG'); let i=2;
      while(i+4<=bytes.length) {
        if(bytes[i]!==255) break; const marker=bytes[i+1];
        if(marker===0xda || marker===0xd9) break;
        if(marker===0xff) { i++; continue; }
        if(marker>=0xd0 && marker<=0xd7) {i+=2;continue;}
        const n=bytes[i+2]*256+bytes[i+3]; if(n<2 || i+2+n>bytes.length) break;
        if(marker>=0xe0 && marker<=0xef) { hints.add('JPEG APP'+(marker-0xe0)); scan(bytes.subarray(i+4,i+2+n)); if(marker===0xe1 && readAscii(bytes,i+4,4)==='Exif') hints.add('EXIF APP1 present; camera not verified'); if(marker===0xeb) c2pa=true; if(marker===0xed) iptc=true; }
        i+=2+n;
      }
    } else if (readAscii(bytes,0,4)==='RIFF' && readAscii(bytes,8,4)==='WEBP') {
      hints.add('WebP'); let i=12;
      while(i+8<=bytes.length) {
        const kind=readAscii(bytes,i,4); const n=(bytes[i+4]|bytes[i+5]<<8|bytes[i+6]<<16|bytes[i+7]<<24)>>>0;
        if(n>bytes.length-i-8) break;
        if(['EXIF','XMP ','ICCP'].includes(kind)) {hints.add('WebP '+kind);scan(bytes.subarray(i+8,i+8+n)); if(kind==='EXIF') hints.add('EXIF chunk present; camera not verified');}
        i+=8+n+(n%2);
      }
    } else hints.add('Unrecognized container');
    if(iptc) hints.add('IPTC hint');
    return {metadataHints:[...hints],hasExifCamera:exif,c2paStatus:c2pa?'manifest_hint_unverified':'not_found'};
  }
  $('aiInspect').onclick = async () => {
    const blob = originalImportBlob || imgBlob;
    if (!blob) { $('aiEvidence').textContent='Import an image first.'; return; }
    const epoch=aiEpoch, id=imgCanvas?session.id:null;
    $('aiEvidence').textContent='Inspecting original file structure locally...';
    try {
      const cap=32*1024*1024;
      const bytes=new Uint8Array(await blob.slice(0,cap).arrayBuffer());
      if(epoch!==aiEpoch || id!==(imgCanvas?session.id:null)) return;
      aiEvidenceScannedBytes=bytes.byteLength; aiEvidenceTruncated=blob.size>cap;
      aiEvidenceDetails={...inspectImageContainer(bytes),sessionId:id};
      $('aiEvidence').textContent=aiEvidenceDetails.metadataHints.join(', ')+'. Camera-related metadata hint: '+(aiEvidenceDetails.hasExifCamera?'present':'not established')+'. C2PA: '+aiEvidenceDetails.c2paStatus+'. No cryptographic verification was performed.'+(aiEvidenceTruncated?' First 32 MiB scanned only.':'')+(!originalImportAvailable?' Original pre-normalization file unavailable after restore; stored copy inspected.':'');
    } catch(e) { if(epoch===aiEpoch) $('aiEvidence').textContent='Inspection failed: '+e.message; }
  };
  $('aiVerify').onclick = async () => {
    const blob=originalImportBlob || imgBlob;
    if(!blob) { $('aiVerifyStatus').textContent='Import an image first.';return; }
    let endpoint;
    try { endpoint=new URL($('aiVerifyEndpoint').value.trim()); if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.hash) throw Error(); }
    catch { $('aiVerifyStatus').textContent='Enter a trusted HTTPS verifier endpoint.';return; }
    if(!await askConfirm('Send image to C2PA verifier?', 'Upload original image to '+endpoint.origin+' for signature verification?', 'Upload')) return;
    const epoch=aiEpoch, id=session.id, transformAtStart=aiTransformKey(), controller=new AbortController(); aiVerifyAbort=controller;
    const timeout=setTimeout(()=>controller.abort(),30000);
    try {
      const form=new FormData();form.append('image',blob,'original-image');
      const res=await fetch(endpoint.href,{method:'POST',body:form,signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
      if(!res.ok) throw Error('HTTP '+res.status);
      const body=await readResponseWithCap(res,256*1024,'application/json');
      const data=JSON.parse(await body.text());
      if(!['verified','invalid','not_found','unknown'].includes(data.status)) throw Error('Unsupported verification response');
      if(epoch!==aiEpoch || id!==session.id || transformAtStart!==aiTransformKey()) return;
      aiEvidenceDetails.c2paStatus=data.status;
      $('aiVerifyStatus').textContent='Verifier returned '+data.status+'. Cryptographic verification is provided by the named external service, not QuickMark.';
    } catch(e) { if(epoch===aiEpoch && id===session.id && transformAtStart===aiTransformKey()) $('aiVerifyStatus').textContent='Verification failed: '+e.message; }
    finally {clearTimeout(timeout); if(aiVerifyAbort===controller) aiVerifyAbort=null;}
  };
  $('aiCancel').onclick = () => cancelAiRequest('user');
  // Extended AI workflow. Results are only accepted from a user-configured model.
  const AI_VIDEO_DEFAULT = 'Choose a local video to extract 3–6 representative frames. Video stays on this device until you approve analysis.';
  let aiFrames = [], aiFrameResults = [], aiRegions = [], aiLastAnalysis = null;
  const aiFrameStatus = (s) => { $('aiVideoStatus').textContent = s; };
  function analysisMatchesCurrentSession() {
    return !!aiLastAnalysis && aiLastAnalysis.transformKey === aiTransformKey() &&
      aiLastAnalysis.transformRevision === aiTransformRevision &&
      aiLastAnalysis.sessionId === (imgCanvas ? session.id : null) &&
      aiLastAnalysis.epoch === aiEpoch;
  }
  function syncAiHighlight() {
    const key = aiTransformKey();
    if (aiObservedTransformKey !== key) { aiObservedTransformKey = key; ++aiTransformRevision; }
    // Model boxes refer to original pixels; transformed display coordinates are not equivalent.
    const t = session.transform;
    const untransformed = t.rot === 0 && t.crop.x === 0 && t.crop.y === 0 &&
      t.crop.w === session.baseW && t.crop.h === session.baseH && !t.outW && !t.outH;
    const matches = analysisMatchesCurrentSession();
    if (aiLastAnalysis) aiLastAnalysis.analysisMatchesCurrentSession = matches;
    $('aiHighlight').disabled = !!aiFrames.length || !aiRegions.length || !imgCanvas ||
      !untransformed || !matches;
  }
  function resetAiState({ keepEndpoint = true } = {}) {
    ++aiEpoch; ++aiRunSerial;
    cancelAiRequest('dismissed');
    aiFrames.forEach(f => { if (f.preview) URL.revokeObjectURL(f.preview); });
    aiFrames = []; aiFrameResults = []; aiRegions = []; aiLastAnalysis = null;
    aiOpenContext = null;
    aiEvidenceScannedBytes = 0; aiEvidenceTruncated = false;
    aiEvidenceDetails = {hasExifCamera:false,c2paStatus:'not_checked',sessionId:null,metadataHints:[]};
    $('aiVerifyStatus').textContent = 'Not verified';
    $('aiFrames').replaceChildren(); $('aiFrameResults').replaceChildren();
    aiFrameStatus(AI_VIDEO_DEFAULT);
    updateAiTarget();
    $('aiHighlight').disabled = true;
    $('aiEvidence').textContent = 'Not inspected';
    $('aiResult').textContent = 'No model analysis yet.';
    $('aiRun').disabled = false; $('aiCancel').hidden = true;
    $('aiReportStatus').textContent = '';
    $('aiSourceUrl').value = '';
    $('aiSource').value = 'unknown'; $('aiSource').dispatchEvent(new Event('change'));
    $('aiVideo').value = '';
    if (!keepEndpoint) $('aiEndpoint').value = '';
  }
  function clearAiFrames() { resetAiState(); }
  addEventListener('pagehide', () => resetAiState());
  $('aiClearVideo').onclick = clearAiFrames;
  $('aiVideo').onchange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    resetAiState();
    $('aiHighlight').disabled = true;
    if (!file.type.startsWith('video/')) return aiFrameStatus('Choose a video file.');
    if (file.size > 200 * 1024 * 1024) return aiFrameStatus('Video exceeds 200 MB. Choose a smaller file.');
    const frameEpoch = aiEpoch;
    aiFrameStatus('Extracting video frames locally...');
    const video = document.createElement('video');
    const source = URL.createObjectURL(file);
    video.preload = 'auto'; video.muted = true; video.playsInline = true;
    const wait = (event, timeout=12000) => new Promise((resolve,reject) => {
      const timer = setTimeout(() => { cleanup(); reject(Error('Video decoding timed out')); }, timeout);
      const done = () => { cleanup(); resolve(); };
      const fail = () => { cleanup(); reject(Error('Cannot decode video in this browser')); };
      function cleanup() { clearTimeout(timer); video.removeEventListener(event,done); video.removeEventListener('error',fail); }
      video.addEventListener(event,done,{once:true}); video.addEventListener('error',fail,{once:true});
    });
    try {
      video.src = source;
      if (video.readyState < 1) await wait('loadedmetadata');
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0 || !video.videoWidth || !video.videoHeight) throw Error('Video has no readable duration or dimensions');
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth,video.videoHeight));
      const canvas = document.createElement('canvas'); canvas.width = Math.max(1,Math.round(video.videoWidth*scale)); canvas.height = Math.max(1,Math.round(video.videoHeight*scale));
      const g = canvas.getContext('2d'); if (!g) throw Error('Canvas unavailable');
      const count = Math.max(3,Math.min(6,Number($('aiBatchCount').value)||3));
      const times = Array.from({length:count},(_,i)=>0.2 + 0.6*i/(count-1)).map(x => Math.min(duration-0.001,Math.max(0,duration*x)));
      for (const t of times) {
        if (frameEpoch !== aiEpoch) throw Error('Frame extraction canceled');
        if (Math.abs(video.currentTime-t)>0.03 || video.readyState<2) { const pending=wait('seeked'); video.currentTime=t; await pending; }
        g.drawImage(video,0,0,canvas.width,canvas.height);
        const blob = await new Promise((resolve,reject) => canvas.toBlob(b => b?resolve(b):reject(Error('Frame encoding failed')),'image/png'));
        if (frameEpoch !== aiEpoch) throw Error('Frame extraction canceled');
        const preview = URL.createObjectURL(blob);
        aiFrames.push({blob,preview,time:t});
        const item = document.createElement('figure'); const im = document.createElement('img'); im.src=preview; im.alt='Video frame at '+t.toFixed(1)+' seconds';
        const cap = document.createElement('figcaption'); cap.textContent=t.toFixed(1)+'s'; item.append(im,cap); $('aiFrames').append(item);
      }
      $('aiSource').value='video'; $('aiSource').dispatchEvent(new Event('change'));
      updateAiTarget();
      aiFrameStatus('Extracted '+aiFrames.length+' frames locally. Analyze sends these frames only after confirmation.');
    } catch(err) { if (frameEpoch === aiEpoch) { resetAiState(); aiFrameStatus('Could not extract frames: '+err.message); } }
    finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(source); }
  };
  // An external service can return optional normalized regions: [{x,y,w,h,score}].
  // The service's score is not a calibrated probability unless independently validated.
  function validRegions(value) {
    if (!Array.isArray(value)) return [];
    return value.slice(0,30).filter(b => b && [b.x,b.y,b.w,b.h].every(v => typeof v==='number' && Number.isFinite(v)) && b.x>=0 && b.y>=0 && b.w>0 && b.h>0 && b.x+b.w<=1.00001 && b.y+b.h<=1.00001 && (!('score' in b) || (Number.isFinite(b.score) && b.score>=0 && b.score<=1)));
  }
  const aiAnalyzeOne = async (endpoint, blob, signal) => {
    const form = new FormData(); form.append('image',blob,'frame.png');
    const response = await fetch(endpoint,{method:'POST',body:form,signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if (!response.ok) throw Error('HTTP '+response.status);
    let responseBlob;
    try { responseBlob = await readResponseWithCap(response, 256 * 1024, 'application/json'); }
    catch (e) { if (e.message === 'TOO_LARGE') throw Error('Classifier response exceeds 256 KiB'); throw e; }
    const data = JSON.parse(await responseBlob.text());
    if (!data || !['ai','human','uncertain'].includes(data.label) || !Number.isFinite(data.score) || data.score<0 || data.score>1) throw Error('Invalid classifier response');
    const band=['likely_ai','unclear','no_ai_signal'].includes(data.band)?data.band:null;
    const modelId=typeof data.modelId==='string'?data.modelId.slice(0,100):null;
    const modelVersion=typeof data.modelVersion==='string'?data.modelVersion.slice(0,100):null;
    const calibration=data.calibration && typeof data.calibration==='object' ? {
      method: typeof data.calibration.method==='string'?data.calibration.method.slice(0,100):null,
      dataset: typeof data.calibration.dataset==='string'?data.calibration.dataset.slice(0,100):null
    } : null;
    const subSignals=data.subSignals && typeof data.subSignals==='object' && !Array.isArray(data.subSignals)? {
      globalScore:Number.isFinite(data.subSignals.globalScore)&&data.subSignals.globalScore>=0&&data.subSignals.globalScore<=1?data.subSignals.globalScore:null,
      frequencyConsistency:Number.isFinite(data.subSignals.frequencyConsistency)&&data.subSignals.frequencyConsistency>=0&&data.subSignals.frequencyConsistency<=1?data.subSignals.frequencyConsistency:null,
      compressionConsistency:Number.isFinite(data.subSignals.compressionConsistency)&&data.subSignals.compressionConsistency>=0&&data.subSignals.compressionConsistency<=1?data.subSignals.compressionConsistency:null,
      tamperingBoxes:validRegions(data.subSignals.tamperingBoxes)
    }:null;
    return {label:data.label,score:data.score,regions:validRegions(data.regions),modelId,modelVersion,calibration,band,subSignals};
  };
  async function makeForensicCrops() {
    if (!imgCanvas) return [];
    const regions=[{x:0.1,y:0.1,w:0.55,h:0.55},{x:0.35,y:0.1,w:0.55,h:0.55},{x:0.225,y:0.35,w:0.55,h:0.55}];
    const outputs=[];
    for (let i=0;i<regions.length;i++) {
      const b=regions[i], canvas=document.createElement('canvas');
      const sw=Math.max(1,Math.round(imgCanvas.width*b.w)),sh=Math.max(1,Math.round(imgCanvas.height*b.h));
      const scale=Math.min(1,768/Math.max(sw,sh));
      canvas.width=Math.max(1,Math.round(sw*scale));canvas.height=Math.max(1,Math.round(sh*scale));
      canvas.getContext('2d').drawImage(imgCanvas,Math.round(imgCanvas.width*b.x),Math.round(imgCanvas.height*b.y),sw,sh,0,0,canvas.width,canvas.height);
      try { outputs.push({blob:await canvasToPngBlob(canvas),view:'crop_'+(i+1),region:b}); }
      finally {releaseCanvas(canvas);}
    }
    return outputs;
  }
  // Replace basic single-image analysis with a multi-frame-aware handler.
  $('aiRun').onclick = async () => {
    let endpoint;
    try { endpoint = new URL($('aiEndpoint').value.trim()); } catch { $('aiResult').textContent='Enter a valid HTTPS classifier endpoint.'; return; }
    if (endpoint.protocol!=='https:' || endpoint.username || endpoint.password || endpoint.hash) { $('aiResult').textContent='Use an HTTPS endpoint without credentials or fragments.'; return; }
    const targets = aiFrames.length ? aiFrames.map((f,i)=>({blob:f.blob,view:'video_frame_'+(i+1),videoFrameTime:f.time})) :
      (imgBlob?[{blob:originalImportBlob || imgBlob,view:'full_image',videoFrameTime:imageSourceInfo.videoFrameTime}]:[]);
    if (!targets.length) { $('aiResult').textContent='Import an image or choose a video.'; return; }
    if (!aiFrames.length && $('aiForensic').checked) {
      try { targets.push(...await makeForensicCrops()); }
      catch(e) { $('aiResult').textContent='Unable to prepare forensic crops: '+e.message; return; }
    }
    const approved = await askConfirm('Upload for AI analysis?', 'Send '+targets.length+' image view'+(targets.length===1?'':'s')+' to '+endpoint.origin+'? Includes '+(targets.length>1?'video frames or crops':'the imported original')+'. Only use services you trust.', 'Upload');
    if (!approved || $('aiSheet').hidden) return;
    if (aiOpenContext && (aiOpenContext.sessionId !== (imgCanvas ? session.id : null) || aiOpenContext.transformKey !== aiTransformKey())) {
      $('aiResult').textContent = 'Image session or transform changed. Close and reopen AI Check.'; return;
    }
    const runSerial = ++aiRunSerial;
    const analysisEpoch = aiEpoch;
    const analysisSessionId = imgCanvas ? session.id : null;
    syncAiHighlight();
    const analysisTransformKey = aiTransformKey();
    const analysisTransformRevision = aiTransformRevision;
    const controller = new AbortController(); aiAbort=controller;
    $('aiRun').disabled=true; $('aiCancel').hidden=false; $('aiHighlight').disabled=true;
    aiFrameResults=[]; aiRegions=[]; aiLastAnalysis=null; $('aiFrameResults').replaceChildren();
    let timedOut = false;
    const timeout=setTimeout(() => { timedOut = true; controller.abort('timeout'); },60000);
    try {
      for (let i=0;i<targets.length;i++) {
        $('aiResult').textContent='Analyzing '+(i+1)+' of '+targets.length+'...';
        const result=await aiAnalyzeOne(endpoint.href,targets[i].blob,controller.signal);
        result.view=targets[i].view; result.videoFrameTime=targets[i].videoFrameTime ?? null;
        result.sha256=await sha256Blob(targets[i].blob);
        if (runSerial !== aiRunSerial || controller.signal.aborted || analysisEpoch !== aiEpoch || analysisSessionId !== (imgCanvas ? session.id : null) || analysisTransformKey !== aiTransformKey() || analysisTransformRevision !== aiTransformRevision) throw Error('Analysis context changed');
        aiFrameResults.push(result);
        const line=document.createElement('p'); line.textContent=targets[i].view+(targets[i].videoFrameTime!=null?' ('+targets[i].videoFrameTime.toFixed(1)+'s)':'')+': '+result.label+', service confidence '+Math.round(result.score*100)+'%'+(result.band?', band '+result.band:'')+(result.modelId?', model '+result.modelId:'')+(result.modelVersion?' v'+result.modelVersion:'')+(result.regions.length?', '+result.regions.length+' suggested region(s)':'')+(result.subSignals?' (additional signals in JSON report)':'');
        $('aiFrameResults').append(line);
      }
      if (runSerial !== aiRunSerial || analysisEpoch !== aiEpoch || analysisTransformKey !== aiTransformKey() || analysisTransformRevision !== aiTransformRevision) throw Error('Analysis context changed');
      const labels=aiFrameResults.map(x=>x.label);
      const summary=labels.every(x=>x==='ai')?'All analyzed samples flagged AI':labels.every(x=>x==='human')?'All analyzed samples flagged human': 'Mixed or uncertain assessments';
      $('aiResult').textContent=summary+'. Results are not proof. Scores are not combined into a fabricated overall probability. '+$('aiSourceNote').textContent;
      if (!aiFrames.length) aiRegions=aiFrameResults[0].regions;
      aiLastAnalysis={sessionId:analysisSessionId,baseW:imgCanvas?session.baseW:null,baseH:imgCanvas?session.baseH:null,transform:imgCanvas?JSON.parse(JSON.stringify(session.transform)):null,analysisMatchesCurrentSession:true,time:new Date().toISOString(),source:$('aiSource').value,modelEndpointOrigin:endpoint.origin,results:aiFrameResults,summary,videoFrameTimes:aiFrames.map(f=>f.time),viewCount:targets.length,transformKey:analysisTransformKey,transformRevision:analysisTransformRevision,epoch:analysisEpoch};
      syncAiHighlight();
    } catch(err) {
      if (runSerial === aiRunSerial && analysisEpoch === aiEpoch && !$('aiSheet').hidden) $('aiResult').textContent = controller.signal.aborted
        ? (timedOut || controller.signal.reason === 'timeout' ? 'Analysis timed out after 60 seconds.' : controller.signal.reason === 'user' ? 'Analysis canceled by user.' : 'Analysis stopped because the panel or session changed.')
        : 'Analysis failed: '+err.message+' (partial frame results are shown, not a complete assessment).';
    }
    finally { clearTimeout(timeout); if(aiAbort===controller) aiAbort=null;
      if (runSerial === aiRunSerial && analysisEpoch === aiEpoch) { $('aiRun').disabled=false; $('aiCancel').hidden=true; } }
  };
  $('aiHighlight').onclick = () => {
    syncAiHighlight();
    if ($('aiHighlight').disabled || !analysisMatchesCurrentSession()) return;
    const before=snap(), frame=session.transform.crop;
    for (const b of aiRegions) session.objs.push({id:uid(),t:'rect',c:'#ffd60a',th:'thick',x:frame.x+b.x*frame.w,y:frame.y+b.y*frame.h,w:b.w*frame.w,h:b.h*frame.h});
    const count = aiRegions.length;
    aiRegions = []; syncAiHighlight();
    commitChange(before); aiClose(); toast('Added '+count+' suggested regions as editable rectangles. These are model suggestions, not verified alterations.');
  };
  $('aiReport').onclick = async () => {
    $('aiReportStatus').textContent = '';
    const raw=$('aiSourceUrl').value.trim(); let sourceUrl='';
    if (raw) { try { const u=new URL(raw); if (!['http:','https:'].includes(u.protocol)) throw Error(); sourceUrl=u.href; } catch { return void ($('aiReportStatus').textContent = 'Enter a valid HTTP(S) source URL or leave it blank.'); } }
    let hashes={originalImportedBlob:null,storedImageBlob:null,analyzedBlobs:aiLastAnalysis?.results?.map(x=>({view:x.view,sha256:x.sha256})) || []};
    try { hashes.originalImportedBlob=await sha256Blob(originalImportBlob); hashes.storedImageBlob=await sha256Blob(imgBlob); }
    catch(e) { $('aiReportStatus').textContent='Hash unavailable: '+e.message; }
    const report={app:'QuickMark',reportType:'AI analysis (not proof)',createdAt:new Date().toISOString(),sourceType:$('aiSource').value,sourceUrlProvidedByUser:sourceUrl,sourceUrlVerified:false,localEvidence:$('aiEvidence').textContent,sessionId:imgCanvas?session.id:null,baseW:imgCanvas?session.baseW:null,baseH:imgCanvas?session.baseH:null,transform:imgCanvas?JSON.parse(JSON.stringify(session.transform)):null,evidenceScannedBytes:aiEvidenceScannedBytes,evidenceTruncated:aiEvidenceTruncated,hasExifCamera:aiEvidenceDetails.hasExifCamera,c2paStatus:aiEvidenceDetails.c2paStatus,metadataHints:aiEvidenceDetails.metadataHints,evidenceSessionId:aiEvidenceDetails.sessionId,sourceInfo:imageSourceInfo,sha256:hashes,originalImportAvailable,analysisMatchesCurrentSession:analysisMatchesCurrentSession(),analysis:aiLastAnalysis,limitations:['Model results are probabilistic and unverified by QuickMark','Metadata absence is inconclusive','Video frame samples do not authenticate a full video']};
    const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json'}), url=URL.createObjectURL(blob);
    const link=document.createElement('a'); link.href=url; link.download='quickmark-ai-report.json'; document.body.append(link); link.click(); link.remove(); setTimeout(()=>URL.revokeObjectURL(url),30000);
    $('aiReportStatus').textContent = Object.values(hashes).some(v=>v===null) ? 'Report downloaded; one or more SHA-256 hashes were unavailable.' : 'Report downloaded.';
  };
  // Local video frame picker. Never sends the source video to a server.
  let pickerVideoUrl = null;
  let pickerVideoToken = 0;
  const vp = $('videoPickerPlayer');
  function closeVideoPicker() {
    ++pickerVideoToken;
    $('videoPickerSheet').hidden = true;
    try { vp.pause(); vp.removeAttribute('src'); vp.load(); } catch {}
    if (pickerVideoUrl) { URL.revokeObjectURL(pickerVideoUrl); pickerVideoUrl = null; }
  }
  function chooseVideoForEditor(e) {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('video/') || file.size > 200 * 1024 * 1024) {
      toast('Choose a supported video smaller than 200 MB.'); return;
    }
    closeVideoPicker();
    pickerVideoUrl = URL.createObjectURL(file);
    $('videoPickerStatus').textContent = 'Loading video locally...';
    $('videoPickerSheet').hidden = false;
    vp.src = pickerVideoUrl; vp.load();
  }
  function pickerVideoDuration() {
    return Number.isFinite(vp.duration) && vp.duration > 0 ? vp.duration : 0;
  }
  function pickerTimeLabel() {
    const t = Number.isFinite(vp.currentTime) ? vp.currentTime : 0;
    $('videoFrameTime').textContent = t.toFixed(3) + 's / ' + pickerVideoDuration().toFixed(3) + 's';
    if (pickerVideoDuration()) $('videoFrameSlider').value = String(Math.round(1000 * t / pickerVideoDuration()));
  }
  vp.addEventListener('loadedmetadata', () => {
    if (!pickerVideoDuration() || !vp.videoWidth) { $('videoPickerStatus').textContent = 'Cannot read this video.'; return; }
    $('videoPickerStatus').textContent = 'Scrub to the frame you want to edit.';
    pickerTimeLabel();
  });
  vp.addEventListener('seeked', pickerTimeLabel);
  vp.addEventListener('timeupdate', pickerTimeLabel);
  vp.addEventListener('error', () => { if (!$('videoPickerSheet').hidden) $('videoPickerStatus').textContent = 'This video format is not supported by your browser.'; });
  function seekPicker(t) {
    if (!pickerVideoDuration()) return;
    try { vp.pause(); vp.currentTime = Math.min(Math.max(0,t), Math.max(0,pickerVideoDuration()-0.001)); pickerTimeLabel(); }
    catch { $('videoPickerStatus').textContent = 'Unable to seek this video.'; }
  }
  $('videoFrameSlider').oninput = e => seekPicker(pickerVideoDuration() * Number(e.target.value)/1000);
  $('videoBack').onclick = () => seekPicker(vp.currentTime-0.1);
  $('videoForward').onclick = () => seekPicker(vp.currentTime+0.1);
  document.querySelectorAll('[data-vp]').forEach(b => b.onclick = () => seekPicker(pickerVideoDuration()*Number(b.dataset.vp)));
  $('videoPickerClose').onclick = closeVideoPicker;
  $('videoUseFrame').onclick = async () => {
    if (!pickerVideoDuration() || vp.readyState < 2 || !vp.videoWidth) { $('videoPickerStatus').textContent = 'Wait for a frame to load.'; return; }
    const token = pickerVideoToken, t = vp.currentTime;
    $('videoUseFrame').disabled = true;
    try {
      const scale = Math.min(1, 4096/Math.max(vp.videoWidth,vp.videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1,Math.round(vp.videoWidth*scale)); canvas.height = Math.max(1,Math.round(vp.videoHeight*scale));
      canvas.getContext('2d').drawImage(vp,0,0,canvas.width,canvas.height);
      const blob = await canvasToPngBlob(canvas);
      releaseCanvas(canvas);
      if (token !== pickerVideoToken) return;
      const ok = await importBlob(blob, 'video-frame.png', null, $('videoPickerStatus'), {sourceType:'video',videoFrameTime:t});
      if (ok) { closeVideoPicker(); toast('Video frame loaded into editor.'); }
    } catch(e) { $('videoPickerStatus').textContent = 'Frame import failed: '+e.message; }
    finally { $('videoUseFrame').disabled = false; }
  };
  addEventListener('pagehide', closeVideoPicker);
  // AI clipboard import. Manual paste box is provided when Clipboard.read is unavailable.
  async function importClipboardForAi(blob) {
    const ok = await importBlob(blob,'clipboard-image.png',null,$('aiResult'),{sourceType:'clipboard',videoFrameTime:null});
    if (ok) openAiCheck();
  }
  $('aiClipboard').onclick = async () => {
    try {
      if (!navigator.clipboard?.read) throw Error('Clipboard image access unavailable');
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const mime = item.types.find(t => /^image\/(png|jpeg|webp)$/i.test(t));
        if (mime) { await importClipboardForAi(await item.getType(mime)); return; }
      }
      throw Error('No supported image on clipboard');
    } catch(e) {
      $('aiPasteWrap').hidden = false; $('aiResult').textContent = e.message + '. Press and hold in the Paste box.';
      $('aiPasteBox').focus();
    }
  };
  $('aiPasteBox').addEventListener('paste', async e => {
    const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
    e.preventDefault();
    $('aiPasteBox').textContent = '';
    if (file) await importClipboardForAi(file);
    else $('aiResult').textContent = 'Paste an image, not a link. Use Photos or Files if needed.';
  });
  // --- Boot ---
  dbReady = openDB().then((d) => (db = d));
  initTabLock();
  updateUIState();
  draw();
  restoreSession();
})();
