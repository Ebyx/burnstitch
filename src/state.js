// Central state management for BurnStitch
export const APP_VERSION = 'v1.8.0';

export const LAYER_PALETTE = [
  { id: 'C00', name: 'C00 Negru',    color: '#e6edf3', defaultMode: 'line', speed: 600,  power: 80 },
  { id: 'C01', name: 'C01 Albastru', color: '#3b82f6', defaultMode: 'line', speed: 1200, power: 50 },
  { id: 'C02', name: 'C02 Rosu',     color: '#ef4444', defaultMode: 'line', speed: 300,  power: 95 },
  { id: 'C03', name: 'C03 Verde',    color: '#22c55e', defaultMode: 'fill', speed: 3000, power: 35 },
  { id: 'C04', name: 'C04 Portocaliu', color: '#f97316', defaultMode: 'line', speed: 800, power: 70 },
  { id: 'C05', name: 'C05 Mov',      color: '#a855f7', defaultMode: 'fill', speed: 2500, power: 40 },
  { id: 'C06', name: 'C06 Cyan',     color: '#06b6d4', defaultMode: 'line', speed: 1500, power: 45 },
  { id: 'C07', name: 'C07 Magenta',  color: '#ec4899', defaultMode: 'line', speed: 500,  power: 85 },
  { id: 'C08', name: 'C08 Auriu',    color: '#eab308', defaultMode: 'fill', speed: 3500, power: 30 },
  { id: 'C09', name: 'C09 Turcoaz',  color: '#14b8a6', defaultMode: 'line', speed: 1000, power: 60 },
  { id: 'C10', name: 'C10 Maro',     color: '#b45309', defaultMode: 'fill', speed: 2000, power: 50 },
  { id: 'C11', name: 'C11 Roz',      color: '#f472b6', defaultMode: 'line', speed: 900,  power: 65 },
  { id: 'C12', name: 'C12 Lime',     color: '#84cc16', defaultMode: 'line', speed: 1800, power: 35 },
  { id: 'C13', name: 'C13 Indigo',   color: '#6366f1', defaultMode: 'fill', speed: 2800, power: 45 },
  { id: 'C14', name: 'C14 Coral',    color: '#fb7185', defaultMode: 'line', speed: 400,  power: 90 },
  { id: 'C15', name: 'C15 Gri',      color: '#94a3b8', defaultMode: 'image', speed: 3000, power: 60 },
  { id: 'T1',  name: 'T1 Cadru (Fara taiere)', color: '#fbbf24', defaultMode: 'tool', speed: 1000, power: 0, isTool: true },
];

