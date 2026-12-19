// Main Application Controller for BurnStitch (Mecpow X5 Pro 30W/33W & Elna eXpressive 830L)
import {
  store,
  APP_VERSION,
  LAYER_PALETTE,
  MATERIAL_PRESETS,
  getEffectiveMaterials,
  saveMaterialOverride,
  resetMaterialOverride,
  deleteCustomMaterial,
  genId,
} from './state.js';
import {
  getObjectBounds,
  getCombinedBounds,
  getWorldPolylines,
  offsetPolyline,
  createPathObjectFromWorldSubpaths,
  convertObjectToEditablePath,
  booleanPolygons,
  autoJoinPolylines,
} from './geometry.js';
import { buildVectorText, buildRichVectorText, getAllFonts, registerCustomFont, clearFontTraceCache } from './font.js';
import { importSVG, importInkscapeSVG, exportInkscapeSVG, importDXF, importGcode, importLightBurn, loadImageFile } from './importers.js';
import { generateGcode, generateFrameGcode, getOriginAnchor } from './cam.js';
import { GrblController } from './grbl.js';
import { CadCanvas } from './canvas.js';
import { PreviewSimulator, parseGcodeToSegments } from './preview.js';
import { buildPatternTiles, makeRegistrationMark, computePrintCutAlignment } from './printcut.js';
import { CameraManager } from './camera.js';
import { getLang, setLang, t, getLayerDisplayName, getMaterialDisplay } from './i18n.js';
import { ELNA_830L_HOOPS, generateEmbroideryPlan, encodeJEF, encodeDST, decodeJEF, resolveObjectEmb, formatEmbSummary } from './embroidery.js';
import { runQualityAdvisor, computeIdealTextEmbroideryParams } from './advisor.js';

const $ = (id) => document.getElementById(id);
if ($('app-version')) $('app-version').textContent = APP_VERSION;
document.title = `BurnStitch ${APP_VERSION} — CAD/CAM Laser GRBL & Broderie Elna 830L`;

let toastTimer = null;
function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function downloadFile(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadBinaryFile(u8, filename) {
  const blob = new Blob([u8], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Console Logger ----------
function appendConsole(type, msg) {
  const logEl = $('console-log');
  if (!logEl) return;
  const div = document.createElement('div');
  div.className = `log-line ${type}`;
  const prefix = type === 'tx' ? '▶ ' : type === 'rx' ? '◀ ' : type === 'err' ? '✖ ' : '• ';
  div.textContent = prefix + msg;
  logEl.appendChild(div);
  while (logEl.children.length > 350) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

// ---------- Active Print & Cut Alignment Transform & External G-code Runner ----------
let activeAlignTransform = null;
let currentTilePlan = null;
let pendingGcodeFile = null; // { name, text }
let loadedExternalGcode = null; // { name, text, lines, parsed }
const wifiLaser = {
  online: false,
  ip: 'mks_grbl.local',
  paused: false,
  sendLine: async () => false,
  sendLines: async () => false,
  uploadAndRun: async () => false,
};

// ---------- Camera Manager ----------
const camera = new CameraManager();

// ---------- GRBL Controller ----------
const grbl = new GrblController({
  onLog: (type, msg) => appendConsole(type, msg),
  onStatus: (st) => {
    store.state.laser.state = st.state;
    store.state.laser.mpos = st.mpos;
    store.state.laser.wpos = st.wpos;
    store.state.laser.feed = st.feed;
    store.state.laser.spindle = st.spindle;
    updateLaserStatusUI();
    cad.render();
  },
  onProgress: (p) => {
    store.state.laser.streaming = p.streaming;
    store.state.laser.paused = p.paused;
    store.state.laser.stopAfterLayer = !!p.stopAfterLayer;
    store.state.laser.currentLayerName = p.currentLayerName || '';
    store.state.laser.progress = p.percent;
    store.state.laser.sentLines = p.sent;
    store.state.laser.totalLines = p.total;
    updateLaserStatusUI();
    if (p.stoppedAfterLayer) {
      showToast(`⏹ Oprit in siguranta dupa terminarea stratului: ${p.stoppedAfterLayer}`, 5000);
    }
  },
  onSettings: (settings) => {
    store.state.laser.grblSettings = settings;
    if (settings['30'] && settings['30'] > 0) {
      store.state.machine.sMax = settings['30'];
    }
  },
  onDisconnect: () => {
    store.state.laser.connected = false;
    store.state.laser.state = 'Disconnected';
    store.state.laser.streaming = false;
    store.state.laser.firing = false;
    updateLaserStatusUI();
    cad.render();
  },
});

// ---------- CAD Canvas ----------
const cad = new CadCanvas($('cad-canvas'), {
  onCursorMove: (wx, wy) => {
    const dispY = store.state.machine.originCorner === 'top-left'
      ? (store.state.machine.bedHeight - wy)
      : wy;
    $('cursor-coords').textContent = `X: ${wx.toFixed(1)}  Y: ${dispY.toFixed(1)} mm`;
  },
  onJogClick: async (wx, wy) => {
    if (!grbl.connected) {
      showToast('Conecteaza mai intai laserul prin USB pentru a muta capul.');
      return;
    }
    const yOut = store.state.machine.originCorner === 'top-left'
      ? (store.state.machine.bedHeight - wy)
      : wy;
    const feed = Number($('jog-speed').value) || 3000;
    await grbl.goToAbs(wx, yOut, feed);
    showToast(`Mutare cap laser -> X${wx.toFixed(1)} Y${yOut.toFixed(1)}`);
  },
  onTextRequested: (wx, wy) => {
    if (store.state.appMode === 'embroidery') {
      const content = ($('fs-text-input')?.value || '').trim() || 'Atelier';
      const fontId = activeFontId || 'script';
      const fontSize = Number($('fs-height')?.value) || 28;
      const letterSpacing = Number($('fs-spacing')?.value) || 1.5;
      const arcDeg = Number($('fs-arc')?.value) || 0;
      const built = buildRichVectorText(content, { fontId, fontSize, letterSpacing, arcDeg });
      const lid = store.state.editor.activeLayerId === 'T1' ? 'C08' : store.state.editor.activeLayerId;
      const layer = store.state.layers[lid];
      if (layer && layer.emb && layer.emb.stitchType === 'running' && fontId !== 'hershey') {
        layer.emb.stitchType = 'satin';
      }
      store.addObject({
        id: genId('text'),
        type: 'text',
        name: `Text: ${content.slice(0, 18)}`,
        layerId: lid,
        text: content,
        fontId,
        fontSize,
        letterSpacing,
        arcDeg,
        cx: wx,
        cy: wy,
        w: built.width,
        h: built.height,
        rotation: 0,
        flipX: false,
        flipY: false,
      });
      setTool('select');
      return;
    }
    const content = prompt(t('prompt_text'), store.state.editor.textContent || 'LASER');
    if (content === null || !content.trim()) return;
    store.state.editor.textContent = content;
    const h = store.state.editor.textHeight || 20;
    const built = buildVectorText(content, h);
    store.addObject({
      id: genId('text'),
      type: 'text',
      name: `Text: ${content.slice(0, 18)}`,
      layerId: store.state.editor.activeLayerId,
      text: content,
      fontId: 'hershey',
      fontSize: h,
      letterSpacing: 1.2,
      arcDeg: 0,
      cx: wx,
      cy: wy,
      w: built.width,
      h: built.height,
      rotation: 0,
      flipX: false,
      flipY: false,
    });
    setTool('select');
  },
  onContextMenu: (clientX, clientY, worldPt) => {
    openCanvasContextMenu(clientX, clientY, worldPt);
  },
});

let openCanvasContextMenu = () => {};

// ---------- Preview Simulator ----------
const simulator = new PreviewSimulator($('preview-canvas'));
let previewOriginWpos = { x: 0, y: 0 };

const updatePreviewReadout = () => {
  const el = $('prev-readout');
  if (!el) return;
  const hs = simulator.getHeadState();
  const fmtMMSS = (sec) => {
    const s = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  };
  el.textContent = `${fmtMMSS(hs.curTimeSec)} / ${fmtMMSS(hs.totalTimeSec)} · X${hs.x.toFixed(1)} Y${hs.y.toFixed(1)}`;
};

simulator.onProgressChange = (p) => {
  $('prev-slider').value = String(Math.round(p * 1000));
  updatePreviewReadout();
  if (p >= 1) $('prev-play').textContent = '▶ Play';
};

// ---------- Collapsible Layout & Laptop Compact Mode ----------
const UI_LAYOUT_KEY = 'laserburn_ui_layout_v1';
const uiLayout = {
  showLeft: true,
  showPropbar: true,
  showRight: true,
  compactMode: window.innerHeight < 860, // Automatically pick Spacious Compact Tab Mode on laptop screens!
  activeCompactTab: 'cuts',
  dockWidth: window.innerWidth <= 1366 ? 305 : 330,
};

function loadUiLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(UI_LAYOUT_KEY) || 'null');
    if (saved) Object.assign(uiLayout, saved);
  } catch { /* ignore */ }
}

function saveUiLayout() {
  try {
    localStorage.setItem(UI_LAYOUT_KEY, JSON.stringify(uiLayout));
  } catch { /* ignore */ }
}

function applyUiLayout() {
  const left = $('tool-rail');
  const propbar = $('propbar');
  const right = $('right-dock');
  const resizer = $('dock-resizer');
  const edgeBtn = $('btn-edge-dock');
  const exitZen = $('btn-exit-zen');

  left.classList.toggle('collapsed', !uiLayout.showLeft);
  propbar.classList.toggle('collapsed', !uiLayout.showPropbar);
  right.classList.toggle('collapsed', !uiLayout.showRight);
  resizer.classList.toggle('collapsed', !uiLayout.showRight);

  $('btn-toggle-left').classList.toggle('active', uiLayout.showLeft);
  $('btn-toggle-propbar').classList.toggle('active', uiLayout.showPropbar);
  $('btn-toggle-right').classList.toggle('active', uiLayout.showRight);

  const isZen = !uiLayout.showLeft && !uiLayout.showPropbar && !uiLayout.showRight;
  $('btn-zen-mode').classList.toggle('active', isZen);
  exitZen.classList.toggle('hidden', !isZen);
  edgeBtn.textContent = uiLayout.showRight ? '›' : '‹';

  document.documentElement.style.setProperty('--dock-width', `${uiLayout.dockWidth}px`);

  // Compact Mode (Single full-height tab for laptops) vs Split Mode (Top + Bottom panels)
  right.classList.toggle('compact-mode', !!uiLayout.compactMode);
  $('btn-dock-mode').textContent = uiLayout.compactMode ? '⊞' : '▤';
  $('btn-dock-mode').title = uiLayout.compactMode
    ? 'Treci la Mod Impartit (2 panouri suprapuse)'
    : 'Treci la Mod Compact Laptop (1 panou mare pe tab)';

  if (store.state.appMode === 'embroidery') {
    activateEmbTab(activeEmbTab);
  } else if (uiLayout.compactMode) {
    activateCompactTab(uiLayout.activeCompactTab);
  } else {
    $('panel-layers').classList.remove('compact-active');
    $('panel-laser').classList.remove('compact-active');
  }

  saveUiLayout();
  requestAnimationFrame(() => cad.resize());
}

function activateCompactTab(tabName) {
  if (!tabName) return;
  uiLayout.activeCompactTab = tabName;
  document.querySelectorAll('#compact-tabs .ctab-btn[data-ctab]').forEach(b => {
    b.classList.toggle('active', b.dataset.ctab === tabName);
  });

  const isTop = tabName === 'cuts' || tabName === 'materials';
  $('panel-layers').classList.toggle('compact-active', isTop);
  $('panel-laser').classList.toggle('compact-active', !isTop);
  $('panel-layers').classList.remove('panel-collapsed');
  $('panel-laser').classList.remove('panel-collapsed');

  if (isTop) {
    document.querySelectorAll('[data-rtab]').forEach(b => b.classList.toggle('active', b.dataset.rtab === tabName));
    document.querySelectorAll('#panel-layers .tab-pane').forEach(p => p.classList.remove('active'));
    $(`rtab-${tabName}`).classList.add('active');
  } else {
    document.querySelectorAll('[data-ltab]').forEach(b => b.classList.toggle('active', b.dataset.ltab === tabName));
    document.querySelectorAll('#panel-laser .tab-pane').forEach(p => p.classList.remove('active'));
    $(`ltab-${tabName}`).classList.add('active');
  }
  saveUiLayout();
}

function bindLayoutControls() {
  $('btn-toggle-left').addEventListener('click', () => {
    uiLayout.showLeft = !uiLayout.showLeft;
    applyUiLayout();
  });
  $('btn-toggle-propbar').addEventListener('click', () => {
    uiLayout.showPropbar = !uiLayout.showPropbar;
    applyUiLayout();
  });
  const toggleRight = () => {
    uiLayout.showRight = !uiLayout.showRight;
    applyUiLayout();
  };
  $('btn-toggle-right').addEventListener('click', toggleRight);
  $('btn-edge-dock').addEventListener('click', toggleRight);
  $('btn-hide-dock').addEventListener('click', () => {
    uiLayout.showRight = false;
    applyUiLayout();
  });

  const toggleZen = () => {
    const isZen = !uiLayout.showLeft && !uiLayout.showPropbar && !uiLayout.showRight;
    if (isZen) {
      uiLayout.showLeft = true;
      uiLayout.showPropbar = true;
      uiLayout.showRight = true;
    } else {
      uiLayout.showLeft = false;
      uiLayout.showPropbar = false;
      uiLayout.showRight = false;
    }
    applyUiLayout();
  };
  $('btn-zen-mode').addEventListener('click', toggleZen);
  $('btn-exit-zen').addEventListener('click', toggleZen);

  // Browser Fullscreen Toggle
  const btnFs = $('btn-fullscreen');
  const syncFullscreenUI = () => {
    const isFs = !!document.fullscreenElement;
    btnFs.classList.toggle('active', isFs);
    btnFs.textContent = isFs ? '🗗' : '⛶';
    requestAnimationFrame(() => cad.resize());
  };
  btnFs.addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      showToast(`Fullscreen: ${err.message}`);
    }
  });
  document.addEventListener('fullscreenchange', syncFullscreenUI);

  $('btn-dock-mode').addEventListener('click', () => {
    uiLayout.compactMode = !uiLayout.compactMode;
    applyUiLayout();
  });

  document.querySelectorAll('#compact-tabs .ctab-btn[data-ctab]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!uiLayout.showRight) uiLayout.showRight = true;
      activateCompactTab(btn.dataset.ctab);
      applyUiLayout();
    });
  });

  // Individual panel collapse in Split mode
  document.querySelectorAll('[data-collapse]').forEach(btn => {
    btn.addEventListener('click', () => {
      const panel = $(btn.dataset.collapse);
      const collapsed = panel.classList.toggle('panel-collapsed');
      btn.textContent = collapsed ? '▸' : '▾';
    });
  });

  // Draggable Dock Resizer
  const resizer = $('dock-resizer');
  let resizing = false;
  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    resizing = true;
    resizer.classList.add('dragging');
  });
  window.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const newW = Math.max(255, Math.min(500, window.innerWidth - e.clientX));
    uiLayout.dockWidth = Math.round(newW);
    document.documentElement.style.setProperty('--dock-width', `${uiLayout.dockWidth}px`);
  });
  window.addEventListener('mouseup', () => {
    if (!resizing) return;
    resizing = false;
    resizer.classList.remove('dragging');
    saveUiLayout();
  });
}

// ---------- Tool Selection ----------
function setTool(tool) {
  store.state.editor.tool = tool;
  document.querySelectorAll('.tool-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  $('prop-node-group').style.display = tool === 'node' ? 'flex' : 'none';
  $('canvas-hint').textContent = t(`hint_${tool}`) || '';
  if (tool === 'text' && store.state.appMode === 'embroidery') {
    if (!uiLayout.showRight) { uiLayout.showRight = true; applyUiLayout(); }
    activateEmbTab('fonts');
  }
  cad.render();
}

// ---------- Bilingual Language Switcher (RO / EN) ----------
function applyLanguage() {
  const lang = getLang();
  document.documentElement.lang = lang;
  const langBtn = $('btn-lang-toggle');
  if (langBtn) langBtn.textContent = lang === 'en' ? '🌐 EN' : '🌐 RO';

  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    const txt = t(key);
    if (typeof txt === 'string') el.textContent = txt;
  });
  document.querySelectorAll('[data-i18n-html]').forEach(el => {
    const key = el.getAttribute('data-i18n-html');
    const html = t(key);
    if (typeof html === 'string') el.innerHTML = html;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    const val = t(key);
    if (typeof val === 'string') el.placeholder = val;
  });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    const key = el.getAttribute('data-i18n-title');
    const val = t(key);
    if (typeof val === 'string') el.title = val;
  });

  // Update dynamic views
  $('canvas-hint').textContent = t(`hint_${store.state.editor.tool}`) || '';
  if (camera.stream) $('btn-cam-start').textContent = t('cam_stop');
  if (store.state.laser.firing) $('btn-fire-laser').textContent = t('btn_fire_stop');
  renderPalette();
  renderLayersPanel();
  renderMaterialsList();
  updateLaserStatusUI();
  setAppMode(store.state.appMode, false);
  if ($('lbl-emb-autoadapt')) {
    $('lbl-emb-autoadapt').textContent = getLang() === 'en'
      ? '✨ Auto-adapt stitches when resizing text'
      : '✨ Auto-adapteaza cusaturile la redimensionare text';
  }
  renderQualityAdvisor();
}

document.querySelectorAll('.tool-btn').forEach(btn => {
  btn.addEventListener('click', () => setTool(btn.dataset.tool));
});

// ---------- Bottom Color Palette ----------
function renderPalette() {
  const bar = $('palette-bar');
  bar.innerHTML = '';
  for (const p of LAYER_PALETTE) {
    const btn = document.createElement('button');
    btn.className = 'pal-swatch' + (store.state.editor.activeLayerId === p.id ? ' active' : '');
    btn.style.backgroundColor = p.color;
    btn.textContent = p.id;
    btn.title = `${getLayerDisplayName(p)}`;
    btn.addEventListener('click', () => {
      store.assignLayerToSelected(p.id);
    });
    bar.appendChild(btn);
  }
}

// ---------- Layers Table & Cut Settings Editor ----------
function handleDeleteLayer(layerId) {
  const count = store.state.objects.filter(o => o.layerId === layerId).length;
  if (!count) {
    showToast(t('toast_layer_empty', layerId));
    return;
  }
  if (!confirm(t('confirm_del_layer', layerId, count))) return;
  const removed = store.deleteLayerObjects(layerId);
  cad.render();
  showToast(t('toast_layer_deleted', layerId, removed));
}

function renderLayersPanel() {
  const tbody = $('layers-tbody');
  const used = store.getUsedLayers();
  let activeId = store.state.editor.activeLayerId;

  // Keep active layer synced to an existing used layer when available
  if (used.length && !used.some(l => l.id === activeId)) {
    activeId = used[0].id;
    store.state.editor.activeLayerId = activeId;
  }

  tbody.innerHTML = '';
  if (!used.length) {
    const emptyTr = document.createElement('tr');
    emptyTr.innerHTML = `<td colspan="7" style="text-align:center;color:var(--text-dim);padding:12px 6px;">${
      getLang() === 'en' ? 'No active layers — draw or import a file' : 'Niciun strat activ — deseneaza sau importa un fisier'
    }</td>`;
    tbody.appendChild(emptyTr);
    $('layer-editor').style.opacity = '0.5';
    $('layer-editor').style.pointerEvents = 'none';
    $('le-title').textContent = getLang() === 'en' ? 'No layer selected' : 'Niciun strat';
    $('le-swatch').style.background = 'transparent';
    return;
  }

  $('layer-editor').style.opacity = '1';
  $('layer-editor').style.pointerEvents = 'auto';

  let layerCtxTargetId = null;
  const closeLayerCtxMenu = () => $('layer-ctx-menu')?.classList.add('hidden');

  const moveLayerOrder = (layerId, dir) => {
    const used = store.getUsedLayers();
    used.forEach((l, i) => { l.order = i; });
    const idx = used.findIndex(l => l.id === layerId);
    const swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= used.length) return;
    const tmp = used[idx].order;
    used[idx].order = used[swapIdx].order;
    used[swapIdx].order = tmp;
    store.state.editor.activeLayerId = layerId;
    store.notify('layers');
    cad.render();
  };

  const selectAllObjectsInLayer = (layerId) => {
    const layer = store.state.layers[layerId];
    if (!layer) return;
    if (!layer.show) {
      showToast(getLang() === 'en'
        ? `Layer ${layerId} is hidden — unhide it (👁) first to select its objects.`
        : `Stratul ${layerId} este ascuns — afiseaza-l (👁) mai intai ca sa poti selecta desenele de pe el.`);
      return;
    }
    store.state.editor.activeLayerId = layerId;
    const ids = store.state.objects.filter(o => o.layerId === layerId).map(o => o.id);
    store.setSelection(ids, { expandGroups: true });
    cad.render();
    showToast(getLang() === 'en'
      ? `Selected ${store.state.editor.selectedIds.length} object(s) on layer ${layerId}.`
      : `Selectat ${store.state.editor.selectedIds.length} desen(e) din stratul ${layerId}.`);
  };

  const openLayerCtxMenu = (layerId, clientX, clientY) => {
    const menu = $('layer-ctx-menu');
    const layer = store.state.layers[layerId];
    if (!menu || !layer) return;
    layerCtxTargetId = layerId;
    store.state.editor.activeLayerId = layerId;
    const used = store.getUsedLayers();
    const idx = used.findIndex(l => l.id === layerId);

    const btnSel = menu.querySelector('[data-lctx="select"]');
    const btnUp = menu.querySelector('[data-lctx="up"]');
    const btnDown = menu.querySelector('[data-lctx="down"]');
    const btnShow = menu.querySelector('[data-lctx="toggle-show"]');
    const btnOut = menu.querySelector('[data-lctx="toggle-out"]');
    if (btnSel) btnSel.disabled = !layer.show;
    if (btnUp) btnUp.disabled = idx <= 0;
    if (btnDown) btnDown.disabled = idx < 0 || idx >= used.length - 1;
    if (btnShow) btnShow.innerHTML = `<span>👁 ${layer.show ? 'Ascunde stratul' : 'Afiseaza stratul'}</span>`;
    if (btnOut) {
      btnOut.disabled = !!layer.isTool;
      btnOut.innerHTML = `<span>⚡ ${layer.output ? 'Dezactiveaza Output' : 'Activeaza Output'}</span>`;
    }

    menu.classList.remove('hidden');
    const mw = menu.offsetWidth || 220;
    const mh = menu.offsetHeight || 220;
    menu.style.left = `${Math.min(window.innerWidth - mw - 8, Math.max(8, clientX))}px`;
    menu.style.top = `${Math.min(window.innerHeight - mh - 8, Math.max(8, clientY))}px`;
  };

  for (let rowIdx = 0; rowIdx < used.length; rowIdx++) {
    const layer = used[rowIdx];
    const tr = document.createElement('tr');
    if (layer.id === activeId) tr.classList.add('selected');

    const isEmb = store.state.appMode === 'embroidery';
    let modeLabel;
    if (layer.isTool) {
      modeLabel = 'Tool';
    } else if (isEmb) {
      const layerObjs = store.state.objects.filter(o => o.layerId === layer.id && o.type !== 'image');
      if (layerObjs.length > 1) {
        const summaries = new Set(layerObjs.map(o => formatEmbSummary(resolveObjectEmb(o, layer))));
        modeLabel = summaries.size > 1 ? `MIXT (${layerObjs.length})` : [...summaries][0];
      } else if (layerObjs.length === 1) {
        modeLabel = formatEmbSummary(resolveObjectEmb(layerObjs[0], layer));
      } else {
        modeLabel = formatEmbSummary(resolveObjectEmb(null, layer));
      }
    } else {
      modeLabel = layer.mode.toUpperCase();
    }
    const emb = resolveObjectEmb(null, layer);
    const col3 = layer.isTool ? '—' : (isEmb ? `${emb.stitchLength}mm` : layer.speed);
    const col4 = layer.isTool ? '—' : (isEmb ? `${emb.density}` : `${layer.maxPower}%`);
    tr.innerHTML = `
      <td title="${getLayerDisplayName(layer)} (Click dreapta pentru optiuni)"><span class="swatch-dot" style="background:${layer.color}"></span>${layer.id}</td>
      <td>${modeLabel}</td>
      <td>${col3}</td>
      <td>${col4}</td>
      <td><input type="checkbox" class="chk-out" ${layer.output ? 'checked' : ''} ${layer.isTool ? 'disabled' : ''}></td>
      <td><input type="checkbox" class="chk-show" ${layer.show ? 'checked' : ''}></td>
      <td>
        <span class="layer-row-actions">
          <button type="button" class="layer-mini-act up-act" title="Muta stratul mai sus" ${rowIdx === 0 ? 'disabled' : ''}>▲</button>
          <button type="button" class="layer-mini-act down-act" title="Muta stratul mai jos" ${rowIdx === used.length - 1 ? 'disabled' : ''}>▼</button>
          <button type="button" class="layer-mini-act sel-act" title="Selecteaza toate desenele din stratul ${layer.id}">◎</button>
          <button type="button" class="layer-mini-act del-act" title="${t('th_del')}">🗑</button>
        </span>
      </td>
    `;

    tr.addEventListener('click', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
      store.state.editor.activeLayerId = layer.id;
      store.notify('layers');
    });

    tr.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openLayerCtxMenu(layer.id, e.clientX, e.clientY);
    });

    tr.querySelector('.chk-out').addEventListener('change', (e) => {
      layer.output = e.target.checked;
      store.notify('layers');
    });
    tr.querySelector('.chk-show').addEventListener('change', (e) => {
      layer.show = e.target.checked;
      if (!layer.show) store.pruneHiddenSelection();
      store.notify('layers');
      cad.render();
    });
    tr.querySelector('.up-act').addEventListener('click', (e) => {
      e.stopPropagation();
      moveLayerOrder(layer.id, -1);
    });
    tr.querySelector('.down-act').addEventListener('click', (e) => {
      e.stopPropagation();
      moveLayerOrder(layer.id, 1);
    });
    tr.querySelector('.sel-act').addEventListener('click', (e) => {
      e.stopPropagation();
      selectAllObjectsInLayer(layer.id);
    });
    tr.querySelector('.del-act').addEventListener('click', (e) => {
      e.stopPropagation();
      handleDeleteLayer(layer.id);
    });

    tbody.appendChild(tr);
  }

  // Expose layer helpers for editor header & right-click menu bindings
  window._bsLayerActions = { moveLayerOrder, selectAllObjectsInLayer, closeLayerCtxMenu, getCtxId: () => layerCtxTargetId };

  const cur = store.state.layers[activeId] || used[0];
  $('le-swatch').style.background = cur.color;
  $('le-title').textContent = getLayerDisplayName(cur);

  const isTool = !!cur.isTool;
  $('le-mode').disabled = isTool;
  $('le-speed').disabled = isTool;
  $('le-power').disabled = isTool;
  $('le-min-power').disabled = isTool;
  $('le-passes').disabled = isTool;
  $('le-kerf').disabled = isTool;

  if (!isTool) $('le-mode').value = cur.mode;
  $('le-speed').value = cur.speed;
  $('le-power').value = cur.maxPower;
  $('le-min-power').value = cur.minPower;
  $('le-passes').value = cur.passes;
  $('le-kerf').value = cur.kerf;
  $('le-interval').value = cur.lineInterval;
  $('le-angle').value = cur.scanAngle;
  $('le-overscan').value = cur.overscan;
  $('le-bidir').checked = cur.bidirectional !== false;
  $('le-crosshatch').checked = !!cur.crossHatch;
  $('le-air').checked = !!cur.airAssist;
  $('le-zstep').value = cur.zStepPerPass || 0;

  $('le-dither').value = cur.dither || 'floyd';
  $('le-dpi').value = cur.dpi || 254;
  $('le-brightness').value = cur.brightness || 0;
  $('le-contrast').value = cur.contrast || 0;
  $('le-gamma').value = cur.gamma || 1.0;
  $('le-invert').checked = !!cur.invert;

  const showFill = !isTool && (cur.mode === 'fill' || cur.mode === 'fill+line');
  const showImage = !isTool && cur.mode === 'image';
  $('le-fill-opts').style.display = showFill ? 'block' : 'none';
  $('le-image-opts').style.display = showImage ? 'block' : 'none';

  // Populate Embroidery Controls: Per-Object when 1+ objects are selected, else active Layer default!
  const selEmbObjs = store.getSelectedObjects().filter(o => o.type !== 'image' && !store.state.layers[o.layerId]?.isTool);
  const targetObj = selEmbObjs.length >= 1 ? selEmbObjs[0] : null;
  const targetLayer = targetObj ? (store.state.layers[targetObj.layerId] || cur) : cur;
  const effEmb = resolveObjectEmb(targetObj, targetLayer);

  const scopeBar = $('le-emb-scope');
  const scopeText = $('le-emb-scope-text');
  const btnApplyLayer = $('btn-emb-apply-layer');
  if (scopeBar && scopeText) {
    const isEn = getLang() === 'en';
    if (selEmbObjs.length === 1) {
      scopeBar.classList.add('obj-mode');
      scopeText.textContent = isEn
        ? `🎯 Selected: ${targetObj.name || targetObj.type}`
        : `🎯 Obiect: ${targetObj.name || targetObj.type}`;
      btnApplyLayer?.classList.remove('hidden');
    } else if (selEmbObjs.length > 1) {
      scopeBar.classList.add('obj-mode');
      scopeText.textContent = isEn
        ? `🎯 ${selEmbObjs.length} selected objects`
        : `🎯 ${selEmbObjs.length} obiecte selectate`;
      btnApplyLayer?.classList.remove('hidden');
    } else {
      scopeBar.classList.remove('obj-mode');
      scopeText.textContent = isEn
        ? `🎨 Layer default: ${getLayerDisplayName(cur)}`
        : `🎨 Implicit strat: ${getLayerDisplayName(cur)}`;
      btnApplyLayer?.classList.add('hidden');
    }
  }

  $('le-emb-type').disabled = isTool && !targetObj;
  $('le-emb-type').value = effEmb.stitchType === 'none' ? 'running' : effEmb.stitchType;
  document.querySelectorAll('#le-fill-cards .st-card').forEach(c => {
    c.classList.toggle('active', c.dataset.ftype === effEmb.fillType);
  });
  document.querySelectorAll('#le-stroke-cards .st-card').forEach(c => {
    c.classList.toggle('active', c.dataset.sktype === effEmb.strokeType);
  });
  document.querySelectorAll('#fs-stitch-cards .st-card').forEach(c => {
    c.classList.toggle('active', c.dataset.stype === effEmb.stitchType);
  });
  $('le-emb-len').value = effEmb.stitchLength;
  $('le-emb-density').value = effEmb.density;
  $('le-emb-satinw').value = effEmb.strokeWidth;
  $('le-emb-angle').value = effEmb.angle;
  $('le-emb-pull').value = effEmb.pullComp;
  $('le-emb-underlay').checked = effEmb.underlay;
  if ($('le-emb-stroke-color')) {
    $('le-emb-stroke-color').value = effEmb.strokeLayerId || '';
  }
}

