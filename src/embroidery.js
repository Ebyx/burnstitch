// Embroidery Digitizing Engine & Native Binary Exporters (.JEF for Elna eXpressive 830L / Janome, and .DST Tajima)
import {
  getWorldPolylines,
  getCombinedBounds,
  offsetPolyline,
  generateFillHatch,
  optimizePathOrder,
  dist,
  rotatePoint,
  DEG2RAD,
} from './geometry.js';

// Official Elna eXpressive 830L Hoops
export const ELNA_830L_HOOPS = [
  { id: 'RE36b', name: 'RE36b (200×360 mm — Giant)',  width: 200, height: 360, jefCode: 4 },
  { id: 'SQ20b', name: 'SQ20b (200×200 mm — Mare)',   width: 200, height: 200, jefCode: 4 },
  { id: 'RE20b', name: 'RE20b (140×200 mm — Mediu)',  width: 140, height: 200, jefCode: 2 },
  { id: 'SQ14b', name: 'SQ14b (140×140 mm — Mic)',    width: 140, height: 140, jefCode: 0 },
];

// Official Janome / Elna JEF Thread Palette (subset of standard indices -> RGB for nearest-color matching)
const JEF_THREAD_PALETTE = [
  { code: 1,  rgb: [0, 0, 0] },       // Black
  { code: 2,  rgb: [255, 255, 255] }, // White
  { code: 10, rgb: [220, 38, 38] },   // Vermilion / Red
  { code: 12, rgb: [234, 179, 8] },   // Sunflower / Gold
  { code: 14, rgb: [37, 99, 235] },   // Royal Blue
  { code: 15, rgb: [6, 182, 212] },   // Cyan / Sky
  { code: 19, rgb: [250, 204, 21] },  // Yellow
  { code: 20, rgb: [22, 163, 74] },   // Green
  { code: 22, rgb: [249, 115, 22] },  // Orange
  { code: 25, rgb: [147, 51, 234] },  // Purple
  { code: 28, rgb: [236, 72, 153] },  // Magenta
  { code: 31, rgb: [244, 114, 182] }, // Pink
  { code: 37, rgb: [146, 64, 14] },   // Brown
  { code: 44, rgb: [148, 163, 184] }, // Gray / Silver
  { code: 51, rgb: [20, 184, 166] },  // Teal
  { code: 55, rgb: [132, 204, 22] },  // Lime
  { code: 60, rgb: [99, 102, 241] },  // Indigo
  { code: 64, rgb: [251, 113, 133] }, // Coral
];

export function hexToJefColorCode(hex) {
  if (!hex || !hex.startsWith('#') || hex.length < 7) return 1;
  // Map light C00 display white (#e6edf3) to Black thread (code 1) by default
  if (hex.toLowerCase() === '#e6edf3') return 1;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  let best = 1, bestD = Infinity;
  for (const p of JEF_THREAD_PALETTE) {
    const d = (r - p.rgb[0]) ** 2 + (g - p.rgb[1]) ** 2 + (b - p.rgb[2]) ** 2;
    if (d < bestD) { bestD = d; best = p.code; }
  }
  return best;
}