export const MATERIAL_PRESETS = [
  // --- PIELE NATURALA (Mecpow X5 Pro 30W/33W) ---
  { id: 'nat-leather-15-cut', category: 'Piele', name: 'Piele naturala 1–1.5mm — Taiere', mode: 'line', speed: 750, maxPower: 75, minPower: 10, passes: 1, kerf: 0.08, airAssist: true, note: 'Air Assist activat pentru margini curate' },
  { id: 'nat-leather-2-cut',  category: 'Piele', name: 'Piele naturala 2–2.5mm — Taiere', mode: 'line', speed: 450, maxPower: 80, minPower: 10, passes: 1, kerf: 0.10, airAssist: true, note: 'Sau 2 treceri la 800 mm/min pentru zero arsura' },
  { id: 'nat-leather-35-cut', category: 'Piele', name: 'Piele naturala groasa 3–4mm — Taiere', mode: 'line', speed: 300, maxPower: 90, minPower: 10, passes: 2, kerf: 0.10, airAssist: true, note: 'Curea / talpa; 2 treceri curate' },
  { id: 'nat-leather-fill',   category: 'Piele', name: 'Piele naturala — Gravare Fill', mode: 'fill', speed: 4200, maxPower: 18, minPower: 5, passes: 1, lineInterval: 0.10, overscan: 3.0, airAssist: false, note: 'Contrast maro cald fara deformare' },
  { id: 'nat-leather-line',   category: 'Piele', name: 'Piele naturala — Gravare Linie / Contur', mode: 'line', speed: 3500, maxPower: 16, minPower: 5, passes: 1, kerf: 0, airAssist: true },
  { id: 'nat-leather-img',    category: 'Piele', name: 'Piele naturala — Foto Raster (Dither)', mode: 'image', speed: 4500, maxPower: 22, minPower: 0, passes: 1, dpi: 254, dither: 'atkinson', overscan: 3.0, airAssist: true },

  // --- PIELE SINTETICA PU (FARA PVC!) ---
  { id: 'pu-leather-15-cut',  category: 'Piele', name: 'Piele sintetica PU 1–1.5mm — Taiere', mode: 'line', speed: 900, maxPower: 65, minPower: 5, passes: 1, kerf: 0.08, airAssist: true, note: 'DOAR PU (poliuretan) — FARA PVC!' },
  { id: 'pu-leather-2-cut',   category: 'Piele', name: 'Piele sintetica PU 2mm — Taiere', mode: 'line', speed: 600, maxPower: 75, minPower: 5, passes: 1, kerf: 0.08, airAssist: true, note: 'DOAR PU (poliuretan) — FARA PVC!' },
  { id: 'pu-leather-fill',    category: 'Piele', name: 'Piele sintetica PU — Gravare Fill', mode: 'fill', speed: 4800, maxPower: 14, minPower: 3, passes: 1, lineInterval: 0.10, overscan: 3.0, airAssist: false, note: 'Putere redusa ca sa nu topeasca stratul PU' },
  { id: 'pu-leather-line',    category: 'Piele', name: 'Piele sintetica PU — Gravare Linie', mode: 'line', speed: 4000, maxPower: 12, minPower: 3, passes: 1, kerf: 0, airAssist: true, note: 'DOAR PU — FARA PVC!' },

  // --- LEMN & PLACAJ (Mecpow X5 Pro 30W/33W) ---
  { id: 'ply3-cut',  category: 'Lemn', name: 'Placaj 3mm — Taiere (1 pas)', mode: 'line', speed: 900, maxPower: 85, minPower: 10, passes: 1, kerf: 0.08, airAssist: true },
  { id: 'ply5-cut',  category: 'Lemn', name: 'Placaj 5mm — Taiere', mode: 'line', speed: 500, maxPower: 95, minPower: 10, passes: 1, kerf: 0.10, airAssist: true },
  { id: 'ply8-cut',  category: 'Lemn', name: 'Placaj 8–10mm — Taiere', mode: 'line', speed: 220, maxPower: 100, minPower: 10, passes: 2, kerf: 0.12, airAssist: true },
  { id: 'ply-fill',  category: 'Lemn', name: 'Placaj / Lemn — Gravare Fill', mode: 'fill', speed: 4500, maxPower: 20, minPower: 5, passes: 1, lineInterval: 0.10, overscan: 3.0, airAssist: false },
  { id: 'ply-line',  category: 'Lemn', name: 'Placaj / Lemn — Gravare Linie', mode: 'line', speed: 3500, maxPower: 18, minPower: 5, passes: 1, kerf: 0, airAssist: false },
  { id: 'ply-img',   category: 'Lemn', name: 'Lemn — Foto Raster (Dither)', mode: 'image', speed: 4800, maxPower: 28, minPower: 0, passes: 1, dpi: 254, dither: 'floyd', overscan: 3.5, airAssist: false },
  { id: 'mdf3-cut',  category: 'Lemn', name: 'MDF 3mm — Taiere', mode: 'line', speed: 650, maxPower: 90, minPower: 10, passes: 1, kerf: 0.10, airAssist: true },
  { id: 'mdf6-cut',  category: 'Lemn', name: 'MDF 6mm — Taiere', mode: 'line', speed: 300, maxPower: 100, minPower: 10, passes: 2, kerf: 0.12, airAssist: true },

  // --- TEXTILE, TIPARE CROITORIE & HARTIE ---
  { id: 'fabric-cut',    category: 'Textile', name: 'Textil / Bumbac (Tipare) — Taiere', mode: 'line', speed: 2400, maxPower: 28, minPower: 5, passes: 1, kerf: 0.05, airAssist: true },
  { id: 'denim-cut',     category: 'Textile', name: 'Denim / Blugi — Taiere', mode: 'line', speed: 1500, maxPower: 45, minPower: 5, passes: 1, kerf: 0.06, airAssist: true },
  { id: 'denim-fill',    category: 'Textile', name: 'Denim / Blugi — Gravare Fill', mode: 'fill', speed: 5500, maxPower: 15, minPower: 3, passes: 1, lineInterval: 0.12, overscan: 3.0, airAssist: false },
  { id: 'felt-cut',      category: 'Textile', name: 'Fetru 2–3mm — Taiere', mode: 'line', speed: 1600, maxPower: 40, minPower: 5, passes: 1, kerf: 0.08, airAssist: true },
  { id: 'cardboard-cut', category: 'Textile', name: 'Carton tipare 1.5mm — Taiere', mode: 'line', speed: 1800, maxPower: 45, minPower: 5, passes: 1, kerf: 0.06, airAssist: true },
  { id: 'kraft-cut',     category: 'Textile', name: 'Hartie kraft / Carton 300g — Taiere', mode: 'line', speed: 2500, maxPower: 25, minPower: 5, passes: 1, kerf: 0.05, airAssist: true },

  // --- ACRILIC & METAL ---
  { id: 'acrylic3-cut', category: 'Altele', name: 'Acrilic negru / opac 3mm — Taiere', mode: 'line', speed: 420, maxPower: 90, minPower: 10, passes: 1, kerf: 0.10, airAssist: true },
  { id: 'acrylic5-cut', category: 'Altele', name: 'Acrilic negru / opac 5mm — Taiere', mode: 'line', speed: 240, maxPower: 100, minPower: 10, passes: 2, kerf: 0.12, airAssist: true },
  { id: 'alu-eng',      category: 'Altele', name: 'Aluminiu anodizat — Marcare Fill', mode: 'fill', speed: 3500, maxPower: 45, minPower: 10, passes: 1, lineInterval: 0.08, overscan: 2.5, airAssist: false },
  { id: 'steel-eng',    category: 'Altele', name: 'Otel inoxidabil — Marcare', mode: 'fill', speed: 1000, maxPower: 85, minPower: 10, passes: 1, lineInterval: 0.06, overscan: 2.0, airAssist: false },
];