/**
 * Applies an embroidery parameter patch ONLY to the currently selected object(s)
 * (without modifying unselected shapes on the same layer!), or to the active layer default
 * when nothing is selected.
 */
function applyEmbPatchToTargets(patch, { pushUndo = false } = {}) {
  const selObjs = store.getSelectedObjects().filter(o => o.type !== 'image' && !store.state.layers[o.layerId]?.isTool);
  if (pushUndo) store.pushHistory();

  const applyPatch = (base, p) => {
    const next = { ...base, ...p };
    if (p.strokeWidth !== undefined) next.satinWidth = p.strokeWidth;
    if (p.satinWidth !== undefined && p.strokeWidth === undefined) next.strokeWidth = p.satinWidth;
    if (next.fillType === 'applique' && next.strokeType === 'none') next.strokeType = 'satin';
    next.stitchType = next.fillType === 'applique'
      ? 'applique'
      : (next.fillType === 'tatami' ? 'tatami' : (next.strokeType !== 'none' ? next.strokeType : 'none'));
    return next;
  };

  if (selObjs.length > 0) {
    for (const o of selObjs) {
      const layer = store.state.layers[o.layerId];
      const cur = resolveObjectEmb(o, layer);
      o.emb = applyPatch(cur, patch);
    }
  } else {
    const layer = store.state.layers[store.state.editor.activeLayerId];
    if (!layer || layer.isTool) return;
    const cur = resolveObjectEmb(null, layer);
    layer.emb = applyPatch(cur, patch);
  }

  renderLayersPanel();
  updateEmbroideryStatsUI();
  renderQualityAdvisor();
  cad.render();
}

function bindLayerEditor() {
  const bindVal = (id, prop, isNum = true, isCheck = false) => {
    const el = $(id);
    const ev = (el.type === 'range' || el.type === 'number') ? 'input' : 'change';
    el.addEventListener(ev, () => {
      const layer = store.state.layers[store.state.editor.activeLayerId];
      if (!layer || layer.isTool) return;
      layer[prop] = isCheck ? el.checked : (isNum ? Number(el.value) : el.value);
      if (prop === 'mode') {
        // Default Air Assist ON for Line (cutting) and OFF for Fill / Image
        layer.airAssist = layer.mode === 'line';
      }
      renderLayersPanel();
      renderQualityAdvisor();
      cad.render();
    });
  };

  bindVal('le-mode', 'mode', false);
  bindVal('le-speed', 'speed', true);
  bindVal('le-power', 'maxPower', true);
  bindVal('le-min-power', 'minPower', true);
  bindVal('le-passes', 'passes', true);
  bindVal('le-kerf', 'kerf', true);
  bindVal('le-interval', 'lineInterval', true);
  bindVal('le-angle', 'scanAngle', true);
  bindVal('le-overscan', 'overscan', true);
  bindVal('le-bidir', 'bidirectional', false, true);
  bindVal('le-crosshatch', 'crossHatch', false, true);
  bindVal('le-air', 'airAssist', false, true);
  bindVal('le-zstep', 'zStepPerPass', true);
  bindVal('le-dither', 'dither', false);
  bindVal('le-dpi', 'dpi', true);
  bindVal('le-brightness', 'brightness', true);
  bindVal('le-contrast', 'contrast', true);
  bindVal('le-gamma', 'gamma', true);
  bindVal('le-invert', 'invert', false, true);

  const moveOrder = (dir) => {
    window._bsLayerActions?.moveLayerOrder(store.state.editor.activeLayerId, dir);
  };
  $('btn-layer-select-objs')?.addEventListener('click', () => {
    window._bsLayerActions?.selectAllObjectsInLayer(store.state.editor.activeLayerId);
  });
  $('btn-layer-up').addEventListener('click', () => moveOrder(-1));
  $('btn-layer-down').addEventListener('click', () => moveOrder(1));
  $('btn-layer-delete').addEventListener('click', () => {
    handleDeleteLayer(store.state.editor.activeLayerId);
  });

  // Layer right-click dropdown menu actions
  const layerCtxMenu = $('layer-ctx-menu');
  layerCtxMenu?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-lctx]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.lctx;
    const lid = window._bsLayerActions?.getCtxId() || store.state.editor.activeLayerId;
    layerCtxMenu.classList.add('hidden');
    if (!lid) return;
    const layer = store.state.layers[lid];
    if (act === 'select') window._bsLayerActions?.selectAllObjectsInLayer(lid);
    else if (act === 'up') window._bsLayerActions?.moveLayerOrder(lid, -1);
    else if (act === 'down') window._bsLayerActions?.moveLayerOrder(lid, 1);
    else if (act === 'toggle-show' && layer) {
      layer.show = !layer.show;
      if (!layer.show) store.pruneHiddenSelection();
      store.notify('layers');
      cad.render();
    } else if (act === 'toggle-out' && layer && !layer.isTool) {
      layer.output = !layer.output;
      store.notify('layers');
    } else if (act === 'delete') {
      handleDeleteLayer(lid);
    }
  });
  window.addEventListener('mousedown', (e) => {
    if (layerCtxMenu && !layerCtxMenu.classList.contains('hidden') && !layerCtxMenu.contains(e.target)) {
      layerCtxMenu.classList.add('hidden');
    }
  });

  // Embroidery Controls (Per-Object when selected, else Layer Default!)
  const strokeColorSel = $('le-emb-stroke-color');
  if (strokeColorSel) {
    strokeColorSel.innerHTML = `<option value="">Aceeasi culoare</option>`;
    for (const p of LAYER_PALETTE) {
      if (p.isTool) continue;
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      strokeColorSel.appendChild(opt);
    }
    strokeColorSel.addEventListener('change', () => {
      applyEmbPatchToTargets({ strokeLayerId: strokeColorSel.value }, { pushUndo: true });
    });
  }

  const bindEmbVal = (id, prop, isNum = true, isCheck = false) => {
    const el = $(id);
    const ev = el.type === 'number' ? 'input' : 'change';
    el.addEventListener(ev, () => {
      const val = isCheck ? el.checked : (isNum ? Number(el.value) : el.value);
      const patch = { [prop]: val };
      if (prop === 'strokeWidth') patch.satinWidth = val;
      applyEmbPatchToTargets(patch);
    });
  };
  bindEmbVal('le-emb-len', 'stitchLength', true);
  bindEmbVal('le-emb-density', 'density', true);
  bindEmbVal('le-emb-satinw', 'strokeWidth', true);
  bindEmbVal('le-emb-angle', 'angle', true);
  bindEmbVal('le-emb-pull', 'pullComp', true);
  bindEmbVal('le-emb-underlay', 'underlay', false, true);

  $('btn-emb-apply-layer')?.addEventListener('click', () => {
    const selObjs = store.getSelectedObjects().filter(o => o.type !== 'image' && !store.state.layers[o.layerId]?.isTool);
    if (!selObjs.length) return;
    const src = selObjs[0];
    const layer = store.state.layers[src.layerId];
    if (!layer || layer.isTool) return;
    store.pushHistory();
    const resolved = resolveObjectEmb(src, layer);
    layer.emb = { ...resolved };
    for (const o of store.state.objects) {
      if (o.layerId === layer.id && o.type !== 'image') {
        o.emb = { ...resolved };
      }
    }
    renderLayersPanel();
    updateEmbroideryStatsUI();
    renderQualityAdvisor();
    cad.render();
    showToast(`Setarile au fost aplicate pe toate obiectele din stratul ${layer.id}.`);
  });
}

// ---------- Laser <-> Embroidery Mode Switcher, Font Studio & Elna eXpressive 830L ----------
let activeEmbTab = 'cuts'; // 'cuts' | 'fonts' | 'elna'
let activeFontId = 'script';

function activateEmbTab(tab) {
  activeEmbTab = tab;
  document.querySelectorAll('.emb-ctab').forEach(b => b.classList.toggle('active', b.dataset.etab === tab));

  const isTop = tab === 'cuts' || tab === 'fonts';
  $('panel-layers').classList.toggle('emb-panel-active', isTop);
  $('panel-laser').classList.toggle('emb-panel-active', !isTop);
  $('panel-layers').classList.remove('panel-collapsed');
  $('panel-laser').classList.remove('panel-collapsed');

  if (isTop) {
    document.querySelectorAll('#panel-layers .tab-pane').forEach(p => p.classList.remove('active'));
    $(`rtab-${tab}`).classList.add('active');
    if (tab === 'fonts') renderFontGallery();
  } else {
    document.querySelectorAll('#panel-laser .tab-pane').forEach(p => p.classList.remove('active'));
    $('ltab-laser').classList.add('active');
    updateEmbroideryStatsUI();
  }
}

function renderFontGallery() {
  const grid = $('fs-font-grid');
  if (!grid) return;
  const roOnly = !!$('chk-fonts-ro-only')?.checked;
  const sampleTxt = ($('fs-text-input')?.value || 'Atelier').trim().slice(0, 18) || 'Atelier';
  const samplePx = sampleTxt.length > 13 ? 14 : sampleTxt.length > 9 ? 17 : 21;
  const fonts = getAllFonts().filter(f => !roOnly || f.diacritics || f.isCustom);
  if ($('fs-font-count')) {
    $('fs-font-count').textContent = `${fonts.length} ${getLang() === 'en' ? 'fonts' : 'fonturi'}`;
  }
  grid.innerHTML = '';
  for (const f of fonts) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'font-card' + (f.id === activeFontId ? ' active' : '') + (f.diacritics ? ' has-ro' : '');

    if (f.diacritics || f.isCustom) {
      const badge = document.createElement('span');
      badge.className = 'fc-ro-badge';
      badge.textContent = f.isCustom ? 'TTF' : 'RO';
      badge.title = f.isCustom ? 'Font personalizat .TTF/.OTF' : 'Suporta diacritice romanesti: Ă Â Î Ș Ț';
      card.appendChild(badge);
    }

    const sample = document.createElement('span');
    sample.className = 'fc-sample';
    sample.style.font = f.css.replace(/\b\d+px\b/, `${samplePx}px`);
    sample.textContent = sampleTxt;
    card.appendChild(sample);

    const name = document.createElement('span');
    name.className = 'fc-name';
    name.textContent = f.name;
    card.appendChild(name);

    card.addEventListener('click', () => {
      activeFontId = f.id;
      const applyNow = () => {
        applyFontStudioToSelected();
        renderFontGallery();
      };
      if (document.fonts?.load && !f.isSingleLine) {
        document.fonts.load(f.css.replace(/\b\d+px\b/, '40px'), sampleTxt).then(() => {
          clearFontTraceCache();
          applyNow();
        }).catch(applyNow);
      }
      applyNow();
    });
    grid.appendChild(card);
  }
}

function syncFontStudioFromSelection() {
  const sel = store.getSelectedObjects();
  if (sel.length === 1 && sel[0].type === 'text') {
    const o = sel[0];
    if ($('fs-text-input')) $('fs-text-input').value = o.text || '';
    activeFontId = o.fontId || 'hershey';
    const h = Math.round(o.fontSize || 24);
    const sp = o.letterSpacing ?? 1.2;
    const arc = Math.round(o.arcDeg || 0);
    if ($('fs-height')) { $('fs-height').value = String(h); $('fs-height-val').textContent = `${h} mm`; }
    if ($('fs-spacing')) { $('fs-spacing').value = String(sp); $('fs-spacing-val').textContent = `${Number(sp).toFixed(1)} mm`; }
    if ($('fs-arc')) { $('fs-arc').value = String(arc); $('fs-arc-val').textContent = `${arc > 0 ? '+' : ''}${arc}°`; }
    if (activeEmbTab === 'fonts') renderFontGallery();
  }
}

function applyFontStudioToSelected() {
  const sel = store.getSelectedObjects();
  if (sel.length !== 1 || sel[0].type !== 'text') return;
  const o = sel[0];
  o.text = $('fs-text-input').value || ' ';
  o.fontId = activeFontId;
  o.fontSize = Math.max(4, Number($('fs-height').value) || 24);
  o.letterSpacing = Number($('fs-spacing').value) || 0;
  o.arcDeg = Number($('fs-arc').value) || 0;
  const built = buildRichVectorText(o.text, {
    fontId: o.fontId,
    fontSize: o.fontSize,
    letterSpacing: o.letterSpacing,
    arcDeg: o.arcDeg,
  });
  o.w = built.width;
  o.h = built.height;

  // Smart Auto-Adapt: dynamically adjust ONLY this text object's stitch params when size changes!
  if (store.state.appMode === 'embroidery' && $('chk-emb-autoadapt')?.checked) {
    const layer = store.state.layers[o.layerId];
    if (layer && !layer.isTool) {
      const cur = resolveObjectEmb(o, layer);
      const ideal = computeIdealTextEmbroideryParams(o.h, o.fontId);
      o.emb = { ...cur, ...ideal };
      renderLayersPanel();
    }
  }

  updatePropertiesBar();
  updateEmbroideryStatsUI();
  renderQualityAdvisor();
  cad.render();
}

// ---------- Smart Quality Advisor UI ----------
function renderQualityAdvisor() {
  const dock = $('advisor-dock');
  const list = $('advisor-list');
  const summary = $('advisor-summary');
  if (!dock || !list || !summary) return;

  const issues = runQualityAdvisor(store.state);
  const isEn = getLang() === 'en';
  const errCount = issues.filter(i => i.severity === 'error').length;

  dock.classList.remove('ok', 'has-warn', 'has-err');
  list.innerHTML = '';

  if (!issues.length) {
    dock.classList.add('ok');
    summary.textContent = isEn ? '✓ Optimal parameters (0 warnings)' : '✓ Parametri optimi (0 atentionari)';
    return;
  }

  dock.classList.add(errCount > 0 ? 'has-err' : 'has-warn');
  summary.textContent = isEn
    ? `⚠ Smart Advisor: ${issues.length} suggestion(s)`
    : `⚠ Asistent Calitate: ${issues.length} atentionare/sugestie`;

  for (const item of issues) {
    const card = document.createElement('div');
    card.className = `adv-card ${item.severity}`;
    const icon = item.severity === 'error' ? '🔴' : item.severity === 'warn' ? '🟡' : '🔵';
    card.innerHTML = `
      <div class="adv-top">
        <span class="adv-title">${icon} ${item.title}</span>
        ${item.applyFix ? `<button type="button" class="adv-fix-btn">✨ ${item.fixLabel || (isEn ? 'Apply' : 'Aplica')}</button>` : ''}
      </div>
      <div class="adv-detail">${item.detail}</div>
    `;
    if (item.applyFix) {
      card.querySelector('.adv-fix-btn').addEventListener('click', () => {
        item.applyFix(store);
        store.notify('layers');
        renderHoopCards();
        renderFontGallery();
        syncFontStudioFromSelection();
        updateEmbroideryStatsUI();
        renderQualityAdvisor();
        cad.render();
        showToast(isEn ? `Applied: ${item.fixLabel}` : `Aplicat: ${item.fixLabel}`);
      });
    }
    list.appendChild(card);
  }
}

function renderHoopCards() {
  const grid = $('emb-hoop-cards');
  const pill = $('btn-hoop-pill');
  const activeId = store.state.embroidery.hoopId;
  const activeHoop = ELNA_830L_HOOPS.find(h => h.id === activeId) || ELNA_830L_HOOPS[1];
  if (pill) {
    pill.textContent = `${getLang() === 'en' ? 'Hoop' : 'Gherghef'}: ${activeHoop.id} (${activeHoop.width}×${activeHoop.height})`;
  }
  if (!grid) return;
  grid.innerHTML = '';
  for (const h of ELNA_830L_HOOPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hoop-card' + (h.id === activeId ? ' active' : '');
    btn.innerHTML = `<strong>${h.id}</strong><small>${h.width} × ${h.height} mm</small>`;
    btn.addEventListener('click', () => {
      store.state.embroidery.hoopId = h.id;
      $('emb-hoop-select').value = h.id;
      renderHoopCards();
      updateEmbroideryStatsUI();
      cad.fitBed();
    });
    grid.appendChild(btn);
  }
}

function updateEmbroideryStatsUI() {
  if (store.state.appMode !== 'embroidery') return;
  const plan = generateEmbroideryPlan(store.state);
  const s = plan.stats;
  const isEn = getLang() === 'en';
  const el = $('emb-live-stats');
  if (el) {
    el.innerHTML = `
      <div><span>${isEn ? 'Stitches' : 'Impunsaturi'}</span><strong>${s.stitchCount.toLocaleString()}</strong></div>
      <div><span>${isEn ? 'Thread Colors' : 'Culori ata'}</span><strong>${s.colorCount}</strong></div>
      <div><span>${isEn ? 'Size (mm)' : 'Dimensiune'}</span><strong class="${s.fitsHoop ? 'hoop-ok' : 'hoop-warn'}">${s.widthMm.toFixed(1)}×${s.heightMm.toFixed(1)} ${s.fitsHoop ? '✓' : '⚠'}</strong></div>
      <div><span>${isEn ? 'Est. Time (700 SPM)' : 'Timp (700 SPM)'}</span><strong>${formatDuration(s.estimatedSec)}</strong></div>
      <div><span>${isEn ? 'Est. Thread' : 'Ata estimata'}</span><strong>${s.threadLengthM.toFixed(1)} m</strong></div>
      <div><span>${isEn ? 'Jumps' : 'Salturi'}</span><strong>${s.jumpCount}</strong></div>
    `;
  }
  const bar = $('emb-bottom-summary');
  if (bar) {
    const mins = Math.max(1, Math.round(s.estimatedSec / 60));
    bar.textContent = `${s.stitchCount.toLocaleString()} ${isEn ? 'stitches' : 'impunsaturi'} · ${s.colorCount} ${isEn ? 'colors' : 'culori'} · ~${mins} min · ${s.fitsHoop ? '✓' : '⚠'} ${plan.hoop.id}`;
    bar.style.color = s.fitsHoop ? '#86efac' : '#fca5a5';
  }
}

function setAppMode(mode, fit = true) {
  if (mode !== 'laser' && mode !== 'embroidery') return;
  store.state.appMode = mode;
  const isEmb = mode === 'embroidery';

  document.body.classList.toggle('mode-embroidery', isEmb);
  $('btn-mode-laser').classList.toggle('active', !isEmb);
  $('btn-mode-emb').classList.toggle('active', isEmb);

  $('le-laser-box').classList.toggle('hidden', isEmb);
  $('le-emb-box').classList.toggle('hidden', !isEmb);
  $('laser-machine-box').style.display = isEmb ? 'none' : 'flex';
  $('emb-machine-box').classList.toggle('hidden', !isEmb);

  if (isEmb) {
    if (store.state.editor.tool === 'jog') setTool('select');
    activateEmbTab(activeEmbTab);
    renderHoopCards();
    renderFontGallery();
  } else {
    $('panel-layers').classList.remove('emb-panel-active');
    $('panel-laser').classList.remove('emb-panel-active');
    applyUiLayout();
  }

  renderPalette();
  renderLayersPanel();
  updateEmbroideryStatsUI();
  renderQualityAdvisor();
  if (fit) cad.fitBed();
  else cad.render();
}

async function openInEmbroideryEditor() {
  const plan = generateEmbroideryPlan(store.state);
  if (!plan.stitches.length) {
    showToast(getLang() === 'en' ? 'No active shapes to send to EmbroideryEditor.' : 'Nu exista forme active de trimis catre EmbroideryEditor.');
    return;
  }
  const baseName = (store.state.projectName || 'broderie').replace(/[^a-z0-9_-]/gi, '_');
  const jefBytes = encodeJEF(plan);

  try {
    const resp = await fetch('/api/open-embroidery-editor', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': `${baseName}.jef`,
      },
      body: jefBytes,
    });
    if (!resp.ok) throw new Error('local server unavailable');
    const data = await resp.json();
    if (data.ok) {
      showToast(
        data.launchedVia === 'EmbroideryEditor'
          ? 'Deschis direct in Elna EmbroideryEditor — trimite acum pe cablul USB!'
          : `Fisier .JEF deschis (${data.path}) — trimite pe cablul USB!`,
        4000
      );
      return;
    }
  } catch {
    // Fallback when running on online GitHub Pages (no local Windows server)
  }

  downloadBinaryFile(jefBytes, `${baseName}.jef`);
  showToast(
    getLang() === 'en'
      ? 'Downloaded .JEF! Run start.bat locally for 1-click auto-open in EmbroideryEditor.'
      : 'Descarcat .JEF! Pentru deschidere automata cu 1 click in EmbroideryEditor, porneste aplicatia local cu start.bat.',
    4800
  );
}