export function jefCodeToHex(code) {
  const found = JEF_THREAD_PALETTE.find(p => p.code === code);
  if (!found) return '#38bdf8';
  const [r, g, b] = found.rgb;
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

// ---------- Stitch Primitive Generators ----------

/**
 * Samples a polyline into evenly spaced stitch points of max length stitchLenMm.
 */
function samplePolylineStitches(sp, stitchLenMm = 2.5) {
  const pts = sp.points;
  if (!pts || pts.length < 2) return [];
  const step = Math.max(0.5, Math.min(8.0, Number(stitchLenMm) || 2.5));
  const out = [{ x: pts[0].x, y: pts[0].y }];
  const count = sp.closed ? pts.length : pts.length - 1;

  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const d = dist(a, b);
    if (d < 0.05) continue;
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

/**
 * Adds short tie-in / tie-off lock stitches so threads never unravel.
 */
function addLockStitches(points) {
  if (points.length < 2) return points;
  const p0 = points[0], p1 = points[1];
  const d0 = dist(p0, p1) || 1;
  const lk = Math.min(0.8, d0 * 0.4);
  const startLock = [
    p0,
    { x: p0.x + ((p1.x - p0.x) / d0) * lk, y: p0.y + ((p1.y - p0.y) / d0) * lk },
    p0,
  ];
  const pe = points[points.length - 1], pp = points[points.length - 2];
  const de = dist(pe, pp) || 1;
  const lke = Math.min(0.8, de * 0.4);
  const endLock = [
    { x: pe.x + ((pp.x - pe.x) / de) * lke, y: pe.y + ((pp.y - pe.y) / de) * lke },
    pe,
  ];
  return [...startLock, ...points.slice(1), ...endLock];
}

/**
 * Generates Running Stitch or Triple (Bean) Stitch along a polyline.
 */
function generateRunningStitches(sp, { stitchLength = 2.5, triple = false, lock = true } = {}) {
  const base = samplePolylineStitches(sp, stitchLength);
  if (base.length < 2) return [];
  if (!triple) return lock ? addLockStitches(base) : base;

  // Triple / Bean stitch: forward -> back -> forward on every step
  const out = [base[0]];
  for (let i = 1; i < base.length; i++) {
    out.push(base[i], base[i - 1], base[i]);
  }
  return lock ? addLockStitches(out) : out;
}

/**
 * Generates Satin Border (Cordon / Zig-Zag) along any polyline with optional center/edge underlay.
 */
function generateSatinBorderStitches(sp, { widthMm = 3.2, densityMm = 0.4, underlay = true } = {}) {
  const halfW = Math.max(0.5, Math.min(6.0, (Number(widthMm) || 3.2) / 2));
  const step = Math.max(0.25, Math.min(2.0, Number(densityMm) || 0.4));

  const sampled = samplePolylineStitches(sp, step);
  if (sampled.length < 2) return [];

  const result = [];

  // Optional center-walk + zigzag underlay for crisp, raised satin column
  if (underlay) {
    const walk = samplePolylineStitches(sp, 2.8);
    if (walk.length >= 2) result.push(...walk);
  }

  // Compute smooth normals along sampled spine and alternate left/right rail
  const n = sampled.length;
  for (let i = 0; i < n; i++) {
    const prev = sampled[Math.max(0, i - 1)];
    const next = sampled[Math.min(n - 1, i + 1)];
    let dx = next.x - prev.x;
    let dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    // Perpendicular unit normal
    const nx = -dy / len;
    const ny = dx / len;

    const side = (i % 2 === 0) ? 1 : -1;
    result.push({
      x: sampled[i].x + nx * halfW * side,
      y: sampled[i].y + ny * halfW * side,
    });
  }

  return addLockStitches(result);
}

/**
 * Generates Tatami Fill with 4-row brick stagger (prevents grooves/splits),
 * optional pull compensation, and optional perpendicular Tatami underlay!
 */
function generateTatamiFillRuns(polylines, {
  densityMm = 0.42,
  stitchLength = 4.0,
  angleDeg = 0,
  pullCompMm = 0.25,
  underlay = true,
} = {}) {
  const closedPolys = polylines.filter(sp => sp.closed && sp.points.length >= 3);
  if (!closedPolys.length) return [];

  // Apply pull compensation by slightly expanding closed outlines
  const compPolys = pullCompMm > 0.01
    ? closedPolys.map(sp => offsetPolyline(sp, pullCompMm))
    : closedPolys;

  const runs = []; // Array of stitch point arrays (each run connected smoothly or separated by short jump)

  // 1. Optional perpendicular sparse underlay (stabilizes fabric against puckering)
  if (underlay) {
    const ulSegs = generateFillHatch(closedPolys, {
      lineInterval: Math.max(1.8, densityMm * 5),
      scanAngle: (angleDeg + 90) % 180,
      crossHatch: false,
      bidirectional: true,
      overscan: 0,
    });
    let ulRun = [];
    for (const seg of ulSegs) {
      const pts = samplePolylineStitches({ closed: false, points: [seg.a, seg.b] }, Math.max(3.0, stitchLength));
      if (ulRun.length && dist(ulRun[ulRun.length - 1], pts[0]) > 8.0) {
        runs.push(ulRun);
        ulRun = [];
      }
      ulRun.push(...pts);
    }
    if (ulRun.length >= 2) runs.push(ulRun);
  }

  // 2. Main Tatami dense fill with 4-row brick stagger
  const hatchSegs = generateFillHatch(compPolys, {
    lineInterval: Math.max(0.25, Math.min(2.0, Number(densityMm) || 0.42)),
    scanAngle: angleDeg,
    crossHatch: false,
    bidirectional: true,
    overscan: 0,
  });

  const sLen = Math.max(1.5, Math.min(7.5, Number(stitchLength) || 4.0));
  const staggerPattern = [0.0, 0.35, 0.70, 0.18];
  let curRun = [];

  hatchSegs.forEach((seg, rowIdx) => {
    const segD = dist(seg.a, seg.b);
    if (segD < 0.2) return;

    const ux = (seg.b.x - seg.a.x) / segD;
    const uy = (seg.b.y - seg.a.y) / segD;
    const offset = staggerPattern[rowIdx % staggerPattern.length] * sLen;

    const rowPts = [seg.a];
    for (let t = (offset > 0.3 ? offset : sLen); t < segD - 0.3; t += sLen) {
      rowPts.push({ x: seg.a.x + ux * t, y: seg.a.y + uy * t });
    }
    rowPts.push(seg.b);

    // Connect adjacent scanlines directly when close (< 4mm), else start a new jumped run
    if (curRun.length && dist(curRun[curRun.length - 1], rowPts[0]) > 4.5) {
      runs.push(addLockStitches(curRun));
      curRun = [];
    }
    curRun.push(...rowPts);
  });

  if (curRun.length >= 2) runs.push(addLockStitches(curRun));
  return runs;
}

/**
 * Resolves effective embroidery settings for a single object, merging its per-object
 * override (`obj.emb`) over its layer's default (`layer.emb`), with full backward
 * compatibility for legacy `stitchType` / `satinWidth` fields.
 */
export function resolveObjectEmb(obj, layer) {
  const lEmb = layer?.emb || {};
  const oEmb = obj?.emb || null;
  const hasExplicitObjFillStroke = oEmb && (oEmb.fillType !== undefined || oEmb.strokeType !== undefined);
  const hasExplicitLayerFillStroke = lEmb.fillType !== undefined || lEmb.strokeType !== undefined;

  const deriveFromLegacy = (st) => {
    if (st === 'tatami') return { fillType: 'tatami', strokeType: 'none' };
    if (st === 'applique') return { fillType: 'applique', strokeType: 'satin' };
    if (st === 'satin') return { fillType: 'none', strokeType: 'satin' };
    if (st === 'triple') return { fillType: 'none', strokeType: 'triple' };
    if (st === 'none') return { fillType: 'none', strokeType: 'none' };
    return { fillType: 'none', strokeType: 'running' };
  };

  let fillType, strokeType;
  if (hasExplicitObjFillStroke) {
    const fallback = oEmb.stitchType
      ? deriveFromLegacy(oEmb.stitchType)
      : (hasExplicitLayerFillStroke
        ? { fillType: lEmb.fillType || 'none', strokeType: lEmb.strokeType || 'none' }
        : deriveFromLegacy(lEmb.stitchType || (layer?.mode === 'fill' || layer?.mode === 'fill+line' ? 'tatami' : 'running')));
    fillType = oEmb.fillType !== undefined ? oEmb.fillType : fallback.fillType;
    strokeType = oEmb.strokeType !== undefined ? oEmb.strokeType : fallback.strokeType;
  } else if (oEmb && oEmb.stitchType) {
    ({ fillType, strokeType } = deriveFromLegacy(oEmb.stitchType));
  } else if (hasExplicitLayerFillStroke) {
    // Respect legacy test/code mutation where layer.emb.stitchType was changed directly without updating fillType/strokeType
    const expectedLegacy = lEmb.fillType === 'applique'
      ? 'applique'
      : (lEmb.fillType === 'tatami' && lEmb.strokeType === 'none'
        ? 'tatami'
        : (lEmb.fillType === 'none' ? (lEmb.strokeType || 'running') : null));
    if (lEmb.stitchType && expectedLegacy && lEmb.stitchType !== expectedLegacy) {
      ({ fillType, strokeType } = deriveFromLegacy(lEmb.stitchType));
    } else {
      fillType = lEmb.fillType || 'none';
      strokeType = lEmb.strokeType || 'none';
    }
  } else {
    const legacy = lEmb.stitchType || (layer?.mode === 'fill' || layer?.mode === 'fill+line' ? 'tatami' : 'running');
    ({ fillType, strokeType } = deriveFromLegacy(legacy));
  }

  // Appliqué always finishes with a satin cover border (or user-picked stroke if non-none)
  if (fillType === 'applique' && strokeType === 'none') strokeType = 'satin';

  const strokeWidth = Number(
    oEmb?.strokeWidth ?? oEmb?.satinWidth ?? lEmb.strokeWidth ?? lEmb.satinWidth ?? 2.8
  ) || 2.8;
  const strokeLayerId = (oEmb && oEmb.strokeLayerId !== undefined)
    ? oEmb.strokeLayerId
    : (lEmb.strokeLayerId || '');
  const stitchLength = Number(oEmb?.stitchLength ?? lEmb.stitchLength ?? 2.5) || 2.5;
  const density = Number(oEmb?.density ?? lEmb.density ?? 0.42) || 0.42;
  const angle = Number(oEmb?.angle ?? lEmb.angle ?? 0) || 0;
  const pullComp = Number(oEmb?.pullComp ?? lEmb.pullComp ?? 0.25);
  const underlay = (oEmb && oEmb.underlay !== undefined) ? !!oEmb.underlay : (lEmb.underlay !== false);

  const stitchType = fillType === 'applique'
    ? 'applique'
    : (fillType === 'tatami' ? 'tatami' : (strokeType !== 'none' ? strokeType : 'none'));

  return {
    fillType,
    strokeType,
    strokeWidth,
    satinWidth: strokeWidth,
    strokeLayerId,
    stitchType,
    stitchLength,
    density,
    angle,
    pullComp: isNaN(pullComp) ? 0.25 : pullComp,
    underlay,
  };
}

export function formatEmbSummary(emb) {
  if (!emb) return 'RUNNING';
  if (emb.fillType === 'applique') return 'APPLIQUÉ';
  const parts = [];
  if (emb.fillType && emb.fillType !== 'none') parts.push(emb.fillType.toUpperCase());
  if (emb.strokeType && emb.strokeType !== 'none') parts.push(emb.strokeType.toUpperCase());
  return parts.length ? parts.join('+') : 'FARA';
}

/**
 * Generates the complete Embroidery Stitch Plan from the current workspace state.
 * Supports per-object independent fill (Tatami / Appliqué) & stroke (Running / Triple / Satin)
 * with configurable stroke width and optional contrasting border thread color!
 * All coordinates are automatically centered around (0,0) in mm (standard machine hoop center!).
 */
export function generateEmbroideryPlan(state) {
  const { layers, objects, embroidery } = state;
  const hoop = ELNA_830L_HOOPS.find(h => h.id === embroidery.hoopId) || ELNA_830L_HOOPS[1];

  const activeObjects = objects.filter(o => {
    const l = layers[o.layerId];
    return l && !l.isTool && l.output && l.show && o.type !== 'image';
  });

  if (!activeObjects.length) {
    return {
      hoop,
      colors: [],
      stitches: [],
      stats: { stitchCount: 0, jumpCount: 0, colorCount: 0, threadLengthM: 0, estimatedSec: 0, widthMm: 0, heightMm: 0, fitsHoop: true },
    };
  }

  const bounds = getCombinedBounds(activeObjects);
  const cx = bounds.cx;
  const cy = bounds.cy;

  const stitches = []; // { x, y, type: 'stitch'|'jump'|'color', colorIdx, colorHex }
  const colors = [];   // { hex, jefCode, name }
  let curPos = { x: 0, y: 0 };
  let totalStitchDist = 0;
  let stitchCount = 0;
  let jumpCount = 0;
  let lastColorKey = null;
  let lastColorIdx = -1;

  const appendRun = (pts, colorIdx, colorHex) => {
    if (!pts || pts.length < 2) return;
    // Jump from curPos to run start if > 0.5 mm away
    const first = { x: pts[0].x - cx, y: pts[0].y - cy };
    if (stitches.length === 0 || dist(curPos, first) > 0.5) {
      stitches.push({ x: first.x, y: first.y, type: 'jump', colorIdx, colorHex });
      jumpCount++;
      curPos = first;
    }
    stitches.push({ x: first.x, y: first.y, type: 'stitch', colorIdx, colorHex });
    stitchCount++;

    for (let i = 1; i < pts.length; i++) {
      const p = { x: pts[i].x - cx, y: pts[i].y - cy };
      const d = dist(curPos, p);
      if (d < 0.08) continue;
      // Split any accidental long segment > 12mm into intermediate stitches
      if (d > 11.5) {
        const steps = Math.ceil(d / 6.0);
        for (let k = 1; k <= steps; k++) {
          const sp = {
            x: curPos.x + ((p.x - curPos.x) * k) / steps,
            y: curPos.y + ((p.y - curPos.y) * k) / steps,
          };
          stitches.push({ x: sp.x, y: sp.y, type: 'stitch', colorIdx, colorHex });
          stitchCount++;
        }
      } else {
        stitches.push({ x: p.x, y: p.y, type: 'stitch', colorIdx, colorHex });
        stitchCount++;
      }
      totalStitchDist += d;
      curPos = p;
    }
  };

  const ensureColorStop = (hex, label, forceNewStop = false) => {
    const key = `${hex.toLowerCase()}`;
    if (!forceNewStop && lastColorKey === key && lastColorIdx >= 0) {
      return lastColorIdx;
    }
    const colorIdx = colors.length;
    colors.push({ hex, jefCode: hexToJefColorCode(hex), name: label });
    if (colorIdx > 0) {
      stitches.push({ x: curPos.x, y: curPos.y, type: 'color', colorIdx, colorHex: hex });
    }
    lastColorKey = key;
    lastColorIdx = colorIdx;
    return colorIdx;
  };

  const emitStrokeRuns = (worldPolys, emb, colorIdx, colorHex) => {
    if (emb.strokeType === 'satin') {
      for (const sp of worldPolys) {
        appendRun(generateSatinBorderStitches(sp, {
          widthMm: emb.strokeWidth,
          densityMm: emb.density,
          underlay: emb.underlay,
        }), colorIdx, colorHex);
      }
    } else if (emb.strokeType === 'triple') {
      for (const sp of worldPolys) {
        appendRun(generateRunningStitches(sp, { stitchLength: emb.stitchLength, triple: true }), colorIdx, colorHex);
      }
    } else if (emb.strokeType === 'running') {
      for (const sp of worldPolys) {
        appendRun(generateRunningStitches(sp, { stitchLength: emb.stitchLength, triple: false }), colorIdx, colorHex);
      }
    }
  };

  // Build per-object stitch items ordered by layer order:
  // Phase 0: Interior fills & Appliqué (so fills always sit cleanly underneath borders)
  // Phase 1: Contrasting/top strokes (strokes that use a different color than fill, or stand-alone strokes)
  const usedLayers = Object.values(layers)
    .filter(l => !l.isTool && l.output && l.show)
    .sort((a, b) => a.order - b.order);

  const deferredBorders = []; // { strokeLayer, worldPolys, emb }

  for (const layer of usedLayers) {
    const layerObjs = activeObjects.filter(o => o.layerId === layer.id);
    if (!layerObjs.length) continue;

    for (const o of layerObjs) {
      const worldPolys = optimizePathOrder(getWorldPolylines(o), { cutInnerFirst: false, optimizeTravel: true });
      if (!worldPolys.length) continue;
      const emb = resolveObjectEmb(o, layer);
      const strokeLayer = (emb.strokeLayerId && layers[emb.strokeLayerId] && !layers[emb.strokeLayerId].isTool)
        ? layers[emb.strokeLayerId]
        : layer;

      if (emb.fillType === 'applique') {
        // 3-Step Appliqué Workflow (forces distinct color stops so Elna 830L pauses for fabric placement & trimming)
        const c1 = ensureColorStop('#38bdf8', `${layer.id} Placement`, true);
        for (const sp of worldPolys) {
          appendRun(generateRunningStitches(sp, { stitchLength: 3.0, lock: true }), c1, '#38bdf8');
        }
        const c2 = ensureColorStop('#f97316', `${layer.id} Tack-Down`, true);
        for (const sp of worldPolys) {
          appendRun(generateRunningStitches(sp, { stitchLength: 2.2, lock: true }), c2, '#f97316');
        }
        const c3 = ensureColorStop(strokeLayer.color, `${strokeLayer.id} Appliqué Cover`, true);
        emitStrokeRuns(worldPolys, emb, c3, strokeLayer.color);
        continue;
      }

      // 1. Interior Fill (Tatami)
      if (emb.fillType === 'tatami') {
        const cIdx = ensureColorStop(layer.color, layer.name);
        const runs = generateTatamiFillRuns(worldPolys, {
          densityMm: emb.density,
          stitchLength: Math.max(2.5, emb.stitchLength + 1.2),
          angleDeg: emb.angle,
          pullCompMm: emb.pullComp,
          underlay: emb.underlay,
        });
        for (const r of runs) appendRun(r, cIdx, layer.color);
        // Open polylines (e.g. single-line Hershey font) can't Tatami-fill; stitch as running if no stroke set
        if (emb.strokeType === 'none') {
          for (const sp of worldPolys) {
            if (!sp.closed) appendRun(generateRunningStitches(sp, { stitchLength: emb.stitchLength }), cIdx, layer.color);
          }
        }
      }

      // 2. Contour / Stroke (Running, Triple, or Satin)
      if (emb.strokeType !== 'none') {
        if (strokeLayer.id === layer.id) {
          // Same thread color -> stitch border right after its fill with zero extra color change!
          const cIdx = ensureColorStop(layer.color, layer.name);
          emitStrokeRuns(worldPolys, emb, cIdx, layer.color);
        } else {
          // Contrasting border color -> defer until after fills so border sits cleanly on top
          deferredBorders.push({ strokeLayer, worldPolys, emb });
        }
      }
    }
  }

  // Group deferred contrasting borders by stroke layer order to minimize color stops
  deferredBorders.sort((a, b) => a.strokeLayer.order - b.strokeLayer.order);
  for (const item of deferredBorders) {
    const cIdx = ensureColorStop(item.strokeLayer.color, `${item.strokeLayer.name} (Contur)`);
    emitStrokeRuns(item.worldPolys, item.emb, cIdx, item.strokeLayer.color);
  }

  // Compute exact centered stitch bounds
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of stitches) {
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.y > maxY) maxY = s.y;
  }
  const widthMm = isFinite(minX) ? (maxX - minX) : 0;
  const heightMm = isFinite(minY) ? (maxY - minY) : 0;
  const fitsHoop = widthMm <= hoop.width + 0.5 && heightMm <= hoop.height + 0.5;
  const spm = Math.max(300, Number(embroidery.speedSpm) || 700);
  const estimatedSec = (stitchCount / spm) * 60 + Math.max(0, colors.length - 1) * 35;

  return {
    hoop,
    colors,
    stitches,
    bounds: { minX: isFinite(minX) ? minX : 0, maxX: isFinite(maxX) ? maxX : 0, minY: isFinite(minY) ? minY : 0, maxY: isFinite(maxY) ? maxY : 0 },
    stats: {
      stitchCount,
      jumpCount,
      colorCount: colors.length,
      threadLengthM: (totalStitchDist * 1.35) / 1000, // accounts for top+bobbin loop thickness
      estimatedSec,
      widthMm,
      heightMm,
      fitsHoop,
    },
  };
}