const CUSTOM_MATERIALS_KEY = 'burnstitch_custom_materials_v1';

function readCustomMaterialsStore() {
  try {
    const raw = localStorage.getItem(CUSTOM_MATERIALS_KEY);
    if (!raw) return { overrides: {}, custom: [] };
    const parsed = JSON.parse(raw);
    return {
      overrides: (parsed && typeof parsed.overrides === 'object' && parsed.overrides) ? parsed.overrides : {},
      custom: Array.isArray(parsed?.custom) ? parsed.custom : [],
    };
  } catch {
    return { overrides: {}, custom: [] };
  }
}

function writeCustomMaterialsStore(data) {
  try {
    localStorage.setItem(CUSTOM_MATERIALS_KEY, JSON.stringify(data));
  } catch { /* ignore in Node/private mode */ }
}

export function getEffectiveMaterials() {
  const saved = readCustomMaterialsStore();
  const builtins = MATERIAL_PRESETS.map(base => {
    const ov = saved.overrides[base.id];
    if (!ov) return { ...base, _modified: false, _custom: false };
    return { ...base, ...ov, id: base.id, _modified: true, _custom: false };
  });
  const customs = saved.custom.map(c => ({ ...c, _modified: false, _custom: true }));
  return [...customs, ...builtins];
}

export function saveMaterialOverride(matId, patch) {
  const saved = readCustomMaterialsStore();
  const isBuiltin = MATERIAL_PRESETS.some(m => m.id === matId);
  if (isBuiltin) {
    saved.overrides[matId] = { ...(saved.overrides[matId] || {}), ...patch };
  } else {
    const idx = saved.custom.findIndex(m => m.id === matId);
    if (idx >= 0) saved.custom[idx] = { ...saved.custom[idx], ...patch, id: matId };
    else saved.custom.unshift({ ...patch, id: matId });
  }
  writeCustomMaterialsStore(saved);
}

export function resetMaterialOverride(matId) {
  const saved = readCustomMaterialsStore();
  delete saved.overrides[matId];
  writeCustomMaterialsStore(saved);
}

export function deleteCustomMaterial(matId) {
  const saved = readCustomMaterialsStore();
  saved.custom = saved.custom.filter(m => m.id !== matId);
  writeCustomMaterialsStore(saved);
}