async function exportEmbroideryFile(format = 'jef') {
  const plan = generateEmbroideryPlan(store.state);
  if (!plan.stitches.length) {
    showToast(getLang() === 'en' ? 'No active vector shapes to export for embroidery.' : 'Nu exista forme vectoriale active pentru broderie.');
    return;
  }
  const baseName = (store.state.projectName || 'broderie').replace(/[^a-z0-9_-]/gi, '_');
  const isDst = format === 'dst';
  const bytes = isDst ? encodeDST(plan, baseName) : encodeJEF(plan);
  const fileName = `${baseName}.${isDst ? 'dst' : 'jef'}`;

  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    try {
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const resp = await fetch('/api/save-in-source-dir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName, content: btoa(bin), encoding: 'base64' }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data?.ok && data.savedPath) {
          showToast(`Salvat in folderul Inkscape: ${data.savedPath} (${plan.stats.stitchCount.toLocaleString()} impunsaturi).`, 4500);
          return;
        }
      }
    } catch { /* fallback to browser download */ }
  }

  downloadBinaryFile(bytes, fileName);
  showToast(isDst
    ? `Exportat ${fileName} (${plan.stats.stitchCount.toLocaleString()} impunsaturi).`
    : `Exportat ${fileName} pentru Elna 830L (${plan.stats.stitchCount.toLocaleString()} impunsaturi, ${plan.hoop.id}).`);
}

function openEmbroideryPreview(overridePlan = null) {
  const plan = overridePlan || generateEmbroideryPlan(store.state);
  if (!plan.stitches.length) {
    showToast(getLang() === 'en' ? 'No stitches to simulate.' : 'Nu exista impunsaturi de simulat.');
    return;
  }
  const s = plan.stats;
  const isEn = getLang() === 'en';
  document.querySelector('#modal-preview .modal-head h3').textContent = t('emb_sim_title');
  $('prev-travels-lbl').textContent = t('emb_prev_jumps');
  $('prev-export').textContent = t('emb_btn_jef');
  $('prev-export').dataset.exportKind = 'jef';
  $('prev-export-dst').classList.remove('hidden');
  $('prev-start-here')?.classList.add('hidden');
  $('prev-move-here')?.classList.add('hidden');

  $('preview-stats').innerHTML = `
    <span>🧵 ${isEn ? 'Stitches' : 'Impunsaturi'}: <strong>${s.stitchCount.toLocaleString()}</strong></span>
    <span>🎨 ${isEn ? 'Colors' : 'Culori'}: <strong>${s.colorCount}</strong></span>
    <span>⏱ ${isEn ? 'Time' : 'Timp'}: <strong>${formatDuration(s.estimatedSec)}</strong></span>
    <span>📏 ${isEn ? 'Thread' : 'Ata'}: <strong>${s.threadLengthM.toFixed(1)} m</strong></span>
    <span style="color:${s.fitsHoop ? '#4ade80' : '#f87171'};">📐 ${plan.hoop.id}: <strong>${s.widthMm.toFixed(1)}×${s.heightMm.toFixed(1)} mm ${s.fitsHoop ? '✓' : '⚠'}</strong></span>
  `;
  openModal('modal-preview');
  setTimeout(() => {
    simulator.showTravels = $('prev-travels').checked;
    simulator.loadEmbroidery(plan);
    $('prev-slider').value = '1000';
    $('prev-play').textContent = '▶ Play';
  }, 30);
}

function bindEmbroideryControls() {
  const hoopSel = $('emb-hoop-select');
  hoopSel.innerHTML = '';
  for (const h of ELNA_830L_HOOPS) {
    const opt = document.createElement('option');
    opt.value = h.id;
    opt.textContent = h.name;
    if (h.id === store.state.embroidery.hoopId) opt.selected = true;
    hoopSel.appendChild(opt);
  }
  hoopSel.addEventListener('change', (e) => {
    store.state.embroidery.hoopId = e.target.value;
    updateEmbroideryStatsUI();
    cad.fitBed();
  });

  $('btn-mode-laser').addEventListener('click', () => setAppMode('laser'));
  $('btn-mode-emb').addEventListener('click', () => setAppMode('embroidery'));
  $('btn-export-jef-top').addEventListener('click', () => exportEmbroideryFile('jef'));
  $('btn-emb-export-jef').addEventListener('click', () => exportEmbroideryFile('jef'));
  $('btn-emb-export-dst').addEventListener('click', () => exportEmbroideryFile('dst'));
  $('btn-emb-open-editor').addEventListener('click', openInEmbroideryEditor);
  $('prev-export-dst').addEventListener('click', () => exportEmbroideryFile('dst'));
  $('btn-emb-sim').addEventListener('click', () => openEmbroideryPreview());

  $('btn-hoop-pill').addEventListener('click', () => {
    if (!uiLayout.showRight) { uiLayout.showRight = true; applyUiLayout(); }
    activateEmbTab('elna');
  });

  // 3-Tab Embroidery Dock Navigation
  document.querySelectorAll('.emb-ctab').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!uiLayout.showRight) { uiLayout.showRight = true; applyUiLayout(); }
      activateEmbTab(btn.dataset.etab);
    });
  });

  // Independent Interior (Fill) & Contour (Stroke) Cards in Cuts tab
  document.querySelectorAll('#le-fill-cards .st-card').forEach(card => {
    card.addEventListener('click', () => {
      const ftype = card.dataset.ftype;
      const patch = { fillType: ftype };
      if (ftype === 'applique') patch.strokeType = 'satin';
      applyEmbPatchToTargets(patch, { pushUndo: true });
    });
  });
  document.querySelectorAll('#le-stroke-cards .st-card').forEach(card => {
    card.addEventListener('click', () => {
      applyEmbPatchToTargets({ strokeType: card.dataset.sktype }, { pushUndo: true });
    });
  });

  // Quick Stitch Cards in Font Studio tab (also per-object!)
  document.querySelectorAll('#fs-stitch-cards .st-card').forEach(card => {
    card.addEventListener('click', () => {
      const stype = card.dataset.stype;
      const patch = stype === 'tatami'
        ? { fillType: 'tatami', strokeType: 'none' }
        : stype === 'applique'
          ? { fillType: 'applique', strokeType: 'satin' }
          : { fillType: 'none', strokeType: stype };
      applyEmbPatchToTargets(patch, { pushUndo: true });
    });
  });

  // Dedicated Embroidery Font Studio Controls
  $('chk-fonts-ro-only').addEventListener('change', renderFontGallery);
  if (document.fonts?.load) {
    // Proactively load all curated Google Fonts so every preview card & canvas trace uses the real typeface
    Promise.allSettled(
      getAllFonts()
        .filter(f => !f.isSingleLine && !f.isCustom)
        .map(f => document.fonts.load(f.css.replace(/\b\d+px\b/, '24px'), 'Atelier'))
    ).then(() => {
      clearFontTraceCache();
      renderFontGallery();
      cad.render();
    });
  }
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      clearFontTraceCache();
      renderFontGallery();
      cad.render();
    });
  }
  $('fs-text-input').addEventListener('input', () => {
    renderFontGallery();
    applyFontStudioToSelected();
  });
  $('fs-height').addEventListener('input', () => {
    $('fs-height-val').textContent = `${$('fs-height').value} mm`;
    applyFontStudioToSelected();
  });
  $('fs-spacing').addEventListener('input', () => {
    $('fs-spacing-val').textContent = `${Number($('fs-spacing').value).toFixed(1)} mm`;
    applyFontStudioToSelected();
  });
  $('fs-arc').addEventListener('input', () => {
    const v = Number($('fs-arc').value);
    $('fs-arc-val').textContent = `${v > 0 ? '+' : ''}${v}°`;
    applyFontStudioToSelected();
  });

  $('btn-fs-add-text').addEventListener('click', () => {
    const content = ($('fs-text-input').value || '').trim() || 'Atelier';
    const fontSize = Number($('fs-height').value) || 28;
    const letterSpacing = Number($('fs-spacing').value) || 1.5;
    const arcDeg = Number($('fs-arc').value) || 0;
    const built = buildRichVectorText(content, { fontId: activeFontId, fontSize, letterSpacing, arcDeg });
    const lid = store.state.editor.activeLayerId === 'T1' ? 'C08' : store.state.editor.activeLayerId;
    const layer = store.state.layers[lid];
    const baseEmb = resolveObjectEmb(null, layer);
    const activeQuickCard = document.querySelector('#fs-stitch-cards .st-card.active')?.dataset?.stype || 'satin';
    let textEmb = $('chk-emb-autoadapt')?.checked
      ? { ...baseEmb, ...computeIdealTextEmbroideryParams(built.height, activeFontId) }
      : {
          ...baseEmb,
          fillType: activeQuickCard === 'tatami' ? 'tatami' : (activeQuickCard === 'applique' ? 'applique' : 'none'),
          strokeType: activeQuickCard === 'tatami' ? 'none' : (activeQuickCard === 'applique' ? 'satin' : activeQuickCard),
        };
    store.addObject({
      id: genId('text'),
      type: 'text',
      name: `Text: ${content.slice(0, 18)}`,
      layerId: lid,
      text: content,
      fontId: activeFontId,
      fontSize,
      letterSpacing,
      arcDeg,
      emb: textEmb,
      cx: store.state.machine.bedWidth / 2,
      cy: store.state.machine.bedHeight / 2,
      w: built.width,
      h: built.height,
      rotation: 0,
      flipX: false,
      flipY: false,
    });
    cad.render();
    showToast(`Text "${content}" adaugat in centrul gherghefului.`);
  });

  $('btn-fs-load-ttf').addEventListener('click', () => $('file-custom-font').click());
  $('file-custom-font').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const entry = await registerCustomFont(file);
      activeFontId = entry.id;
      renderFontGallery();
      applyFontStudioToSelected();
      showToast(`Font "${entry.name}" incarcat si gata de brodat!`);
    } catch (err) {
      showToast(`Eroare incarcare font: ${err.message}`, 4000);
    }
  });

  $('btn-advisor-toggle').addEventListener('click', (e) => {
    e.stopPropagation();
    const collapsed = $('advisor-dock').classList.toggle('collapsed');
    $('btn-advisor-toggle').textContent = collapsed ? '▸' : '▾';
  });
  $('advisor-head').addEventListener('click', () => $('btn-advisor-toggle').click());

  renderHoopCards();
  renderFontGallery();

  $('btn-emb-center-hoop').addEventListener('click', () => {
    const targets = store.getSelectedObjects().length ? store.getSelectedObjects() : store.state.objects;
    if (!targets.length) return;
    store.pushHistory();
    const b = getCombinedBounds(targets);
    const dx = store.state.machine.bedWidth / 2 - b.cx;
    const dy = store.state.machine.bedHeight / 2 - b.cy;
    for (const o of targets) { o.cx += dx; o.cy += dy; }
    store.notify('transform');
    cad.fitBed();
    showToast(getLang() === 'en' ? 'Centered in Elna 830L hoop.' : 'Centrat in ghergheful Elna 830L.');
  });
}

// ---------- Material Presets (Mecpow X5 Pro 30W/33W — Editable & Custom Overrides!) ----------
let activeMatCategory = 'Toate';
let editingMatId = null;

function openMaterialEditModal(mat = null) {
  const isNew = !mat;
  editingMatId = isNew ? genId('mat') : mat.id;
  $('mat-edit-title').textContent = isNew
    ? '+ Adauga material nou in librarie'
    : `✎ Editeaza parametri: ${mat.name}`;

  const activeLayer = store.state.layers[store.state.editor.activeLayerId];
  const src = mat || {
    name: activeLayer && !activeLayer.isTool ? `Material (${activeLayer.id})` : 'Material Nou',
    category: activeMatCategory !== 'Toate' ? activeMatCategory : 'Piele',
    mode: activeLayer && !activeLayer.isTool ? activeLayer.mode : 'line',
    speed: activeLayer?.speed ?? 800,
    maxPower: activeLayer?.maxPower ?? 75,
    minPower: activeLayer?.minPower ?? 10,
    passes: activeLayer?.passes ?? 1,
    kerf: activeLayer?.kerf ?? 0,
    lineInterval: activeLayer?.lineInterval ?? 0.12,
    overscan: activeLayer?.overscan ?? 2.5,
    airAssist: activeLayer ? !!activeLayer.airAssist : true,
    note: '',
  };

  $('me-name').value = src.name || '';
  $('me-cat').value = src.category || 'Piele';
  $('me-mode').value = src.mode || 'line';
  $('me-speed').value = src.speed ?? 800;
  $('me-maxp').value = src.maxPower ?? 75;
  $('me-minp').value = src.minPower ?? 0;
  $('me-passes').value = src.passes ?? 1;
  $('me-kerf').value = src.kerf ?? 0;
  $('me-interval').value = src.lineInterval ?? 0.12;
  $('me-overscan').value = src.overscan ?? 2.5;
  $('me-air').checked = !!src.airAssist;
  $('me-note').value = src.note || '';

  $('btn-mat-reset').classList.toggle('hidden', isNew || !mat?._modified);
  $('btn-mat-delete').classList.toggle('hidden', isNew || !mat?._custom);
  openModal('modal-material-edit');
}

function renderMaterialsList() {
  const container = $('materials-list');
  const query = ($('mat-search')?.value || '').trim().toLowerCase();
  container.innerHTML = '';

  const allMats = getEffectiveMaterials();
  const filtered = allMats.filter(mat => {
    if (activeMatCategory !== 'Toate' && mat.category !== activeMatCategory) return false;
    const disp = mat._modified || mat._custom ? { name: mat.name, note: mat.note } : getMaterialDisplay(mat);
    if (query && !(`${mat.name} ${disp.name} ${mat.note || ''} ${disp.note || ''} ${mat.category || ''}`).toLowerCase().includes(query)) return false;
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `<div style="color:var(--text-dim);padding:10px;text-align:center;">${t('mat_empty')}</div>`;
    return;
  }

  for (const mat of filtered) {
    const disp = mat._modified || mat._custom ? { name: mat.name, note: mat.note } : getMaterialDisplay(mat);
    const card = document.createElement('div');
    const isPU = mat.id.startsWith('pu-');
    const isNat = mat.id.startsWith('nat-');
    card.className = 'mat-card' + (isPU ? ' pu-warn' : isNat ? ' nat-leather' : '');
    const badgeHtml = mat._custom
      ? '<span class="mat-badge">Personalizat</span>'
      : (mat._modified ? '<span class="mat-badge">Modificat</span>' : '');
    card.innerHTML = `
      <div style="min-width:0;">
        <strong>${disp.name}${badgeHtml}</strong>
        <div class="mat-meta">${mat.mode.toUpperCase()} | ${mat.speed} mm/min | ${mat.maxPower}% | ${mat.passes}x${mat.airAssist ? ' | Air' : ''}</div>
        ${disp.note ? `<div class="mat-note">${disp.note}</div>` : ''}
      </div>
      <div class="mat-card-actions">
        <button type="button" class="mini-btn mat-edit-btn" title="Rescrie parametrii default pentru acest material">✎</button>
        <button type="button" class="mini-btn mat-apply-btn">${t('mat_apply')}</button>
      </div>
    `;
    card.querySelector('.mat-edit-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      openMaterialEditModal(mat);
    });
    card.addEventListener('click', () => {
      const layer = store.state.layers[store.state.editor.activeLayerId];
      if (!layer || layer.isTool) {
        showToast('Selecteaza un strat normal (C00-C15) pentru a aplica profilul.');
        return;
      }
      layer.mode = mat.mode;
      layer.speed = mat.speed;
      layer.maxPower = mat.maxPower;
      layer.minPower = mat.minPower ?? 0;
      layer.passes = mat.passes ?? 1;
      if (mat.kerf !== undefined) layer.kerf = mat.kerf;
      if (mat.lineInterval !== undefined) layer.lineInterval = mat.lineInterval;
      if (mat.overscan !== undefined) layer.overscan = mat.overscan;
      if (mat.dpi !== undefined) layer.dpi = mat.dpi;
      if (mat.dither !== undefined) layer.dither = mat.dither;
      layer.airAssist = !!mat.airAssist;
      store.notify('layers');
      showToast(`Mecpow X5 Pro: "${disp.name}" aplicat pe ${layer.id}.`);
    });
    container.appendChild(card);
  }
}

function bindMaterialFilters() {
  $('mat-search').addEventListener('input', renderMaterialsList);
  $('btn-mat-add-new')?.addEventListener('click', () => openMaterialEditModal(null));
  $('btn-mat-from-layer')?.addEventListener('click', () => {
    const l = store.state.layers[store.state.editor.activeLayerId];
    if (!l || l.isTool) return showToast('Selecteaza un strat normal (C00-C15) mai intai.');
    $('me-mode').value = l.mode || 'line';
    $('me-speed').value = l.speed;
    $('me-maxp').value = l.maxPower;
    $('me-minp').value = l.minPower ?? 0;
    $('me-passes').value = l.passes ?? 1;
    $('me-kerf').value = l.kerf ?? 0;
    $('me-interval').value = l.lineInterval ?? 0.12;
    $('me-overscan').value = l.overscan ?? 2.5;
    $('me-air').checked = !!l.airAssist;
    showToast(`Preluat parametrii din stratul ${l.id}. Apasa Salveaza!`);
  });
  $('btn-mat-save')?.addEventListener('click', () => {
    if (!editingMatId) return;
    const name = ($('me-name').value || '').trim();
    if (!name) return showToast('Introdu un nume pentru material.');
    saveMaterialOverride(editingMatId, {
      name,
      category: $('me-cat').value || 'Piele',
      mode: $('me-mode').value || 'line',
      speed: Math.max(10, Number($('me-speed').value) || 800),
      maxPower: Math.max(0, Math.min(100, Number($('me-maxp').value) || 50)),
      minPower: Math.max(0, Math.min(100, Number($('me-minp').value) || 0)),
      passes: Math.max(1, Math.min(50, Math.round(Number($('me-passes').value) || 1))),
      kerf: Number($('me-kerf').value) || 0,
      lineInterval: Math.max(0.03, Number($('me-interval').value) || 0.12),
      overscan: Math.max(0, Number($('me-overscan').value) || 0),
      airAssist: $('me-air').checked,
      note: ($('me-note').value || '').trim(),
    });
    closeModal('modal-material-edit');
    renderMaterialsList();
    showToast(`Parametrii pentru "${name}" au fost salvati permanent! ✓`);
  });
  $('btn-mat-reset')?.addEventListener('click', () => {
    if (!editingMatId) return;
    resetMaterialOverride(editingMatId);
    closeModal('modal-material-edit');
    renderMaterialsList();
    showToast('Parametrii materialului au fost resetati la valorile implicite din fabrica.');
  });
  $('btn-mat-delete')?.addEventListener('click', () => {
    if (!editingMatId) return;
    deleteCustomMaterial(editingMatId);
    closeModal('modal-material-edit');
    renderMaterialsList();
    showToast('Material personalizat sters.');
  });
  document.querySelectorAll('.cat-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.cat-pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      activeMatCategory = pill.dataset.cat;
      renderMaterialsList();
    });
  });
}

// ---------- Numeric Transform Bar ----------
function autosizeNumericInput(el) {
  if (!el || !el.closest('.propbar')) return;
  const minCh = el.classList.contains('tiny-input') ? 5.5 : 7.5;
  const len = String(el.value || '').length;
  el.style.width = `${Math.max(minCh, len + 2.6)}ch`;
}

function updatePropertiesBar() {
  const sel = store.getSelectedObjects();
  const px = $('prop-x'), py = $('prop-y'), pw = $('prop-w'), ph = $('prop-h'), prot = $('prop-rot');

  if (!sel.length) {
    px.value = py.value = pw.value = ph.value = prot.value = '';
    px.disabled = py.disabled = pw.disabled = ph.disabled = prot.disabled = true;
    [px, py, pw, ph, prot].forEach(autosizeNumericInput);
    $('prop-text-group').style.display = 'none';
    $('prop-shape-group').style.display = 'none';
    return;
  }

  px.disabled = py.disabled = pw.disabled = ph.disabled = prot.disabled = false;
  const b = getCombinedBounds(sel);
  px.value = b.cx.toFixed(1);
  py.value = b.cy.toFixed(1);
  pw.value = b.width.toFixed(1);
  ph.value = b.height.toFixed(1);
  prot.value = sel.length === 1 ? (sel[0].rotation || 0).toFixed(1) : '0';
  [px, py, pw, ph, prot].forEach(autosizeNumericInput);

  if (sel.length === 1 && sel[0].type === 'text') {
    $('prop-text-group').style.display = 'flex';
    $('prop-text-val').value = sel[0].text || '';
    $('prop-text-size').value = Math.round(sel[0].fontSize || 20);
    autosizeNumericInput($('prop-text-size'));
  } else {
    $('prop-text-group').style.display = 'none';
  }

  if (sel.length === 1 && (sel[0].type === 'rect' || sel[0].type === 'polygon')) {
    $('prop-shape-group').style.display = 'flex';
    $('lbl-rect-r').style.display = sel[0].type === 'rect' ? 'inline-flex' : 'none';
    $('lbl-poly-sides').style.display = sel[0].type === 'polygon' ? 'inline-flex' : 'none';
    if (sel[0].type === 'rect') {
      $('prop-rect-r').value = sel[0].rx || 0;
      autosizeNumericInput($('prop-rect-r'));
    }
    if (sel[0].type === 'polygon') {
      $('prop-poly-sides').value = sel[0].sides || 6;
      autosizeNumericInput($('prop-poly-sides'));
    }
  } else {
    $('prop-shape-group').style.display = 'none';
  }

  // Keep full value selected when nudging live with Up/Down arrow keys
  const active = document.activeElement;
  if (active instanceof HTMLInputElement && active.dataset._arrowStepping === '1') {
    active.select();
  }
}

function bindNumericInputUx() {
  // 1. Auto-select entire text on single click / focus for ALL number inputs
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.type === 'number') {
      el.select();
      el.dataset._justFocused = '1';
    }
  });
  document.addEventListener('mouseup', (e) => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.dataset._justFocused === '1') {
      delete el.dataset._justFocused;
      e.preventDefault();
    }
  });

  // 2. Adaptive width while typing in propbar numeric fields
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.type === 'number') {
      autosizeNumericInput(el);
    }
  });

  // 3. Smooth physical Up/Down arrow stepping (Normal = 1x, Shift = 10x, Alt = 0.1x) + live update!
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || el.type !== 'number' || el.disabled || el.readOnly) return;

    if (e.key === 'Enter') {
      e.preventDefault();
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      el.blur();
      return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;

    e.preventDefault();
    const rawStep = parseFloat(el.dataset.step || el.step);
    const baseStep = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
    let delta = baseStep;
    if (e.shiftKey) delta = baseStep * 10;
    else if (e.altKey) delta = Math.max(0.05, Number((baseStep * 0.1).toFixed(3)));

    const cur = parseFloat(el.value);
    let next = (Number.isFinite(cur) ? cur : 0) + (e.key === 'ArrowUp' ? delta : -delta);

    const minVal = parseFloat(el.min);
    const maxVal = parseFloat(el.max);
    if (Number.isFinite(minVal) && next < minVal) next = minVal;
    if (Number.isFinite(maxVal) && next > maxVal) next = maxVal;

    // Clean floating-point rounding
    next = Math.round(next * 1000) / 1000;
    const isPropMm = ['prop-x', 'prop-y', 'prop-w', 'prop-h', 'prop-rot'].includes(el.id);
    el.value = isPropMm ? next.toFixed(1) : String(next);
    autosizeNumericInput(el);

    el.dataset._arrowStepping = '1';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.select();
    delete el.dataset._arrowStepping;
  });

  // Initial adaptive sizing for pre-populated propbar numeric fields (e.g. Grid Step)
  document.querySelectorAll('.propbar input[type="number"]').forEach(autosizeNumericInput);
}

