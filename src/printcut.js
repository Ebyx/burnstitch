// Print & Cut Engine: Large Pattern Tile Slicing + Registration Crosshairs + 2-Point Rigid Alignment
import { getWorldPolylines, getCombinedBounds, rotatePoint } from './geometry.js';

/**
 * Liang-Barsky exact line segment clipping against an axis-aligned rectangle [minX,maxX] x [minY,maxY].
 * Returns { a: {x,y}, b: {x,y} } or null if completely outside.
 */
export function clipSegmentToRect(ax, ay, bx, by, rect) {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dy, dy];
  const q = [ax - rect.minX, rect.maxX - ax, ay - rect.minY, rect.maxY - ay];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }

  if (t1 < t0) return null;
  return {
    a: { x: ax + t0 * dx, y: ay + t0 * dy },
    b: { x: ax + t1 * dx, y: ay + t1 * dy },
  };
}

/**
 * Clips a polyline against a tile rectangle, preserving connected runs cleanly.
 */
export function clipPolylineToRect(sp, rect) {
  const pts = sp.points;
  if (!pts || pts.length < 2) return [];
  const count = sp.closed ? pts.length : pts.length - 1;
  const outPaths = [];
  let cur = null;

  for (let i = 0; i < count; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    const clipped = clipSegmentToRect(p0.x, p0.y, p1.x, p1.y, rect);
    if (!clipped) {
      if (cur && cur.points.length >= 2) outPaths.push(cur);
      cur = null;
      continue;
    }
    if (!cur) {
      cur = { closed: false, points: [clipped.a, clipped.b] };
    } else {
      const last = cur.points[cur.points.length - 1];
      if (Math.hypot(last.x - clipped.a.x, last.y - clipped.a.y) < 1e-3) {
        cur.points.push(clipped.b);
      } else {
        if (cur.points.length >= 2) outPaths.push(cur);
        cur = { closed: false, points: [clipped.a, clipped.b] };
      }
    }
  }
  if (cur && cur.points.length >= 2) outPaths.push(cur);

  // Mark closed if start meets end
  for (const op of outPaths) {
    if (op.points.length >= 4) {
      const f = op.points[0], l = op.points[op.points.length - 1];
      if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-3) {
        op.points.pop();
        op.closed = true;
      }
    }
  }
  return outPaths;
}

/**
 * Creates a small laser registration crosshair (+ circle) at (x, y) in mm.
 */
export function makeRegistrationMark(x, y, sizeMm = 8) {
  const r = sizeMm / 2;
  const circlePts = [];
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    circlePts.push({ x: x + Math.cos(a) * (r * 0.55), y: y + Math.sin(a) * (r * 0.55) });
  }
  return [
    { closed: false, points: [{ x: x - r, y }, { x: x + r, y }] },
    { closed: false, points: [{ x, y: y - r }, { x, y: y + r }] },
    { closed: true, points: circlePts },
  ];
}

/**
 * Slices all active vector objects into bed-sized tiles (Print & Cut segments) with registration marks.
 * Returns { cols, rows, bounds, tiles: Array<{ index, col, row, rect, marks, objectsByLayer }> }
 */
export function buildPatternTiles(objects, layers, { tileWidth = 560, tileHeight = 560, addMarks = true, marginMm = 15 } = {}) {
  const active = objects.filter(o => {
    const l = layers[o.layerId];
    return l && !l.isTool && l.output && l.show && o.type !== 'image';
  });
  if (!active.length) return null;

  const bounds = getCombinedBounds(active);
  const tw = Math.max(50, Number(tileWidth) || 560);
  const th = Math.max(50, Number(tileHeight) || 560);

  const cols = Math.max(1, Math.ceil(bounds.width / tw));
  const rows = Math.max(1, Math.ceil(bounds.height / th));

  // Pre-extract world polylines per layer
  const layerPolys = new Map();
  for (const obj of active) {
    const polys = getWorldPolylines(obj);
    if (!layerPolys.has(obj.layerId)) layerPolys.set(obj.layerId, []);
    layerPolys.get(obj.layerId).push(...polys);
  }

  const tiles = [];
  let index = 0;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const rect = {
        minX: bounds.minX + c * tw,
        maxX: bounds.minX + (c + 1) * tw,
        minY: bounds.minY + r * th,
        maxY: bounds.minY + (r + 1) * th,
      };

      const clippedByLayer = new Map();
      let totalPaths = 0;

      for (const [lid, polys] of layerPolys.entries()) {
        const list = [];
        for (const sp of polys) {
          const pieces = clipPolylineToRect(sp, rect);
          list.push(...pieces);
        }
        if (list.length) {
          clippedByLayer.set(lid, list);
          totalPaths += list.length;
        }
      }

      // Registration target points placed near tile edges so adjacent tiles share exact alignment marks
      const marks = [];
      if (addMarks && (cols > 1 || rows > 1)) {
        const inset = Math.min(20, tw * 0.1, th * 0.1);
        // Bottom-left & top-right seam alignment targets inside the tile
        const m1 = { x: rect.minX + inset, y: rect.minY + inset, label: 'T1' };
        const m2 = { x: Math.min(rect.maxX, bounds.maxX) - inset, y: Math.min(rect.maxY, bounds.maxY) - inset, label: 'T2' };
        if (Math.hypot(m2.x - m1.x, m2.y - m1.y) > 10) {
          marks.push(m1, m2);
        } else {
          marks.push(m1, { x: rect.minX + Math.min(tw, 80), y: rect.minY + inset, label: 'T2' });
        }
      }

      if (totalPaths > 0) {
        index++;
        tiles.push({
          index,
          col: c + 1,
          row: r + 1,
          rect,
          shiftToBed: { x: marginMm - rect.minX, y: marginMm - rect.minY },
          marks,
          clippedByLayer,
          pathCount: totalPaths,
        });
      }
    }
  }

  return { cols, rows, bounds, tileWidth: tw, tileHeight: th, tiles };
}

/**
 * Computes exact 2D Rigid Alignment Transform (Print & Cut 2-Target Wizard)
 * mapping design targets (d1, d2) onto physical laser targets (m1, m2).
 * Returns { angleDeg, scale, transformPoint(x, y) }
 */
export function computePrintCutAlignment(d1, d2, m1, m2, allowScale = false) {
  const ddx = d2.x - d1.x, ddy = d2.y - d1.y;
  const mdx = m2.x - m1.x, mdy = m2.y - m1.y;
  const dLen = Math.hypot(ddx, ddy);
  const mLen = Math.hypot(mdx, mdy);

  if (dLen < 1e-3 || mLen < 1e-3) {
    throw new Error('Cele doua puncte tinta trebuie sa fie la cel putin 10 mm distanta.');
  }

  const dAng = Math.atan2(ddy, ddx);
  const mAng = Math.atan2(mdy, mdx);
  const rotRad = mAng - dAng;
  const angleDeg = (rotRad * 180) / Math.PI;
  const scale = allowScale ? (mLen / dLen) : 1.0;

  const cos = Math.cos(rotRad) * scale;
  const sin = Math.sin(rotRad) * scale;

  return {
    angleDeg,
    scale: mLen / dLen,
    transformPoint(x, y) {
      const rx = x - d1.x;
      const ry = y - d1.y;
      return {
        x: m1.x + rx * cos - ry * sin,
        y: m1.y + rx * sin + ry * cos,
      };
    },
  };
}