// ---------- Native Janome / Elna .JEF Binary Encoder ----------
export function encodeJEF(plan) {
  const colors = plan.colors.length ? plan.colors : [{ jefCode: 1 }];
  const stitchBytes = [];

  let cx = 0, cy = 0; // current position in 0.1mm integers

  const emitJump = (dx, dy) => {
    while (dx !== 0 || dy !== 0) {
      const sx = Math.max(-127, Math.min(127, dx));
      const sy = Math.max(-127, Math.min(127, dy));
      stitchBytes.push(0x80, 0x02, sx & 0xff, sy & 0xff);
      dx -= sx;
      dy -= sy;
    }
  };

  const emitStitch = (dx, dy) => {
    while (Math.abs(dx) > 127 || Math.abs(dy) > 127) {
      const sx = Math.max(-127, Math.min(127, dx));
      const sy = Math.max(-127, Math.min(127, dy));
      stitchBytes.push(0x80, 0x02, sx & 0xff, sy & 0xff);
      dx -= sx;
      dy -= sy;
    }
    // Never emit 0x80 (-128) as a normal stitch X delta
    stitchBytes.push(dx & 0xff, dy & 0xff);
  };

  for (const s of plan.stitches) {
    const tx = Math.round(s.x * 10);
    const ty = Math.round(s.y * 10);
    const dx = tx - cx;
    const dy = ty - cy;

    if (s.type === 'color') {
      stitchBytes.push(0x80, 0x01, 0x00, 0x00);
    } else if (s.type === 'jump') {
      if (dx !== 0 || dy !== 0) emitJump(dx, dy);
    } else {
      emitStitch(dx, dy);
    }
    cx = tx;
    cy = ty;
  }

  // JEF End-of-Design command
  stitchBytes.push(0x80, 0x10);

  const colorCount = colors.length;
  const stitchOffset = 116 + colorCount * 8;
  const pointCount = Math.floor(stitchBytes.length / 2);
  const totalBytes = stitchOffset + stitchBytes.length;

  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // Header 0..3: stitch data offset
  view.setInt32(0, stitchOffset, true);
  // Header 4..7: flags (0x14 = 20 standard)
  view.setInt32(4, 20, true);

  // Header 8..23: YYYYMMDDHHMMSS00 ASCII timestamp
  const now = new Date();
  const pad2 = n => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}00`;
  for (let i = 0; i < 16; i++) u8[8 + i] = stamp.charCodeAt(i);

  // Header 24..27: color count, 28..31: 2-byte point record count, 32..35: hoop code
  view.setInt32(24, colorCount, true);
  view.setInt32(28, pointCount, true);
  view.setInt32(32, plan.hoop?.jefCode ?? 4, true);

  // Header 36..51: Design extents from center (0.1mm positive distances)
  const left = Math.max(0, Math.round(-plan.bounds.minX * 10));
  const top = Math.max(0, Math.round(plan.bounds.maxY * 10));
  const right = Math.max(0, Math.round(plan.bounds.maxX * 10));
  const bottom = Math.max(0, Math.round(-plan.bounds.minY * 10));
  view.setInt32(36, left, true);
  view.setInt32(40, top, true);
  view.setInt32(44, right, true);
  view.setInt32(48, bottom, true);

  // Header 52..115: Standard Janome hoop margin slots (110x110, 50x50, 140x200, 126x110)
  const stdHoops = [[550, 550], [250, 250], [700, 1000], [630, 550]];
  let off = 52;
  for (const [hw, hh] of stdHoops) {
    if (left <= hw && right <= hw && top <= hh && bottom <= hh) {
      view.setInt32(off, hw - left, true);
      view.setInt32(off + 4, hh - top, true);
      view.setInt32(off + 8, hw - right, true);
      view.setInt32(off + 12, hh - bottom, true);
    } else {
      view.setInt32(off, -1, true);
      view.setInt32(off + 4, -1, true);
      view.setInt32(off + 8, -1, true);
      view.setInt32(off + 12, -1, true);
    }
    off += 16;
  }

  // Thread color table (offset 116)
  for (let i = 0; i < colorCount; i++) {
    view.setInt32(116 + i * 4, colors[i].jefCode || 1, true);
  }
  // Thread type table (0x0D for each color)
  const typeOff = 116 + colorCount * 4;
  for (let i = 0; i < colorCount; i++) {
    view.setInt32(typeOff + i * 4, 0x0d, true);
  }

  // Copy stitch records
  u8.set(stitchBytes, stitchOffset);
  return u8;
}

/**
 * Decodes a Janome/Elna .JEF binary file back into stitch records for preview/verification.
 */
export function decodeJEF(arrayBuffer) {
  const u8 = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.byteLength < 120) throw new Error('Fisier .JEF invalid.');

  const stitchOffset = view.getInt32(0, true);
  const colorCount = view.getInt32(24, true);
  const hoopCode = view.getInt32(32, true);

  const colors = [];
  for (let i = 0; i < colorCount; i++) {
    const code = view.getInt32(116 + i * 4, true);
    colors.push({ jefCode: code, hex: jefCodeToHex(code) });
  }

  const stitches = [];
  let x = 0, y = 0, colorIdx = 0;
  let i = stitchOffset;
  const s8 = (b) => (b > 127 ? b - 256 : b);

  while (i + 1 < u8.length) {
    const b0 = u8[i++];
    const b1 = u8[i++];
    if (b0 === 0x80) {
      if (b1 === 0x10) break; // END
      if (b1 === 0x01) {
        // Color change (consumes 2 padding bytes 0x00 0x00)
        if (i + 1 < u8.length) i += 2;
        colorIdx = Math.min(colors.length - 1, colorIdx + 1);
        stitches.push({ x: x / 10, y: y / 10, type: 'color', colorIdx, colorHex: colors[colorIdx]?.hex || '#38bdf8' });
        continue;
      }
      if (b1 === 0x02 && i + 1 < u8.length) {
        const dx = s8(u8[i++]);
        const dy = s8(u8[i++]);
        x += dx; y += dy;
        stitches.push({ x: x / 10, y: y / 10, type: 'jump', colorIdx, colorHex: colors[colorIdx]?.hex || '#38bdf8' });
        continue;
      }
    } else {
      x += s8(b0);
      y += s8(b1);
      stitches.push({ x: x / 10, y: y / 10, type: 'stitch', colorIdx, colorHex: colors[colorIdx]?.hex || '#38bdf8' });
    }
  }

  return { colorCount, hoopCode, colors, stitches };
}

// ---------- Tajima .DST Binary Encoder (Universal Backup Format) ----------
function encodeDstTriplet(dx, dy, jump, colorChange) {
  let b0 = 0, b1 = 0, b2 = 0x03;
  if (dx >= 41)  { b2 |= 0x04; dx -= 81; }
  if (dx <= -41) { b2 |= 0x08; dx += 81; }
  if (dx >= 14)  { b1 |= 0x04; dx -= 27; }
  if (dx <= -14) { b1 |= 0x08; dx += 27; }
  if (dx >= 5)   { b0 |= 0x04; dx -= 9; }
  if (dx <= -5)  { b0 |= 0x08; dx += 9; }
  if (dx >= 2)   { b1 |= 0x01; dx -= 3; }
  if (dx <= -2)  { b1 |= 0x02; dx += 3; }
  if (dx >= 1)   { b0 |= 0x01; dx -= 1; }
  if (dx <= -1)  { b0 |= 0x02; dx += 1; }

  if (dy >= 41)  { b2 |= 0x20; dy -= 81; }
  if (dy <= -41) { b2 |= 0x10; dy += 81; }
  if (dy >= 14)  { b1 |= 0x20; dy -= 27; }
  if (dy <= -14) { b1 |= 0x10; dy += 27; }
  if (dy >= 5)   { b0 |= 0x20; dy -= 9; }
  if (dy <= -5)  { b0 |= 0x10; dy += 9; }
  if (dy >= 2)   { b1 |= 0x80; dy -= 3; }
  if (dy <= -2)  { b1 |= 0x40; dy += 3; }
  if (dy >= 1)   { b0 |= 0x80; dy -= 1; }
  if (dy <= -1)  { b0 |= 0x40; dy += 1; }

  if (colorChange) b2 |= 0xC3;
  else if (jump) b2 |= 0x83;
  return [b0, b1, b2];
}

export function encodeDST(plan, designName = 'LASERBRODERY') {
  const records = [];
  let cx = 0, cy = 0;

  for (const s of plan.stitches) {
    const tx = Math.round(s.x * 10);
    const ty = Math.round(s.y * 10);
    let dx = tx - cx;
    let dy = ty - cy;

    if (s.type === 'color') {
      records.push(...encodeDstTriplet(0, 0, false, true));
      continue;
    }
    const isJump = s.type === 'jump';
    while (Math.abs(dx) > 121 || Math.abs(dy) > 121) {
      const sx = Math.max(-121, Math.min(121, dx));
      const sy = Math.max(-121, Math.min(121, dy));
      records.push(...encodeDstTriplet(sx, sy, true, false));
      dx -= sx; dy -= sy;
    }
    records.push(...encodeDstTriplet(dx, dy, isJump, false));
    cx = tx; cy = ty;
  }
  // DST End-of-File marker
  records.push(0x00, 0x00, 0xF3);

  const label = String(designName || 'DESIGN').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 16).padEnd(16, ' ');
  const stCount = String(Math.floor(records.length / 3)).padStart(7, ' ');
  const coCount = String(Math.max(0, plan.colors.length - 1)).padStart(3, ' ');
  const px = String(Math.round(Math.max(0, plan.bounds.maxX) * 10)).padStart(5, ' ');
  const mx = String(Math.round(Math.max(0, -plan.bounds.minX) * 10)).padStart(5, ' ');
  const py = String(Math.round(Math.max(0, plan.bounds.maxY) * 10)).padStart(5, ' ');
  const my = String(Math.round(Math.max(0, -plan.bounds.minY) * 10)).padStart(5, ' ');

  const headerStr = [
    `LA:${label}`,
    `ST:${stCount}`,
    `CO:${coCount}`,
    `+X:${px}`,
    `-X:${mx}`,
    `+Y:${py}`,
    `-Y:${my}`,
    `AX:+    0`,
    `AY:+    0`,
    `MX:+    0`,
    `MY:+    0`,
    `PD:******`,
  ].join('\r') + '\r\x1A';

  const headerBytes = new Uint8Array(512).fill(0x20);
  for (let i = 0; i < Math.min(512, headerStr.length); i++) {
    headerBytes[i] = headerStr.charCodeAt(i);
  }

  const out = new Uint8Array(512 + records.length);
  out.set(headerBytes, 0);
  out.set(records, 512);
  return out;
}