function bindPropertiesBar() {
  bindNumericInputUx();
  const applyTransform = (field) => {
    const sel = store.getSelectedObjects();
    if (!sel.length) return;
    const b = getCombinedBounds(sel);
    store.pushHistory();

    if (field === 'x' || field === 'y') {
      const targetX = Number($('prop-x').value);
      const targetY = Number($('prop-y').value);
      const dx = field === 'x' ? (targetX - b.cx) : 0;
      const dy = field === 'y' ? (targetY - b.cy) : 0;
      for (const o of sel) { o.cx += dx; o.cy += dy; }
    } else if (field === 'w' || field === 'h') {
      const newW = Math.max(0.2, Number($('prop-w').value) || b.width);
      const newH = Math.max(0.2, Number($('prop-h').value) || b.height);
      let sx = field === 'w' ? newW / Math.max(0.01, b.width) : 1;
      let sy = field === 'h' ? newH / Math.max(0.01, b.height) : 1;
      if (store.state.editor.aspectLock) {
        if (field === 'w') sy = sx;
        else sx = sy;
      }
      for (const o of sel) {
        o.w = Math.max(0.2, o.w * sx);
        o.h = Math.max(0.2, o.h * sy);
        o.cx = b.cx + (o.cx - b.cx) * sx;
        o.cy = b.cy + (o.cy - b.cy) * sy;
      }
    } else if (field === 'rot') {
      const deg = Number($('prop-rot').value) || 0;
      if (sel.length === 1) {
        sel[0].rotation = deg;
      } else {
        const rad = (deg * Math.PI) / 180;
        const c = Math.cos(rad), s = Math.sin(rad);
        for (const o of sel) {
          const rx = o.cx - b.cx, ry = o.cy - b.cy;
          o.cx = b.cx + rx * c - ry * s;
          o.cy = b.cy + rx * s + ry * c;
          o.rotation = (o.rotation || 0) + deg;
        }
      }
    }
    store.notify('transform');
    cad.render();
  };

  $('prop-x').addEventListener('change', () => applyTransform('x'));
  $('prop-y').addEventListener('change', () => applyTransform('y'));
  $('prop-w').addEventListener('change', () => applyTransform('w'));
  $('prop-h').addEventListener('change', () => applyTransform('h'));
  $('prop-rot').addEventListener('change', () => applyTransform('rot'));

  $('btn-aspect-lock').addEventListener('click', () => {
    store.state.editor.aspectLock = !store.state.editor.aspectLock;
    $('btn-aspect-lock').classList.toggle('active', store.state.editor.aspectLock);
    $('btn-aspect-lock').textContent = store.state.editor.aspectLock ? '🔒' : '🔓';
  });

  $('prop-text-val').addEventListener('input', () => {
    const sel = store.getSelectedObjects();
    if (sel.length === 1 && sel[0].type === 'text') {
      sel[0].text = $('prop-text-val').value || ' ';
      const built = buildRichVectorText(sel[0].text, {
        fontId: sel[0].fontId || 'hershey',
        fontSize: sel[0].fontSize || 20,
        letterSpacing: sel[0].letterSpacing ?? 1.2,
        arcDeg: sel[0].arcDeg || 0,
      });
      sel[0].w = built.width;
      sel[0].h = built.height;
      syncFontStudioFromSelection();
      updatePropertiesBar();
      cad.render();
    }
  });

  $('prop-text-size').addEventListener('change', () => {
    const sel = store.getSelectedObjects();
    if (sel.length === 1 && sel[0].type === 'text') {
      sel[0].fontSize = Math.max(3, Number($('prop-text-size').value) || 20);
      const built = buildRichVectorText(sel[0].text, {
        fontId: sel[0].fontId || 'hershey',
        fontSize: sel[0].fontSize,
        letterSpacing: sel[0].letterSpacing ?? 1.2,
        arcDeg: sel[0].arcDeg || 0,
      });
      sel[0].w = built.width;
      sel[0].h = built.height;
      syncFontStudioFromSelection();
      updatePropertiesBar();
      cad.render();
    }
  });

  $('prop-rect-r').addEventListener('input', () => {
    const sel = store.getSelectedObjects();
    if (sel.length === 1 && sel[0].type === 'rect') {
      sel[0].rx = Math.max(0, Number($('prop-rect-r').value) || 0);
      cad.render();
    }
  });

  $('prop-poly-sides').addEventListener('input', () => {
    const sel = store.getSelectedObjects();
    if (sel.length === 1 && sel[0].type === 'polygon') {
      sel[0].sides = Math.max(3, Math.min(32, Math.round(Number($('prop-poly-sides').value) || 6)));
      cad.render();
    }
  });

  // Node Editor Propbar Buttons
  $('btn-node-smooth').addEventListener('click', () => {
    if (cad.smoothSelectedPath()) showToast('Curba netezita (Chaikin).');
    else showToast('Selecteaza o forma vectoriala pentru netezire.');
  });
  $('btn-node-close').addEventListener('click', () => {
    if (cad.toggleCloseSelectedPath()) showToast('Starea de inchidere a conturului a fost schimbata.');
  });
  $('btn-node-del').addEventListener('click', () => {
    if (cad.deleteSelectedNode()) showToast('Nod sters.');
    else showToast('Selecteaza mai intai un nod (click pe el) sau click dreapta direct pe nod.');
  });

  $('chk-snap').addEventListener('change', (e) => {
    store.state.editor.snapToGrid = e.target.checked;
  });
  $('inp-grid-step').addEventListener('change', (e) => {
    store.state.editor.gridStep = Math.max(0.5, Number(e.target.value) || 5);
    cad.render();
  });

  // Alignment Buttons (treats each Group as ONE rigid unit! 1 unit -> aligns to Bed/Hoop; 2+ units -> aligns units to each other; Shift+Click -> aligns whole selection to Bed/Hoop)
  document.querySelectorAll('[data-align]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const sel = store.getSelectedObjects();
      if (!sel.length) return;
      store.pushHistory();
      const align = btn.dataset.align;

      // Partition selection into rigid logical units: grouped members share 1 unit, ungrouped objects are 1 unit each
      const unitMap = new Map();
      const units = [];
      for (const o of sel) {
        const gid = store.getOutermostGroupId(o);
        if (gid) {
          if (!unitMap.has(gid)) {
            const u = { objects: [] };
            unitMap.set(gid, u);
            units.push(u);
          }
          unitMap.get(gid).objects.push(o);
        } else {
          units.push({ objects: [o] });
        }
      }
      for (const u of units) u.bounds = getCombinedBounds(u.objects);

      // Workspace reference bounds (Elna Hoop in Embroidery Mode, Laser Bed in Laser Mode)
      let containerRef;
      if (store.state.appMode === 'embroidery') {
        const hoop = ELNA_830L_HOOPS.find(h => h.id === store.state.embroidery.hoopId) || ELNA_830L_HOOPS[1];
        const cx = store.state.machine.bedWidth / 2;
        const cy = store.state.machine.bedHeight / 2;
        containerRef = {
          minX: cx - hoop.width / 2, maxX: cx + hoop.width / 2, cx,
          minY: cy - hoop.height / 2, maxY: cy + hoop.height / 2, cy,
        };
      } else {
        containerRef = {
          minX: 0, maxX: store.state.machine.bedWidth, cx: store.state.machine.bedWidth / 2,
          minY: 0, maxY: store.state.machine.bedHeight, cy: store.state.machine.bedHeight / 2,
        };
      }

      const alignToContainer = e.shiftKey || units.length === 1;
      if (alignToContainer) {
        const ref = containerRef;
        const comb = getCombinedBounds(sel);
        let dx = 0, dy = 0;
        if (align === 'left') dx = ref.minX - comb.minX;
        else if (align === 'right') dx = ref.maxX - comb.maxX;
        else if (align === 'hcenter') dx = ref.cx - comb.cx;
        else if (align === 'bottom') dy = ref.minY - comb.minY;
        else if (align === 'top') dy = ref.maxY - comb.maxY;
        else if (align === 'vcenter') dy = ref.cy - comb.cy;
        for (const o of sel) { o.cx += dx; o.cy += dy; }
      } else {
        const ref = getCombinedBounds(sel);
        for (const u of units) {
          const ub = u.bounds;
          let dx = 0, dy = 0;
          if (align === 'left') dx = ref.minX - ub.minX;
          else if (align === 'right') dx = ref.maxX - ub.maxX;
          else if (align === 'hcenter') dx = ref.cx - ub.cx;
          else if (align === 'bottom') dy = ref.minY - ub.minY;
          else if (align === 'top') dy = ref.maxY - ub.maxY;
          else if (align === 'vcenter') dy = ref.cy - ub.cy;
          for (const o of u.objects) { o.cx += dx; o.cy += dy; }
        }
      }

      store.notify('transform');
      cad.render();
    });
  });
}

// ---------- Print & Cut / Large Pattern Tiling ----------
function bindPrintCut() {
  $('btn-printcut').addEventListener('click', () => {
    $('pc-tile-w').value = Math.max(50, store.state.machine.bedWidth - 40);
    $('pc-tile-h').value = Math.max(50, store.state.machine.bedHeight - 40);
    openModal('modal-printcut');
  });

  $('btn-pc-calc').addEventListener('click', () => {
    const tw = Number($('pc-tile-w').value) || 560;
    const th = Number($('pc-tile-h').value) || 560;
    const addMarks = $('pc-add-marks').checked;
    const plan = buildPatternTiles(store.state.objects, store.state.layers, {
      tileWidth: tw, tileHeight: th, addMarks, marginMm: 15,
    });
    const list = $('pc-tiles-list');
    if (!plan || !plan.tiles.length) {
      list.innerHTML = '<div class="pc-hint">Nu exista obiecte vectoriale active pe masa.</div>';
      return;
    }
    currentTilePlan = plan;
    cad.tileOverlay = plan;
    cad.render();

    list.innerHTML = '';
    for (const tile of plan.tiles) {
      const row = document.createElement('div');
      row.className = 'pc-tile-row';
      row.innerHTML = `
        <span><strong>Segment ${tile.index}/${plan.tiles.length}</strong> (R${tile.row}·C${tile.col}) — ${tile.pathCount} trasee</span>
        <div style="display:flex;gap:4px;">
          <button class="mini-btn btn-load-tile">Pune pe masa</button>
          <button class="mini-btn active btn-exp-tile">Export .nc</button>
        </div>
      `;

      const buildTileObjects = () => {
        const objs = [];
        const sx = tile.shiftToBed.x, sy = tile.shiftToBed.y;
        for (const [lid, polys] of tile.clippedByLayer.entries()) {
          const shifted = polys.map(sp => ({
            closed: sp.closed,
            points: sp.points.map(p => ({ x: p.x + sx, y: p.y + sy })),
          }));
          const o = createPathObjectFromWorldSubpaths(shifted, { name: `Seg${tile.index} (${lid})`, layerId: lid });
          if (o) objs.push(o);
        }
        if (tile.marks.length) {
          const markPolys = [];
          for (const mk of tile.marks) {
            markPolys.push(...makeRegistrationMark(mk.x + sx, mk.y + sy, 8));
          }
          const mo = createPathObjectFromWorldSubpaths(markPolys, { name: `Cruci Aliniere Seg${tile.index}`, layerId: 'C00' });
          if (mo) objs.push(mo);
        }
        return objs;
      };

      row.querySelector('.btn-load-tile').addEventListener('click', () => {
        const objs = buildTileObjects();
        store.pushHistory();
        store.state.objects = objs;
        store.state.editor.selectedIds = [];
        cad.tileOverlay = null;
        if (tile.marks.length >= 2) {
          $('pc-d1x').value = (tile.marks[0].x + tile.shiftToBed.x).toFixed(1);
          $('pc-d1y').value = (tile.marks[0].y + tile.shiftToBed.y).toFixed(1);
          $('pc-d2x').value = (tile.marks[1].x + tile.shiftToBed.x).toFixed(1);
          $('pc-d2y').value = (tile.marks[1].y + tile.shiftToBed.y).toFixed(1);
        }
        store.notify('objects');
        cad.fitBed();
        closeModal('modal-printcut');
        showToast(`Segmentul ${tile.index} a fost incarcat pe masa (Undo revine la tiparul complet).`);
      });

      row.querySelector('.btn-exp-tile').addEventListener('click', () => {
        const tempState = { ...store.state, objects: buildTileObjects() };
        const res = generateGcode(tempState, { alignTransform: activeAlignTransform });
        if (!res.gcode) return showToast('Segment gol.');
        downloadFile(res.gcode, `segment_${tile.index}_din_${plan.tiles.length}.nc`);
        showToast(`G-code exportat pentru Segment ${tile.index}.`);
      });

      list.appendChild(row);
    }
    showToast(`Tipar impartit in ${plan.tiles.length} segment(e) (${plan.cols}×${plan.rows}).`);
  });

  $('btn-pc-clear-overlay').addEventListener('click', () => {
    cad.tileOverlay = null;
    cad.render();
  });

  $('btn-pc-read1').addEventListener('click', () => {
    if (!grbl.connected) return showToast('Conecteaza laserul GRBL pentru a citi pozitia.');
    $('pc-m1x').value = store.state.laser.wpos.x.toFixed(2);
    $('pc-m1y').value = store.state.laser.wpos.y.toFixed(2);
    showToast('Pozitia laserului citita in Tinta 1.');
  });
  $('btn-pc-read2').addEventListener('click', () => {
    if (!grbl.connected) return showToast('Conecteaza laserul GRBL pentru a citi pozitia.');
    $('pc-m2x').value = store.state.laser.wpos.x.toFixed(2);
    $('pc-m2y').value = store.state.laser.wpos.y.toFixed(2);
    showToast('Pozitia laserului citita in Tinta 2.');
  });

  $('btn-pc-activate').addEventListener('click', () => {
    try {
      const d1 = { x: Number($('pc-d1x').value), y: Number($('pc-d1y').value) };
      const d2 = { x: Number($('pc-d2x').value), y: Number($('pc-d2y').value) };
      const m1 = { x: Number($('pc-m1x').value), y: Number($('pc-m1y').value) };
      const m2 = { x: Number($('pc-m2x').value), y: Number($('pc-m2y').value) };
      activeAlignTransform = computePrintCutAlignment(d1, d2, m1, m2, false);
      $('pc-align-status').textContent = `ACTIVA (Rot: ${activeAlignTransform.angleDeg.toFixed(2)}°)`;
      $('pc-align-status').style.color = '#22c55e';
      showToast(`Aliniere Print & Cut activata (rotatie ${activeAlignTransform.angleDeg.toFixed(2)}°)!`);
    } catch (err) {
      showToast(err.message, 3500);
    }
  });

  $('btn-pc-reset').addEventListener('click', () => {
    activeAlignTransform = null;
    $('pc-align-status').textContent = 'Inactiva';
    $('pc-align-status').style.color = 'var(--yellow)';
    showToast('Alinierea Print & Cut a fost dezactivata.');
  });
}