export function createDefaultLayer(paletteItem, order = 0) {
  return {
    id: paletteItem.id,
    name: paletteItem.name,
    color: paletteItem.color,
    isTool: !!paletteItem.isTool,
    output: !paletteItem.isTool,
    show: true,
    order,
    mode: paletteItem.defaultMode || 'line', // 'line' | 'fill' | 'fill+line' | 'image' | 'tool'
    speed: paletteItem.speed ?? 1000,        // mm/min
    maxPower: paletteItem.power ?? 50,       // % (0-100)
    minPower: 0,                             // % (0-100)
    passes: 1,
    zStepPerPass: 0,                         // mm (negative moves down)
    kerf: 0,                                 // mm (+ outward, - inward)
    lineInterval: 0.12,                      // mm (for fill)
    scanAngle: 0,                            // degrees
    crossHatch: false,
    bidirectional: true,
    overscan: 2.5,                           // mm
    airAssist: (paletteItem.defaultMode || 'line') === 'line', // ON for Line/Cut, OFF for Fill/Image
    // Raster / Image settings
    dpi: 254,                                // dots per inch (254 dpi = 0.1mm/px)
    dither: 'floyd',                         // 'floyd' | 'atkinson' | 'jarvis' | 'threshold' | 'grayscale'
    brightness: 0,                           // -100..100
    contrast: 0,                             // -100..100
    gamma: 1.0,                              // 0.2..3.0
    invert: false,
    threshold: 128,                          // 0..255
    // Embroidery settings (preserved independently when switching Laser <-> Embroidery!)
    emb: {
      stitchType: paletteItem.defaultMode === 'fill' ? 'tatami' : 'running', // legacy mirror
      fillType: paletteItem.defaultMode === 'fill' ? 'tatami' : 'none',      // 'none' | 'tatami' | 'applique'
      strokeType: paletteItem.defaultMode === 'fill' ? 'none' : 'running',   // 'none' | 'running' | 'triple' | 'satin'
      strokeWidth: 2.8,                                                      // mm (Satin width & visual stroke thickness)
      strokeLayerId: '',                                                     // '' = same thread color as object's layer
      stitchLength: 2.5,
      density: 0.42,
      satinWidth: 2.8,
      angle: 0,
      pullComp: 0.25,
      underlay: true,
    },
  };
}

let nextObjId = 1;
export function genId(prefix = 'obj') {
  return `${prefix}_${Date.now().toString(36)}_${(nextObjId++).toString(36)}`;
}

export function createInitialState() {
  const layers = {};
  LAYER_PALETTE.forEach((p, idx) => {
    layers[p.id] = createDefaultLayer(p, idx);
  });

  return {
    projectName: 'Proiect Nou',
    appMode: 'laser', // 'laser' | 'embroidery'
    embroidery: {
      machineName: 'Elna eXpressive 830L',
      hoopId: 'SQ20b', // RE36b (200x360), SQ20b (200x200), RE20b (140x200), SQ14b (140x140)
      speedSpm: 700,
    },
    machine: {
      name: 'Mecpow X5 Pro (30W/33W)',
      bedWidth: 600,       // mm (Mecpow X5 Pro working area)
      bedHeight: 600,      // mm
      originCorner: 'bottom-left', // 'bottom-left' | 'top-left'
      sMax: 1000,          // GRBL $30
      laserMode: 'M4',     // 'M4' (dynamic power) | 'M3' (constant power)
      airAssistCmd: 'M7',  // 'M7' (Mecpow X5 Pro / Mist) | 'M8' (Standard GRBL / Flood)
      travelSpeed: 8000,   // mm/min (for time estimation)
      frameFire: true,     // turn on low-power spotting beam while framing
      framePower: 2.0,     // % (1-5% visible spotting beam for 30W/33W diode framing!)
      frameSpeed: 3000,    // mm/min
      firePower: 1.0,      // %
      baudRate: 115200,
      startGcode: 'G21\nG90',
      endGcode: 'M5\nM9\nG0 X0 Y0',
      optimizePaths: true,
      cutInnerFirst: true,
    },
    job: {
      startFrom: 'current',  // 'current' (auto bottom-left of model) | 'user' | 'absolute'
      jobOrigin: 'bl',       // tl, tc, tr, ml, mc, mr, bl, bc, br
      userOrigin: { x: 0, y: 0 },
    },
    editor: {
      tool: 'select',        // 'select' | 'line' | 'rect' | 'ellipse' | 'polygon' | 'text' | 'measure' | 'jog' | 'pan'
      activeLayerId: 'C00',
      selectedIds: [],
      snapToGrid: true,
      gridStep: 5,           // mm
      showGrid: true,
      aspectLock: true,
      polygonSides: 6,
      rectRadius: 0,
      textFont: 'hershey',   // 'hershey' | 'sans' | 'serif' | 'mono'
      textContent: 'LASER',
      textHeight: 20,        // mm
      clipboard: [],
    },
    layers,
    objects: [],
    laser: {
      connected: false,
      state: 'Disconnected', // Idle, Run, Hold, Alarm, Home, Jog, Disconnected
      mpos: { x: 0, y: 0, z: 0 },
      wpos: { x: 0, y: 0, z: 0 },
      feed: 0,
      spindle: 0,
      streaming: false,
      paused: false,
      progress: 0,
      sentLines: 0,
      totalLines: 0,
      firing: false,
      grblSettings: {},
    },
    history: {
      past: [],
      future: [],
      max: 60,
    },
    lastGcode: null,
  };
}

