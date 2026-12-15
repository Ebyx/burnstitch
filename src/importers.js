// Importers: SVG (full paths/transforms/units), DXF (with bulge arcs & B-splines), and Raster Images (with Dithering)
import { LAYER_PALETTE } from './state.js';
import { createPathObjectFromWorldSubpaths, getWorldPolylines } from './geometry.js';

// ---------- Color Matching to LightBurn Layer Palette ----------
function parseHexOrRgb(str) {
  if (!str || str === 'none' || str === 'transparent') return null;
  str = str.trim().toLowerCase();
  const named = {
    black: [0,0,0], white: [255,255,255], red: [255,0,0], blue: [0,0,255],
    green: [0,128,0], lime: [0,255,0], orange: [255,165,0], purple: [128,0,128],
    cyan: [0,255,255], magenta: [255,0,255], yellow: [255,255,0], gray: [128,128,128],
  };
  if (named[str]) return named[str];
  if (str.startsWith('#')) {
    const hex = str.slice(1);
    if (hex.length === 3) {
      return [parseInt(hex[0]+hex[0],16), parseInt(hex[1]+hex[1],16), parseInt(hex[2]+hex[2],16)];
    }
    if (hex.length >= 6) {
      return [parseInt(hex.slice(0,2),16), parseInt(hex.slice(2,4),16), parseInt(hex.slice(4,6),16)];
    }
  }
  const m = str.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (m) return [+m[1], +m[2], +m[3]];
  return null;
}

function matchLayerColor(rgb) {
  if (!rgb) return 'C00';
  // Near-black or near-white -> C00
  if ((rgb[0] < 40 && rgb[1] < 40 && rgb[2] < 40) || (rgb[0] > 230 && rgb[1] > 230 && rgb[2] > 230)) {
    return 'C00';
  }
  let bestId = 'C00';
  let bestDist = Infinity;
  for (const p of LAYER_PALETTE) {
    if (p.isTool || p.id === 'C00') continue;
    const prgb = parseHexOrRgb(p.color);
    if (!prgb) continue;
    const d = (rgb[0]-prgb[0])**2 + (rgb[1]-prgb[1])**2 + (rgb[2]-prgb[2])**2;
    if (d < bestDist) {
      bestDist = d;
      bestId = p.id;
    }
  }
  return bestId;
}

// ---------- 2D Affine Matrix Helpers [a, b, c, d, e, f] ----------
const MAT_ID = [1, 0, 0, 1, 0, 0];

function matMul(m1, m2) {
  return [
    m1[0]*m2[0] + m1[2]*m2[1],
    m1[1]*m2[0] + m1[3]*m2[1],
    m1[0]*m2[2] + m1[2]*m2[3],
    m1[1]*m2[2] + m1[3]*m2[3],
    m1[0]*m2[4] + m1[2]*m2[5] + m1[4],
    m1[1]*m2[4] + m1[3]*m2[5] + m1[5],
  ];
}

function matApply(m, x, y) {
  return { x: m[0]*x + m[2]*y + m[4], y: m[1]*x + m[3]*y + m[5] };
}

function parseSvgTransform(str) {
  if (!str) return MAT_ID;
  let m = MAT_ID;
  const regex = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]+)\)/gi;
  let match;
  while ((match = regex.exec(str)) !== null) {
    const fn = match[1].toLowerCase();
    const args = match[2].trim().split(/[\s,]+/).map(Number);
    let t = MAT_ID;
    if (fn === 'matrix' && args.length >= 6) {
      t = args.slice(0, 6);
    } else if (fn === 'translate') {
      t = [1, 0, 0, 1, args[0] || 0, args[1] || 0];
    } else if (fn === 'scale') {
      const sx = args[0] ?? 1;
      const sy = args[1] ?? sx;
      t = [sx, 0, 0, sy, 0, 0];
    } else if (fn === 'rotate') {
      const a = (args[0] || 0) * Math.PI / 180;
      const c = Math.cos(a), s = Math.sin(a);
      if (args.length >= 3) {
        const cx = args[1], cy = args[2];
        t = matMul(matMul([1,0,0,1,cx,cy], [c,s,-s,c,0,0]), [1,0,0,1,-cx,-cy]);
      } else {
        t = [c, s, -s, c, 0, 0];
      }
    } else if (fn === 'skewx') {
      t = [1, 0, Math.tan((args[0] || 0) * Math.PI / 180), 1, 0, 0];
    } else if (fn === 'skewy') {
      t = [1, Math.tan((args[0] || 0) * Math.PI / 180), 0, 1, 0, 0];
    }
    m = matMul(m, t);
  }
  return m;
}

function parseSvgLengthMm(val, fallback = null) {
  if (!val) return fallback;
  const m = String(val).trim().match(/^([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z%]*)$/i);
  if (!m) return fallback;
  const num = parseFloat(m[1]);
  const unit = (m[2] || 'px').toLowerCase();
  if (unit === 'mm') return num;
  if (unit === 'cm') return num * 10;
  if (unit === 'in') return num * 25.4;
  if (unit === 'pt') return num * (25.4 / 72);
  if (unit === 'pc') return num * (25.4 / 6);
  if (unit === 'px' || unit === '') return num * (25.4 / 96);
  return fallback;
}

// ---------- SVG Path Parser (Full Spec M/L/H/V/C/S/Q/T/A/Z) ----------
function sampleCubic(x0, y0, x1, y1, x2, y2, x3, y3, steps = 16) {
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, mt = 1 - t;
    pts.push({
      x: mt*mt*mt*x0 + 3*mt*mt*t*x1 + 3*mt*t*t*x2 + t*t*t*x3,
      y: mt*mt*mt*y0 + 3*mt*mt*t*y1 + 3*mt*t*t*y2 + t*t*t*y3,
    });
  }
  return pts;
}

function sampleQuad(x0, y0, x1, y1, x2, y2, steps = 12) {
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, mt = 1 - t;
    pts.push({
      x: mt*mt*x0 + 2*mt*t*x1 + t*t*x2,
      y: mt*mt*y0 + 2*mt*t*y1 + t*t*y2,
    });
  }
  return pts;
}

function sampleSvgArc(x1, y1, rx, ry, phiDeg, largeArc, sweep, x2, y2) {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) return [];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx < 1e-6 || ry < 1e-6) return [{ x: x2, y: y2 }];

  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) / 2, dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  let rx2 = rx * rx, ry2 = ry * ry;
  const x1p2 = x1p * x1p, y1p2 = y1p * y1p;
  const lambda = x1p2 / rx2 + y1p2 / ry2;
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s; ry *= s;
    rx2 = rx * rx; ry2 = ry * ry;
  }

  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
  const den = rx2 * y1p2 + ry2 * x1p2;
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(den > 1e-12 ? num / den : 0);
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const angle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    let a = Math.acos(Math.max(-1, Math.min(1, dot / (len || 1))));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };

  const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

  const steps = Math.max(8, Math.ceil((Math.abs(dTheta) / (Math.PI * 2)) * 48));
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const t = theta1 + (dTheta * i) / steps;
    const ct = Math.cos(t), st = Math.sin(t);
    pts.push({
      x: cosPhi * rx * ct - sinPhi * ry * st + cx,
      y: sinPhi * rx * ct + cosPhi * ry * st + cy,
    });
  }
  return pts;
}