// ---------- Webcam Alignment Overlay & 4-Point Perspective Calibration ----------
function bindCameraControls() {
  const videoEl = $('cam-video');
  const selectEl = $('cam-select');
  const btnStart = $('btn-cam-start');
  const btnCap = $('btn-cam-capture');
  const btnCal = $('btn-cam-calibrate');

  $('cam-opacity').value = String(Math.round(camera.opacity * 100));
  $('chk-cam-fliph').checked = camera.flipH;
  $('chk-cam-flipv').checked = camera.flipV;

  const syncOverlay = () => {
    cad.cameraOverlay = ($('chk-cam-show').checked && camera.bedOverlay) ? camera.bedOverlay : null;
    cad.cameraOpacity = camera.opacity;
    cad.render();
  };

  btnStart.addEventListener('click', async () => {
    if (camera.stream) {
      camera.stop();
      btnStart.textContent = t('cam_start');
      btnStart.className = 'btn primary';
      btnCap.disabled = true;
      btnCal.disabled = true;
      $('cam-placeholder').style.display = 'block';
      return;
    }
    try {
      const devices = await camera.start(videoEl, selectEl.value);
      selectEl.innerHTML = '';
      devices.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Camera ${idx + 1}`;
        selectEl.appendChild(opt);
      });
      btnStart.textContent = t('cam_stop');
      btnStart.className = 'btn danger';
      btnCap.disabled = false;
      btnCal.disabled = false;
      $('cam-placeholder').style.display = 'none';
      showToast('Camera web pornita. Apasa "Actualizeaza Fundal" pentru captura pe masa.');
    } catch (err) {
      showToast(`Eroare camera: ${err.message}`, 4000);
    }
  });

  btnCap.addEventListener('click', () => {
    try {
      camera.captureSnapshot(store.state.machine.bedWidth, store.state.machine.bedHeight);
      syncOverlay();
      showToast('Fundal camera actualizat pe suprafata de lucru.');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('chk-cam-show').addEventListener('change', syncOverlay);
  $('cam-opacity').addEventListener('input', (e) => {
    camera.opacity = Number(e.target.value) / 100;
    camera.saveCal();
    syncOverlay();
  });
  $('chk-cam-fliph').addEventListener('change', (e) => {
    camera.flipH = e.target.checked;
    camera.saveCal();
  });
  $('chk-cam-flipv').addEventListener('change', (e) => {
    camera.flipV = e.target.checked;
    camera.saveCal();
  });
  $('btn-cam-clear').addEventListener('click', () => {
    camera.bedOverlay = null;
    syncOverlay();
  });

  // 4-Corner Calibration Modal
  const calCanvas = $('cam-cal-canvas');
  const calCtx = calCanvas.getContext('2d');
  let draftPins = [];
  let dragPinIdx = -1;
  let drawRect = { x: 0, y: 0, w: 1, h: 1 };

  function renderCalCanvas() {
    const parent = calCanvas.parentElement?.getBoundingClientRect();
    if (!parent || !camera.rawSnapshot) return;
    const dpr = window.devicePixelRatio || 1;
    calCanvas.width = Math.floor(parent.width * dpr);
    calCanvas.height = Math.floor(parent.height * dpr);
    calCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const vw = parent.width, vh = parent.height;
    calCtx.fillStyle = '#0d1117';
    calCtx.fillRect(0, 0, vw, vh);

    const snap = camera.rawSnapshot;
    const scale = Math.min((vw - 32) / snap.width, (vh - 32) / snap.height);
    const dw = snap.width * scale, dh = snap.height * scale;
    const dx = (vw - dw) / 2, dy = (vh - dh) / 2;
    drawRect = { x: dx, y: dy, w: dw, h: dh };

    calCtx.drawImage(snap, dx, dy, dw, dh);

    // Draw perspective quad
    const pts = draftPins.map(p => ({ x: dx + p.x * dw, y: dy + p.y * dh }));
    calCtx.strokeStyle = '#38bdf8';
    calCtx.lineWidth = 2;
    calCtx.beginPath();
    calCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i++) calCtx.lineTo(pts[i].x, pts[i].y);
    calCtx.closePath();
    calCtx.stroke();

    const labels = ['1 TL', '2 TR', '3 BR', '4 BL'];
    const colors = ['#ef4444', '#22c55e', '#3b82f6', '#eab308'];
    pts.forEach((p, idx) => {
      calCtx.fillStyle = colors[idx];
      calCtx.strokeStyle = '#fff';
      calCtx.lineWidth = 2;
      calCtx.beginPath();
      calCtx.arc(p.x, p.y, 9, 0, Math.PI * 2);
      calCtx.fill();
      calCtx.stroke();
      calCtx.fillStyle = '#fff';
      calCtx.font = 'bold 11px monospace';
      calCtx.fillText(labels[idx], p.x + 12, p.y + 4);
    });
  }

  btnCal.addEventListener('click', () => {
    try {
      if (!camera.rawSnapshot) {
        camera.captureSnapshot(store.state.machine.bedWidth, store.state.machine.bedHeight);
      }
      draftPins = camera.pins.map(p => ({ ...p }));
      openModal('modal-camera-cal');
      setTimeout(renderCalCanvas, 30);
    } catch (err) {
      showToast(err.message);
    }
  });

  calCanvas.addEventListener('mousedown', (e) => {
    const rect = calCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    dragPinIdx = -1;
    draftPins.forEach((p, idx) => {
      const px = drawRect.x + p.x * drawRect.w;
      const py = drawRect.y + p.y * drawRect.h;
      if (Math.hypot(sx - px, sy - py) <= 16) dragPinIdx = idx;
    });
  });

  window.addEventListener('mousemove', (e) => {
    if (dragPinIdx < 0) return;
    const rect = calCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    draftPins[dragPinIdx] = {
      x: Math.max(0, Math.min(1, (sx - drawRect.x) / drawRect.w)),
      y: Math.max(0, Math.min(1, (sy - drawRect.y) / drawRect.h)),
    };
    renderCalCanvas();
  });

  window.addEventListener('mouseup', () => { dragPinIdx = -1; });

  $('btn-cam-cal-reset').addEventListener('click', () => {
    draftPins = [{ x: 0.08, y: 0.08 }, { x: 0.92, y: 0.08 }, { x: 0.92, y: 0.92 }, { x: 0.08, y: 0.92 }];
    renderCalCanvas();
  });

  $('btn-cam-cal-save').addEventListener('click', () => {
    try {
      camera.pins = draftPins.map(p => ({ ...p }));
      camera.saveCal();
      camera.rebuildOverlay(store.state.machine.bedWidth, store.state.machine.bedHeight);
      syncOverlay();
      closeModal('modal-camera-cal');
      showToast('Calibrarea camerei (4 colturi) a fost salvata si aplicata!');
    } catch (err) {
      showToast(`Eroare calibrare: ${err.message}`, 3500);
    }
  });
}

// ---------- Laser Status & Controls UI ----------
function updateLaserStatusUI() {
  const { laser } = store.state;
  const pill = $('status-pill');
  const text = $('status-text');

  pill.classList.remove('connected', 'disconnected', 'alarm');
  const wifiOn = !laser.connected && wifiLaser.online;
  if (!laser.connected && !wifiOn) {
    pill.classList.add('disconnected');
    text.textContent = getLang() === 'en' ? 'Connect USB' : 'Conecteaza USB';
    $('btn-connect').textContent = t('btn_connect');
    $('btn-connect').className = 'btn primary full';
  } else if (wifiOn) {
    pill.classList.add('connected');
    text.textContent = 'Wi-Fi SD';
    $('btn-connect').textContent = t('btn_connect');
    $('btn-connect').className = 'btn primary full';
  } else if (laser.state === 'Alarm') {
    pill.classList.add('alarm');
    text.textContent = 'ALARM';
    $('btn-connect').textContent = t('btn_disconnect');
    $('btn-connect').className = 'btn danger full';
  } else {
    pill.classList.add('connected');
    text.textContent = `${laser.state}`;
    $('btn-connect').textContent = t('btn_disconnect');
    $('btn-connect').className = 'btn danger full';
  }

  $('pos-x').textContent = laser.wpos.x.toFixed(2);
  $('pos-y').textContent = laser.wpos.y.toFixed(2);
  $('pos-z').textContent = laser.wpos.z.toFixed(2);
  $('machine-state').textContent = laser.connected ? laser.state : (wifiOn ? 'Wi-Fi SD' : t('tb_offline'));

  $('btn-start-job').disabled = (!laser.connected && !wifiOn) || laser.streaming;
  $('btn-pause-job').disabled = wifiOn ? false : (!laser.connected || !laser.streaming);
  $('btn-pause-job').textContent = (wifiOn ? wifiLaser.paused : laser.paused) ? t('btn_resume') : t('btn_pause');
  $('btn-stop-job').disabled = !laser.connected && !wifiOn;

  const btnStopLayer = $('btn-stop-after-layer');
  if (btnStopLayer) {
    btnStopLayer.disabled = !laser.connected || !laser.streaming;
    if (laser.stopAfterLayer) {
      btnStopLayer.className = 'btn warning full';
      btnStopLayer.textContent = getLang() === 'en'
        ? '⏳ Stopping after current layer (click to cancel)'
        : '⏳ Se opreste dupa stratul curent (click pt anulare)';
    } else {
      btnStopLayer.className = 'btn full';
      btnStopLayer.textContent = getLang() === 'en'
        ? '⏭ Stop After Current Layer'
        : '⏭ Stop dupa stratul curent';
    }
  }

  $('job-progress-fill').style.width = `${laser.progress}%`;
  $('job-progress-pct').textContent = `${laser.progress}%`;
  const layerSuffix = laser.streaming && laser.currentLayerName
    ? ` · ${laser.currentLayerName.split('(')[0].trim().slice(0, 22)}`
    : '';
  $('job-progress-lines').textContent = `${laser.sentLines} / ${laser.totalLines} ${t('lines_word')}${layerSuffix}`;
}

// ---------- File Imports (SVG / DXF / Raster / Project) ----------
async function materializeInkscapeImport(res) {
  const toAdd = [];
  const usedIds = new Set();
  const ensureUniqueId = (o) => {
    if (!o.id || usedIds.has(o.id)) o.id = genId(o.type || 'obj');
    usedIds.add(o.id);
    return o;
  };
  for (const o of res.objects || []) {
    toAdd.push(ensureUniqueId(o));
  }
  for (const ts of res.textSpecs || []) {
    const fs = ts.fontSize || 12;
    const built = buildRichVectorText(ts.text, {
      fontId: 'hershey',
      fontSize: fs,
      letterSpacing: 1.0,
      arcDeg: 0,
    });
    const anchorX = ts.x !== undefined ? ts.x : ts.cx;
    const anchorY = ts.y !== undefined ? ts.y : ts.cy;
    const ta = (ts.textAnchor || 'start').toLowerCase();
    let cx = anchorX + built.width / 2; // SVG default: text-anchor="start" (left-aligned!)
    if (ta === 'middle') cx = anchorX;
    else if (ta === 'end') cx = anchorX - built.width / 2;
    const cy = anchorY + built.height * 0.45; // SVG baseline -> vertical center
    const tobj = {
      id: genId('text'),
      type: 'text',
      name: ts.name || `Text: ${ts.text.slice(0, 18)}`,
      layerId: ts.layerId,
      text: ts.text,
      fontId: 'hershey',
      fontSize: fs,
      letterSpacing: 1.0,
      cx,
      cy,
      w: built.width,
      h: built.height,
      rotation: 0,
      flipX: false,
      flipY: false,
    };
    if (ts.groupIds?.length) tobj.groupIds = ts.groupIds;
    toAdd.push(tobj);
  }
  let imageCount = 0;
  for (const bs of res.bitmapSpecs || []) {
    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = bs.dataUrl;
      });
      const imgObj = {
        id: genId('img'),
        type: 'image',
        name: bs.name || 'Imagine Inkscape',
        layerId: bs.layerId,
        cx: bs.cx,
        cy: bs.cy,
        w: Math.max(1, bs.w),
        h: Math.max(1, bs.h),
        rotation: bs.rotation || 0,
        flipX: !!bs.flipX,
        flipY: !!bs.flipY,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        dataUrl: bs.dataUrl,
        _imgEl: img,
      };
      if (bs.groupIds?.length) imgObj.groupIds = bs.groupIds;
      toAdd.push(imgObj);
      imageCount++;
    } catch { /* skip unreadable bitmap */ }
  }
  return { toAdd, imageCount };
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const { bedWidth, bedHeight } = store.state.machine;

  for (const file of files) {
    const ext = file.name.split('.').pop().toLowerCase();
    try {
      if (ext === 'lburn' || ext === 'json') {
        const txt = await file.text();
        await store.loadProject(txt);
        cad.fitBed();
        showToast(`Proiect "${file.name}" incarcat.`);
      } else if (ext === 'lbrn2' || ext === 'lbrn') {
        const txt = await file.text();
        const res = importLightBurn(txt, {
          bedWidth,
          bedHeight,
          fileName: file.name.replace(/\.lbrn2?$/i, ''),
        });
        // Apply imported LightBurn CutSettings onto matching layers
        for (const cfg of res.layerConfigs) {
          const l = store.state.layers[cfg.layerId];
          if (l && !l.isTool) {
            Object.assign(l, {
              mode: cfg.mode,
              speed: cfg.speed,
              maxPower: cfg.maxPower,
              minPower: cfg.minPower,
              passes: cfg.passes,
              kerf: cfg.kerf,
              lineInterval: cfg.lineInterval,
              scanAngle: cfg.scanAngle,
              dpi: cfg.dpi,
              dither: cfg.dither,
              airAssist: cfg.airAssist,
              output: cfg.output,
              crossHatch: cfg.crossHatch,
              bidirectional: cfg.bidirectional,
              overscan: cfg.overscan,
            });
          }
        }
        const toAdd = [...res.objects];
        for (const ts of res.textSpecs || []) {
          const built = buildVectorText(ts.text, ts.fontSize || 20);
          toAdd.push({
            id: genId('text'),
            type: 'text',
            name: `Text: ${ts.text.slice(0, 18)}`,
            layerId: ts.layerId,
            text: ts.text,
            fontSize: ts.fontSize || 20,
            cx: ts.cx,
            cy: ts.cy,
            w: built.width,
            h: built.height,
            rotation: ts.rotation || 0,
            flipX: false,
            flipY: false,
          });
        }
        for (const bs of res.bitmapSpecs || []) {
          try {
            const img = new Image();
            await new Promise((resolve, reject) => {
              img.onload = resolve;
              img.onerror = reject;
              img.src = bs.dataUrl;
            });
            toAdd.push({
              id: genId('img'),
              type: 'image',
              name: bs.name,
              layerId: bs.layerId,
              cx: bs.cx,
              cy: bs.cy,
              w: Math.max(1, bs.w),
              h: Math.max(1, bs.h),
              rotation: bs.rotation || 0,
              flipX: false,
              flipY: false,
              naturalWidth: img.naturalWidth,
              naturalHeight: img.naturalHeight,
              dataUrl: bs.dataUrl,
              _imgEl: img,
            });
            if (store.state.layers[bs.layerId] && !store.state.layers[bs.layerId].isTool) {
              store.state.layers[bs.layerId].mode = 'image';
            }
          } catch { /* skip unreadable bitmap */ }
        }
        if (!toAdd.length) throw new Error('Nu au fost gasite obiecte compatibile in fisierul LightBurn.');
        store.addObjects(toAdd);
        cad.fitSelection();
        showToast(`Importat LightBurn "${file.name}": ${toAdd.length} obiect(e) si ${res.layerConfigs.length} strat(uri).`);
      } else if (ext === 'svg') {
        const txt = await file.text();
        const res = importInkscapeSVG(txt, {
          bedWidth,
          bedHeight,
          fileName: file.name.replace(/\.svg$/i, ''),
          preservePageCoords: true,
        });
        const { toAdd, imageCount } = await materializeInkscapeImport(res);
        if (!toAdd.length) throw new Error('Nu au fost gasite trasee vectoriale sau imagini in SVG.');
        for (const cfg of res.layerConfigs || []) {
          const l = store.state.layers[cfg.layerId];
          if (l && !l.isTool) {
            if (cfg.name) l.name = `${cfg.layerId} ${cfg.name}`;
            l.mode = cfg.mode;
            l.airAssist = cfg.airAssist;
            l.show = cfg.show;
            l.output = cfg.output;
            l.order = cfg.order;
          }
        }
        store.addObjects(toAdd);
        cad.fitSelection();
        const imgNote = imageCount ? ` (${imageCount} imagine raster)` : '';
        showToast(`Importat SVG "${file.name}": ${toAdd.length} obiecte${imgNote}, ${(res.layerConfigs || []).length} strat(uri).`);
      } else if (ext === 'dxf') {
        const txt = await file.text();
        const objs = importDXF(txt, { bedWidth, bedHeight, fileName: file.name.replace(/\.dxf$/i, '') });
        if (!objs.length) throw new Error('Nu au fost gasite entitati vectoriale in DXF.');
        store.addObjects(objs);
        cad.fitSelection();
        showToast(`Importat DXF: ${objs.length} strat(uri) din ${file.name}`);
      } else if (ext === 'jef') {
        const buf = await file.arrayBuffer();
        const decoded = decodeJEF(buf);
        const hoop = ELNA_830L_HOOPS.find(h => h.id === store.state.embroidery.hoopId) || ELNA_830L_HOOPS[1];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, stitchCount = 0, jumpCount = 0, distSum = 0;
        let px = 0, py = 0;
        for (const s of decoded.stitches) {
          if (s.x < minX) minX = s.x;
          if (s.x > maxX) maxX = s.x;
          if (s.y < minY) minY = s.y;
          if (s.y > maxY) maxY = s.y;
          if (s.type === 'stitch') { stitchCount++; distSum += Math.hypot(s.x - px, s.y - py); }
          if (s.type === 'jump') jumpCount++;
          px = s.x; py = s.y;
        }
        const widthMm = isFinite(minX) ? (maxX - minX) : 0;
        const heightMm = isFinite(minY) ? (maxY - minY) : 0;
        openEmbroideryPreview({
          hoop,
          colors: decoded.colors,
          stitches: decoded.stitches,
          bounds: { minX: isFinite(minX) ? minX : 0, maxX: isFinite(maxX) ? maxX : 0, minY: isFinite(minY) ? minY : 0, maxY: isFinite(maxY) ? maxY : 0 },
          stats: {
            stitchCount,
            jumpCount,
            colorCount: decoded.colorCount,
            threadLengthM: (distSum * 1.35) / 1000,
            estimatedSec: (stitchCount / 700) * 60 + Math.max(0, decoded.colorCount - 1) * 35,
            widthMm,
            heightMm,
            fitsHoop: widthMm <= hoop.width + 0.5 && heightMm <= hoop.height + 0.5,
          },
        });
        showToast(`Previzualizare JEF "${file.name}" (${stitchCount.toLocaleString()} impunsaturi).`);
      } else if (['nc', 'gcode', 'gc', 'tap'].includes(ext)) {
        const txt = await file.text();
        pendingGcodeFile = { name: file.name, text: txt };
        const parsed = parseGcodeToSegments(txt, store.state.machine.sMax, store.state.machine.travelSpeed);
        $('gcode-import-info').innerHTML = `
          <strong>${file.name}</strong><br/>
          ${parsed.lineCount.toLocaleString()} linii • Zona: ${parsed.bounds.width.toFixed(1)} × ${parsed.bounds.height.toFixed(1)} mm • Timp estimat: ~${formatDuration(parsed.estimatedSec)}
        `;
        openModal('modal-gcode-import');
      } else if (['png', 'jpg', 'jpeg', 'bmp', 'webp'].includes(ext)) {
        const imgObj = await loadImageFile(file, { bedWidth, bedHeight });
        store.state.layers.C15.mode = 'image';
        store.state.editor.activeLayerId = 'C15';
        store.addObject(imgObj);
        cad.fitSelection();
        showToast(`Imagine "${file.name}" importata pe stratul C15 (Image).`);
      } else {
        showToast(`Format nesuportat: .${ext}`);
      }
    } catch (err) {
      console.error(err);
      showToast(`Eroare import ${file.name}: ${err.message}`, 4000);
    }
  }
  // Automatically anchor Origin to Bottom-Left of any newly opened/imported design!
  if (store.state.objects.length) {
    store.state.job.jobOrigin = 'bl';
    if (store.state.job.startFrom === 'absolute') {
      store.state.job.startFrom = 'current';
    }
    if ($('sel-start-from')) $('sel-start-from').value = store.state.job.startFrom;
    document.querySelectorAll('#job-origin-grid button').forEach(b => {
      b.classList.toggle('active', b.dataset.origin === 'bl');
    });
    cad.render();
  }
}

// ---------- Modals ----------
function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'modal-preview') {
    simulator.stop();
    simulator.stopScrub();
  }
}
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => closeModal(btn.dataset.close));
});

function openPreviewModal(overrideGcode = null) {
  let gcodeText = '';
  let stats = null;

  if (overrideGcode) {
    gcodeText = overrideGcode.text;
    const p = overrideGcode.parsed;
    stats = {
      estimatedSec: p.estimatedSec,
      cutDistMm: p.cutDistMm,
      travelDistMm: p.travelDistMm,
      lineCount: p.lineCount,
      bounds: p.bounds,
    };
  } else {
    const result = generateGcode(store.state, { alignTransform: activeAlignTransform });
    if (!result.gcode) {
      showToast('Nu exista obiecte active pentru simulare/export.');
      return;
    }
    store.state.lastGcode = result;
    gcodeText = result.gcode;
    stats = result.stats;
  }

  document.querySelector('#modal-preview .modal-head h3').textContent = t('mod_preview_title');
  $('prev-travels-lbl').textContent = t('mod_prev_travels');
  $('prev-export').textContent = t('mod_prev_save');
  $('prev-export').dataset.exportKind = 'gcode';
  $('prev-export-dst').classList.add('hidden');
  $('prev-start-here')?.classList.remove('hidden');
  $('prev-move-here')?.classList.remove('hidden');

  // Snapshot laser's physical origin when Preview opens so "Move Here" stays 100% accurate even across repeated moves!
  previewOriginWpos = {
    x: Number(store.state.laser.wpos?.x) || 0,
    y: Number(store.state.laser.wpos?.y) || 0,
  };

  const s = stats;
  $('preview-stats').innerHTML = `
    <span>⏱ Timp: <strong>${formatDuration(s.estimatedSec)}</strong></span>
    <span>🔥 Taiere: <strong>${(s.cutDistMm / 1000).toFixed(2)} m</strong></span>
    <span>✈ Rapid: <strong>${(s.travelDistMm / 1000).toFixed(2)} m</strong></span>
    <span>📄 Linii: <strong>${s.lineCount.toLocaleString()}</strong></span>
    <span>📐 Zona: <strong>${s.bounds.width.toFixed(1)} × ${s.bounds.height.toFixed(1)} mm</strong></span>
    ${overrideGcode ? `<span style="color:var(--orange);">📄 G-code extern: <strong>${overrideGcode.name}</strong></span>` : (activeAlignTransform ? `<span style="color:#22c55e;">✂ Print&Cut: <strong>Activ (${activeAlignTransform.angleDeg.toFixed(1)}°)</strong></span>` : '')}
  `;
  openModal('modal-preview');
  setTimeout(() => {
    simulator.showTravels = $('prev-travels').checked;
    simulator.speedMultiplier = Number($('prev-speed').value) || 10;
    simulator.load(gcodeText, {
      sMax: store.state.machine.sMax,
      bedWidth: store.state.machine.bedWidth,
      bedHeight: store.state.machine.bedHeight,
    });
    $('prev-slider').value = '1000';
    $('prev-play').textContent = '▶ Play';
    updatePreviewReadout();
  }, 30);
}

function loadExternalGcodeDirect(name, text, openSim = true) {
  const parsed = parseGcodeToSegments(text, store.state.machine.sMax, store.state.machine.travelSpeed);
  if (!parsed.segments.length) {
    showToast('Fisierul G-code nu contine miscari valide.');
    return;
  }
  loadedExternalGcode = {
    name,
    text,
    lines: text.split(/\r?\n/),
    parsed,
  };
  $('ext-gcode-name').textContent = name;
  $('ext-gcode-meta').textContent = `${parsed.lineCount.toLocaleString()} linii | ${parsed.bounds.width.toFixed(1)}×${parsed.bounds.height.toFixed(1)}mm | ~${formatDuration(parsed.estimatedSec)}`;
  $('ext-gcode-box').classList.remove('hidden');

  // Switch to Laser tab so user sees Send/Frame controls immediately
  if (!uiLayout.showRight) uiLayout.showRight = true;
  if (uiLayout.compactMode) activateCompactTab('laser');
  applyUiLayout();

  if (openSim) openPreviewModal(loadedExternalGcode);
  showToast(`G-code "${name}" pregatit pentru rulare directa USB.`);
}

function importGcodeAsVectors(name, text) {
  const { bedWidth, bedHeight, sMax } = store.state.machine;
  const res = importGcode(text, { bedWidth, bedHeight, sMax, fileName: name.replace(/\.[^.]+$/, '') });
  if (!res.objects.length) {
    showToast('Nu au fost gasite trasee laser (G1/G2/G3 cu M3/M4 S>0) in fisierul G-code.', 4000);
    return;
  }
  for (const hint of res.layerHints) {
    const l = store.state.layers[hint.layerId];
    if (l && !l.isTool) {
      l.mode = 'line';
      l.speed = hint.speed;
      l.maxPower = hint.maxPower;
    }
  }
  store.addObjects(res.objects);
  cad.fitSelection();
  showToast(`Importat G-code pe masa: ${res.objects.length} strat(uri) vectoriale editabile.`);
}

// ---------- Wire All Actions ----------
function bindAllActions() {
  // Split-mode Right Panel Tabs
  document.querySelectorAll('[data-rtab]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-rtab]').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('#panel-layers .tab-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      $(`rtab-${btn.dataset.rtab}`).classList.add('active');
    });
  });

  document.querySelectorAll('[data-ltab]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-ltab]').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('#panel-laser .tab-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      $(`ltab-${btn.dataset.ltab}`).classList.add('active');
    });
  });

  // Top Bar Actions
  $('btn-lang-toggle').addEventListener('click', () => {
    const next = getLang() === 'ro' ? 'en' : 'ro';
    setLang(next);
    applyLanguage();
    showToast(t('lang_switched'));
  });

  let currentProjectFileHandle = null;
  let currentLocalSavedPath = '';
  let inkServerFilePath = '';
  const isLocalServerHost = () => (location.hostname === 'localhost' || location.hostname === '127.0.0.1');

  const trySaveInLocalSourceDir = async ({ fileName, content, encoding = 'utf8', targetPath = '' }) => {
    if (!isLocalServerHost()) return null;
    if (!targetPath && !inkServerFilePath) return null;
    try {
      const resp = await fetch('/api/save-in-source-dir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName, content, encoding, targetPath }),
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      return data?.ok ? data : null;
    } catch {
      return null;
    }
  };

  const writeProjectToHandle = async (handle) => {
    const json = store.serializeProject();
    const writable = await handle.createWritable();
    await writable.write(json);
    await writable.close();
  };

  const saveProjectAs = async () => {
    const base = (store.state.projectName || 'proiect').replace(/[^a-z0-9_-]/gi, '_');
    const suggestedName = base.endsWith('.lburn') ? base : `${base}.lburn`;
    const json = store.serializeProject();

    // When running locally with an Inkscape file, open native Windows Save dialog directly in Inkscape's source folder!
    if (isLocalServerHost() && (inkServerFilePath || currentLocalSavedPath)) {
      try {
        const resp = await fetch('/api/save-as-dialog', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            suggestedName,
            filterLabel: 'BurnStitch Project',
            filterExt: 'lburn',
            content: json,
            encoding: 'utf8',
          }),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data.cancelled) return;
          if (data.ok && data.savedPath) {
            currentLocalSavedPath = data.savedPath;
            currentProjectFileHandle = null;
            store.state.projectName = data.fileName.replace(/\.lburn$/i, '');
            showToast(getLang() === 'en'
              ? `Saved: ${data.savedPath} ✓`
              : `Salvat: ${data.savedPath} ✓`, 4000);
            return;
          }
        }
      } catch { /* fall back to browser picker */ }
    }

    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName,
          types: [{
            description: 'BurnStitch Project (.lburn)',
            accept: { 'application/json': ['.lburn'] },
          }],
        });
        currentProjectFileHandle = handle;
        currentLocalSavedPath = '';
        store.state.projectName = handle.name.replace(/\.lburn$/i, '');
        await writeProjectToHandle(handle);
        showToast(getLang() === 'en'
          ? `Saved as "${handle.name}" (Ctrl+S will overwrite directly).`
          : `Salvat ca „${handle.name}” (Ctrl+S va suprascrie direct).`);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
        console.warn('File System Access Save As fallback:', err);
      }
    }
    downloadFile(json, suggestedName, 'application/json');
    showToast(`Proiect salvat ca ${suggestedName}`);
  };

  const saveProjectOverwrite = async () => {
    if (currentProjectFileHandle) {
      try {
        await writeProjectToHandle(currentProjectFileHandle);
        showToast(getLang() === 'en'
          ? `Saved: ${currentProjectFileHandle.name} ✓`
          : `Salvat: ${currentProjectFileHandle.name} ✓`);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
        console.warn('Overwrite failed, falling back to Save As:', err);
        currentProjectFileHandle = null;
      }
    }
    // Default save directly in Inkscape's source folder (or previously saved local path)!
    if (isLocalServerHost() && (currentLocalSavedPath || inkServerFilePath)) {
      const base = (store.state.projectName || 'proiect').replace(/[^a-z0-9_-]/gi, '_');
      const fileName = base.endsWith('.lburn') ? base : `${base}.lburn`;
      const saved = await trySaveInLocalSourceDir({
        fileName,
        content: store.serializeProject(),
        encoding: 'utf8',
        targetPath: currentLocalSavedPath,
      });
      if (saved?.savedPath) {
        currentLocalSavedPath = saved.savedPath;
        showToast(getLang() === 'en'
          ? `Saved in Inkscape folder: ${saved.savedPath} ✓`
          : `Salvat in folderul Inkscape: ${saved.savedPath} ✓`, 4000);
        return;
      }
    }
    await saveProjectAs();
  };

  const openProjectWithHandle = async () => {
    if (typeof window.showOpenFilePicker === 'function') {
      try {
        const [handle] = await window.showOpenFilePicker({
          multiple: false,
          types: [{
            description: 'Proiecte BurnStitch / LightBurn (.lburn, .lbrn2, .lbrn)',
            accept: {
              'application/json': ['.lburn'],
              'application/xml': ['.lbrn2', '.lbrn'],
            },
          }],
        });
        const file = await handle.getFile();
        if (/\.lburn$/i.test(file.name)) {
          currentProjectFileHandle = handle;
        } else {
          currentProjectFileHandle = null;
        }
        await handleFiles([file]);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    $('file-open-project').click();
  };

  $('btn-new').addEventListener('click', () => {
    if (store.state.objects.length && !confirm(t('confirm_new_proj'))) return;
    store.pushHistory();
    store.state.objects = [];
    store.state.editor.selectedIds = [];
    store.state.projectName = 'Proiect Nou';
    currentProjectFileHandle = null;
    currentLocalSavedPath = '';
    cad.tileOverlay = null;
    store.notify('objects');
    cad.render();
  });

  $('btn-save').addEventListener('click', (e) => {
    if (e.shiftKey) saveProjectAs();
    else saveProjectOverwrite();
  });

  $('btn-open').addEventListener('click', openProjectWithHandle);
  $('file-open-project').addEventListener('change', (e) => {
    currentProjectFileHandle = null;
    handleFiles(e.target.files);
    e.target.value = '';
  });

  $('btn-import').addEventListener('click', () => $('file-import').click());
  $('file-import').addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = '';
  });

  const exportGcode = async () => {
    const res = generateGcode(store.state, { alignTransform: activeAlignTransform });
    if (!res.gcode) {
      showToast('Nu exista trasee active de exportat.');
      return;
    }
    const fname = (store.state.projectName || 'laser_job').replace(/[^a-z0-9_-]/gi, '_') + '.nc';
    // Save directly into Inkscape's source folder when connected to local server!
    const saved = await trySaveInLocalSourceDir({ fileName: fname, content: res.gcode, encoding: 'utf8' });
    if (saved?.savedPath) {
      showToast(`G-code salvat in folderul Inkscape: ${saved.savedPath} (${res.stats.lineCount} linii, ~${formatDuration(res.stats.estimatedSec)}).`, 4500);
      return;
    }
    downloadFile(res.gcode, fname);
    showToast(`G-code exportat (${res.stats.lineCount} linii, ~${formatDuration(res.stats.estimatedSec)}).`);
  };
  $('btn-export-gcode').addEventListener('click', exportGcode);
  $('prev-export').addEventListener('click', () => {
    if ($('prev-export').dataset.exportKind === 'jef') exportEmbroideryFile('jef');
    else exportGcode();
  });

  $('btn-preview').addEventListener('click', () => {
    if (store.state.appMode === 'embroidery') openEmbroideryPreview();
    else openPreviewModal();
  });

  // External G-code Runner & Import Choice Modal
  $('btn-run-gcode-file').addEventListener('click', () => $('file-run-gcode').click());
  $('file-run-gcode').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const txt = await file.text();
    loadExternalGcodeDirect(file.name, txt, true);
  });

  $('btn-gc-mode-direct').addEventListener('click', () => {
    closeModal('modal-gcode-import');
    if (pendingGcodeFile) loadExternalGcodeDirect(pendingGcodeFile.name, pendingGcodeFile.text, true);
  });
  $('btn-gc-mode-vector').addEventListener('click', () => {
    closeModal('modal-gcode-import');
    if (pendingGcodeFile) importGcodeAsVectors(pendingGcodeFile.name, pendingGcodeFile.text);
  });

  $('btn-ext-gcode-close').addEventListener('click', () => {
    loadedExternalGcode = null;
    $('ext-gcode-box').classList.add('hidden');
  });
  $('btn-ext-preview').addEventListener('click', () => {
    if (loadedExternalGcode) openPreviewModal(loadedExternalGcode);
  });
  $('btn-ext-to-canvas').addEventListener('click', () => {
    if (loadedExternalGcode) importGcodeAsVectors(loadedExternalGcode.name, loadedExternalGcode.text);
  });
  $('btn-ext-frame').addEventListener('click', async () => {
    if (!grbl.connected) return showToast('Conecteaza laserul USB pentru Framing.');
    if (!loadedExternalGcode) return;
    const b = loadedExternalGcode.parsed.bounds;
    const sMax = store.state.machine.sMax || 1000;
    const fOn = store.state.machine.frameFire !== false;
    const fS = fOn ? Math.max(1, Math.round((Math.max(1, Math.min(5, store.state.machine.framePower || 2.0)) / 100) * sMax)) : 0;
    const fF = store.state.machine.frameSpeed || 3000;
    const cmds = [
      'G21', 'G90', 'M5',
      `G0 X${b.minX.toFixed(2)} Y${b.minY.toFixed(2)}`,
      ...(fS > 0 ? [`G1 F${fF}`, `M3 S${fS}`] : []),
      `${fS > 0 ? 'G1' : 'G0'} X${b.maxX.toFixed(2)} Y${b.minY.toFixed(2)}${fS > 0 ? ` S${fS} F${fF}` : ''}`,
      `${fS > 0 ? 'G1' : 'G0'} X${b.maxX.toFixed(2)} Y${b.maxY.toFixed(2)}${fS > 0 ? ` S${fS} F${fF}` : ''}`,
      `${fS > 0 ? 'G1' : 'G0'} X${b.minX.toFixed(2)} Y${b.maxY.toFixed(2)}${fS > 0 ? ` S${fS} F${fF}` : ''}`,
      `${fS > 0 ? 'G1' : 'G0'} X${b.minX.toFixed(2)} Y${b.minY.toFixed(2)}${fS > 0 ? ` S${fS} F${fF}` : ''}`,
      'M5', 'G0',
    ];
    await grbl.streamGcode(cmds);
  });
  $('btn-ext-send').addEventListener('click', async () => {
    if (!grbl.connected) return showToast('Conecteaza laserul USB mai intai.');
    if (!loadedExternalGcode) return;
    try {
      await grbl.streamGcode(loadedExternalGcode.lines);
    } catch (err) {
      showToast(err.message, 4000);
    }
  });
  $('prev-zoom-in')?.addEventListener('click', () => simulator.zoomBy(1.3));
  $('prev-zoom-out')?.addEventListener('click', () => simulator.zoomBy(1 / 1.3));
  $('prev-zoom-reset')?.addEventListener('click', () => simulator.resetView());
  $('prev-start-here')?.addEventListener('click', async () => {
    if (simulator.simMode !== 'laser') return;
    const resume = simulator.getResumeGcode();
    if (!resume || !resume.lines.length) return showToast('Nu exista G-code de reluat.');
    if (!grbl.connected) {
      showToast('Conecteaza laserul USB mai intai (sau apasa Salveaza G-code).', 3800);
      return;
    }
    const pct = Math.round(simulator.progress * 100);
    const msg = resume.startSegIdx > 0
      ? `Pornesti gravarea/taierea de la ${pct}% (segment ${resume.startSegIdx + 1}, X${resume.startPos.x.toFixed(1)} Y${resume.startPos.y.toFixed(1)}mm)?`
      : 'Pornesti intreaga lucrare pe laser de la inceput (0%)?';
    if (!confirm(msg)) return;
    closeModal('modal-preview');
    try {
      await grbl.streamGcode(resume.lines);
      showToast(`Pornit laserul de la ${pct}% (${resume.lines.length} linii)!`);
    } catch (err) {
      showToast(err.message, 4500);
    }
  });

  // ---------- Inkscape Live Auto-Sync (Ctrl+S Watcher — Local Server + Direct File Handle!) ----------
  let inkSyncedSourceKey = '';
  let inkServerVersion = 0;
  let inkFileHandle = null;
  let inkFileLastModified = 0;
  let inkFileLastSize = 0;
  let inkPollTimer = null;

  const updateInkSyncButton = (label = '', hasFileWatch = true) => {
    const btn = $('btn-inkscape-watch');
    if (!btn) return;
    if (label) {
      btn.textContent = `${hasFileWatch ? '🟢' : '🟡'} Sync: ${label.slice(0, 14)}`;
      btn.classList.add('emb-accent');
      btn.title = hasFileWatch
        ? `Auto-Sync activ cu Inkscape (${label}) — se actualizeaza la fiecare Ctrl+S. Click pentru oprire/schimbare.`
        : `Fisier primit din Inkscape (${label}), dar fara cale pe disc — click aici ca sa alegi fisierul .svg pentru Auto-Sync la Ctrl+S!`;
    } else {
      btn.textContent = '🔗 Inkscape Sync';
      btn.classList.remove('emb-accent');
      btn.title = 'Auto-Sync live cu un fisier .svg din Inkscape (se actualizeaza automat la fiecare Ctrl+S)';
    }
  };

  const applyInkscapeSyncedSvg = async (svgText, sourceName = 'Inkscape', sourceKey = '') => {
    const { bedWidth, bedHeight } = store.state.machine;
    const res = importInkscapeSVG(svgText, {
      bedWidth,
      bedHeight,
      fileName: sourceName,
      preservePageCoords: true,
    });
    const { toAdd, imageCount } = await materializeInkscapeImport(res);

    const isSameFileResync = !!(sourceKey && sourceKey === inkSyncedSourceKey);
    inkSyncedSourceKey = sourceKey || sourceName;

    // Apply Inkscape layer names, visibility & Cut/Fill/Image mode — while preserving user-tuned speed/power on re-sync!
    for (const cfg of res.layerConfigs || []) {
      const l = store.state.layers[cfg.layerId];
      if (l && !l.isTool) {
        if (cfg.name) l.name = `${cfg.layerId} ${cfg.name}`;
        l.show = cfg.show;
        l.output = cfg.output;
        if (!isSameFileResync) l.order = cfg.order;
        if (!isSameFileResync || cfg.mode === 'image') {
          l.mode = cfg.mode;
          l.airAssist = cfg.airAssist;
        }
      }
    }

    store.pushHistory();
    store.state.projectName = sourceName;
    store.state.objects = toAdd;
    store.state.editor.selectedIds = [];
    store.state.job.jobOrigin = 'bl';
    if (store.state.job.startFrom === 'absolute') {
      store.state.job.startFrom = 'current';
      if ($('sel-start-from')) $('sel-start-from').value = 'current';
    }
    store.notify('objects');
    if (!isSameFileResync && toAdd.length) cad.fitBed();
    else cad.render();
    const imgNote = imageCount ? ` (${imageCount} imagine raster)` : '';
    showToast(`🔄 Inkscape Sync (${sourceName}): ${toAdd.length} obiecte${imgNote}, ${(res.layerConfigs || []).length} strat(uri).`);
  };

  // Poll BOTH local BurnStitch server bridge (launched from Inkscape extension) AND direct browser file handle!
  let serverSyncBackoff = 0;
  let inkPollingBusy = false;
  const pollInkscapeSync = async () => {
    if (inkPollingBusy) return;
    inkPollingBusy = true;
    try {
      if (inkFileHandle) {
        try {
          const f = await inkFileHandle.getFile();
          if (f.lastModified !== inkFileLastModified || f.size !== inkFileLastSize) {
            inkFileLastModified = f.lastModified;
            inkFileLastSize = f.size;
            const txt = await f.text();
            if (txt && txt.includes('<svg')) {
              await applyInkscapeSyncedSvg(txt, f.name.replace(/\.svg$/i, ''), `handle:${f.name}`);
            }
          }
        } catch { /* retry next tick */ }
      }
      if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
        if (serverSyncBackoff > 0) {
          serverSyncBackoff--;
        } else {
          try {
            const resp = await fetch(`/api/inkscape-sync/poll?since=${inkServerVersion}`, { cache: 'no-store' });
            if (!resp.ok) { serverSyncBackoff = 8; return; }
            const data = await resp.json();
            if (data.filePath) {
              if (inkServerFilePath && inkServerFilePath !== data.filePath) currentLocalSavedPath = '';
              inkServerFilePath = data.filePath;
            }
            if (data.version > 0 && !inkFileHandle) {
              updateInkSyncButton(data.projectName || 'Inkscape', !!data.filePath);
            }
            if (data.changed && data.svg) {
              inkServerVersion = data.version;
              await applyInkscapeSyncedSvg(data.svg, data.projectName || 'Inkscape', `server:${data.filePath || data.projectName}`);
            }
          } catch {
            serverSyncBackoff = 8;
          }
        }
      }
    } finally {
      inkPollingBusy = false;
    }
  };
  inkPollTimer = setInterval(pollInkscapeSync, 550);
  setTimeout(pollInkscapeSync, 250);

  // BurnStitch -> Inkscape 1-Click Round-Trip (Export 1:1 SVG, arm Ctrl+S Auto-Sync & open Inkscape!)
  $('btn-open-inkscape')?.addEventListener('click', async (e) => {
    if (!store.state.objects.length) {
      showToast('Nu exista niciun desen pe masa de trimis in Inkscape.');
      return;
    }
    const svg = exportInkscapeSVG(store.state);
    const base = (store.state.projectName || 'BurnStitch_Design').replace(/\.lburn$/i, '').replace(/\.svg$/i, '').replace(/[^a-z0-9_-]/gi, '_') || 'BurnStitch_Design';
    if (!e.shiftKey && isLocalServerHost()) {
      try {
        const prefDir = currentLocalSavedPath
          ? currentLocalSavedPath.replace(/[\\/][^\\/]+$/, '')
          : '';
        const resp = await fetch('/api/open-in-inkscape', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            svg,
            projectName: store.state.projectName || base,
            preferredDir: prefDir,
          }),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data?.ok) {
            inkServerFilePath = data.filePath || inkServerFilePath;
            inkSyncedSourceKey = `server:${inkServerFilePath || data.projectName}`;
            updateInkSyncButton(data.projectName || base, true);
            showToast(`✏️ Deschis in Inkscape: ${data.filePath} — apasa Ctrl+S in Inkscape pentru actualizare live in BurnStitch!`, 5500);
            return;
          }
        }
      } catch { /* fall back to SVG download */ }
    }
    downloadFile(svg, `${base}.svg`, 'image/svg+xml');
    showToast(`Exportat ${base}.svg (1:1 mm Inkscape) — deschide-l in Inkscape!`);
  });

  $('btn-inkscape-watch')?.addEventListener('click', async () => {
    if (inkFileHandle) {
      inkFileHandle = null;
      inkFileLastModified = 0;
      inkFileLastSize = 0;
      updateInkSyncButton('');
      showToast('Inkscape Auto-Sync oprit.');
      return;
    }
    if (typeof window.showOpenFilePicker === 'function') {
      try {
        const [handle] = await window.showOpenFilePicker({
          multiple: false,
          types: [{ description: 'Inkscape SVG (.svg)', accept: { 'image/svg+xml': ['.svg'] } }],
        });
        inkFileHandle = handle;
        const f = await handle.getFile();
        inkFileLastModified = f.lastModified;
        inkFileLastSize = f.size;
        const txt = await f.text();
        updateInkSyncButton(f.name.replace(/\.svg$/i, ''), true);
        await applyInkscapeSyncedSvg(txt, f.name.replace(/\.svg$/i, ''), `handle:${f.name}`);
        showToast(`🟢 Auto-Sync activ pe "${f.name}" — apasa Ctrl+S in Inkscape pentru actualizare automata!`, 4500);
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    showToast('Foloseste extensia Extensions -> BurnStitch din Inkscape sau Chrome/Edge pentru Auto-Sync.');
  });
  $('prev-play').addEventListener('click', () => {
    if (simulator.playing) {
      simulator.stop();
      $('prev-play').textContent = '▶ Play';
    } else {
      simulator.speedMultiplier = Number($('prev-speed').value) || 10;
      simulator.play();
      $('prev-play').textContent = '⏸ Pauza';
    }
  });
  $('prev-slider').addEventListener('input', (e) => {
    simulator.stop();
    simulator.stopScrub();
    $('prev-play').textContent = '▶ Play';
    simulator.setProgress(Number(e.target.value) / 1000);
  });
  $('prev-speed').addEventListener('change', (e) => {
    simulator.speedMultiplier = Number(e.target.value) || 10;
  });
  $('prev-travels').addEventListener('change', (e) => {
    simulator.showTravels = e.target.checked;
    simulator.render();
  });

  // Fine Preview Step & Hold-to-Scrub (click = ±1 segment; hold = smooth real-time beam movement in preview!)
  const bindPreviewScrubButton = (btnId, dir) => {
    const btn = $(btnId);
    if (!btn) return;
    let holdTimer = null;
    const stopAll = () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      simulator.stopScrub();
    };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      simulator.stop();
      $('prev-play').textContent = '▶ Play';
      const fast = !!e.shiftKey;
      simulator.stepSegments(dir * (fast ? 10 : 1));
      holdTimer = setTimeout(() => {
        holdTimer = null;
        simulator.startScrub(dir, fast);
      }, 220);
    });
    btn.addEventListener('pointerup', stopAll);
    btn.addEventListener('pointerleave', stopAll);
    btn.addEventListener('pointercancel', stopAll);
    window.addEventListener('blur', stopAll);
  };
  bindPreviewScrubButton('prev-step-back', -1);
  bindPreviewScrubButton('prev-step-fwd', 1);

  // Move PHYSICAL laser head to the exact Preview point!
  $('prev-move-here')?.addEventListener('click', async () => {
    if (simulator.simMode !== 'laser') return;
    if (!grbl.connected && !wifiLaser.online) {
      showToast('Conecteaza laserul (USB sau Wi-Fi SD) mai intai pentru a deplasa capul fizic.', 3500);
      return;
    }
    if (grbl.streaming) {
      showToast('Laserul executa deja o lucrare — opreste lucrarea inainte de deplasare.');
      return;
    }
    const pt = simulator.getCurrentHeadPosition();
    const targetX = pt.relative ? (previewOriginWpos.x + pt.x) : pt.x;
    const targetY = pt.relative ? (previewOriginWpos.y + pt.y) : pt.y;
    const feed = Number($('jog-speed')?.value || $('laser-jog-speed')?.value) || 3000;
    const moveLines = ['M5', 'G90', `G0 X${targetX.toFixed(3)} Y${targetY.toFixed(3)} F${Math.round(feed)}`];
    if (grbl.connected) {
      await grbl.sendRaw(moveLines.join('\n') + '\n');
    } else {
      await wifiLaser.sendLines(moveLines);
    }
    showToast(`📍 Cap laser deplasat la X${targetX.toFixed(1)} Y${targetY.toFixed(1)} mm (punctul din preview).`, 3500);
  });

  // Keyboard Left/Right fine step while Preview modal is open
  window.addEventListener('keydown', (e) => {
    const modal = $('modal-preview');
    if (!modal || modal.classList.contains('hidden')) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      simulator.stop();
      $('prev-play').textContent = '▶ Play';
      simulator.stepSegments(e.shiftKey ? -10 : -1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      simulator.stop();
      $('prev-play').textContent = '▶ Play';
      simulator.stepSegments(e.shiftKey ? 10 : 1);
    } else if (e.key === ' ') {
      e.preventDefault();
      $('prev-play').click();
    }
  });

  // Edit Actions
  $('btn-undo').addEventListener('click', () => { store.undo(); cad.render(); });
  $('btn-redo').addEventListener('click', () => { store.redo(); cad.render(); });
  $('btn-delete').addEventListener('click', () => { store.deleteSelected(); cad.render(); });

  const duplicateSelection = () => {
    const sel = store.getSelectedObjects();
    if (!sel.length) return;
    const clones = store.cloneObjectsWithFreshGroups(sel, 10, -10);
    store.addObjects(clones);
    cad.render();
  };
  $('btn-dup').addEventListener('click', duplicateSelection);

  const doGroupSelection = () => {
    const gid = store.groupSelected();
    if (gid) {
      cad.render();
      showToast(getLang() === 'en'
        ? `Grouped ${store.getSelectedObjects().length} objects (Ctrl+U to ungroup).`
        : `Grupat ${store.getSelectedObjects().length} obiecte (Ctrl+U pentru degrupare).`);
    } else {
      showToast(getLang() === 'en'
        ? 'Select at least 2 ungrouped objects to group (Shift+Click or drag box).'
        : 'Selecteaza cel putin 2 obiecte pentru a le grupa (Shift+Click sau incadrare).');
    }
  };
  const doUngroupSelection = () => {
    const count = store.ungroupSelected();
    if (count > 0) {
      const stillGrouped = store.getSelectedObjects().some(o => !!store.getOutermostGroupId(o));
      if (!stillGrouped) {
        // Deselect so the very next click immediately selects & moves a single piece independently!
        store.setSelection([]);
      }
      cad.render();
      if (stillGrouped) {
        showToast(getLang() === 'en'
          ? 'Ungrouped outer level (nested subgroups remain — press Ctrl+U again to ungroup further).'
          : 'Degrupat 1 nivel (mai exista sub-grupuri — apasa Ctrl+U inca o data pentru degrupare completa).');
      } else {
        showToast(getLang() === 'en'
          ? 'Ungrouped! Click any individual object to move it.'
          : 'Degrupat complet! Click pe orice obiect individual pentru a-l muta.');
      }
    } else {
      showToast(getLang() === 'en' ? 'No grouped objects selected.' : 'Nu exista obiecte grupate in selectie.');
    }
  };
  $('btn-group')?.addEventListener('click', doGroupSelection);
  $('btn-ungroup')?.addEventListener('click', doUngroupSelection);

  $('btn-flip-h').addEventListener('click', () => {
    const sel = store.getSelectedObjects();
    if (!sel.length) return;
    store.pushHistory();
    const b = getCombinedBounds(sel);
    for (const o of sel) {
      o.flipX = !o.flipX;
      o.cx = 2 * b.cx - o.cx;
      o.rotation = -(o.rotation || 0);
    }
    store.notify('transform');
    cad.render();
  });

  $('btn-flip-v').addEventListener('click', () => {
    const sel = store.getSelectedObjects();
    if (!sel.length) return;
    store.pushHistory();
    const b = getCombinedBounds(sel);
    for (const o of sel) {
      o.flipY = !o.flipY;
      o.cy = 2 * b.cy - o.cy;
      o.rotation = -(o.rotation || 0);
    }
    store.notify('transform');
    cad.render();
  });

  $('btn-center-bed').addEventListener('click', () => {
    const sel = store.getSelectedObjects();
    if (!sel.length) return;
    store.pushHistory();
    const b = getCombinedBounds(sel);
    const dx = store.state.machine.bedWidth / 2 - b.cx;
    const dy = store.state.machine.bedHeight / 2 - b.cy;
    for (const o of sel) { o.cx += dx; o.cy += dy; }
    store.notify('transform');
    cad.render();
  });

  $('btn-fit-bed').addEventListener('click', () => cad.fitBed());
  $('btn-fit-sel').addEventListener('click', () => cad.fitSelection());

  // Touchpad / Mouse Canvas Navigation Mode + Floating Zoom HUD
  const NAV_MODE_KEY = 'burnstitch_nav_mode_v1';
  const navModes = ['auto', 'touchpad', 'mouse'];
  try {
    const savedNav = localStorage.getItem(NAV_MODE_KEY);
    if (navModes.includes(savedNav)) cad.navMode = savedNav;
  } catch { /* ignore */ }

  const updateNavModeUI = () => {
    const btn = $('btn-nav-mode');
    if (!btn) return;
    if (cad.navMode === 'touchpad') {
      btn.textContent = '🖐 Touchpad';
      btn.classList.add('touchpad-on');
      btn.title = 'Mod Touchpad: 2 degete = Pan, Pinch = Zoom, Sageti = Navigare';
    } else if (cad.navMode === 'mouse') {
      btn.textContent = '🖱 Mouse';
      btn.classList.remove('touchpad-on');
      btn.title = 'Mod Mouse: Rotita = Zoom, Click Dreapta/Mijloc = Pan, Sageti = Navigare';
    } else {
      btn.textContent = '🖐 Auto';
      btn.classList.add('touchpad-on');
      btn.title = 'Mod Auto: Pinch = Zoom, 2 degete Touchpad = Pan, Rotita Mouse = Zoom, Sageti = Navigare';
    }
  };
  updateNavModeUI();

  $('btn-nav-mode')?.addEventListener('click', () => {
    const nextIdx = (navModes.indexOf(cad.navMode) + 1) % navModes.length;
    cad.navMode = navModes[nextIdx];
    try { localStorage.setItem(NAV_MODE_KEY, cad.navMode); } catch { /* ignore */ }
    updateNavModeUI();
    showToast(
      cad.navMode === 'touchpad'
        ? 'Mod Touchpad: 2 degete = Pan, Pinch (strangere) = Zoom, Sageti = Navigare.'
        : cad.navMode === 'mouse'
          ? 'Mod Mouse: Rotita = Zoom, Click Dreapta/Mijloc = Pan.'
          : 'Mod Auto: detecteaza automat Touchpad (2 degete = Pan, Pinch = Zoom) si Mouse.'
    );
  });
  $('btn-zoom-in')?.addEventListener('click', () => cad.zoomBy(1.25));
  $('btn-zoom-out')?.addEventListener('click', () => cad.zoomBy(1 / 1.25));
  $('btn-zoom-fit')?.addEventListener('click', () => cad.fitBed());

  // Offset Modal
  $('btn-offset').addEventListener('click', () => {
    const sel = store.getSelectedObjects().filter(o => o.type !== 'image');
    if (!sel.length) {
      showToast('Selecteaza cel putin o forma vectoriala pentru Offset.');
      return;
    }
    openModal('modal-offset');
  });

  $('btn-apply-offset').addEventListener('click', () => {
    const delta = Number($('offset-dist').value) || 0;
    const delOrig = $('offset-delete-orig').checked;
    const sel = store.getSelectedObjects().filter(o => o.type !== 'image');
    if (!sel.length || Math.abs(delta) < 0.01) return;

    store.pushHistory();
    const created = [];
    for (const obj of sel) {
      const polys = getWorldPolylines(obj).map(sp => offsetPolyline(sp, delta));
      const newObj = createPathObjectFromWorldSubpaths(polys, {
        name: `${obj.name} Offset (${delta}mm)`,
        layerId: obj.layerId,
      });
      if (newObj) created.push(newObj);
    }
    if (delOrig) {
      const ids = new Set(sel.map(o => o.id));
      store.state.objects = store.state.objects.filter(o => !ids.has(o.id));
    }
    store.addObjects(created, true, false);
    closeModal('modal-offset');
    cad.render();
    showToast(`Contur offset de ${delta} mm generat.`);
  });

  // Grid Array Modal
  $('btn-array').addEventListener('click', () => {
    if (!store.getSelectedObjects().length) {
      showToast('Selecteaza obiectele pe care vrei sa le multiplici in grila.');
      return;
    }
    openModal('modal-array');
  });

  $('btn-apply-array').addEventListener('click', () => {
    const cols = Math.max(1, Math.min(50, parseInt($('arr-cols').value, 10) || 1));
    const rows = Math.max(1, Math.min(50, parseInt($('arr-rows').value, 10) || 1));
    const gapX = Number($('arr-gapx').value) || 0;
    const gapY = Number($('arr-gapy').value) || 0;
    const sel = store.getSelectedObjects();
    if (!sel.length || (cols === 1 && rows === 1)) return;

    const b = getCombinedBounds(sel);
    const stepX = b.width + gapX;
    const stepY = b.height + gapY;
    const created = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r === 0 && c === 0) continue;
        created.push(...store.cloneObjectsWithFreshGroups(sel, c * stepX, -r * stepY));
      }
    }
    store.addObjects(created);
    closeModal('modal-array');
    cad.render();
    showToast(`Grila ${cols}×${rows} generata (${created.length} copii).`);
  });

  // Machine Settings Modal
  const fillMachineForm = () => {
    const m = store.state.machine;
    $('ms-width').value = m.bedWidth;
    $('ms-height').value = m.bedHeight;
    $('ms-origin').value = m.originCorner;
    $('ms-smax').value = m.sMax;
    $('ms-lasermode').value = m.laserMode;
    $('ms-aircmd').value = m.airAssistCmd || 'M7';
    $('ms-travel').value = m.travelSpeed;
    $('ms-frame-power').value = m.framePower;
    $('ms-frame-speed').value = m.frameSpeed;
    $('ms-baud').value = m.baudRate;
    $('ms-start-gcode').value = m.startGcode;
    $('ms-end-gcode').value = m.endGcode;
  };

  $('btn-machine-settings').addEventListener('click', () => {
    fillMachineForm();
    openModal('modal-machine');
  });

  $('btn-preset-x5pro').addEventListener('click', () => {
    $('ms-width').value = 600;
    $('ms-height').value = 600;
    $('ms-origin').value = 'bottom-left';
    $('ms-smax').value = 1000;
    $('ms-lasermode').value = 'M4';
    $('ms-aircmd').value = 'M7';
    $('ms-travel').value = 8000;
    $('ms-frame-power').value = 1.0;
    $('ms-frame-speed').value = 3000;
    $('ms-baud').value = 115200;
    showToast('Profil Mecpow X5 Pro (600×600mm, 30W/33W) completat. Apasa Salveaza!');
  });

  $('ms-save').addEventListener('click', () => {
    const m = store.state.machine;
    m.bedWidth = Math.max(50, Number($('ms-width').value) || 600);
    m.bedHeight = Math.max(50, Number($('ms-height').value) || 600);
    m.originCorner = $('ms-origin').value;
    m.sMax = Math.max(100, Number($('ms-smax').value) || 1000);
    m.laserMode = $('ms-lasermode').value;
    m.airAssistCmd = $('ms-aircmd').value === 'M8' ? 'M8' : 'M7';
    m.travelSpeed = Math.max(500, Number($('ms-travel').value) || 8000);
    m.framePower = Math.max(1, Math.min(5, Number($('ms-frame-power').value) || 2.0));
    if ($('inp-frame-power')) {
      $('inp-frame-power').value = String(m.framePower);
      $('lbl-frame-power').textContent = `${m.framePower.toFixed(1)}%`;
    }
    m.frameSpeed = Math.max(200, Number($('ms-frame-speed').value) || 3000);
    m.baudRate = Number($('ms-baud').value) || 115200;
    m.startGcode = $('ms-start-gcode').value;
    m.endGcode = $('ms-end-gcode').value;
    store.saveMachineSettings();
    closeModal('modal-machine');
    cad.fitBed();
    showToast('Setarile masinii au fost salvate.');
  });

  // Laser USB Connect, Port COM Selector & Job Controls
  let authorizedSerialPorts = [];
  const refreshSerialPorts = async () => {
    const sel = $('sel-serial-port');
    const hint = $('usb-hint');
    if (!sel) return;
    if (!GrblController.isSupported()) {
      sel.innerHTML = `<option value="new">Web Serial indisponibil</option>`;
      if (hint) {
        hint.classList.add('warn');
        hint.textContent = '⚠ Deschide BurnStitch in Google Chrome sau Microsoft Edge pentru conectare USB COM.';
      }
      return;
    }
    authorizedSerialPorts = await GrblController.listAuthorizedPorts();
    const prevVal = sel.value;
    sel.innerHTML = '';
    authorizedSerialPorts.forEach((p, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = GrblController.formatPortName(p, idx);
      sel.appendChild(opt);
    });
    const optNew = document.createElement('option');
    optNew.value = 'new';
    optNew.textContent = getLang() === 'en' ? '+ Choose COM port (USB)...' : '+ Alege port COM (USB)...';
    sel.appendChild(optNew);
    if (authorizedSerialPorts.length && prevVal !== 'new' && Number(prevVal) < authorizedSerialPorts.length) {
      sel.value = prevVal;
    } else if (authorizedSerialPorts.length) {
      sel.value = '0';
    } else {
      sel.value = 'new';
    }
  };

  if ($('sel-serial-baud')) {
    $('sel-serial-baud').value = String(store.state.machine.baudRate || 115200);
    $('sel-serial-baud').addEventListener('change', (e) => {
      store.state.machine.baudRate = Number(e.target.value) || 115200;
      store.saveMachineSettings();
    });
  }
  $('btn-refresh-ports')?.addEventListener('click', async () => {
    await refreshSerialPorts();
    showToast(authorizedSerialPorts.length
      ? `${authorizedSerialPorts.length} port(uri) USB autorizat(e). Apasa Conecteaza pentru a alege un port nou.`
      : 'Apasa Conecteaza USB ca Chrome/Edge sa afiseze porturile COM disponibile.');
  });
  if (GrblController.isSupported() && navigator.serial?.addEventListener) {
    navigator.serial.addEventListener('connect', refreshSerialPorts);
    navigator.serial.addEventListener('disconnect', refreshSerialPorts);
  }
  refreshSerialPorts();

  const toggleLaserUsbConnection = async (forceNewPort = false) => {
    if (grbl.connected) {
      await grbl.disconnect();
      return;
    }
    const baud = Number($('sel-serial-baud')?.value) || store.state.machine.baudRate || 115200;
    store.state.machine.baudRate = baud;
    const selVal = $('sel-serial-port')?.value;
    const chosenPort = (!forceNewPort && selVal && selVal !== 'new')
      ? authorizedSerialPorts[Number(selVal)] || null
      : null;
    try {
      await grbl.connect(baud, chosenPort);
      store.state.laser.connected = true;
      store.state.laser.state = 'Idle';
      await refreshSerialPorts();
      updateLaserStatusUI();
      showToast('Laser GRBL conectat prin USB!');
    } catch (err) {
      appendConsole('err', err.message);
      showToast(err.message, 5200);
    }
  };

  $('btn-connect').addEventListener('click', () => toggleLaserUsbConnection(false));

  // Make the top-bar status pill directly clickable so Connect USB is always 1 click away!
  $('status-pill')?.addEventListener('click', () => {
    if (store.state.appMode !== 'laser') return;
    if (!uiLayout.showRight) uiLayout.showRight = true;
    if (uiLayout.compactMode) activateCompactTab('laser');
    applyUiLayout();
    if (!grbl.connected) {
      toggleLaserUsbConnection(false);
    }
  });

  $('btn-start-job').addEventListener('click', async () => {
    if (!grbl.connected && !wifiLaser.online) return showToast('Conecteaza laserul (USB sau Wi-Fi SD) mai intai.');
    const res = generateGcode(store.state, { alignTransform: activeAlignTransform });
    if (!res.lines.length) return showToast('Nu exista obiecte active pentru gravare/taiere.');
    if (!grbl.connected && wifiLaser.online) {
      if (!confirm('Trimiti G-code-ul pe cardul SD prin Wi-Fi si PORNESTI gravarea imediat?')) return;
      await wifiLaser.uploadAndRun(res.gcode, store.state.projectName || 'burnstitch_job');
      return;
    }
    try {
      await grbl.streamGcode(res.lines);
    } catch (err) {
      showToast(err.message, 4000);
    }
  });

  $('btn-pause-job').addEventListener('click', async () => {
    if (!grbl.connected && wifiLaser.online) {
      wifiLaser.paused = !wifiLaser.paused;
      await wifiLaser.sendLine(wifiLaser.paused ? '!' : '~');
      updateLaserStatusUI();
      showToast(wifiLaser.paused ? '⏸ Pauza trimisa prin Wi-Fi.' : '▶ Continuare trimisa prin Wi-Fi.');
      return;
    }
    if (grbl.paused) grbl.resumeStream();
    else grbl.pauseStream();
  });

  $('btn-stop-job').addEventListener('click', async () => {
    if (!grbl.connected && wifiLaser.online) {
      wifiLaser.paused = false;
      await wifiLaser.sendLine('\x18');
      updateLaserStatusUI();
      showToast('⏹ STOP de urgenta trimis prin Wi-Fi.');
      return;
    }
    grbl.stopStream();
  });
  $('btn-stop-after-layer')?.addEventListener('click', () => {
    if (!grbl.streaming) return;
    const armed = grbl.setStopAfterLayer(!grbl.stopAfterLayer);
    showToast(armed
      ? '⏭ Laserul se va opri automat dupa ce termina stratul curent.'
      : 'Oprirea dupa strat a fost anulata — lucrarea continua normal.');
  });

  const runFrame = async (hull) => {
    if (!grbl.connected && !wifiLaser.online) return showToast('Conecteaza laserul (USB sau Wi-Fi SD) pentru Framing.');
    const cmds = generateFrameGcode(store.state, { hull });
    if (!cmds.length) return showToast('Nu exista obiecte pe masa.');
    if (hull) {
      const sel = store.getSelectedObjects();
      if (sel.length === 1) {
        showToast(`⬠ Frame pe conturul obiectului selectat („${sel[0].name || sel[0].type}”)...`);
      }
    }
    if (!grbl.connected && wifiLaser.online) {
      await wifiLaser.uploadAndRun(cmds.join('\n') + '\n', '_frame');
      return;
    }
    await grbl.streamGcode(cmds);
  };
  $('btn-frame-box').addEventListener('click', () => runFrame(false));
  $('btn-frame-hull').addEventListener('click', () => runFrame(true));
  $('btn-move-frame-box')?.addEventListener('click', () => runFrame(false));
  $('btn-move-frame-hull')?.addEventListener('click', () => runFrame(true));

  // Frame Laser Beam Toggle + Power Slider (1% - 5%) synced across Laser & Move tabs!
  const syncFrameFireUI = () => {
    const pwr = Math.max(1, Math.min(5, Number(store.state.machine.framePower) || 2.0));
    const on = store.state.machine.frameFire !== false;
    store.state.machine.framePower = pwr;
    for (const [chkId, inpId, lblId] of [
      ['chk-frame-fire', 'inp-frame-power', 'lbl-frame-power'],
      ['chk-move-frame-fire', 'inp-move-frame-power', 'lbl-move-frame-power'],
    ]) {
      if ($(chkId)) $(chkId).checked = on;
      if ($(inpId)) {
        $(inpId).value = String(pwr);
        $(inpId).disabled = !on;
      }
      if ($(lblId)) $(lblId).textContent = on ? `${pwr.toFixed(1)}%` : 'OFF';
    }
  };
  syncFrameFireUI();
  for (const chkId of ['chk-frame-fire', 'chk-move-frame-fire']) {
    $(chkId)?.addEventListener('change', (e) => {
      store.state.machine.frameFire = e.target.checked;
      syncFrameFireUI();
      store.saveMachineSettings();
    });
  }
  for (const inpId of ['inp-frame-power', 'inp-move-frame-power']) {
    $(inpId)?.addEventListener('input', (e) => {
      store.state.machine.framePower = Math.max(1, Math.min(5, Number(e.target.value) || 2.0));
      syncFrameFireUI();
      store.saveMachineSettings();
    });
  }

  // Job Origin & LightBurn-style User Origin (Set Origin / Go to Origin / Clear)
  const updateUserOriginUI = () => {
    const uo = store.state.job.userOrigin || { x: 0, y: 0 };
    const el = $('user-origin-readout');
    if (el) el.textContent = `User Origin: X ${uo.x.toFixed(1)} · Y ${uo.y.toFixed(1)} mm`;
    try { localStorage.setItem('laserburn_user_origin_v1', JSON.stringify(uo)); } catch { /* ignore */ }
  };

  try {
    const savedUo = JSON.parse(localStorage.getItem('laserburn_user_origin_v1') || 'null');
    if (savedUo && Number.isFinite(savedUo.x) && Number.isFinite(savedUo.y)) {
      store.state.job.userOrigin = { x: savedUo.x, y: savedUo.y };
    }
  } catch { /* ignore */ }
  updateUserOriginUI();

  const doSetUserOrigin = () => {
    if (!grbl.connected) {
      showToast(getLang() === 'en'
        ? 'Connect USB laser first to save its current position as User Origin.'
        : 'Conecteaza laserul prin USB pentru a salva pozitia curenta ca Origine (Set Origin).');
      return;
    }
    const x = Math.round(store.state.laser.wpos.x * 100) / 100;
    const y = Math.round(store.state.laser.wpos.y * 100) / 100;
    store.state.job.userOrigin = { x, y };
    store.state.job.startFrom = 'user';
    $('sel-start-from').value = 'user';
    updateUserOriginUI();
    cad.render();
    showToast(getLang() === 'en'
      ? `User Origin set at X${x.toFixed(1)} Y${y.toFixed(1)} mm.`
      : `Origine salvata (Set Origin): X${x.toFixed(1)} Y${y.toFixed(1)} mm.`);
  };

  const doGoToUserOrigin = async () => {
    if (!grbl.connected && !wifiLaser.online) {
      showToast(getLang() === 'en' ? 'Laser is not connected.' : 'Laserul nu este conectat.');
      return;
    }
    const uo = store.state.job.userOrigin || { x: 0, y: 0 };
    const feed = Number($('jog-speed').value) || 3000;
    if (grbl.connected) {
      grbl.goToAbs(uo.x, uo.y, feed);
    } else {
      await wifiLaser.sendLines(['G90', `G0 X${uo.x.toFixed(3)} Y${uo.y.toFixed(3)} F${Math.round(feed)}`]);
    }
    showToast(`Mergi la Origine -> X${uo.x.toFixed(1)} Y${uo.y.toFixed(1)} mm`);
  };

  const doClearUserOrigin = () => {
    store.state.job.userOrigin = { x: 0, y: 0 };
    store.state.job.startFrom = 'current';
    if ($('sel-start-from')) $('sel-start-from').value = 'current';
    updateUserOriginUI();
    cad.render();
    showToast(getLang() === 'en'
      ? 'Origin reset -> back to Current Position (anchored on design).'
      : 'Origine resetata -> revenire la Pozitia Curenta (ancorata pe model).');
  };

  const doOriginFromSelection = () => {
    const sel = store.getSelectedObjects();
    const targets = sel.length
      ? sel
      : store.state.objects.filter(o => {
          const l = store.state.layers[o.layerId];
          return l && !l.isTool && l.show && l.output;
        });
    if (!targets.length) {
      showToast(getLang() === 'en' ? 'No selected or active object on canvas.' : 'Nu exista niciun element selectat sau activ pe masa.');
      return;
    }
    const b = getCombinedBounds(targets);
    const anc = getOriginAnchor(b, store.state.job.jobOrigin || 'bl');
    const outX = Math.round(anc.x * 100) / 100;
    const outY = Math.round((store.state.machine.originCorner === 'top-left'
      ? (store.state.machine.bedHeight - anc.y)
      : anc.y) * 100) / 100;
    store.state.job.userOrigin = { x: outX, y: outY };
    store.state.job.startFrom = 'user';
    if ($('sel-start-from')) $('sel-start-from').value = 'user';
    updateUserOriginUI();
    cad.render();
    showToast(getLang() === 'en'
      ? `Origin set to ${sel.length ? 'selection' : 'design'} (${store.state.job.jobOrigin.toUpperCase()}): X${outX.toFixed(1)} Y${outY.toFixed(1)} mm.`
      : `Origine mutata pe ${sel.length ? 'selectie' : 'model'} (${store.state.job.jobOrigin.toUpperCase()}): X${outX.toFixed(1)} Y${outY.toFixed(1)} mm.`);
  };

  $('btn-laser-set-origin').addEventListener('click', doSetUserOrigin);
  $('btn-laser-go-origin').addEventListener('click', doGoToUserOrigin);
  $('btn-laser-clear-origin').addEventListener('click', doClearUserOrigin);
  $('btn-origin-from-sel')?.addEventListener('click', doOriginFromSelection);

  $('sel-start-from').value = store.state.job.startFrom || 'current';
  $('sel-start-from').addEventListener('change', (e) => {
    store.state.job.startFrom = e.target.value;
    cad.render();
  });
  $('chk-cut-inner').addEventListener('change', (e) => {
    store.state.machine.cutInnerFirst = e.target.checked;
  });
  $('chk-opt-paths').addEventListener('change', (e) => {
    store.state.machine.optimizePaths = e.target.checked;
  });
  document.querySelectorAll('#job-origin-grid button').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#job-origin-grid button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      store.state.job.jobOrigin = btn.dataset.origin;
      cad.render();
    });
  });

  // Move / Jog Controls (synced seamlessly across BOTH Laser tab & Move tab!)
  const syncJogParams = (source) => {
    const stepVal = source === 'laser' ? $('laser-jog-step')?.value : $('jog-step')?.value;
    const speedVal = source === 'laser' ? $('laser-jog-speed')?.value : $('jog-speed')?.value;
    if (stepVal !== undefined) {
      if ($('jog-step')) $('jog-step').value = stepVal;
      if ($('laser-jog-step')) $('laser-jog-step').value = stepVal;
    }
    if (speedVal !== undefined) {
      if ($('jog-speed')) $('jog-speed').value = speedVal;
      if ($('laser-jog-speed')) $('laser-jog-speed').value = speedVal;
    }
  };
  $('jog-step')?.addEventListener('change', () => syncJogParams('move'));
  $('jog-speed')?.addEventListener('change', () => syncJogParams('move'));
  $('laser-jog-step')?.addEventListener('change', () => syncJogParams('laser'));
  $('laser-jog-speed')?.addEventListener('change', () => syncJogParams('laser'));

  document.querySelectorAll('[data-jog]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!grbl.connected && !wifiLaser.online) return showToast('Laserul nu este conectat (USB sau Wi-Fi).');
      const [sx, sy] = btn.dataset.jog.split(',').map(Number);
      const step = Number($('jog-step')?.value || $('laser-jog-step')?.value) || 10;
      const feed = Number($('jog-speed')?.value || $('laser-jog-speed')?.value) || 3000;
      if (grbl.connected) {
        grbl.jog(sx * step, sy * step, feed);
      } else {
        await wifiLaser.sendLine(`$J=G91 G21 X${(sx * step).toFixed(3)} Y${(sy * step).toFixed(3)} F${Math.round(feed)}`);
      }
    });
  });

  const doHomeLaser = async () => {
    if (!grbl.connected && !wifiLaser.online) return showToast('Laserul nu este conectat (USB sau Wi-Fi).');
    if (grbl.connected) grbl.home();
    else {
      await wifiLaser.sendLine('$H');
      showToast('🏠 Home ($H) trimis prin Wi-Fi.');
    }
  };
  const doUnlockLaser = async () => {
    if (!grbl.connected && !wifiLaser.online) return showToast('Laserul nu este conectat (USB sau Wi-Fi).');
    if (grbl.connected) grbl.unlock();
    else {
      await wifiLaser.sendLine('$X');
      showToast('🔓 Unlock ($X) trimis prin Wi-Fi.');
    }
  };
  $('btn-home').addEventListener('click', doHomeLaser);
  $('btn-laser-home')?.addEventListener('click', doHomeLaser);
  $('btn-laser-home-full')?.addEventListener('click', doHomeLaser);
  $('btn-unlock').addEventListener('click', doUnlockLaser);
  $('btn-laser-unlock')?.addEventListener('click', doUnlockLaser);
  $('btn-set-origin').addEventListener('click', doSetUserOrigin);
  $('btn-go-origin').addEventListener('click', doGoToUserOrigin);

  const toggleFireLaser = async () => {
    if (!grbl.connected && !wifiLaser.online) return showToast('Laserul nu este conectat (USB sau Wi-Fi).');
    const next = !store.state.laser.firing;
    const pwr = Math.min(5, Math.max(0.1, Number($('fire-power')?.value) || Number(store.state.machine.framePower) || 2.0));
    if (grbl.connected) {
      await grbl.fireLaser(next, pwr, store.state.machine.sMax);
    } else {
      const sVal = Math.max(1, Math.round((pwr / 100) * (store.state.machine.sMax || 1000)));
      await wifiLaser.sendLines(next ? ['G1 F100', `M3 S${sVal}`] : ['M5']);
    }
    store.state.laser.firing = next;
    $('btn-fire-laser').textContent = next ? t('btn_fire_stop') : t('btn_fire');
    $('btn-fire-laser').className = next ? 'btn danger full' : 'btn warning full';
    if ($('btn-laser-fire-quick')) {
      $('btn-laser-fire-quick').textContent = next ? '⏹ Stop Fire' : '🔥 Fire';
      $('btn-laser-fire-quick').className = next ? 'btn danger' : 'btn warning';
    }
    cad.render();
  };
  $('btn-fire-laser').addEventListener('click', toggleFireLaser);
  $('btn-laser-fire-quick')?.addEventListener('click', toggleFireLaser);

  // Console
  const cmdHistory = [];
  let histIdx = -1;
  $('console-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('console-input');
    const cmd = inp.value.trim();
    if (!cmd) return;
    cmdHistory.push(cmd);
    histIdx = cmdHistory.length;
    if (grbl.connected) grbl.sendLine(cmd);
    else if (wifiLaser.online) await wifiLaser.sendLine(cmd);
    else showToast('Laserul nu este conectat (USB sau Wi-Fi).');
    inp.value = '';
  });
  $('console-input').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && histIdx > 0) {
      e.preventDefault();
      $('console-input').value = cmdHistory[--histIdx];
    } else if (e.key === 'ArrowDown' && histIdx < cmdHistory.length - 1) {
      e.preventDefault();
      $('console-input').value = cmdHistory[++histIdx];
    }
  });
  document.querySelectorAll('[data-cmd]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (grbl.connected) grbl.sendLine(btn.dataset.cmd);
      else if (wifiLaser.online) await wifiLaser.sendLine(btn.dataset.cmd);
      else showToast('Laserul nu este conectat (USB sau Wi-Fi).');
    });
  });
  $('btn-soft-reset').addEventListener('click', () => grbl.stopStream());
  $('btn-clear-console').addEventListener('click', () => { $('console-log').innerHTML = ''; });

  // Drag & Drop File Import on Canvas
  const wrap = $('canvas-wrap');
  const overlay = $('drop-overlay');
  wrap.addEventListener('dragover', (e) => {
    e.preventDefault();
    overlay.classList.remove('hidden');
  });
  wrap.addEventListener('dragleave', (e) => {
    if (!wrap.contains(e.relatedTarget)) overlay.classList.add('hidden');
  });
  wrap.addEventListener('drop', (e) => {
    e.preventDefault();
    overlay.classList.add('hidden');
    if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
  });

  // ---------- LightBurn Design Actions (Cut, Paste in Place, Rotate, Distribute, Boolean, Break Apart, Auto-Join, Lock, Context Menu) ----------
  const copySelection = ({ silent = false } = {}) => {
    const sel = store.getSelectedObjects();
    if (!sel.length) return false;
    store.state.editor.clipboard = sel.map(o => {
      const c = { ...o };
      if (o.subpaths) c.subpaths = o.subpaths.map(sp => ({ closed: sp.closed, points: sp.points.map(p => ({ ...p })) }));
      if (o.emb) c.emb = { ...o.emb };
      if (o.groupIds) c.groupIds = [...o.groupIds];
      delete c._previewCanvas;
      delete c._previewKey;
      delete c.locked;
      return c;
    });
    if (!silent) showToast(getLang() === 'en' ? `Copied ${sel.length} object(s).` : `Copiat ${sel.length} obiect(e).`);
    return true;
  };

  const cutSelection = () => {
    if (!copySelection({ silent: true })) return;
    const deleted = store.deleteSelected();
    cad.render();
    if (deleted > 0) {
      showToast(getLang() === 'en' ? `Cut ${deleted} object(s) (Ctrl+V / Alt+V to paste).` : `Decupat (Cut) ${deleted} obiect(e).`);
    } else {
      showToast(getLang() === 'en' ? 'Selected objects are locked (Ctrl+L to unlock).' : 'Obiectele selectate sunt blocate (Ctrl+L pentru deblocare).');
    }
  };

  const pasteSelection = ({ inPlace = false } = {}) => {
    if (!store.state.editor.clipboard.length) return;
    const dx = inPlace ? 0 : 12;
    const dy = inPlace ? 0 : -12;
    const pasted = store.cloneObjectsWithFreshGroups(store.state.editor.clipboard, dx, dy);
    store.addObjects(pasted);
    cad.render();
    showToast(inPlace
      ? (getLang() === 'en' ? 'Pasted in place (exact position).' : 'Lipit exact pe pozitie (Paste in Place).')
      : (getLang() === 'en' ? `Pasted ${pasted.length} object(s).` : `Lipit ${pasted.length} obiect(e).`));
  };

  const rotateSelectionBy = (deltaDeg) => {
    const sel = store.getSelectedObjects().filter(o => !o.locked);
    if (!sel.length) return;
    store.pushHistory();
    const b = getCombinedBounds(sel);
    const rad = (deltaDeg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    for (const o of sel) {
      const rx = o.cx - b.cx, ry = o.cy - b.cy;
      o.cx = b.cx + rx * cos - ry * sin;
      o.cy = b.cy + rx * sin + ry * cos;
      o.rotation = Math.round((((o.rotation || 0) + deltaDeg) % 360) * 10) / 10;
    }
    store.notify('transform');
    cad.render();
  };

  const distributeSelection = (axis) => {
    const sel = store.getSelectedObjects().filter(o => !o.locked);
    const unitMap = new Map();
    const units = [];
    for (const o of sel) {
      const gid = store.getOutermostGroupId(o);
      if (gid) {
        if (!unitMap.has(gid)) { const u = { objects: [] }; unitMap.set(gid, u); units.push(u); }
        unitMap.get(gid).objects.push(o);
      } else {
        units.push({ objects: [o] });
      }
    }
    if (units.length < 3) {
      showToast(getLang() === 'en'
        ? 'Select at least 3 objects or groups to distribute evenly.'
        : 'Selecteaza cel putin 3 obiecte sau grupuri pentru distribuire egala.');
      return;
    }
    store.pushHistory();
    for (const u of units) u.bounds = getCombinedBounds(u.objects);
    if (axis === 'h') {
      units.sort((a, b) => a.bounds.minX - b.bounds.minX);
      const totalSpan = units[units.length - 1].bounds.maxX - units[0].bounds.minX;
      const sumW = units.reduce((acc, u) => acc + u.bounds.width, 0);
      const gap = (totalSpan - sumW) / (units.length - 1);
      let cursor = units[0].bounds.minX;
      for (const u of units) {
        const dx = cursor - u.bounds.minX;
        for (const o of u.objects) o.cx += dx;
        cursor += u.bounds.width + gap;
      }
    } else {
      units.sort((a, b) => a.bounds.minY - b.bounds.minY);
      const totalSpan = units[units.length - 1].bounds.maxY - units[0].bounds.minY;
      const sumH = units.reduce((acc, u) => acc + u.bounds.height, 0);
      const gap = (totalSpan - sumH) / (units.length - 1);
      let cursor = units[0].bounds.minY;
      for (const u of units) {
        const dy = cursor - u.bounds.minY;
        for (const o of u.objects) o.cy += dy;
        cursor += u.bounds.height + gap;
      }
    }
    store.notify('transform');
    cad.render();
    showToast(axis === 'h' ? 'Distribuit egal pe orizontala.' : 'Distribuit egal pe verticala.');
  };

  const runBooleanOp = (op) => {
    const sel = store.getSelectedObjects().filter(o => o.type !== 'image' && !o.locked);
    if (sel.length < 2) {
      showToast(getLang() === 'en'
        ? 'Select at least 2 closed shapes for Boolean (Weld / Subtract / Intersect).'
        : 'Selecteaza cel putin 2 forme inchise pentru operatii Boolean (Weld / Subtract / Intersect).');
      return;
    }
    // Preserve selection order if possible (first selected = base shape A, remaining = cutters/weld B!)
    const selOrder = store.state.editor.selectedIds
      .map(id => sel.find(o => o.id === id))
      .filter(Boolean);
    const ordered = selOrder.length >= 2 ? selOrder : sel;

    let accPolys = getWorldPolylines(ordered[0]);
    for (let i = 1; i < ordered.length; i++) {
      const nextPolys = getWorldPolylines(ordered[i]);
      accPolys = booleanPolygons(accPolys, nextPolys, op);
    }
    if (!accPolys.length) {
      showToast(getLang() === 'en'
        ? 'Boolean result is empty (make sure shapes overlap and are closed).'
        : 'Rezultat Boolean gol (asigura-te ca formele se suprapun si sunt inchise).');
      return;
    }
    const labels = { union: 'Weld', subtract: 'Subtract', intersect: 'Intersect' };
    const newObj = createPathObjectFromWorldSubpaths(accPolys, {
      name: `${labels[op] || 'Boolean'} (${ordered.length})`,
      layerId: ordered[0].layerId,
    });
    if (!newObj) return;
    if (ordered[0].emb) newObj.emb = { ...ordered[0].emb };

    store.pushHistory();
    const removeSet = new Set(ordered.map(o => o.id));
    store.state.objects = store.state.objects.filter(o => !removeSet.has(o.id));
    store.state.objects.push(newObj);
    store.state.editor.selectedIds = [newObj.id];
    store.notify('objects');
    cad.render();
    showToast(`${labels[op] || op} aplicat cu succes!`);
  };

  const breakApartSelection = () => {
    const sel = store.getSelectedObjects().filter(o => o.type !== 'image' && !o.locked);
    if (!sel.length) return;
    const created = [];
    const replaced = new Set();
    for (const o of sel) {
      const worldPolys = getWorldPolylines(o);
      if (worldPolys.length <= 1) continue;
      replaced.add(o.id);
      worldPolys.forEach((sp, idx) => {
        const part = createPathObjectFromWorldSubpaths([sp], {
          name: `${o.name || 'Parte'} #${idx + 1}`,
          layerId: o.layerId,
        });
        if (part) {
          if (o.emb) part.emb = { ...o.emb };
          created.push(part);
        }
      });
    }
    if (!created.length) {
      showToast(getLang() === 'en'
        ? 'Selected object has only 1 single path (nothing to break apart).'
        : 'Obiectul selectat are un singur contur (nu are sub-trasee de separat).');
      return;
    }
    store.pushHistory();
    store.state.objects = store.state.objects.filter(o => !replaced.has(o.id));
    store.state.objects.push(...created);
    store.state.editor.selectedIds = created.map(c => c.id);
    store.notify('objects');
    cad.render();
    showToast(`Break Apart: separat in ${created.length} obiecte independente.`);
  };

  const autoJoinSelection = () => {
    const sel = store.getSelectedObjects().filter(o => o.type !== 'image' && !o.locked);
    if (!sel.length) return;
    const allPolys = [];
    for (const o of sel) allPolys.push(...getWorldPolylines(o));
    const joined = autoJoinPolylines(allPolys, 0.5);
    if (!joined.length) return;
    const combined = createPathObjectFromWorldSubpaths(joined, {
      name: sel.length === 1 ? (sel[0].name || 'Traseu') : `Joined (${joined.length})`,
      layerId: sel[0].layerId,
    });
    if (!combined) return;
    if (sel[0].emb) combined.emb = { ...sel[0].emb };

    store.pushHistory();
    const removeSet = new Set(sel.map(o => o.id));
    store.state.objects = store.state.objects.filter(o => !removeSet.has(o.id));
    store.state.objects.push(combined);
    store.state.editor.selectedIds = [combined.id];
    store.notify('objects');
    cad.render();
    const closedCount = joined.filter(sp => sp.closed).length;
    showToast(`Auto-Join: ${joined.length} traseu(e) (${closedCount} inchis(e)).`);
  };

  const convertSelectionToPaths = () => {
    const sel = store.getSelectedObjects().filter(o => o.type !== 'image' && o.type !== 'path' && !o.locked);
    if (!sel.length) {
      showToast(getLang() === 'en' ? 'Selected objects are already paths.' : 'Obiectele selectate sunt deja trasee vectoriale.');
      return;
    }
    store.pushHistory();
    const newIds = [];
    for (const o of sel) {
      const idx = store.state.objects.findIndex(x => x.id === o.id);
      const p = convertObjectToEditablePath(o);
      if (idx >= 0 && p) {
        if (o.emb) p.emb = { ...o.emb };
        if (o.groupIds) p.groupIds = [...o.groupIds];
        store.state.objects[idx] = p;
        newIds.push(p.id);
      }
    }
    store.state.editor.selectedIds = newIds;
    store.notify('objects');
    cad.render();
    showToast(`Convertit ${newIds.length} obiect(e) la traseu vectorial editabil.`);
  };

  const doToggleLock = () => {
    const locked = store.toggleLockSelected();
    if (locked === null) return;
    cad.render();
    showToast(locked
      ? (getLang() === 'en' ? 'Locked selected shapes (Ctrl+L to unlock).' : 'Selectie blocata (Ctrl+L pentru deblocare).')
      : (getLang() === 'en' ? 'Unlocked selected shapes.' : 'Selectie deblocata.'));
  };

  const doInvertSelection = () => {
    const curSet = new Set(store.state.editor.selectedIds);
    const inv = store.state.objects
      .filter(o => !curSet.has(o.id) && store.state.layers[o.layerId]?.show)
      .map(o => o.id);
    store.setSelection(inv);
    cad.render();
  };

  const doSelectAllOnActiveLayer = () => {
    const sel = store.getSelectedObjects();
    const lid = sel.length ? sel[0].layerId : store.state.editor.activeLayerId;
    window._bsLayerActions?.selectAllObjectsInLayer(lid);
  };

  $('btn-dist-h')?.addEventListener('click', () => distributeSelection('h'));
  $('btn-dist-v')?.addEventListener('click', () => distributeSelection('v'));
  $('btn-bool-weld')?.addEventListener('click', () => runBooleanOp('union'));
  $('btn-bool-sub')?.addEventListener('click', () => runBooleanOp('subtract'));
  $('btn-bool-int')?.addEventListener('click', () => runBooleanOp('intersect'));
  $('btn-break-apart')?.addEventListener('click', breakApartSelection);
  $('btn-auto-join')?.addEventListener('click', autoJoinSelection);
  $('btn-lock-sel')?.addEventListener('click', doToggleLock);
  $('btn-shortcuts')?.addEventListener('click', () => openModal('modal-shortcuts'));

  // Right-Click LightBurn Context Menu
  const ctxMenu = $('ctx-menu');
  const closeCtxMenu = () => ctxMenu?.classList.add('hidden');
  openCanvasContextMenu = (clientX, clientY) => {
    if (!ctxMenu) return;
    const sel = store.getSelectedObjects();
    const hasSel = sel.length > 0;
    const hasClip = store.state.editor.clipboard.length > 0;
    const hasGroup = sel.some(o => !!store.getOutermostGroupId(o));
    const vecCount = sel.filter(o => o.type !== 'image' && !o.locked).length;

    const enableMap = {
      cut: hasSel, copy: hasSel, paste: hasClip, 'paste-inplace': hasClip, dup: hasSel,
      group: sel.length >= 2, ungroup: hasGroup, lock: hasSel,
      weld: vecCount >= 2, subtract: vecCount >= 2, intersect: vecCount >= 2,
      'break-apart': vecCount >= 1, 'auto-join': vecCount >= 1, 'to-path': vecCount >= 1,
      'rot-ccw': hasSel, 'rot-cw': hasSel, 'flip-h': hasSel, 'flip-v': hasSel,
      'select-layer': store.state.objects.length > 0, delete: hasSel,
    };
    ctxMenu.querySelectorAll('button[data-ctx]').forEach(b => {
      b.disabled = enableMap[b.dataset.ctx] === false;
    });
    ctxMenu.classList.remove('hidden');
    const mw = ctxMenu.offsetWidth || 220;
    const mh = ctxMenu.offsetHeight || 420;
    const left = Math.min(window.innerWidth - mw - 8, Math.max(8, clientX));
    const top = Math.min(window.innerHeight - mh - 8, Math.max(8, clientY));
    ctxMenu.style.left = `${left}px`;
    ctxMenu.style.top = `${top}px`;
  };

  ctxMenu?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-ctx]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.ctx;
    closeCtxMenu();
    if (act === 'cut') cutSelection();
    else if (act === 'copy') copySelection();
    else if (act === 'paste') pasteSelection({ inPlace: false });
    else if (act === 'paste-inplace') pasteSelection({ inPlace: true });
    else if (act === 'dup') duplicateSelection();
    else if (act === 'group') doGroupSelection();
    else if (act === 'ungroup') doUngroupSelection();
    else if (act === 'lock') doToggleLock();
    else if (act === 'weld') runBooleanOp('union');
    else if (act === 'subtract') runBooleanOp('subtract');
    else if (act === 'intersect') runBooleanOp('intersect');
    else if (act === 'break-apart') breakApartSelection();
    else if (act === 'auto-join') autoJoinSelection();
    else if (act === 'to-path') convertSelectionToPaths();
    else if (act === 'rot-ccw') rotateSelectionBy(-90);
    else if (act === 'rot-cw') rotateSelectionBy(90);
    else if (act === 'flip-h') $('btn-flip-h').click();
    else if (act === 'flip-v') $('btn-flip-v').click();
    else if (act === 'select-layer') doSelectAllOnActiveLayer();
    else if (act === 'delete') { store.deleteSelected(); cad.render(); }
  });
  window.addEventListener('mousedown', (e) => {
    if (ctxMenu && !ctxMenu.classList.contains('hidden') && !ctxMenu.contains(e.target)) {
      closeCtxMenu();
    }
  });

  // Global Keyboard Shortcuts (Complete LightBurn Design Parity!)
  window.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const alt = e.altKey;
    const key = e.key.toLowerCase();

    if (e.key === 'Escape') { closeCtxMenu(); window._bsLayerActions?.closeLayerCtxMenu(); }
    if (e.key === 'F1') { e.preventDefault(); openModal('modal-shortcuts'); return; }

    // Always intercept File shortcuts even when focus is inside an input field!
    if (ctrl && e.shiftKey && key === 's') { e.preventDefault(); saveProjectAs(); return; }
    if (ctrl && key === 's') { e.preventDefault(); saveProjectOverwrite(); return; }
    if (ctrl && key === 'o') { e.preventDefault(); openProjectWithHandle(); return; }

    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

    if (e.key === 'Tab') {
      e.preventDefault();
      uiLayout.showRight = !uiLayout.showRight;
      applyUiLayout();
      return;
    }
    if (e.key === 'F2') {
      e.preventDefault();
      $('btn-zen-mode').click();
      return;
    }
    if (e.key === '[') {
      e.preventDefault();
      uiLayout.showLeft = !uiLayout.showLeft;
      applyUiLayout();
      return;
    }

    // Ctrl / Cmd shortcuts
    if (ctrl) {
      if (key === 'z' && !e.shiftKey) { e.preventDefault(); store.undo(); cad.render(); }
      else if (key === 'y' || (e.shiftKey && key === 'z')) { e.preventDefault(); store.redo(); cad.render(); }
      else if (e.shiftKey && key === 'g') { e.preventDefault(); doUngroupSelection(); }
      else if (key === 'g') { e.preventDefault(); doGroupSelection(); }
      else if (key === 'u') { e.preventDefault(); doUngroupSelection(); }
      else if (key === 'l') { e.preventDefault(); doToggleLock(); }
      else if (key === 'd') { e.preventDefault(); duplicateSelection(); }
      else if (key === 'x') { e.preventDefault(); cutSelection(); }
      else if (key === 'c' && e.shiftKey) { e.preventDefault(); $('btn-center-bed').click(); }
      else if (key === 'c') { e.preventDefault(); copySelection(); }
      else if (key === 'v' && e.shiftKey) { e.preventDefault(); pasteSelection({ inPlace: true }); }
      else if (key === 'v') { e.preventDefault(); pasteSelection({ inPlace: false }); }
      else if (key === 'a' && e.shiftKey) { e.preventDefault(); store.setSelection([]); cad.render(); }
      else if (key === 'a') {
        e.preventDefault();
        store.setSelection(store.state.objects.filter(o => store.isObjectVisible(o)).map(o => o.id));
        cad.render();
      }
      else if (key === 'i') { e.preventDefault(); doInvertSelection(); }
      else if (key === 'e') { e.preventDefault(); if (store.state.appMode === 'embroidery') exportEmbroideryFile('jef'); else exportGcode(); }
      else if (e.shiftKey && key === 'p') { e.preventDefault(); convertSelectionToPaths(); }
      else if (e.shiftKey && key === 'h') { e.preventDefault(); $('btn-flip-h').click(); }
      else if (e.shiftKey && key === 'f') { e.preventDefault(); $('btn-flip-v').click(); }
      else if (e.shiftKey && key === 'n') { e.preventDefault(); $('btn-new').click(); }
      return;
    }

    // Alt shortcuts (LightBurn Vector / Boolean / Preview / Paste-in-Place!)
    if (alt) {
      if (key === 'v') { e.preventDefault(); pasteSelection({ inPlace: true }); }
      else if (key === 'w') { e.preventDefault(); runBooleanOp('union'); }
      else if (key === 's') { e.preventDefault(); runBooleanOp('subtract'); }
      else if (key === 'i') { e.preventDefault(); runBooleanOp('intersect'); }
      else if (key === 'b') { e.preventDefault(); breakApartSelection(); }
      else if (key === 'j') { e.preventDefault(); autoJoinSelection(); }
      else if (key === 'p') { e.preventDefault(); $('btn-preview').click(); }
      return;
    }

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (store.state.editor.tool === 'node' && cad.selectedNode) {
        cad.deleteSelectedNode();
      } else {
        const n = store.deleteSelected();
        cad.render();
        if (n === 0 && store.getSelectedObjects().some(o => o.locked)) {
          showToast('Obiect blocat — apasa Ctrl+L pentru a-l debloca.');
        }
      }
      return;
    }

    // LightBurn quick rotate: , (-90° / Shift -15°) and . (+90° / Shift +15°)
    if (e.key === ',' || e.key === '<') { e.preventDefault(); rotateSelectionBy(e.shiftKey ? -15 : -90); return; }
    if (e.key === '.' || e.key === '>') { e.preventDefault(); rotateSelectionBy(e.shiftKey ? 15 : 90); return; }

    if (store.state.editor.tool === 'node') {
      if (key === 's') { cad.smoothSelectedPath(); showToast('Curba netezita.'); return; }
      if (key === 'c') { cad.toggleCloseSelectedPath(); return; }
    }
    if (key === 'v') setTool('select');
    else if (key === 'n') setTool('node');
    else if (key === 'l') setTool('line');
    else if (key === 'r') setTool('rect');
    else if (key === 'e') setTool('ellipse');
    else if (key === 'p') setTool('polygon');
    else if (key === 't') setTool('text');
    else if (key === 'm') setTool('measure');
    else if (key === 'h') setTool('pan');
    else if (key === 'f') cad.fitBed();
  });
}