class Store {
  constructor() {
    this.state = createInitialState();
    this.listeners = new Set();
    this._loadMachineSettings();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(event = 'change') {
    for (const fn of this.listeners) {
      try {
        fn(this.state, event);
      } catch (err) {
        console.error('Store listener error:', err);
      }
    }
  }

  _snapshot() {
    // Deep clone serializable objects & layers (preserve image DOM refs cleanly)
    return {
      objects: this.state.objects.map(obj => {
        const clone = { ...obj };
        if (obj.subpaths) {
          clone.subpaths = obj.subpaths.map(sp => ({
            closed: sp.closed,
            points: sp.points.map(p => ({ x: p.x, y: p.y })),
          }));
        }
        if (obj.emb) clone.emb = { ...obj.emb };
        if (obj.groupIds) clone.groupIds = [...obj.groupIds];
        return clone;
      }),
      layers: JSON.parse(JSON.stringify(this.state.layers)),
      selectedIds: [...this.state.editor.selectedIds],
    };
  }

  pushHistory() {
    const snap = this._snapshot();
    this.state.history.past.push(snap);
    if (this.state.history.past.length > this.state.history.max) {
      this.state.history.past.shift();
    }
    this.state.history.future = [];
  }

  undo() {
    if (this.state.history.past.length === 0) return false;
    this.state.history.future.push(this._snapshot());
    const prev = this.state.history.past.pop();
    this.state.objects = prev.objects;
    this.state.layers = prev.layers;
    this.state.editor.selectedIds = prev.selectedIds;
    this.notify('history');
    return true;
  }

  redo() {
    if (this.state.history.future.length === 0) return false;
    this.state.history.past.push(this._snapshot());
    const next = this.state.history.future.pop();
    this.state.objects = next.objects;
    this.state.layers = next.layers;
    this.state.editor.selectedIds = next.selectedIds;
    this.notify('history');
    return true;
  }

  addObject(obj, select = true, recordHistory = true) {
    if (recordHistory) this.pushHistory();
    if (!obj.id) obj.id = genId(obj.type || 'obj');
    if (!obj.layerId) obj.layerId = this.state.editor.activeLayerId;
    this.state.objects.push(obj);
    if (select) {
      this.state.editor.selectedIds = [obj.id];
    }
    this.notify('objects');
    return obj;
  }

  addObjects(objs, select = true, recordHistory = true) {
    if (!objs.length) return [];
    if (recordHistory) this.pushHistory();
    const ids = [];
    for (const obj of objs) {
      if (!obj.id) obj.id = genId(obj.type || 'obj');
      if (!obj.layerId) obj.layerId = this.state.editor.activeLayerId;
      this.state.objects.push(obj);
      ids.push(obj.id);
    }
    if (select) this.state.editor.selectedIds = ids;
    this.notify('objects');
    return objs;
  }

  isObjectVisible(obj) {
    if (!obj) return false;
    const layer = this.state.layers[obj.layerId];
    return !!(layer && layer.show);
  }

  getSelectedObjects() {
    const set = new Set(this.state.editor.selectedIds);
    return this.state.objects.filter(o => set.has(o.id) && this.isObjectVisible(o));
  }

  getOutermostGroupId(obj) {
    return obj?.groupIds?.length ? obj.groupIds[obj.groupIds.length - 1] : null;
  }

  expandGroupSelection(ids) {
    const visibleById = new Map();
    for (const o of this.state.objects) {
      if (this.isObjectVisible(o)) visibleById.set(o.id, o);
    }
    const idSet = new Set();
    const groupSet = new Set();
    for (const id of ids) {
      const o = visibleById.get(id);
      if (!o) continue; // NEVER select objects on hidden layers!
      idSet.add(o.id);
      const gid = this.getOutermostGroupId(o);
      if (gid) groupSet.add(gid);
    }
    if (groupSet.size) {
      for (const o of visibleById.values()) {
        const gid = this.getOutermostGroupId(o);
        if (gid && groupSet.has(gid)) idSet.add(o.id);
      }
    }
    return [...idSet];
  }

  setSelection(ids, { expandGroups = true } = {}) {
    if (expandGroups) {
      this.state.editor.selectedIds = this.expandGroupSelection(ids);
    } else {
      const visibleIds = new Set(this.state.objects.filter(o => this.isObjectVisible(o)).map(o => o.id));
      this.state.editor.selectedIds = [...new Set(ids)].filter(id => visibleIds.has(id));
    }
    this.notify('selection');
  }

  pruneHiddenSelection() {
    const visibleIds = new Set(this.state.objects.filter(o => this.isObjectVisible(o)).map(o => o.id));
    const before = this.state.editor.selectedIds.length;
    this.state.editor.selectedIds = this.state.editor.selectedIds.filter(id => visibleIds.has(id));
    if (this.state.editor.selectedIds.length !== before) {
      this.notify('selection');
    }
  }

  groupSelected() {
    const sel = this.getSelectedObjects();
    if (sel.length < 2) return null;
    // Avoid redundant wrapping if all selected objects already share the exact same single outermost group
    const outerGroups = new Set(sel.map(o => this.getOutermostGroupId(o)));
    if (outerGroups.size === 1 && !outerGroups.has(null)) {
      const onlyGid = [...outerGroups][0];
      const members = this.state.objects.filter(o => this.getOutermostGroupId(o) === onlyGid);
      if (members.length === sel.length) return null;
    }
    this.pushHistory();
    const gid = genId('grp');
    for (const o of sel) {
      if (!Array.isArray(o.groupIds)) o.groupIds = [];
      o.groupIds.push(gid);
    }
    this.notify('objects');
    return gid;
  }

  ungroupSelected() {
    const sel = this.getSelectedObjects();
    const outerGroups = new Set();
    for (const o of sel) {
      const gid = this.getOutermostGroupId(o);
      if (gid) outerGroups.add(gid);
    }
    if (!outerGroups.size) return 0;
    this.pushHistory();
    for (const o of this.state.objects) {
      const gid = this.getOutermostGroupId(o);
      if (gid && outerGroups.has(gid)) {
        o.groupIds.pop();
        if (!o.groupIds.length) delete o.groupIds;
      }
    }
    this.notify('objects');
    return outerGroups.size;
  }

  cloneObjectsWithFreshGroups(objs, dx = 0, dy = 0) {
    const gidMap = new Map();
    const mapGid = (oldGid) => {
      if (!gidMap.has(oldGid)) gidMap.set(oldGid, genId('grp'));
      return gidMap.get(oldGid);
    };
    return objs.map(o => {
      const c = { ...o, id: genId(o.type || 'obj'), cx: o.cx + dx, cy: o.cy + dy };
      if (o.subpaths) {
        c.subpaths = o.subpaths.map(sp => ({
          closed: sp.closed,
          points: sp.points.map(p => ({ x: p.x, y: p.y })),
        }));
      }
      if (o.emb) c.emb = { ...o.emb };
      if (o.groupIds?.length) c.groupIds = o.groupIds.map(mapGid);
      return c;
    });
  }

  deleteSelected() {
    if (!this.state.editor.selectedIds.length) return 0;
    const set = new Set(this.state.editor.selectedIds);
    const deletable = this.state.objects.filter(o => set.has(o.id) && !o.locked);
    if (!deletable.length) return 0;
    this.pushHistory();
    const delSet = new Set(deletable.map(o => o.id));
    this.state.objects = this.state.objects.filter(o => !delSet.has(o.id));
    this.state.editor.selectedIds = this.state.editor.selectedIds.filter(id => !delSet.has(id));
    this.notify('objects');
    return deletable.length;
  }

  toggleLockSelected(forceState = null) {
    const sel = this.getSelectedObjects();
    if (!sel.length) return null;
    this.pushHistory();
    const nextLocked = forceState !== null ? !!forceState : !sel.every(o => o.locked);
    for (const o of sel) {
      if (nextLocked) o.locked = true;
      else delete o.locked;
    }
    this.notify('objects');
    return nextLocked;
  }

  deleteLayerObjects(layerId) {
    const toRemove = this.state.objects.filter(o => o.layerId === layerId);
    if (!toRemove.length) return 0;
    this.pushHistory();
    const removedIds = new Set(toRemove.map(o => o.id));
    this.state.objects = this.state.objects.filter(o => o.layerId !== layerId);
    this.state.editor.selectedIds = this.state.editor.selectedIds.filter(id => !removedIds.has(id));
    // Reset layer settings to clean defaults for that palette color
    const pal = LAYER_PALETTE.find(p => p.id === layerId);
    if (pal && this.state.layers[layerId]) {
      const order = this.state.layers[layerId].order;
      this.state.layers[layerId] = createDefaultLayer(pal, order);
    }
    const remaining = this.getUsedLayers();
    if (this.state.editor.activeLayerId === layerId) {
      this.state.editor.activeLayerId = remaining.length ? remaining[0].id : 'C00';
    }
    this.notify('layers');
    return toRemove.length;
  }

  assignLayerToSelected(layerId) {
    this.state.editor.activeLayerId = layerId;
    const selected = this.getSelectedObjects();
    if (selected.length) {
      this.pushHistory();
      for (const obj of selected) {
        obj.layerId = layerId;
        // If assigning an image to a layer, make sure layer mode supports image
        if (obj.type === 'image' && this.state.layers[layerId] && !this.state.layers[layerId].isTool) {
          this.state.layers[layerId].mode = 'image';
        }
      }
    }
    this.notify('layers');
  }

  getUsedLayers() {
    const usedIds = new Set(this.state.objects.map(o => o.layerId));
    return Object.values(this.state.layers)
      .filter(l => usedIds.has(l.id))
      .sort((a, b) => a.order - b.order);
  }

  saveMachineSettings() {
    try {
      localStorage.setItem('laserburn_machine_v1', JSON.stringify(this.state.machine));
    } catch { /* ignore storage quota errors */ }
  }

  _loadMachineSettings() {
    try {
      const raw = localStorage.getItem('laserburn_machine_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        Object.assign(this.state.machine, parsed);
      }
    } catch { /* ignore */ }
  }

  serializeProject() {
    return JSON.stringify({
      version: 1,
      app: 'BurnStitch',
      projectName: this.state.projectName,
      appMode: this.state.appMode,
      embroidery: this.state.embroidery,
      machine: this.state.machine,
      job: this.state.job,
      layers: this.state.layers,
      objects: this.state.objects.map(o => {
        const copy = { ...o };
        // Remove non-serializable DOM image/canvas caches
        delete copy._imgEl;
        delete copy._previewCanvas;
        delete copy._previewKey;
        return copy;
      }),
    }, null, 2);
  }

  async loadProject(jsonStr) {
    const data = JSON.parse(jsonStr);
    if (!data || !Array.isArray(data.objects)) {
      throw new Error('Fisier proiect .lburn invalid.');
    }
    this.pushHistory();
    this.state.projectName = data.projectName || 'Proiect';
    if (data.appMode === 'laser' || data.appMode === 'embroidery') this.state.appMode = data.appMode;
    if (data.embroidery) Object.assign(this.state.embroidery, data.embroidery);
    if (data.machine) Object.assign(this.state.machine, data.machine);
    if (data.job) Object.assign(this.state.job, data.job);
    if (data.layers) {
      for (const [id, layer] of Object.entries(data.layers)) {
        if (this.state.layers[id]) {
          Object.assign(this.state.layers[id], layer);
        } else {
          this.state.layers[id] = layer;
        }
      }
    }
    const loadedObjects = [];
    for (const obj of data.objects) {
      if (obj.type === 'image' && obj.dataUrl) {
        const img = new Image();
        await new Promise((res, rej) => {
          img.onload = res;
          img.onerror = rej;
          img.src = obj.dataUrl;
        });
        obj._imgEl = img;
      }
      loadedObjects.push(obj);
    }
    this.state.objects = loadedObjects;
    this.state.editor.selectedIds = [];
    this.notify('project');
  }
}

export const store = new Store();