function parseSvgPathData(d) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const subpaths = [];
  let curPts = null;
  let cx = 0, cy = 0, sx = 0, sy = 0;
  let lastCmd = '', lastCtrlX = 0, lastCtrlY = 0;
  let i = 0;
  const nextNum = () => parseFloat(tokens[i++]);
  const isCmd = t => /^[a-zA-Z]$/.test(t);

  let cmd = '';
  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++];
    } else if (!cmd) {
      i++;
      continue;
    }

    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();

    if (C === 'M') {
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      if (curPts && curPts.points.length >= 2) subpaths.push(curPts);
      curPts = { points: [{ x, y }], closed: false };
      cx = sx = x; cy = sy = y;
      lastCmd = C;
      cmd = rel ? 'l' : 'L';
    } else if (C === 'L') {
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push({ x, y });
      cx = x; cy = y;
      lastCmd = C;
    } else if (C === 'H') {
      const x = nextNum() + (rel ? cx : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push({ x, y: cy });
      cx = x;
      lastCmd = C;
    } else if (C === 'V') {
      const y = nextNum() + (rel ? cy : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push({ x: cx, y });
      cy = y;
      lastCmd = C;
    } else if (C === 'C') {
      const x1 = nextNum() + (rel ? cx : 0), y1 = nextNum() + (rel ? cy : 0);
      const x2 = nextNum() + (rel ? cx : 0), y2 = nextNum() + (rel ? cy : 0);
      const x = nextNum() + (rel ? cx : 0), y = nextNum() + (rel ? cy : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push(...sampleCubic(cx, cy, x1, y1, x2, y2, x, y, 16));
      lastCtrlX = x2; lastCtrlY = y2;
      cx = x; cy = y;
      lastCmd = C;
    } else if (C === 'S') {
      const x1 = (lastCmd === 'C' || lastCmd === 'S') ? 2 * cx - lastCtrlX : cx;
      const y1 = (lastCmd === 'C' || lastCmd === 'S') ? 2 * cy - lastCtrlY : cy;
      const x2 = nextNum() + (rel ? cx : 0), y2 = nextNum() + (rel ? cy : 0);
      const x = nextNum() + (rel ? cx : 0), y = nextNum() + (rel ? cy : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push(...sampleCubic(cx, cy, x1, y1, x2, y2, x, y, 16));
      lastCtrlX = x2; lastCtrlY = y2;
      cx = x; cy = y;
      lastCmd = C;
    } else if (C === 'Q') {
      const x1 = nextNum() + (rel ? cx : 0), y1 = nextNum() + (rel ? cy : 0);
      const x = nextNum() + (rel ? cx : 0), y = nextNum() + (rel ? cy : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push(...sampleQuad(cx, cy, x1, y1, x, y, 12));
      lastCtrlX = x1; lastCtrlY = y1;
      cx = x; cy = y;
      lastCmd = C;
    } else if (C === 'T') {
      const x1 = (lastCmd === 'Q' || lastCmd === 'T') ? 2 * cx - lastCtrlX : cx;
      const y1 = (lastCmd === 'Q' || lastCmd === 'T') ? 2 * cy - lastCtrlY : cy;
      const x = nextNum() + (rel ? cx : 0), y = nextNum() + (rel ? cy : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push(...sampleQuad(cx, cy, x1, y1, x, y, 12));
      lastCtrlX = x1; lastCtrlY = y1;
      cx = x; cy = y;
      lastCmd = C;
    } else if (C === 'A') {
      const rx = nextNum(), ry = nextNum(), rot = nextNum();
      const laf = nextNum(), sf = nextNum();
      const x = nextNum() + (rel ? cx : 0), y = nextNum() + (rel ? cy : 0);
      if (!curPts) curPts = { points: [{ x: cx, y: cy }], closed: false };
      curPts.points.push(...sampleSvgArc(cx, cy, rx, ry, rot, laf !== 0, sf !== 0, x, y));
      cx = x; cy = y;
      lastCmd = C;
    } else if (C === 'Z') {
      if (curPts) {
        curPts.closed = true;
        if (curPts.points.length >= 2) subpaths.push(curPts);
        curPts = null;
      }
      cx = sx; cy = sy;
      lastCmd = C;
      cmd = '';
    } else {
      break;
    }
  }
  if (curPts && curPts.points.length >= 2) subpaths.push(curPts);
  return subpaths;
}

export function importSVG(svgText, { bedWidth = 400, bedHeight = 400, fileName = 'SVG' } = {}) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const svg = doc.querySelector('svg');
  if (!svg) throw new Error('Fisierul SVG nu este valid.');

  const vbAttr = svg.getAttribute('viewBox');
  let vb = null;
  if (vbAttr) {
    const nums = vbAttr.trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
      vb = { x: nums[0], y: nums[1], w: nums[2], h: nums[3] };
    }
  }

  const widthMm = parseSvgLengthMm(svg.getAttribute('width'), vb ? vb.w * (25.4 / 96) : 100);
  const heightMm = parseSvgLengthMm(svg.getAttribute('height'), vb ? vb.h * (25.4 / 96) : 100);

  // Build root scale matrix from SVG user units to mm
  let rootMat = MAT_ID;
  if (vb) {
    const sx = widthMm / vb.w;
    const sy = heightMm / vb.h;
    rootMat = [sx, 0, 0, sy, -vb.x * sx, -vb.y * sy];
  } else {
    const pxToMm = 25.4 / 96;
    rootMat = [pxToMm, 0, 0, pxToMm, 0, 0];
  }

  // Group subpaths by matched layerId so each color imports onto its own layer
  const byLayer = new Map();
  const addSubpaths = (layerId, sps, mat) => {
    if (!sps.length) return;
    if (!byLayer.has(layerId)) byLayer.set(layerId, []);
    const arr = byLayer.get(layerId);
    for (const sp of sps) {
      arr.push({
        closed: sp.closed,
        points: sp.points.map(p => matApply(mat, p.x, p.y)),
      });
    }
  };

  function getStrokeLayer(el, inheritedColor) {
    const style = el.getAttribute('style') || '';
    const strokeStyle = (style.match(/stroke\s*:\s*([^;]+)/i) || [])[1];
    const fillStyle = (style.match(/fill\s*:\s*([^;]+)/i) || [])[1];
    const stroke = strokeStyle || el.getAttribute('stroke');
    const fill = fillStyle || el.getAttribute('fill');
    const rgb = parseHexOrRgb(stroke) || parseHexOrRgb(fill) || inheritedColor;
    return { rgb, layerId: matchLayerColor(rgb) };
  }

  function walk(node, parentMat, parentRgb) {
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (tag === 'defs' || tag === 'clippath' || tag === 'mask' || tag === 'style' || tag === 'metadata') return;

    const localMat = parseSvgTransform(node.getAttribute('transform'));
    const mat = matMul(parentMat, localMat);
    const { rgb, layerId } = getStrokeLayer(node, parentRgb);

    if (tag === 'path') {
      const d = node.getAttribute('d');
      if (d) addSubpaths(layerId, parseSvgPathData(d), mat);
    } else if (tag === 'rect') {
      const x = parseFloat(node.getAttribute('x') || 0);
      const y = parseFloat(node.getAttribute('y') || 0);
      const w = parseFloat(node.getAttribute('width') || 0);
      const h = parseFloat(node.getAttribute('height') || 0);
      if (w > 0 && h > 0) {
        addSubpaths(layerId, [{
          closed: true,
          points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
        }], mat);
      }
    } else if (tag === 'circle') {
      const cx = parseFloat(node.getAttribute('cx') || 0);
      const cy = parseFloat(node.getAttribute('cy') || 0);
      const r = parseFloat(node.getAttribute('r') || 0);
      if (r > 0) {
        const pts = [];
        for (let i = 0; i < 64; i++) {
          const a = (i / 64) * Math.PI * 2;
          pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
        }
        addSubpaths(layerId, [{ closed: true, points: pts }], mat);
      }
    } else if (tag === 'ellipse') {
      const cx = parseFloat(node.getAttribute('cx') || 0);
      const cy = parseFloat(node.getAttribute('cy') || 0);
      const rx = parseFloat(node.getAttribute('rx') || 0);
      const ry = parseFloat(node.getAttribute('ry') || 0);
      if (rx > 0 && ry > 0) {
        const pts = [];
        for (let i = 0; i < 64; i++) {
          const a = (i / 64) * Math.PI * 2;
          pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
        }
        addSubpaths(layerId, [{ closed: true, points: pts }], mat);
      }
    } else if (tag === 'line') {
      const x1 = parseFloat(node.getAttribute('x1') || 0);
      const y1 = parseFloat(node.getAttribute('y1') || 0);
      const x2 = parseFloat(node.getAttribute('x2') || 0);
      const y2 = parseFloat(node.getAttribute('y2') || 0);
      addSubpaths(layerId, [{ closed: false, points: [{ x: x1, y: y1 }, { x: x2, y: y2 }] }], mat);
    } else if (tag === 'polyline' || tag === 'polygon') {
      const nums = (node.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        pts.push({ x: nums[i], y: nums[i + 1] });
      }
      if (pts.length >= 2) {
        addSubpaths(layerId, [{ closed: tag === 'polygon', points: pts }], mat);
      }
    }

    for (const child of node.children) {
      walk(child, mat, rgb);
    }
  }

  walk(svg, rootMat, null);

  // Flip Y (SVG is Y-down, LaserBurn/GRBL is Y-up) and center nicely on bed if out of bounds
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const sps of byLayer.values()) {
    for (const sp of sps) {
      for (const p of sp.points) {
        p.y = -p.y;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }

  if (!isFinite(minX)) return [];

  const totalW = maxX - minX;
  const totalH = maxY - minY;
  const shiftX = (bedWidth - totalW) / 2 - minX;
  const shiftY = (bedHeight - totalH) / 2 - minY;

  const objects = [];
  for (const [layerId, sps] of byLayer.entries()) {
    const shifted = sps.map(sp => ({
      closed: sp.closed,
      points: sp.points.map(p => ({ x: p.x + shiftX, y: p.y + shiftY })),
    }));
    const obj = createPathObjectFromWorldSubpaths(shifted, {
      name: `${fileName} (${layerId})`,
      layerId,
    });
    if (obj) objects.push(obj);
  }
  return objects;
}

// ---------- DXF Importer (LINE, LWPOLYLINE+Bulge, POLYLINE, CIRCLE, ARC, ELLIPSE, SPLINE, BLOCK/INSERT) ----------
const ACI_TO_LAYER = {
  1: 'C02', // Red
  2: 'C08', // Yellow/Gold
  3: 'C03', // Green
  4: 'C06', // Cyan
  5: 'C01', // Blue
  6: 'C07', // Magenta
  7: 'C00', // Black/White
  30: 'C04', // Orange
};

function tessellateBulge(p1, p2, bulge) {
  if (!bulge || Math.abs(bulge) < 1e-6) return [p2];
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return [p2];
  const theta = 4 * Math.atan(bulge);
  const radius = Math.abs((chord / 2) / Math.sin(theta / 2));
  const sagitta = Math.abs(bulge) * (chord / 2);
  const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
  const perpLen = Math.sqrt(Math.max(0, radius * radius - (chord / 2) * (chord / 2)));
  const ux = -dy / chord, uy = dx / chord;
  const sign = bulge > 0 ? (Math.abs(theta) <= Math.PI ? 1 : -1) : (Math.abs(theta) <= Math.PI ? -1 : 1);
  const cx = mx + ux * perpLen * sign;
  const cy = my + uy * perpLen * sign;

  const a1 = Math.atan2(p1.y - cy, p1.x - cx);
  const steps = Math.max(4, Math.ceil((Math.abs(theta) / (Math.PI * 2)) * 48));
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const a = a1 + (theta * i) / steps;
    pts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return pts;
}

function evaluateBSpline(degree, knots, controlPoints, samples = 48) {
  const n = controlPoints.length - 1;
  if (n < 1) return [];
  const p = Math.min(degree || 3, n);
  let U = knots && knots.length === n + p + 2 ? knots : null;
  if (!U) {
    // Clamped uniform knot vector fallback
    U = [];
    for (let i = 0; i <= n + p + 1; i++) {
      if (i <= p) U.push(0);
      else if (i >= n + 1) U.push(1);
      else U.push((i - p) / (n + 1 - p));
    }
  }
  const tMin = U[p], tMax = U[n + 1];
  if (tMax - tMin < 1e-9) return controlPoints;

  function basis(i, k, t) {
    if (k === 0) {
      return (t >= U[i] && t < U[i + 1]) || (t === tMax && t >= U[i] && t <= U[i + 1] && i === n) ? 1 : 0;
    }
    let val = 0;
    const d1 = U[i + k] - U[i];
    if (d1 > 1e-9) val += ((t - U[i]) / d1) * basis(i, k - 1, t);
    const d2 = U[i + k + 1] - U[i + 1];
    if (d2 > 1e-9) val += ((U[i + k + 1] - t) / d2) * basis(i + 1, k - 1, t);
    return val;
  }

  const totalSteps = Math.max(samples, controlPoints.length * 8);
  const pts = [];
  for (let s = 0; s <= totalSteps; s++) {
    const t = tMin + ((tMax - tMin) * s) / totalSteps;
    let x = 0, y = 0, wSum = 0;
    for (let i = 0; i <= n; i++) {
      const b = basis(i, p, t);
      if (b > 0) {
        x += b * controlPoints[i].x;
        y += b * controlPoints[i].y;
        wSum += b;
      }
    }
    if (wSum > 1e-6) pts.push({ x: x / wSum, y: y / wSum });
  }
  return pts;
}

export function importDXF(dxfText, { bedWidth = 400, bedHeight = 400, fileName = 'DXF' } = {}) {
  const rawLines = dxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    const code = parseInt(rawLines[i].trim(), 10);
    if (Number.isNaN(code)) continue;
    pairs.push({ code, val: rawLines[i + 1].trim() });
  }

  // Detect units in HEADER ($INSUNITS: 1=in, 4=mm, 5=cm, 6=m)
  let unitScale = 1.0; // mm default
  let section = '';
  const blocks = new Map();
  const entities = [];

  let i = 0;
  function readEntity(startType) {
    const e = { type: startType, color: 7, layer: '0', vertices: [], knots: [], ctrlPts: [] };
    let curVertex = null;
    let curCtrl = null;
    while (i < pairs.length) {
      const { code, val } = pairs[i];
      if (code === 0) break;
      i++;
      if (code === 8) e.layer = val;
      else if (code === 62) e.color = parseInt(val, 10);
      else if (startType === 'LWPOLYLINE') {
        if (code === 70) e.closed = (parseInt(val, 10) & 1) === 1;
        else if (code === 10) {
          curVertex = { x: parseFloat(val), y: 0, bulge: 0 };
          e.vertices.push(curVertex);
        } else if (code === 20 && curVertex) curVertex.y = parseFloat(val);
        else if (code === 42 && curVertex) curVertex.bulge = parseFloat(val);
      } else if (startType === 'SPLINE') {
        if (code === 70) e.closed = (parseInt(val, 10) & 1) === 1;
        else if (code === 71) e.degree = parseInt(val, 10);
        else if (code === 40) e.knots.push(parseFloat(val));
        else if (code === 10) {
          curCtrl = { x: parseFloat(val), y: 0 };
          e.ctrlPts.push(curCtrl);
        } else if (code === 20 && curCtrl) curCtrl.y = parseFloat(val);
      } else {
        if (code === 2) e.blockName = val;
        else if (code === 10) e.x1 = parseFloat(val);
        else if (code === 20) e.y1 = parseFloat(val);
        else if (code === 11) e.x2 = parseFloat(val);
        else if (code === 21) e.y2 = parseFloat(val);
        else if (code === 40) e.r = parseFloat(val);
        else if (code === 41) e.p1 = parseFloat(val);
        else if (code === 42) e.p2 = parseFloat(val);
        else if (code === 50) e.a1 = parseFloat(val);
        else if (code === 51) e.a2 = parseFloat(val);
        else if (code === 70) e.flags = parseInt(val, 10);
      }
    }

    // Read following VERTEX entities for legacy POLYLINE
    if (startType === 'POLYLINE') {
      e.closed = ((e.flags || 0) & 1) === 1;
      while (i < pairs.length && pairs[i].code === 0) {
        const subType = pairs[i].val;
        if (subType === 'VERTEX') {
          i++;
          const v = { x: 0, y: 0, bulge: 0 };
          while (i < pairs.length && pairs[i].code !== 0) {
            const { code, val } = pairs[i++];
            if (code === 10) v.x = parseFloat(val);
            else if (code === 20) v.y = parseFloat(val);
            else if (code === 42) v.bulge = parseFloat(val);
          }
          e.vertices.push(v);
        } else if (subType === 'SEQEND') {
          i++;
          while (i < pairs.length && pairs[i].code !== 0) i++;
          break;
        } else {
          break;
        }
      }
    }
    return e;
  }

  let curBlock = null;
  let lastHeaderVar = '';

  while (i < pairs.length) {
    const { code, val } = pairs[i++];
    if (code === 0 && val === 'SECTION') {
      if (i < pairs.length && pairs[i].code === 2) {
        section = pairs[i++].val.toUpperCase();
      }
      continue;
    }
    if (code === 0 && val === 'ENDSEC') {
      section = '';
      continue;
    }

    if (section === 'HEADER') {
      if (code === 9) lastHeaderVar = val;
      else if (lastHeaderVar === '$INSUNITS' && code === 70) {
        const u = parseInt(val, 10);
        if (u === 1) unitScale = 25.4;
        else if (u === 2) unitScale = 304.8;
        else if (u === 4) unitScale = 1.0;
        else if (u === 5) unitScale = 10.0;
        else if (u === 6) unitScale = 1000.0;
      }
    } else if (section === 'BLOCKS') {
      if (code === 0 && val === 'BLOCK') {
        curBlock = { name: '', entities: [] };
        while (i < pairs.length && pairs[i].code !== 0) {
          if (pairs[i].code === 2) curBlock.name = pairs[i].val;
          i++;
        }
      } else if (code === 0 && val === 'ENDBLK') {
        if (curBlock && curBlock.name) blocks.set(curBlock.name, curBlock.entities);
        curBlock = null;
      } else if (code === 0 && curBlock) {
        curBlock.entities.push(readEntity(val));
      }
    } else if (section === 'ENTITIES') {
      if (code === 0) {
        entities.push(readEntity(val));
      }
    }
  }

  const byLayer = new Map();
  const layerMapCache = new Map();
  const getLayerId = (e) => {
    if (ACI_TO_LAYER[e.color]) return ACI_TO_LAYER[e.color];
    const lname = e.layer || '0';
    if (!layerMapCache.has(lname)) {
      const idx = layerMapCache.size % 12;
      layerMapCache.set(lname, LAYER_PALETTE[idx].id);
    }
    return layerMapCache.get(lname);
  };

  const pushPath = (layerId, sp, mat) => {
    if (!sp.points || sp.points.length < 2) return;
    if (!byLayer.has(layerId)) byLayer.set(layerId, []);
    byLayer.get(layerId).push({
      closed: !!sp.closed,
      points: sp.points.map(p => matApply(mat, p.x * unitScale, p.y * unitScale)),
    });
  };

  function emitEntity(e, mat, depth = 0) {
    if (depth > 8) return;
    const lid = getLayerId(e);
    if (e.type === 'LINE') {
      pushPath(lid, { closed: false, points: [{ x: e.x1 || 0, y: e.y1 || 0 }, { x: e.x2 || 0, y: e.y2 || 0 }] }, mat);
    } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
      const vs = e.vertices;
      if (vs.length < 2) return;
      const pts = [{ x: vs[0].x, y: vs[0].y }];
      const count = e.closed ? vs.length : vs.length - 1;
      for (let k = 0; k < count; k++) {
        const a = vs[k];
        const b = vs[(k + 1) % vs.length];
        pts.push(...tessellateBulge(a, b, a.bulge));
      }
      if (e.closed && pts.length > 2) pts.pop();
      pushPath(lid, { closed: !!e.closed, points: pts }, mat);
    } else if (e.type === 'CIRCLE') {
      const r = e.r || 0;
      if (r <= 0) return;
      const segs = Math.max(36, Math.min(180, Math.ceil(r * unitScale * 2)));
      const pts = [];
      for (let k = 0; k < segs; k++) {
        const a = (k / segs) * Math.PI * 2;
        pts.push({ x: (e.x1 || 0) + Math.cos(a) * r, y: (e.y1 || 0) + Math.sin(a) * r });
      }
      pushPath(lid, { closed: true, points: pts }, mat);
    } else if (e.type === 'ARC') {
      const r = e.r || 0;
      if (r <= 0) return;
      let a1 = (e.a1 || 0) * Math.PI / 180;
      let a2 = (e.a2 || 0) * Math.PI / 180;
      while (a2 <= a1) a2 += Math.PI * 2;
      const span = a2 - a1;
      const segs = Math.max(8, Math.ceil((span / (Math.PI * 2)) * 64));
      const pts = [];
      for (let k = 0; k <= segs; k++) {
        const a = a1 + (span * k) / segs;
        pts.push({ x: (e.x1 || 0) + Math.cos(a) * r, y: (e.y1 || 0) + Math.sin(a) * r });
      }
      pushPath(lid, { closed: false, points: pts }, mat);
    } else if (e.type === 'ELLIPSE') {
      const cx = e.x1 || 0, cy = e.y1 || 0;
      const mx = e.x2 || 1, my = e.y2 || 0;
      const ratio = e.r || 1;
      const a = Math.hypot(mx, my);
      const b = a * ratio;
      const rot = Math.atan2(my, mx);
      const t1 = e.p1 ?? 0;
      const t2 = e.p2 ?? Math.PI * 2;
      const closed = Math.abs((t2 - t1) - Math.PI * 2) < 1e-3;
      const segs = 64;
      const pts = [];
      for (let k = 0; k <= (closed ? segs - 1 : segs); k++) {
        const t = t1 + ((t2 - t1) * k) / segs;
        const lx = Math.cos(t) * a, ly = Math.sin(t) * b;
        pts.push({
          x: cx + lx * Math.cos(rot) - ly * Math.sin(rot),
          y: cy + lx * Math.sin(rot) + ly * Math.cos(rot),
        });
      }
      pushPath(lid, { closed, points: pts }, mat);
    } else if (e.type === 'SPLINE') {
      const pts = evaluateBSpline(e.degree || 3, e.knots, e.ctrlPts);
      if (pts.length >= 2) {
        pushPath(lid, { closed: !!e.closed, points: pts }, mat);
      }
    } else if (e.type === 'INSERT' && e.blockName && blocks.has(e.blockName)) {
      const tx = (e.x1 || 0) * unitScale;
      const ty = (e.y1 || 0) * unitScale;
      const sx = e.p1 ?? 1;
      const sy = e.p2 ?? 1;
      const ang = (e.a1 || 0) * Math.PI / 180;
      const c = Math.cos(ang), s = Math.sin(ang);
      const subMat = matMul(mat, [c * sx, s * sx, -s * sy, c * sy, tx, ty]);
      for (const be of blocks.get(e.blockName)) {
        emitEntity(be, subMat, depth + 1);
      }
    }
  }

  for (const e of entities) {
    emitEntity(e, MAT_ID, 0);
  }

  // Fit inside bed if negative or outside
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const sps of byLayer.values()) {
    for (const sp of sps) {
      for (const p of sp.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }
  if (!isFinite(minX)) return [];

  let shiftX = 0, shiftY = 0;
  if (minX < 0 || minY < 0 || maxX > bedWidth || maxY > bedHeight) {
    shiftX = (bedWidth - (maxX - minX)) / 2 - minX;
    shiftY = (bedHeight - (maxY - minY)) / 2 - minY;
  }

  const objects = [];
  for (const [layerId, sps] of byLayer.entries()) {
    const shifted = sps.map(sp => ({
      closed: sp.closed,
      points: sp.points.map(p => ({ x: p.x + shiftX, y: p.y + shiftY })),
    }));
    const obj = createPathObjectFromWorldSubpaths(shifted, {
      name: `${fileName} (${layerId})`,
      layerId,
    });
    if (obj) objects.push(obj);
  }
  return objects;
}

// ---------- Raster Image Loader & Dithering Engine ----------
export function loadImageFile(file, { bedWidth = 400, bedHeight = 400 } = {}) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Nu am putut citi imaginea.'));
    reader.onload = () => {
      const dataUrl = reader.result;
      const img = new Image();
      img.onerror = () => reject(new Error('Format de imagine nesuportat.'));
      img.onload = () => {
        // Default size: fit nicely up to 120mm while preserving exact aspect ratio
        const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
        let w = Math.min(120, bedWidth * 0.5);
        let h = w / aspect;
        if (h > bedHeight * 0.5) {
          h = bedHeight * 0.5;
          w = h * aspect;
        }
        resolve({
          type: 'image',
          name: file.name,
          layerId: 'C15',
          cx: bedWidth / 2,
          cy: bedHeight / 2,
          w: Math.round(w * 10) / 10,
          h: Math.round(h * 10) / 10,
          rotation: 0,
          flipX: false,
          flipY: false,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          dataUrl,
          _imgEl: img,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Converts a raster image object into a burn-intensity buffer (0 = off/white, 255 = max power/black)
 * using the layer's DPI, brightness, contrast, gamma, invert, and dithering algorithm.
 */
export function processRasterImage(obj, layer, { maxDim = 2200 } = {}) {
  const img = obj._imgEl;
  if (!img) return null;

  const dpi = Math.max(25, Math.min(600, Number(layer.dpi) || 254));
  let pixelSizeMm = 25.4 / dpi;
  let widthPx = Math.max(2, Math.round(obj.w / pixelSizeMm));
  let heightPx = Math.max(2, Math.round(obj.h / pixelSizeMm));

  if (widthPx > maxDim || heightPx > maxDim) {
    const scale = maxDim / Math.max(widthPx, heightPx);
    widthPx = Math.max(2, Math.round(widthPx * scale));
    heightPx = Math.max(2, Math.round(heightPx * scale));
    pixelSizeMm = obj.w / widthPx;
  }

  const off = document.createElement('canvas');
  off.width = widthPx;
  off.height = heightPx;
  const ctx = off.getContext('2d', { willReadFrequently: true });
  // White background for transparent PNGs
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, widthPx, heightPx);
  ctx.save();
  ctx.translate(widthPx / 2, heightPx / 2);
  ctx.scale(obj.flipX ? -1 : 1, obj.flipY ? -1 : 1);
  ctx.drawImage(img, -widthPx / 2, -heightPx / 2, widthPx, heightPx);
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, widthPx, heightPx).data;
  const lum = new Float32Array(widthPx * heightPx);

  const brightness = (Number(layer.brightness) || 0) * 2.55;
  const contrastVal = Number(layer.contrast) || 0;
  const contrastFactor = (259 * (contrastVal + 255)) / (255 * (259 - contrastVal));
  const gamma = Math.max(0.2, Math.min(3.0, Number(layer.gamma) || 1.0));
  const invert = !!layer.invert;

  for (let i = 0; i < lum.length; i++) {
    const p = i * 4;
    let g = 0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
    g = contrastFactor * (g - 128) + 128 + brightness;
    g = Math.max(0, Math.min(255, g));
    g = 255 * Math.pow(g / 255, 1 / gamma);
    if (invert) g = 255 - g;
    lum[i] = g;
  }

  const mode = layer.dither || 'floyd';
  const burn = new Uint8Array(widthPx * heightPx); // 0 = no laser, 255 = full burn

  if (mode === 'grayscale') {
    for (let i = 0; i < lum.length; i++) {
      const b = Math.round(255 - lum[i]);
      burn[i] = b > 4 ? b : 0;
    }
  } else if (mode === 'threshold') {
    const thresh = Number(layer.threshold) || 128;
    for (let i = 0; i < lum.length; i++) {
      burn[i] = lum[i] < thresh ? 255 : 0;
    }
  } else {
    // Error diffusion dithering: Floyd-Steinberg, Atkinson, Jarvis-Judice-Ninke
    const buf = new Float32Array(lum);
    for (let y = 0; y < heightPx; y++) {
      for (let x = 0; x < widthPx; x++) {
        const idx = y * widthPx + x;
        const oldVal = buf[idx];
        const newVal = oldVal < 128 ? 0 : 255;
        burn[idx] = newVal === 0 ? 255 : 0;
        const err = oldVal - newVal;
        if (err === 0) continue;

        if (mode === 'floyd') {
          if (x + 1 < widthPx) buf[idx + 1] += err * (7 / 16);
          if (y + 1 < heightPx) {
            if (x > 0) buf[idx + widthPx - 1] += err * (3 / 16);
            buf[idx + widthPx] += err * (5 / 16);
            if (x + 1 < widthPx) buf[idx + widthPx + 1] += err * (1 / 16);
          }
        } else if (mode === 'atkinson') {
          const e = err / 8;
          if (x + 1 < widthPx) buf[idx + 1] += e;
          if (x + 2 < widthPx) buf[idx + 2] += e;
          if (y + 1 < heightPx) {
            if (x > 0) buf[idx + widthPx - 1] += e;
            buf[idx + widthPx] += e;
            if (x + 1 < widthPx) buf[idx + widthPx + 1] += e;
          }
          if (y + 2 < heightPx) buf[idx + widthPx * 2] += e;
        } else {
          // Jarvis-Judice-Ninke
          const e = err / 48;
          if (x + 1 < widthPx) buf[idx + 1] += e * 7;
          if (x + 2 < widthPx) buf[idx + 2] += e * 5;
          if (y + 1 < heightPx) {
            if (x > 1) buf[idx + widthPx - 2] += e * 3;
            if (x > 0) buf[idx + widthPx - 1] += e * 5;
            buf[idx + widthPx] += e * 7;
            if (x + 1 < widthPx) buf[idx + widthPx + 1] += e * 5;
            if (x + 2 < widthPx) buf[idx + widthPx + 2] += e * 3;
          }
          if (y + 2 < heightPx) {
            if (x > 1) buf[idx + widthPx * 2 - 2] += e * 1;
            if (x > 0) buf[idx + widthPx * 2 - 1] += e * 3;
            buf[idx + widthPx * 2] += e * 5;
            if (x + 1 < widthPx) buf[idx + widthPx * 2 + 1] += e * 3;
            if (x + 2 < widthPx) buf[idx + widthPx * 2 + 2] += e * 1;
          }
        }
      }
    }
  }

  return { widthPx, heightPx, pixelSizeMm, burn };
}

// ---------- G-code Importer (.nc, .gcode, .gc, .tap) with G0/G1/G2/G3, G20/G21, G90/G91 ----------
export function tessellateGcodeArc(x0, y0, x1, y1, iOff, jOff, clockwise) {
  const cx = x0 + (iOff || 0);
  const cy = y0 + (jOff || 0);
  const r = Math.hypot(x0 - cx, y0 - cy);
  if (r < 1e-5) return [{ x: x1, y: y1 }];

  const a0 = Math.atan2(y0 - cy, x0 - cx);
  let a1 = Math.atan2(y1 - cy, x1 - cx);
  let dTheta = a1 - a0;

  // Full circle when start == end
  if (Math.hypot(x1 - x0, y1 - y0) < 1e-4) {
    dTheta = clockwise ? -Math.PI * 2 : Math.PI * 2;
  } else if (clockwise) {
    while (dTheta >= 0) dTheta -= Math.PI * 2;
  } else {
    while (dTheta <= 0) dTheta += Math.PI * 2;
  }

  const steps = Math.max(6, Math.min(180, Math.ceil((Math.abs(dTheta) / (Math.PI * 2)) * 64)));
  const pts = [];
  for (let k = 1; k <= steps; k++) {
    const a = a0 + (dTheta * k) / steps;
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

/**
 * Parses a GRBL/LightBurn/LaserGRBL G-code file into editable vector objects grouped by (speed, power).
 */
export function importGcode(gcodeText, { bedWidth = 600, bedHeight = 600, sMax = 1000, fileName = 'G-code' } = {}) {
  const rawLines = String(gcodeText || '').split(/\r?\n/);
  let x = 0, y = 0;
  let relative = false;
  let unitScale = 1.0; // G21 mm default, G20 inch = 25.4
  let laserOn = false;
  let sVal = 0;
  let feed = 1000;
  let motion = 0; // 0=G0, 1=G1, 2=G2, 3=G3

  // Group subpaths by (speed, power) bucket so different operations become separate layers
  const groups = new Map(); // key -> { feed, powerPct, subpaths: [] }
  let curGroupKey = null;
  let curPath = null;

  const flushPath = () => {
    if (curPath && curPath.points.length >= 2 && curGroupKey) {
      const first = curPath.points[0];
      const last = curPath.points[curPath.points.length - 1];
      if (curPath.points.length >= 4 && Math.hypot(last.x - first.x, last.y - first.y) < 0.05) {
        curPath.points.pop();
        curPath.closed = true;
      }
      groups.get(curGroupKey).subpaths.push(curPath);
    }
    curPath = null;
  };

  for (const raw of rawLines) {
    const line = raw.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim().toUpperCase();
    if (!line) continue;

    if (/\bG20\b/.test(line)) unitScale = 25.4;
    if (/\bG21\b/.test(line)) unitScale = 1.0;
    if (/\bG91\b/.test(line)) relative = true;
    if (/\bG90\b/.test(line)) relative = false;
    if (/\bM3\b|\bM03\b|\bM4\b|\bM04\b/.test(line)) laserOn = true;
    if (/\bM5\b|\bM05\b/.test(line)) { laserOn = false; sVal = 0; flushPath(); }

    if (/\bG0\b|\bG00\b/.test(line)) motion = 0;
    else if (/\bG1\b|\bG01\b/.test(line)) motion = 1;
    else if (/\bG2\b|\bG02\b/.test(line)) motion = 2;
    else if (/\bG3\b|\bG03\b/.test(line)) motion = 3;

    const fMatch = line.match(/F([+-]?\d*\.?\d+)/);
    if (fMatch) feed = Math.max(10, parseFloat(fMatch[1]) * unitScale);

    const sMatch = line.match(/S([+-]?\d*\.?\d+)/);
    if (sMatch) sVal = parseFloat(sMatch[1]);

    const xMatch = line.match(/X([+-]?\d*\.?\d+)/);
    const yMatch = line.match(/Y([+-]?\d*\.?\d+)/);
    const iMatch = line.match(/I([+-]?\d*\.?\d+)/);
    const jMatch = line.match(/J([+-]?\d*\.?\d+)/);

    if (xMatch || yMatch || ((motion === 2 || motion === 3) && (iMatch || jMatch))) {
      const dxVal = xMatch ? parseFloat(xMatch[1]) * unitScale : 0;
      const dyVal = yMatch ? parseFloat(yMatch[1]) * unitScale : 0;
      const nx = xMatch ? (relative ? x + dxVal : dxVal) : x;
      const ny = yMatch ? (relative ? y + dyVal : dyVal) : y;

      const isBurn = motion >= 1 && laserOn && sVal > 0;
      if (!isBurn) {
        flushPath();
      } else {
        const powerPct = Math.max(1, Math.min(100, Math.round((sVal / Math.max(1, sMax)) * 100)));
        const speedBucket = Math.round(feed / 50) * 50;
        const pwrBucket = Math.round(powerPct / 5) * 5;
        const gKey = `${speedBucket}_${pwrBucket}`;
        if (!groups.has(gKey)) {
          groups.set(gKey, { feed: Math.round(feed), powerPct, subpaths: [] });
        }

        if (curGroupKey !== gKey) {
          flushPath();
          curGroupKey = gKey;
        }

        const segPts = (motion === 2 || motion === 3)
          ? tessellateGcodeArc(
              x, y, nx, ny,
              iMatch ? parseFloat(iMatch[1]) * unitScale : 0,
              jMatch ? parseFloat(jMatch[1]) * unitScale : 0,
              motion === 2
            )
          : [{ x: nx, y: ny }];

        if (!curPath) {
          curPath = { closed: false, points: [{ x, y }, ...segPts] };
        } else {
          const last = curPath.points[curPath.points.length - 1];
          if (Math.hypot(last.x - x, last.y - y) > 0.05) {
            flushPath();
            curPath = { closed: false, points: [{ x, y }, ...segPts] };
          } else {
            curPath.points.push(...segPts);
          }
        }
      }

      x = nx;
      y = ny;
    }
  }
  flushPath();

  // Compute global bounds; shift onto bed only if outside negative/bed area
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const g of groups.values()) {
    for (const sp of g.subpaths) {
      for (const p of sp.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }
  if (!isFinite(minX)) return { objects: [], layerHints: [] };

  let shiftX = 0, shiftY = 0;
  if (minX < -0.5 || minY < -0.5 || maxX > bedWidth + 0.5 || maxY > bedHeight + 0.5) {
    shiftX = (bedWidth - (maxX - minX)) / 2 - minX;
    shiftY = (bedHeight - (maxY - minY)) / 2 - minY;
  }

  const objects = [];
  const layerHints = [];
  let idx = 0;
  for (const g of groups.values()) {
    if (!g.subpaths.length) continue;
    const layerId = LAYER_PALETTE[idx % 14].id;
    idx++;
    const shifted = g.subpaths.map(sp => ({
      closed: sp.closed,
      points: sp.points.map(p => ({ x: p.x + shiftX, y: p.y + shiftY })),
    }));
    const obj = createPathObjectFromWorldSubpaths(shifted, {
      name: `${fileName} (${g.feed}mm/m, ${g.powerPct}%)`,
      layerId,
    });
    if (obj) {
      objects.push(obj);
      layerHints.push({ layerId, speed: g.feed, maxPower: g.powerPct });
    }
  }

  return { objects, layerHints };
}

// ---------- LightBurn Native Project Importer (.lbrn2 & .lbrn XML) ----------
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Lightweight self-contained XML parser (works in both Browser and Node.js tests).
 */
function parseSimpleXml(xml) {
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z0-9_:-]+)\s*>|<([A-Za-z0-9_:-]+)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m;

  while ((m = tokenRe.exec(xml)) !== null) {
    const parent = stack[stack.length - 1];
    if (m[1] !== undefined) {
      parent.text += m[1];
    } else if (m[2]) {
      // Closing tag
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === m[2]) {
          stack.length = k;
          break;
        }
      }
    } else if (m[3]) {
      const attrs = {};
      const attrStr = m[4] || '';
      const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[am[1]] = decodeXmlEntities(am[2] !== undefined ? am[2] : am[3]);
      }
      const node = { tag: m[3], attrs, children: [], text: '' };
      parent.children.push(node);
      if (m[5] !== '/') {
        stack.push(node);
      }
    } else if (m[6]) {
      const txt = m[6].trim();
      if (txt) parent.text += decodeXmlEntities(m[6]);
    }
  }
  return root;
}

function xmlChild(node, tag) {
  return node.children.find(c => c.tag === tag) || null;
}

function xmlChildVal(node, tag, fallback = null) {
  const c = xmlChild(node, tag);
  if (!c) return fallback;
  if (c.attrs.Value !== undefined) return c.attrs.Value;
  return c.text.trim() || fallback;
}

function parseLbrnXForm(shapeNode) {
  const xf = xmlChild(shapeNode, 'XForm');
  if (!xf || !xf.text.trim()) return MAT_ID;
  const nums = xf.text.trim().split(/\s+/).map(Number);
  if (nums.length >= 6 && nums.every(Number.isFinite)) {
    return nums.slice(0, 6);
  }
  return MAT_ID;
}

function parseLbrn2VertList(str) {
  if (!str) return [];
  const verts = [];
  // Each vertex starts with 'V' followed by "x y" and optional c0x/c0y/c1x/c1y tokens
  const parts = str.trim().split('V');
  for (const part of parts) {
    const p = part.trim();
    if (!p) continue;
    const xyMatch = p.match(/^([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:e[+-]?\d+)?)(.*)$/i);
    if (!xyMatch) continue;
    const x = parseFloat(xyMatch[1]);
    const y = parseFloat(xyMatch[2]);
    const rest = xyMatch[3] || '';

    const c0xM = rest.match(/c0x([+-]?\d*\.?\d+(?:e[+-]?\d+)?)/i);
    const c0yM = rest.match(/c0y([+-]?\d*\.?\d+(?:e[+-]?\d+)?)/i);
    const c1xM = rest.match(/c1x([+-]?\d*\.?\d+(?:e[+-]?\d+)?)/i);
    const c1yM = rest.match(/c1y([+-]?\d*\.?\d+(?:e[+-]?\d+)?)/i);

    // Note: LightBurn sometimes emits shorthand "c0x1" without c0y meaning handle unused
    const hasC0 = !!(c0xM && c0yM);
    const hasC1 = !!(c1xM && c1yM);

    verts.push({
      x, y,
      c0x: hasC0 ? parseFloat(c0xM[1]) : x,
      c0y: hasC0 ? parseFloat(c0yM[1]) : y,
      c1x: hasC1 ? parseFloat(c1xM[1]) : x,
      c1y: hasC1 ? parseFloat(c1yM[1]) : y,
    });
  }
  return verts;
}

function parseLbrn2PrimList(str, vertCount) {
  const prims = [];
  const trimmed = (str || '').trim();
  if (!trimmed) return prims;

  if (trimmed === 'LineClosed' || trimmed === 'LineOpen') {
    const closed = trimmed === 'LineClosed';
    for (let i = 0; i < vertCount - 1; i++) {
      prims.push({ type: 'L', i0: i, i1: i + 1 });
    }
    if (closed && vertCount >= 3) {
      prims.push({ type: 'L', i0: vertCount - 1, i1: 0 });
    }
    return prims;
  }

  const re = /([LB])\s*(\d+)\s+(\d+)/gi;
  let m;
  while ((m = re.exec(trimmed)) !== null) {
    prims.push({ type: m[1].toUpperCase(), i0: parseInt(m[2], 10), i1: parseInt(m[3], 10) });
  }
  return prims;
}

function buildSubpathsFromVertsAndPrims(verts, prims) {
  if (!verts.length) return [];
  // Fallback: if no prims listed, connect vertices sequentially
  if (!prims.length && verts.length >= 2) {
    return [{ closed: false, points: verts.map(v => ({ x: v.x, y: v.y })) }];
  }

  const subpaths = [];
  let cur = null;
  let lastIdx = -1;

  const flush = () => {
    if (cur && cur.points.length >= 2) {
      const f = cur.points[0], l = cur.points[cur.points.length - 1];
      if (cur.points.length >= 4 && Math.hypot(l.x - f.x, l.y - f.y) < 0.02) {
        cur.points.pop();
        cur.closed = true;
      }
      subpaths.push(cur);
    }
    cur = null;
    lastIdx = -1;
  };

  for (const pr of prims) {
    const a = verts[pr.i0];
    const b = verts[pr.i1];
    if (!a || !b) continue;

    if (!cur || lastIdx !== pr.i0) {
      flush();
      cur = { closed: false, points: [{ x: a.x, y: a.y }] };
    }

    if (pr.type === 'B') {
      const segPts = sampleCubic(a.x, a.y, a.c1x, a.c1y, b.c0x, b.c0y, b.x, b.y, 16);
      cur.points.push(...segPts);
    } else {
      cur.points.push({ x: b.x, y: b.y });
    }
    lastIdx = pr.i1;
  }
  flush();
  return subpaths;
}

function cutIndexToLayerId(idx) {
  const n = parseInt(idx, 10);
  if (Number.isNaN(n) || n < 0) return 'C00';
  if (n >= 29) return 'T1'; // LightBurn T1 / T2 tool layers (indices 30/31)
  return LAYER_PALETTE[n % 16].id;
}

/**
 * Parses LightBurn .lbrn2 and legacy .lbrn XML project files.
 * Returns { objects, bitmapSpecs, layerConfigs }
 */
export function importLightBurn(xmlText, { bedWidth = 600, bedHeight = 600, fileName = 'LightBurn' } = {}) {
  const tree = parseSimpleXml(xmlText);
  const proj = tree.children.find(c => c.tag === 'LightBurnProject') || tree;

  // 1. Parse CutSetting & CutSetting_Img layers
  const layerConfigs = [];
  for (const child of proj.children) {
    if (child.tag === 'CutSetting' || child.tag === 'CutSetting_Img') {
      const idxVal = xmlChildVal(child, 'index', '0');
      const layerId = cutIndexToLayerId(idxVal);
      const rawType = (child.attrs.type || '').toLowerCase();
      let mode = 'line';
      if (child.tag === 'CutSetting_Img' || rawType === 'image') mode = 'image';
      else if (rawType.includes('scan') && rawType.includes('cut')) mode = 'fill+line';
      else if (rawType.includes('scan') || rawType === 'fill') mode = 'fill';

      // LightBurn XML stores speed in mm/sec -> convert to mm/min!
      const speedMmSec = parseFloat(xmlChildVal(child, 'speed', '20'));
      const speedMmMin = Math.max(10, Math.round((Number.isFinite(speedMmSec) ? speedMmSec : 20) * 60));

      const maxPower = parseFloat(xmlChildVal(child, 'maxPower', '50'));
      const minPower = parseFloat(xmlChildVal(child, 'minPower', '0'));
      const passes = parseInt(xmlChildVal(child, 'numPasses', '1'), 10);
      const kerf = parseFloat(xmlChildVal(child, 'kerf', '0'));
      const interval = parseFloat(xmlChildVal(child, 'interval', '0.1'));
      const angle = parseFloat(xmlChildVal(child, 'angle', '0'));
      const dpi = parseFloat(xmlChildVal(child, 'DPI', '254'));
      const airAssist = xmlChildVal(child, 'airAssist', '0') === '1';
      const doOutput = xmlChildVal(child, 'doOutput', '1') !== '0';
      const crossHatch = xmlChildVal(child, 'crossHatch', '0') === '1';
      const bidir = xmlChildVal(child, 'bidir', '1') !== '0';
      const overScan = parseFloat(xmlChildVal(child, 'overScanning', '2.5'));
      const ditherRaw = (xmlChildVal(child, 'ditherMode', 'floyd') || 'floyd').toLowerCase();
      const dither = ditherRaw.includes('jarvis') ? 'jarvis'
        : ditherRaw.includes('atkinson') ? 'atkinson'
        : ditherRaw.includes('thresh') ? 'threshold'
        : ditherRaw.includes('gray') ? 'grayscale'
        : 'floyd';

      layerConfigs.push({
        layerId,
        name: xmlChildVal(child, 'name', layerId),
        mode,
        speed: speedMmMin,
        maxPower: Number.isFinite(maxPower) ? maxPower : 50,
        minPower: Number.isFinite(minPower) ? minPower : 0,
        passes: Number.isFinite(passes) && passes > 0 ? passes : 1,
        kerf: Number.isFinite(kerf) ? kerf : 0,
        lineInterval: Number.isFinite(interval) && interval > 0 ? interval : 0.1,
        scanAngle: Number.isFinite(angle) ? angle : 0,
        dpi: Number.isFinite(dpi) && dpi > 10 ? dpi : 254,
        dither,
        airAssist,
        output: doOutput,
        crossHatch,
        bidirectional: bidir,
        overscan: Number.isFinite(overScan) ? overScan : 2.5,
      });
    }
  }

  // 2. Walk Shapes recursively (with hierarchical XForm matrix composition)
  const rawShapes = []; // { kind: 'vector', layerId, name, subpaths } | { kind: 'text', ... } | { kind: 'bitmap', ... }

  function walkShape(node, parentMat) {
    if (node.tag !== 'Shape') return;
    const type = node.attrs.Type || '';
    const localMat = parseLbrnXForm(node);
    const mat = matMul(parentMat, localMat);
    const layerId = cutIndexToLayerId(node.attrs.CutIndex ?? '0');

    if (type === 'Group') {
      const childrenEl = xmlChild(node, 'Children');
      if (childrenEl) {
        for (const ch of childrenEl.children) walkShape(ch, mat);
      }
      return;
    }

    if (type === 'Path') {
      let verts = [];
      let prims = [];
      const vl = xmlChild(node, 'VertList');
      const pl = xmlChild(node, 'PrimList');

      if (vl) {
        verts = parseLbrn2VertList(vl.text);
        prims = parseLbrn2PrimList(pl ? pl.text : '', verts.length);
      } else {
        // Legacy .lbrn v1 (<V> and <P> elements)
        for (const c of node.children) {
          if (c.tag === 'V') {
            const x = parseFloat(c.attrs.vx || 0);
            const y = parseFloat(c.attrs.vy || 0);
            verts.push({
              x, y,
              c0x: c.attrs.c0x !== undefined ? parseFloat(c.attrs.c0x) : x,
              c0y: c.attrs.c0y !== undefined ? parseFloat(c.attrs.c0y) : y,
              c1x: c.attrs.c1x !== undefined ? parseFloat(c.attrs.c1x) : x,
              c1y: c.attrs.c1y !== undefined ? parseFloat(c.attrs.c1y) : y,
            });
          } else if (c.tag === 'P') {
            prims.push({
              type: (c.attrs.T || 'L').toUpperCase(),
              i0: parseInt(c.attrs.p0 || 0, 10),
              i1: parseInt(c.attrs.p1 || 0, 10),
            });
          }
        }
      }

      const localSps = buildSubpathsFromVertsAndPrims(verts, prims);
      if (localSps.length) {
        rawShapes.push({
          kind: 'vector',
          layerId,
          name: `${fileName} Path`,
          subpaths: localSps.map(sp => ({
            closed: sp.closed,
            points: sp.points.map(p => matApply(mat, p.x, p.y)),
          })),
        });
      }
    } else if (type === 'Rect') {
      const w = parseFloat(node.attrs.W || 0);
      const h = parseFloat(node.attrs.H || 0);
      const cr = Math.min(Math.max(0, parseFloat(node.attrs.Cr || 0)), w / 2, h / 2);
      if (w > 0 && h > 0) {
        const hw = w / 2, hh = h / 2;
        let pts;
        if (cr < 0.01) {
          pts = [{ x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh }];
        } else {
          pts = [];
          const corners = [
            { cx: hw - cr, cy: -hh + cr, a0: -Math.PI / 2, a1: 0 },
            { cx: hw - cr, cy: hh - cr, a0: 0, a1: Math.PI / 2 },
            { cx: -hw + cr, cy: hh - cr, a0: Math.PI / 2, a1: Math.PI },
            { cx: -hw + cr, cy: -hh + cr, a0: Math.PI, a1: Math.PI * 1.5 },
          ];
          for (const c of corners) {
            for (let k = 0; k <= 8; k++) {
              const a = c.a0 + ((c.a1 - c.a0) * k) / 8;
              pts.push({ x: c.cx + Math.cos(a) * cr, y: c.cy + Math.sin(a) * cr });
            }
          }
        }
        rawShapes.push({
          kind: 'vector',
          layerId,
          name: `${fileName} Rect`,
          subpaths: [{ closed: true, points: pts.map(p => matApply(mat, p.x, p.y)) }],
        });
      }
    } else if (type === 'Ellipse') {
      const rx = parseFloat(node.attrs.Rx || 0);
      const ry = parseFloat(node.attrs.Ry || rx);
      if (rx > 0 && ry > 0) {
        const pts = [];
        for (let k = 0; k < 64; k++) {
          const a = (k / 64) * Math.PI * 2;
          pts.push(matApply(mat, Math.cos(a) * rx, Math.sin(a) * ry));
        }
        rawShapes.push({
          kind: 'vector',
          layerId,
          name: `${fileName} Ellipse`,
          subpaths: [{ closed: true, points: pts }],
        });
      }
    } else if (type === 'Polygon') {
      const rx = parseFloat(node.attrs.Rx || 0);
      const ry = parseFloat(node.attrs.Ry || rx);
      const sides = Math.max(3, parseInt(node.attrs.N || 6, 10));
      if (rx > 0 && ry > 0) {
        const pts = [];
        for (let k = 0; k < sides; k++) {
          const a = -Math.PI / 2 + (k / sides) * Math.PI * 2;
          pts.push(matApply(mat, Math.cos(a) * rx, Math.sin(a) * ry));
        }
        rawShapes.push({
          kind: 'vector',
          layerId,
          name: `${fileName} Polygon`,
          subpaths: [{ closed: true, points: pts }],
        });
      }
    } else if (type === 'Text') {
      const backup = xmlChild(node, 'BackupPath');
      if (backup) {
        const innerShapes = backup.children.filter(c => c.tag === 'Shape');
        if (innerShapes.length) {
          for (const is of innerShapes) walkShape(is, mat);
          return;
        }
        const bvl = xmlChild(backup, 'VertList');
        const bpl = xmlChild(backup, 'PrimList');
        if (bvl) {
          const verts = parseLbrn2VertList(bvl.text);
          const prims = parseLbrn2PrimList(bpl ? bpl.text : '', verts.length);
          const localSps = buildSubpathsFromVertsAndPrims(verts, prims);
          if (localSps.length) {
            rawShapes.push({
              kind: 'vector',
              layerId,
              name: `Text: ${(node.attrs.Str || '').slice(0, 18)}`,
              subpaths: localSps.map(sp => ({
                closed: sp.closed,
                points: sp.points.map(p => matApply(mat, p.x, p.y)),
              })),
            });
            return;
          }
        }
      }
      const str = node.attrs.Str || '';
      const h = parseFloat(node.attrs.H || 20);
      const pos = matApply(mat, 0, 0);
      const rot = Math.atan2(mat[1], mat[0]) * (180 / Math.PI);
      if (str.trim()) {
        rawShapes.push({
          kind: 'text',
          layerId,
          text: str,
          fontSize: Math.max(3, h),
          x: pos.x,
          y: pos.y,
          rotation: -rot,
        });
      }
    } else if (type === 'Bitmap') {
      const w = parseFloat(node.attrs.W || 50);
      const h = parseFloat(node.attrs.H || 50);
      const b64 = (node.attrs.Data || '').trim();
      if (b64) {
        const pCenter = matApply(mat, 0, 0);
        const sx = Math.hypot(mat[0], mat[1]) || 1;
        const sy = Math.hypot(mat[2], mat[3]) || 1;
        const rot = Math.atan2(mat[1], mat[0]) * (180 / Math.PI);
        const mime = b64.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
        rawShapes.push({
          kind: 'bitmap',
          layerId,
          name: node.attrs.File || `${fileName} Bitmap`,
          x: pCenter.x,
          y: pCenter.y,
          w: w * sx,
          h: h * sy,
          rotation: -rot,
          dataUrl: b64.startsWith('data:') ? b64 : `data:${mime};base64,${b64}`,
        });
      }
    }
  }

  for (const child of proj.children) {
    if (child.tag === 'Shape') walkShape(child, MAT_ID);
  }

  // 3. Flip LightBurn Y-down coordinates -> LaserBurn Y-up Cartesian mm & fit on bed if needed
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const trackPt = (x, y) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const sh of rawShapes) {
    if (sh.kind === 'vector') {
      for (const sp of sh.subpaths) {
        for (const p of sp.points) {
          p.y = -p.y;
          trackPt(p.x, p.y);
        }
      }
    } else {
      sh.y = -sh.y;
      trackPt(sh.x, sh.y);
    }
  }

  if (!isFinite(minX)) return { objects: [], bitmapSpecs: [], textSpecs: [], layerConfigs };

  const totalW = maxX - minX;
  const totalH = maxY - minY;
  const shiftX = (bedWidth - totalW) / 2 - minX;
  const shiftY = (bedHeight - totalH) / 2 - minY;

  // Group vector shapes cleanly per layer or keep separate shapes so users can move individual parts!
  const objects = [];
  const bitmapSpecs = [];
  const textSpecs = [];

  for (const sh of rawShapes) {
    if (sh.kind === 'vector') {
      const shifted = sh.subpaths.map(sp => ({
        closed: sp.closed,
        points: sp.points.map(p => ({ x: p.x + shiftX, y: p.y + shiftY })),
      }));
      const obj = createPathObjectFromWorldSubpaths(shifted, { name: sh.name, layerId: sh.layerId });
      if (obj) objects.push(obj);
    } else if (sh.kind === 'text') {
      textSpecs.push({ ...sh, cx: sh.x + shiftX, cy: sh.y + shiftY });
    } else if (sh.kind === 'bitmap') {
      bitmapSpecs.push({ ...sh, cx: sh.x + shiftX, cy: sh.y + shiftY });
    }
  }

  return { objects, bitmapSpecs, textSpecs, layerConfigs };
}

// ---------- Rich Inkscape SVG Importer (Preserves Layers, Groups, Cut vs Fill Mode, Visibility & Text!) ----------

function parseStyleProps(attrs = {}) {
  const props = {};
  const style = attrs.style || '';
  for (const part of style.split(';')) {
    const idx = part.indexOf(':');
    if (idx > 0) {
      props[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
    }
  }
  for (const k of ['fill', 'stroke', 'stroke-width', 'display', 'visibility', 'opacity', 'font-size', 'font-family', 'text-anchor']) {
    if (attrs[k] !== undefined && props[k] === undefined) props[k] = attrs[k];
  }
  return props;
}

function collectXmlText(node) {
  let out = node.text || '';
  for (const ch of node.children || []) {
    const t = collectXmlText(ch);
    if (t) out += (out && ch.tag.toLowerCase().endsWith('tspan') && ch.attrs?.['sodipodi:role'] === 'line' ? '\n' : '') + t;
  }
  return out;
}

function inferLayerModeFromLabel(label = '') {
  const s = String(label).toLowerCase();
  if (/cadru|ghid|tool|referint|guide|frame|jig|nu[_\s-]?taia|etichet|not?cut|ignore|legend/.test(s)) {
    return { mode: 'tool', isTool: true, airAssist: false };
  }
  if (/taiere|tăiere|cut|decup|contur|outline|line|gaur|cusat/.test(s)) return { mode: 'line', airAssist: true };
  if (/grav|engrav|fill|umpler|scan|marc|etch|raster/.test(s)) return { mode: 'fill', airAssist: false };
  return null;
}

/**
 * Parses an Inkscape SVG preserving:
 * - Inkscape Layers (`inkscape:groupmode="layer"`, `inkscape:label`, visibility, order)
 * - Auto Cut (`line` + Air Assist ON) vs Engrave (`fill` + Air Assist OFF) per layer
 * - Nested Groups (`<g>` -> `obj.groupIds`)
 * - Individual shapes (`path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`) & `<text>`
 * Returns { objects, textSpecs, layerConfigs, pageWidthMm, pageHeightMm }
 */
export function importInkscapeSVG(svgText, {
  bedWidth = 600,
  bedHeight = 600,
  fileName = 'Inkscape',
  preservePageCoords = true,
} = {}) {
  const tree = parseSimpleXml(svgText);
  const svg = tree.children.find(c => c.tag.toLowerCase() === 'svg' || c.tag.toLowerCase().endsWith(':svg')) || tree;
  if (!svg || !svg.attrs) throw new Error('Fisierul SVG nu este valid.');

  const vbAttr = svg.attrs.viewBox || svg.attrs.viewbox;
  let vb = null;
  if (vbAttr) {
    const nums = vbAttr.trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
      vb = { x: nums[0], y: nums[1], w: nums[2], h: nums[3] };
    }
  }
  const pageWidthMm = parseSvgLengthMm(svg.attrs.width, vb ? vb.w * (25.4 / 96) : 210);
  const pageHeightMm = parseSvgLengthMm(svg.attrs.height, vb ? vb.h * (25.4 / 96) : 297);

  let rootMat = MAT_ID;
  if (vb) {
    const sx = pageWidthMm / vb.w;
    const sy = pageHeightMm / vb.h;
    rootMat = [sx, 0, 0, sy, -vb.x * sx, -vb.y * sy];
  } else {
    const pxToMm = 25.4 / 96;
    rootMat = [pxToMm, 0, 0, pxToMm, 0, 0];
  }

  // Track Inkscape layers cleanly so distinct Inkscape layers map to distinct BurnStitch layers
  const usedPaletteIds = new Set();
  const paletteSlots = LAYER_PALETTE.filter(p => !p.isTool).map(p => p.id);
  const inkLayers = new Map(); // inkLayerKey -> { key, label, layerId, show, order, hasFill, hasStroke, firstRgb, labelMode }
  let layerOrderCounter = 0;

  const allocLayerSlot = (preferredId, isTool = false) => {
    if (isTool) return 'T1';
    if (preferredId && preferredId !== 'T1' && !usedPaletteIds.has(preferredId)) {
      usedPaletteIds.add(preferredId);
      return preferredId;
    }
    for (const id of paletteSlots) {
      if (!usedPaletteIds.has(id)) {
        usedPaletteIds.add(id);
        return id;
      }
    }
    return preferredId || 'C00';
  };

  const ensureInkLayer = (key, label, show = true, preferredRgb = null, preferredSlot = null) => {
    if (inkLayers.has(key)) {
      const existing = inkLayers.get(key);
      if (!existing.firstRgb && preferredRgb) existing.firstRgb = preferredRgb;
      return existing;
    }
    const labelMode = inferLayerModeFromLabel(label);
    const prefId = preferredSlot || (labelMode?.isTool
      ? 'T1'
      : (preferredRgb ? matchLayerColor(preferredRgb) : (labelMode?.mode === 'fill' ? 'C03' : labelMode?.mode === 'line' ? 'C02' : null)));
    const entry = {
      key,
      label: label || key,
      layerId: allocLayerSlot(prefId, !!labelMode?.isTool),
      show,
      order: layerOrderCounter++,
      hasFill: false,
      hasStroke: false,
      hasImage: false,
      firstRgb: preferredRgb,
      labelMode,
    };
    inkLayers.set(key, entry);
    return entry;
  };

  const rawItems = []; // { kind: 'vector'|'text'|'image', subpaths?, text?, fontSize?, x?, y?, corners?, center?, dataUrl?, layerKey, name, groupIds }
  let grpCounter = 0;

  function walk(node, parentMat, parentStyle, curLayerKey, curLayerShow, groupStack) {
    const tag = (node.tag || '').toLowerCase().replace(/^[^:]+:/, '');
    if (['defs', 'clippath', 'mask', 'style', 'metadata', 'namedview', 'title', 'desc'].includes(tag)) return;

    const attrs = node.attrs || {};
    const style = { ...parentStyle, ...parseStyleProps(attrs) };
    const isHidden = style.display === 'none' || style.visibility === 'hidden';
    const localMat = parseSvgTransform(attrs.transform);
    const mat = matMul(parentMat, localMat);

    const groupMode = attrs['inkscape:groupmode'] || '';
    const label = attrs['inkscape:label'] || attrs.id || '';
    const isTopLevelNamedLayer = (
      tag === 'g' &&
      curLayerKey === null &&
      groupStack.length === 0 &&
      /^(layer|strat|calque|ebene|capas?)[_\s-]?/i.test(label)
    );

    if (tag === 'g' && (groupMode === 'layer' || isTopLevelNamedLayer)) {
      const lKey = attrs.id || `layer_${layerOrderCounter}`;
      const layerVis = curLayerShow && !isHidden;
      const layerRgb = parseHexOrRgb(style.stroke) || parseHexOrRgb(style.fill) || null;
      ensureInkLayer(lKey, label || `Layer ${layerOrderCounter + 1}`, layerVis, layerRgb);
      for (const ch of node.children || []) {
        walk(ch, mat, style, lKey, layerVis, groupStack);
      }
      return;
    }

    if (isHidden) return;

    let nextGroupStack = groupStack;
    if (tag === 'g') {
      const gid = `inkgrp_${attrs.id || (++grpCounter)}`;
      nextGroupStack = [...groupStack, gid];
      for (const ch of node.children || []) {
        walk(ch, mat, style, curLayerKey, curLayerShow, nextGroupStack);
      }
      return;
    }

    if (tag === 'svg') {
      for (const ch of node.children || []) {
        walk(ch, mat, style, curLayerKey, curLayerShow, nextGroupStack);
      }
      return;
    }

    if (tag === 'image') {
      const rawHref = (attrs['xlink:href'] || attrs.href || '').trim();
      const dataUrl = rawHref.startsWith('data:') ? rawHref.replace(/\s+/g, '') : rawHref;
      const ix = parseFloat(attrs.x || 0);
      const iy = parseFloat(attrs.y || 0);
      const iw = parseFloat(attrs.width || 0);
      const ih = parseFloat(attrs.height || 0);
      if (dataUrl && /^(data:image\/|https?:\/\/|\/api\/)/i.test(dataUrl) && iw > 0 && ih > 0) {
        const imgLayerKey = curLayerKey || 'ink_raster_image';
        const imgLayer = ensureInkLayer(
          imgLayerKey,
          curLayerKey ? undefined : 'Imagine (Raster)',
          curLayerShow,
          null,
          curLayerKey ? null : 'C15'
        );
        imgLayer.hasImage = true;
        rawItems.push({
          kind: 'image',
          dataUrl,
          pTL: matApply(mat, ix, iy),
          pTR: matApply(mat, ix + iw, iy),
          pBL: matApply(mat, ix, iy + ih),
          pBR: matApply(mat, ix + iw, iy + ih),
          pC: matApply(mat, ix + iw / 2, iy + ih / 2),
          layerKey: imgLayerKey,
          name: label || `${fileName} (Imagine)`,
          // state.js stores groupIds as [innermost, ..., outermost] so .pop() dissolves outermost first
          groupIds: nextGroupStack.length ? [...nextGroupStack].reverse() : undefined,
        });
      }
      return;
    }

    const strokeRgb = parseHexOrRgb(style.stroke);
    const fillRgb = style.fill === undefined ? [0, 0, 0] : parseHexOrRgb(style.fill);
    const shapeRgb = strokeRgb || fillRgb || null;
    const activeLayerKey = curLayerKey || `color_${matchLayerColor(shapeRgb)}`;
    const layerMeta = ensureInkLayer(
      activeLayerKey,
      curLayerKey ? undefined : `Strat ${matchLayerColor(shapeRgb)}`,
      curLayerShow,
      shapeRgb
    );

    const pushVector = (sps) => {
      if (!sps || !sps.length) return;
      const worldSps = sps.map(sp => ({
        closed: sp.closed,
        points: sp.points.map(p => matApply(mat, p.x, p.y)),
      }));
      if (fillRgb) layerMeta.hasFill = true;
      if (strokeRgb) layerMeta.hasStroke = true;
      rawItems.push({
        kind: 'vector',
        subpaths: worldSps,
        layerKey: activeLayerKey,
        name: label || `${fileName}`,
        // state.js stores groupIds as [innermost, ..., outermost] so .pop() dissolves outermost first
        groupIds: nextGroupStack.length ? [...nextGroupStack].reverse() : undefined,
      });
    };

    if (tag === 'path') {
      if (attrs.d) pushVector(parseSvgPathData(attrs.d));
    } else if (tag === 'rect') {
      const x = parseFloat(attrs.x || 0);
      const y = parseFloat(attrs.y || 0);
      const w = parseFloat(attrs.width || 0);
      const h = parseFloat(attrs.height || 0);
      const rx = Math.min(w / 2, Math.max(0, parseFloat(attrs.rx || attrs.ry || 0)));
      const ry = Math.min(h / 2, Math.max(0, parseFloat(attrs.ry || attrs.rx || 0)));
      if (w > 0 && h > 0) {
        if (rx > 0.01 && ry > 0.01) {
          const pts = [];
          const corners = [
            { cx: x + w - rx, cy: y + ry, a0: -Math.PI / 2, a1: 0 },
            { cx: x + w - rx, cy: y + h - ry, a0: 0, a1: Math.PI / 2 },
            { cx: x + rx, cy: y + h - ry, a0: Math.PI / 2, a1: Math.PI },
            { cx: x + rx, cy: y + ry, a0: Math.PI, a1: Math.PI * 1.5 },
          ];
          for (const c of corners) {
            for (let i = 0; i <= 8; i++) {
              const a = c.a0 + ((c.a1 - c.a0) * i) / 8;
              pts.push({ x: c.cx + Math.cos(a) * rx, y: c.cy + Math.sin(a) * ry });
            }
          }
          pushVector([{ closed: true, points: pts }]);
        } else {
          pushVector([{
            closed: true,
            points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
          }]);
        }
      }
    } else if (tag === 'circle') {
      const cx = parseFloat(attrs.cx || 0), cy = parseFloat(attrs.cy || 0), r = parseFloat(attrs.r || 0);
      if (r > 0) {
        const pts = [];
        for (let i = 0; i < 64; i++) {
          const a = (i / 64) * Math.PI * 2;
          pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
        }
        pushVector([{ closed: true, points: pts }]);
      }
    } else if (tag === 'ellipse') {
      const cx = parseFloat(attrs.cx || 0), cy = parseFloat(attrs.cy || 0);
      const rx = parseFloat(attrs.rx || 0), ry = parseFloat(attrs.ry || 0);
      if (rx > 0 && ry > 0) {
        const pts = [];
        for (let i = 0; i < 64; i++) {
          const a = (i / 64) * Math.PI * 2;
          pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
        }
        pushVector([{ closed: true, points: pts }]);
      }
    } else if (tag === 'line') {
      const x1 = parseFloat(attrs.x1 || 0), y1 = parseFloat(attrs.y1 || 0);
      const x2 = parseFloat(attrs.x2 || 0), y2 = parseFloat(attrs.y2 || 0);
      pushVector([{ closed: false, points: [{ x: x1, y: y1 }, { x: x2, y: y2 }] }]);
    } else if (tag === 'polyline' || tag === 'polygon') {
      const nums = (attrs.points || '').trim().split(/[\s,]+/).map(Number);
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
      if (pts.length >= 2) pushVector([{ closed: tag === 'polygon', points: pts }]);
    } else if (tag === 'text') {
      const txt = collectXmlText(node).trim();
      if (txt) {
        const tx = parseFloat(attrs.x || node.children?.[0]?.attrs?.x || 0);
        const ty = parseFloat(attrs.y || node.children?.[0]?.attrs?.y || 0);
        const pos = matApply(mat, tx, ty);
        const scaleY = Math.hypot(mat[2], mat[3]) || 1;
        let rawFsMm = null;
        if (style['font-size']) {
          const fm = String(style['font-size']).trim().match(/^([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z%]*)$/i);
          if (fm) {
            const n = parseFloat(fm[1]);
            const u = (fm[2] || '').toLowerCase();
            if (u === 'mm') rawFsMm = n;
            else if (u === 'cm') rawFsMm = n * 10;
            else if (u === 'in') rawFsMm = n * 25.4;
            else if (u === 'pt') rawFsMm = n * (25.4 / 72);
            else rawFsMm = n * scaleY; // unitless or px = SVG user units!
          }
        }
        // CSS font-size is em-box; vector cap-height is ~0.75x of em-box so width & height match Inkscape 1:1
        const fontSize = Math.max(1.2, Math.min(200, (rawFsMm || (12 * scaleY)) * 0.75));
        const textAnchor = (style['text-anchor'] || 'start').trim().toLowerCase();
        if (fillRgb) layerMeta.hasFill = true;
        if (strokeRgb) layerMeta.hasStroke = true;
        rawItems.push({
          kind: 'text',
          text: txt,
          fontSize,
          textAnchor,
          x: pos.x,
          y: pos.y,
          layerKey: activeLayerKey,
          name: label || `Text: ${txt.slice(0, 16)}`,
          groupIds: nextGroupStack.length ? [...nextGroupStack].reverse() : undefined,
        });
      }
      return;
    }

    for (const ch of node.children || []) {
      walk(ch, mat, style, curLayerKey, curLayerShow, nextGroupStack);
    }
  }

  walk(svg, rootMat, {}, null, true, []);

  // Flip Y (SVG Y-down -> BurnStitch Y-up Cartesian mm using Inkscape page height!)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const flipY = (y) => pageHeightMm - y;

  for (const item of rawItems) {
    if (item.kind === 'vector') {
      for (const sp of item.subpaths) {
        for (const p of sp.points) {
          p.y = flipY(p.y);
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
      }
    } else if (item.kind === 'text') {
      item.y = flipY(item.y);
      if (item.x < minX) minX = item.x;
      if (item.x > maxX) maxX = item.x;
      if (item.y < minY) minY = item.y;
      if (item.y > maxY) maxY = item.y;
    } else if (item.kind === 'image') {
      const corners = [item.pTL, item.pTR, item.pBL, item.pBR];
      for (const c of corners) {
        c.y = flipY(c.y);
        if (c.x < minX) minX = c.x;
        if (c.x > maxX) maxX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.y > maxY) maxY = c.y;
      }
      item.pC.y = flipY(item.pC.y);
    }
  }

  if (!isFinite(minX)) {
    return { objects: [], textSpecs: [], bitmapSpecs: [], layerConfigs: [], pageWidthMm, pageHeightMm };
  }

  // If an Inkscape layer mixes BOTH vector shapes and raster images, split images into a dedicated
  // raster layer so the user can tune DPI/Dither/Power independently from Cut/Fill vectors!
  for (const item of rawItems) {
    if (item.kind !== 'image') continue;
    const l = inkLayers.get(item.layerKey);
    if (l && (l.hasFill || l.hasStroke)) {
      const splitKey = `${l.key}__img`;
      const imgLayer = ensureInkLayer(splitKey, `${l.label} (Imagine)`, l.show, null, 'C15');
      imgLayer.hasImage = true;
      item.layerKey = splitKey;
    }
  }

  // When preservePageCoords is enabled (Inkscape Sync / Inkscape SVGs), ALWAYS preserve exact 1:1
  // Inkscape page coordinates — even if spare/draft elements are parked outside the page (e.g. x < 0)!
  const shiftX = preservePageCoords ? 0 : ((bedWidth - (maxX - minX)) / 2 - minX);
  const shiftY = preservePageCoords ? 0 : ((bedHeight - (maxY - minY)) / 2 - minY);

  // Build layerConfigs preserving Inkscape layer labels, Cut vs Fill vs Image detection, and visibility
  const layerConfigs = [];
  for (const l of inkLayers.values()) {
    let mode = 'line';
    let airAssist = true;
    if (l.hasImage && !l.hasFill && !l.hasStroke) {
      mode = 'image';
      airAssist = false;
    } else if (l.labelMode) {
      mode = l.labelMode.mode;
      airAssist = l.labelMode.airAssist;
    } else if (l.hasFill && l.hasStroke) {
      mode = 'fill+line';
      airAssist = false;
    } else if (l.hasFill && !l.hasStroke) {
      mode = 'fill';
      airAssist = false;
    } else {
      mode = 'line';
      airAssist = true;
    }
    layerConfigs.push({
      layerId: l.layerId,
      inkKey: l.key,
      name: l.label,
      mode,
      airAssist,
      show: l.show,
      output: l.show && mode !== 'tool',
      order: l.order,
    });
  }

  const objects = [];
  const textSpecs = [];
  const bitmapSpecs = [];
  for (const item of rawItems) {
    const lMeta = inkLayers.get(item.layerKey);
    const layerId = lMeta ? lMeta.layerId : 'C00';
    if (item.kind === 'vector') {
      const shifted = item.subpaths.map(sp => ({
        closed: sp.closed,
        points: sp.points.map(p => ({ x: p.x + shiftX, y: p.y + shiftY })),
      }));
      const obj = createPathObjectFromWorldSubpaths(shifted, { name: item.name, layerId });
      if (obj) {
        if (item.groupIds?.length) obj.groupIds = item.groupIds;
        objects.push(obj);
      }
    } else if (item.kind === 'text') {
      textSpecs.push({
        text: item.text,
        fontSize: item.fontSize,
        textAnchor: item.textAnchor || 'start',
        x: item.x + shiftX,
        y: item.y + shiftY,
        cx: item.x + shiftX,
        cy: item.y + shiftY,
        layerId,
        name: item.name,
        groupIds: item.groupIds,
      });
    } else if (item.kind === 'image') {
      const vx = item.pTR.x - item.pTL.x;
      const vy = item.pTR.y - item.pTL.y;
      const ux = item.pBL.x - item.pTL.x;
      const uy = item.pBL.y - item.pTL.y;
      const worldW = Math.max(0.5, Math.hypot(vx, vy));
      const worldH = Math.max(0.5, Math.hypot(ux, uy));
      const det = vx * uy - vy * ux;
      const flipX = det > 0;
      const rotRad = flipX ? Math.atan2(-vy, -vx) : Math.atan2(vy, vx);
      let rotation = (rotRad * 180) / Math.PI;
      if (Math.abs(rotation) < 0.01) rotation = 0;
      bitmapSpecs.push({
        name: item.name,
        layerId,
        cx: item.pC.x + shiftX,
        cy: item.pC.y + shiftY,
        w: worldW,
        h: worldH,
        rotation,
        flipX,
        flipY: false,
        dataUrl: item.dataUrl,
        groupIds: item.groupIds,
      });
    }
  }

  return { objects, textSpecs, bitmapSpecs, layerConfigs, pageWidthMm, pageHeightMm };
}

function escapeXmlAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmtSvgNum(n) {
  const v = Math.abs(n) < 1e-4 ? 0 : n;
  return v.toFixed(3).replace(/\.?0+$/, '') || '0';
}

/**
 * Exports the active BurnStitch state into a 1:1 mm Inkscape-native SVG preserving:
 * - Page size = bedWidth × bedHeight mm (exact 0.000mm round-trip with importInkscapeSVG!)
 * - All layers (`inkscape:groupmode="layer"`, label, visibility, Cut/Fill/Image/Tool styling)
 * - Nested Groups (`<g>`)
 * - Vector shapes (`<path>`), `<text>`, and embedded raster `<image>` (with rotation & flip)
 */
export function exportInkscapeSVG(state) {
  const bedW = Math.max(10, Number(state?.machine?.bedWidth) || 600);
  const bedH = Math.max(10, Number(state?.machine?.bedHeight) || 600);
  const objects = state?.objects || [];
  const layers = state?.layers || {};
  const flipY = (y) => bedH - y;

  // Determine ordered used layers (keep exact layer order!)
  const usedIds = new Set(objects.map(o => o.layerId));
  const usedLayers = Object.values(layers)
    .filter(l => usedIds.has(l.id))
    .sort((a, b) => a.order - b.order);

  const shapeStyleForLayer = (layer) => {
    const col = layer?.color || '#000000';
    if (layer?.isTool || layer?.mode === 'tool') {
      return `fill:none;stroke:${col};stroke-width:0.25;stroke-dasharray:2,2`;
    }
    if (layer?.mode === 'fill') {
      return `fill:${col};stroke:none`;
    }
    if (layer?.mode === 'fill+line') {
      return `fill:${col};fill-opacity:0.35;stroke:${col};stroke-width:0.25`;
    }
    return `fill:none;stroke:${col};stroke-width:0.25;stroke-linecap:round;stroke-linejoin:round`;
  };

  const renderObjectSvg = (obj, layer, indent) => {
    const safeId = escapeXmlAttr(obj.id || 'obj');
    const safeLbl = obj.name ? ` inkscape:label="${escapeXmlAttr(obj.name)}"` : '';
    const style = shapeStyleForLayer(layer);

    if (obj.type === 'image' && obj.dataUrl) {
      const w = Math.max(0.5, Number(obj.w) || 10);
      const h = Math.max(0.5, Number(obj.h) || 10);
      const cxSvg = Number(obj.cx) || 0;
      const cySvg = flipY(Number(obj.cy) || 0);
      const x = cxSvg - w / 2;
      const y = cySvg - h / 2;
      const transforms = [];
      if (obj.rotation) transforms.push(`rotate(${fmtSvgNum(-obj.rotation)} ${fmtSvgNum(cxSvg)} ${fmtSvgNum(cySvg)})`);
      if (obj.flipX || obj.flipY) {
        const sx = obj.flipX ? -1 : 1;
        const sy = obj.flipY ? -1 : 1;
        transforms.push(`translate(${fmtSvgNum(cxSvg)} ${fmtSvgNum(cySvg)}) scale(${sx} ${sy}) translate(${fmtSvgNum(-cxSvg)} ${fmtSvgNum(-cySvg)})`);
      }
      const trAttr = transforms.length ? ` transform="${transforms.join(' ')}"` : '';
      return `${indent}<image id="${safeId}"${safeLbl} x="${fmtSvgNum(x)}" y="${fmtSvgNum(y)}" width="${fmtSvgNum(w)}" height="${fmtSvgNum(h)}" preserveAspectRatio="none"${trAttr} xlink:href="${escapeXmlAttr(obj.dataUrl)}" />`;
    }

    if (obj.type === 'text' && obj.text) {
      const col = layer?.color || '#000000';
      const fsEm = Math.max(1.6, (Number(obj.fontSize) || 12) / 0.75);
      const xSvg = Number(obj.cx) || 0;
      const baselineYWorld = (Number(obj.cy) || 0) - (Number(obj.h) || obj.fontSize || 12) * 0.45;
      const ySvg = flipY(baselineYWorld);
      const trAttr = obj.rotation
        ? ` transform="rotate(${fmtSvgNum(-obj.rotation)} ${fmtSvgNum(xSvg)} ${fmtSvgNum(ySvg)})"`
        : '';
      return `${indent}<text id="${safeId}"${safeLbl} x="${fmtSvgNum(xSvg)}" y="${fmtSvgNum(ySvg)}" text-anchor="middle"${trAttr} style="font-size:${fmtSvgNum(fsEm)}px;font-family:Arial,sans-serif;fill:${col};stroke:none">${escapeXmlAttr(obj.text)}</text>`;
    }

    const polys = getWorldPolylines(obj);
    if (!polys.length) return '';
    const dParts = [];
    for (const sp of polys) {
      if (!sp.points || sp.points.length < 2) continue;
      dParts.push(`M ${fmtSvgNum(sp.points[0].x)} ${fmtSvgNum(flipY(sp.points[0].y))}`);
      for (let i = 1; i < sp.points.length; i++) {
        dParts.push(`L ${fmtSvgNum(sp.points[i].x)} ${fmtSvgNum(flipY(sp.points[i].y))}`);
      }
      if (sp.closed) dParts.push('Z');
    }
    if (!dParts.length) return '';
    return `${indent}<path id="${safeId}"${safeLbl} d="${dParts.join(' ')}" style="${style}" />`;
  };

  // Build nested <g> tree for objects within a layer (groupIds is [innermost, ..., outermost])
  const buildGroupNodes = (objs, layer, indent) => {
    const rootNode = { id: null, children: new Map(), items: [] };
    for (const o of objs) {
      const chain = Array.isArray(o.groupIds) && o.groupIds.length ? [...o.groupIds].reverse() : [];
      let cur = rootNode;
      for (const gid of chain) {
        if (!cur.children.has(gid)) {
          cur.children.set(gid, { id: gid, children: new Map(), items: [] });
        }
        cur = cur.children.get(gid);
      }
      cur.items.push(o);
    }

    const lines = [];
    const emitNode = (node, pad) => {
      for (const o of node.items) {
        const s = renderObjectSvg(o, layer, pad);
        if (s) lines.push(s);
      }
      for (const [gid, child] of node.children.entries()) {
        lines.push(`${pad}<g id="${escapeXmlAttr(gid)}">`);
        emitNode(child, pad + '  ');
        lines.push(`${pad}</g>`);
      }
    };
    emitNode(rootNode, indent);
    return lines;
  };

  const projName = state?.projectName || 'BurnStitch_Design';
  const docName = projName.toLowerCase().endsWith('.svg') ? projName : `${projName}.svg`;
  const out = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg"`,
    `     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"`,
    `     xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"`,
    `     xmlns:xlink="http://www.w3.org/1999/xlink"`,
    `     width="${fmtSvgNum(bedW)}mm" height="${fmtSvgNum(bedH)}mm"`,
    `     viewBox="0 0 ${fmtSvgNum(bedW)} ${fmtSvgNum(bedH)}"`,
    `     version="1.1"`,
    `     sodipodi:docname="${escapeXmlAttr(docName)}">`,
    `  <sodipodi:namedview id="namedview1" pagecolor="#ffffff" bordercolor="#666666" inkscape:document-units="mm" units="mm" showgrid="true" />`,
  ];

  for (const layer of usedLayers) {
    const layerObjs = objects.filter(o => o.layerId === layer.id);
    if (!layerObjs.length) continue;
    // Strip redundant "C02 " prefix so round-trips don't accumulate prefixes
    const cleanLabel = String(layer.name || layer.id).replace(new RegExp(`^${layer.id}\\s+`), '').trim() || layer.id;
    const disp = layer.show === false ? ' style="display:none"' : '';
    out.push(`  <g inkscape:groupmode="layer" id="bs_layer_${escapeXmlAttr(layer.id)}" inkscape:label="${escapeXmlAttr(cleanLabel)}"${disp}>`);
    out.push(...buildGroupNodes(layerObjs, layer, '    '));
    out.push('  </g>');
  }

  out.push('</svg>');
  return out.join('\n');
}