// ---------- Seed Helpful Starter Design ----------
function loadStarterDemo() {
  const cx = store.state.machine.bedWidth / 2;
  const cy = store.state.machine.bedHeight / 2;
  const builtText = buildVectorText('BURNSTITCH', 14);

  // Mecpow X5 Pro 30W friendly starter layer values
  store.state.layers.C03.order = 0;
  store.state.layers.C03.speed = 4500;
  store.state.layers.C03.maxPower = 20;

  store.state.layers.C00.order = 1;
  store.state.layers.C00.speed = 3500;
  store.state.layers.C00.maxPower = 18;

  store.state.layers.C02.order = 2;
  store.state.layers.C02.speed = 900;
  store.state.layers.C02.maxPower = 85;
  store.state.layers.C02.airAssist = true;

  store.addObjects([
    {
      id: genId('rect'),
      type: 'rect',
      name: 'Contur Taiere (C02)',
      layerId: 'C02',
      cx, cy,
      w: 140, h: 75, rx: 10,
      rotation: 0, flipX: false, flipY: false,
    },
    {
      id: genId('ellipse'),
      type: 'ellipse',
      name: 'Inel Gravare Fill (C03)',
      layerId: 'C03',
      cx: cx - 50, cy,
      w: 20, h: 20,
      rotation: 0, flipX: false, flipY: false,
    },
    {
      id: genId('text'),
      type: 'text',
      name: 'Text Gravare (C00)',
      layerId: 'C00',
      text: 'BURNSTITCH',
      fontSize: 14,
      cx: cx + 12, cy,
      w: builtText.width, h: builtText.height,
      rotation: 0, flipX: false, flipY: false,
    },
  ], false, false);
}

// Keep local server live snapshot updated so Inkscape can Pull the active BurnStitch canvas with 1 click!
let _bsSnapTimer = null;
function scheduleBurnStitchSnapshot() {
  if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  if (_bsSnapTimer) clearTimeout(_bsSnapTimer);
  _bsSnapTimer = setTimeout(async () => {
    _bsSnapTimer = null;
    if (!store.state.objects.length) return;
    try {
      const svg = exportInkscapeSVG(store.state);
      await fetch('/api/burnstitch-snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          svg,
          projectName: store.state.projectName || 'BurnStitch_Design',
        }),
      });
    } catch { /* ignore when offline */ }
  }, 550);
}

// ---------- Bootstrap ----------
store.subscribe((state, event) => {
  renderPalette();
  renderLayersPanel();
  updatePropertiesBar();
  syncFontStudioFromSelection();
  if (state.appMode === 'embroidery') {
    // If user resized a text object directly on canvas with Auto-Adapt ON, update ONLY that object's stitch params!
    if (event === 'transform' && $('chk-emb-autoadapt')?.checked) {
      const sel = store.getSelectedObjects();
      if (sel.length === 1 && sel[0].type === 'text') {
        const layer = state.layers[sel[0].layerId];
        if (layer && !layer.isTool) {
          const cur = resolveObjectEmb(sel[0], layer);
          sel[0].emb = { ...cur, ...computeIdealTextEmbroideryParams(sel[0].h, sel[0].fontId) };
          renderLayersPanel();
        }
      }
    }
    updateEmbroideryStatsUI();
  }
  renderQualityAdvisor();
  if (event === 'tool') setTool(state.editor.tool);
  if (event === 'objects' || event === 'transform' || event === 'layers') {
    scheduleBurnStitchSnapshot();
  }
  cad.render();
});

// ---------- Wi-Fi SD Card Module (Mecpow X5 Pro / MKS DLC32 ESP3D) ----------
function bindWifiSdControls() {
  const WIFI_IP_KEY = 'burnstitch_wifi_ip_v1';
  const ipInput = $('wifi-sd-ip');
  const statusEl = $('wifi-sd-status');
  const filesEl = $('wifi-sd-files');
  if (!ipInput) return;

  try {
    const savedIp = localStorage.getItem(WIFI_IP_KEY);
    if (savedIp) {
      ipInput.value = savedIp;
      if (statusEl) statusEl.textContent = savedIp;
    } else {
      ipInput.value = 'mks_grbl.local';
      if (statusEl) statusEl.textContent = 'mks_grbl.local';
    }
  } catch { /* ignore */ }

  const getIp = () => {
    const v = (ipInput.value || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (v) {
      try { localStorage.setItem(WIFI_IP_KEY, v); } catch { /* ignore */ }
    }
    return v;
  };
  ipInput.addEventListener('change', getIp);

  const setWifiStatus = (text, cls = '') => {
    if (statusEl) {
      statusEl.textContent = text;
      statusEl.className = 'wifi-sd-status' + (cls ? ` ${cls}` : '');
    }
    if (cls === 'online') {
      wifiLaser.online = true;
      wifiLaser.ip = getIp() || 'mks_grbl.local';
      updateLaserStatusUI();
    } else if (cls === 'error') {
      wifiLaser.online = false;
      updateLaserStatusUI();
    }
  };

  const callWifiApi = async (endpoint, payload) => {
    if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      throw new Error('Conexiunea Wi-Fi SD necesita serverul local BurnStitch (http://localhost:8765).');
    }
    const resp = await fetch(`/api/wifi-sd/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (resp.status === 404) {
      throw new Error('Serverul local trebuie repornit o singura data (start.bat) dupa terminarea gravarii curente pentru a activa Wi-Fi SD.');
    }
    const data = await resp.json();
    if (!data.ok && data.error) throw new Error(data.error);
    return data;
  };

  wifiLaser.sendLine = async (cmd) => {
    const ip = getIp() || 'mks_grbl.local';
    try {
      const res = await callWifiApi('command', { ip, cmd });
      setWifiStatus('Online', 'online');
      appendConsole('tx', `[Wi-Fi ${ip}] ${cmd}`);
      if (res.response) appendConsole('rx', `[Wi-Fi] ${res.response}`);
      return true;
    } catch (err) {
      setWifiStatus('Offline', 'error');
      showToast(`Wi-Fi eroare: ${err.message}`, 4000);
      return false;
    }
  };

  wifiLaser.sendLines = async (lines) => {
    for (const line of lines) {
      const ok = await wifiLaser.sendLine(line);
      if (!ok) return false;
      await new Promise(r => setTimeout(r, 60));
    }
    return true;
  };

  wifiLaser.uploadAndRun = async (gcode, fileName = 'burnstitch_job') => {
    const ip = getIp() || 'mks_grbl.local';
    setWifiStatus('Urcare & Start...', '');
    showToast(`📤 Se incarca /${fileName} pe SD (${ip})...`, 3500);
    try {
      const res = await callWifiApi('upload', { ip, fileName, gcode, autoStart: true });
      if (!res.uploaded) {
        setWifiStatus('Eroare SD', 'error');
        showToast(`Eroare upload SD: ${res.response || 'verifica cardul microSD.'}`, 5000);
        return false;
      }
      setWifiStatus('Online', 'online');
      const kb = (res.bytes / 1024).toFixed(1);
      appendConsole('sys', `Wi-Fi SD: incarcat /${res.fileName} (${kb} KB)${res.started ? ' -> PORNIT DE PE SD!' : ''}`);
      showToast(res.started
        ? `🚀 Pornit pe laser prin Wi-Fi SD (/${res.fileName}, ${kb} KB)!`
        : `📤 Incarcat /${res.fileName} (${kb} KB) pe SD.`, 4500);
      return true;
    } catch (err) {
      setWifiStatus('Offline', 'error');
      showToast(err.message, 4500);
      return false;
    }
  };

  // Auto-probe laser on Wi-Fi quietly on startup so all buttons work immediately without USB!
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    setTimeout(async () => {
      if (grbl.connected) return;
      const ip = getIp();
      if (!ip) return;
      try {
        const res = await callWifiApi('test', { ip });
        if (res.ok || res.reachable) {
          setWifiStatus('Online', 'online');
          appendConsole('sys', `📶 Laser Mecpow detectat automat pe Wi-Fi (${res.ip || ip}) — toate comenzile (Home, Jog, Frame, Start) merg fara cablu!`);
        }
      } catch { /* silent on startup */ }
    }, 800);
  }

  $('btn-wifi-test')?.addEventListener('click', async () => {
    const ip = getIp();
    if (!ip) return showToast('Introdu adresa IP a laserului (ex. 192.168.1.150).');
    setWifiStatus('Testare...', '');
    try {
      const res = await callWifiApi('test', { ip });
      if (res.ok || res.reachable) {
        setWifiStatus('Online', 'online');
        appendConsole('sys', `Wi-Fi SD conectat la ${res.ip || ip}${res.response ? `: ${res.response}` : ''}`);
        showToast(`📶 Laser Mecpow gasit pe Wi-Fi (${res.ip || ip})!`, 3500);
      } else {
        setWifiStatus('Offline', 'error');
        showToast(`Nu raspunde la ${ip}. Verifica daca laserul e pornit si pe acelasi Wi-Fi.`, 4000);
      }
    } catch (err) {
      setWifiStatus('Eroare', 'error');
      showToast(err.message, 5000);
    }
  });

  $('btn-wifi-webui')?.addEventListener('click', () => {
    const ip = getIp();
    if (!ip) return showToast('Introdu adresa IP a laserului mai intai.');
    window.open(`http://${ip}`, '_blank', 'noopener');
  });

  const doWifiUpload = async (autoStart) => {
    const ip = getIp();
    if (!ip) return showToast('Introdu adresa IP a laserului mai intai.');
    const result = generateGcode(store.state, { alignTransform: activeAlignTransform });
    const gcode = result?.gcode || loadedExternalGcode?.text || '';
    if (!gcode.trim()) return showToast('Nu exista trasee active de trimis pe cardul SD.');

    const fileName = (store.state.projectName || 'burnstitch_job');
    setWifiStatus(autoStart ? 'Urcare & Start...' : 'Urcare SD...', '');
    showToast(`📤 Se incarca pe cardul SD al laserului (${ip})...`, 4000);
    try {
      const res = await callWifiApi('upload', { ip, fileName, gcode, autoStart });
      if (!res.uploaded) {
        setWifiStatus('Eroare SD', 'error');
        return showToast(`Eroare upload SD: ${res.response || 'verifica daca exista card microSD in laser.'}`, 5000);
      }
      setWifiStatus('Online', 'online');
      const kb = (res.bytes / 1024).toFixed(1);
      appendConsole('sys', `Wi-Fi SD: incarcat /${res.fileName} (${kb} KB)${res.started ? ' -> PORNIT DE PE SD!' : ''}`);
      if (autoStart) {
        showToast(res.started
          ? `🚀 Incarcat /${res.fileName} (${kb} KB) si PORNIT de pe SD! Poti inchide laptopul.`
          : `📤 Incarcat /${res.fileName} (${kb} KB), dar pornirea automata nu a confirmat (${res.response || 'verifica starea laserului'}).`, 6000);
      } else {
        showToast(`✅ Incarcat pe cardul SD: /${res.fileName} (${kb} KB).`, 4500);
      }
    } catch (err) {
      setWifiStatus('Eroare', 'error');
      showToast(err.message, 5000);
    }
  };

  $('btn-wifi-upload')?.addEventListener('click', () => doWifiUpload(false));
  $('btn-wifi-upload-run')?.addEventListener('click', () => {
    if (!confirm('Sigur vrei sa urci G-code-ul pe cardul SD si sa PORNESTI laserul imediat? Asigura-te ca materialul este pozitionat si ochelarii de protectie sunt pusi.')) return;
    doWifiUpload(true);
  });

  const sendWifiCmd = async (cmd, label) => {
    const ip = getIp();
    if (!ip) return showToast('Introdu adresa IP a laserului mai intai.');
    try {
      const res = await callWifiApi('command', { ip, cmd });
      setWifiStatus('Online', 'online');
      appendConsole('tx', `[Wi-Fi ${ip}] ${cmd}`);
      if (res.response) appendConsole('rx', `[Wi-Fi] ${res.response}`);
      showToast(`📶 ${label} trimis prin Wi-Fi.`);
    } catch (err) {
      setWifiStatus('Eroare', 'error');
      showToast(err.message, 4500);
    }
  };

  $('btn-wifi-home')?.addEventListener('click', () => sendWifiCmd('$H', 'Home ($H)'));
  $('btn-wifi-pause')?.addEventListener('click', () => sendWifiCmd('!', 'Pauza'));
  $('btn-wifi-resume')?.addEventListener('click', () => sendWifiCmd('~', 'Continuare'));
  $('btn-wifi-stop')?.addEventListener('click', () => sendWifiCmd('\x18', 'STOP de urgenta'));

  const refreshSdList = async () => {
    const ip = getIp();
    if (!ip) return showToast('Introdu adresa IP a laserului mai intai.');
    try {
      const res = await callWifiApi('list', { ip });
      setWifiStatus('Online', 'online');
      if (!filesEl) return;
      filesEl.classList.remove('hidden');
      filesEl.innerHTML = '';
      if (!res.files || !res.files.length) {
        filesEl.innerHTML = '<div style="font-size:10.5px;color:var(--text-dim);padding:4px;">Cardul SD este gol sau neintrodus.</div>';
        return;
      }
      for (const f of res.files) {
        const row = document.createElement('div');
        row.className = 'wifi-sd-file-row';
        row.innerHTML = `
          <span class="wifi-sd-file-name" title="${f.name}">${f.name}</span>
          <span class="wifi-sd-file-size">${f.size || ''}</span>
          <button type="button" class="mini-btn" data-sd-run="${f.name}" title="Porneste ${f.name} de pe SD">▶</button>
          <button type="button" class="mini-btn danger-mini" data-sd-del="${f.name}" title="Sterge ${f.name} de pe SD">🗑</button>
        `;
        row.querySelector('[data-sd-run]')?.addEventListener('click', () => {
          if (!confirm(`Pornesti gravarea fisierului /${f.name} de pe cardul SD?`)) return;
          sendWifiCmd(`$SD/Run=/${f.name}`, `Start SD /${f.name}`);
        });
        row.querySelector('[data-sd-del]')?.addEventListener('click', async () => {
          if (!confirm(`Stergi fisierul /${f.name} de pe cardul SD?`)) return;
          await sendWifiCmd(`$SD/Delete=/${f.name}`, `Sters /${f.name}`);
          refreshSdList();
        });
        filesEl.appendChild(row);
      }
    } catch (err) {
      setWifiStatus('Eroare', 'error');
      showToast(err.message, 4500);
    }
  };
  $('btn-wifi-list')?.addEventListener('click', refreshSdList);

  // One-time Wi-Fi credential setup over active USB connection (safe: blocked while streaming!)
  $('btn-wifi-setup-usb')?.addEventListener('click', async () => {
    if (!grbl.connected) {
      return showToast('Conecteaza laserul prin cablu USB o singura data pentru a-i seta reteaua Wi-Fi.', 4500);
    }
    if (grbl.streaming) {
      return showToast('⚠️ Asteapta sa se termine gravarea curenta inainte de a configura Wi-Fi-ul!', 4500);
    }
    let detectedSsid = '';
    try {
      if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
        const r = await fetch('/api/wifi-info', { cache: 'no-store' });
        if (r.ok) {
          const j = await r.json();
          if (j?.currentSsid) detectedSsid = j.currentSsid;
        }
      }
    } catch { /* ignore */ }
    const ssid = prompt('Numele retelei Wi-Fi (2.4 GHz, fara 5GHz):', detectedSsid);
    if (!ssid || !ssid.trim()) return;
    const pass = prompt(`Parola pentru reteaua Wi-Fi "${ssid.trim()}":`);
    if (pass === null) return;
    try {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      // MKS DLC32 V2.1 (Mecpow X5 Pro): $53=STA SSID, $54=STA Password, $50=2 (STA mode)
      await grbl.sendLine(`$53=${ssid.trim()}`);
      await wait(250);
      await grbl.sendLine(`$54=${pass}`);
      await wait(250);
      await grbl.sendLine('$50=2');
      await wait(5000);
      await grbl.sendLine('[ESP111]');
      showToast('📶 Wi-Fi configurat ($53/$54/$50=2)! Verifica IP-ul aparut in tabul Log (comanda [ESP111]).', 7500);
    } catch (err) {
      showToast(`Eroare configurare Wi-Fi: ${err.message}`, 4500);
    }
  });
}

loadUiLayout();
bindLayoutControls();
bindLayerEditor();
bindEmbroideryControls();
bindMaterialFilters();
bindPropertiesBar();
bindPrintCut();
bindCameraControls();
bindAllActions();
bindWifiSdControls();
renderMaterialsList();
loadStarterDemo();
renderPalette();
renderLayersPanel();
updatePropertiesBar();
updateLaserStatusUI();
applyUiLayout();
applyLanguage();
setAppMode(store.state.appMode || 'laser', true);
scheduleBurnStitchSnapshot();

appendConsole('sys', 'BurnStitch pregatit (Mecpow X5 Pro 30W/33W & Elna eXpressive 830L). Apasa Tab pentru a ascunde/afisa panoul dreapta.');
