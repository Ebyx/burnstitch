// 2D Computational Geometry, Transforms, Offsetting, Scanline Fill & Path Optimization
import { buildVectorText, buildRichVectorText } from './font.js';

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function rotatePoint(x, y, angleDeg) {
  if (!angleDeg) return { x, y };
  const rad = angleDeg * DEG2RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: x * c - y * s, y: x * s + y * c };
}

export function transformLocalToWorld(lx, ly, obj) {
  const sx = obj.flipX ? -1 : 1;
  const sy = obj.flipY ? -1 : 1;
  const p = rotatePoint(lx * sx, ly * sy, obj.rotation || 0);
  return { x: p.x + obj.cx, y: p.y + obj.cy };
}

export function transformWorldToLocal(wx, wy, obj) {
  const dx = wx - obj.cx;
  const dy = wy - obj.cy;
  const p = rotatePoint(dx, dy, -(obj.rotation || 0));
  return {
    x: obj.flipX ? -p.x : p.x,
    y: obj.flipY ? -p.y : p.y,
  };
}

/**
 * Generates unrotated local-space polylines centered at (0,0) for any object.
 * Returns Array<{ points: Array<{x,y}>, closed: boolean }>
 */
export function getLocalPolylines(obj) {
  const hw = (obj.w || 0) / 2;
  const hh = (obj.h || 0) / 2;

  if (obj.type === 'rect') {
    const r = Math.min(Math.max(0, obj.rx || 0), hw, hh);
    if (r < 0.01) {
      return [{
        closed: true,
        points: [
          { x: -hw, y: -hh },
          { x: hw, y: -hh },
          { x: hw, y: hh },
          { x: -hw, y: hh },
        ],
      }];
    }
    const pts = [];
    const segs = 10;
    const corners = [
      { cx: hw - r, cy: -hh + r, a0: -Math.PI / 2, a1: 0 },
      { cx: hw - r, cy: hh - r, a0: 0, a1: Math.PI / 2 },
      { cx: -hw + r, cy: hh - r, a0: Math.PI / 2, a1: Math.PI },
      { cx: -hw + r, cy: -hh + r, a0: Math.PI, a1: Math.PI * 1.5 },
    ];
    for (const c of corners) {
      for (let i = 0; i <= segs; i++) {
        const a = c.a0 + ((c.a1 - c.a0) * i) / segs;
        pts.push({ x: c.cx + Math.cos(a) * r, y: c.cy + Math.sin(a) * r });
      }
    }
    return [{ closed: true, points: pts }];
  }

  if (obj.type === 'ellipse') {
    const radiusMax = Math.max(hw, hh, 1);
    const segs = Math.max(32, Math.min(180, Math.ceil(radiusMax * 2.5)));
    const pts = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push({ x: Math.cos(a) * hw, y: Math.sin(a) * hh });
    }
    return [{ closed: true, points: pts }];
  }

  if (obj.type === 'polygon') {
    const sides = Math.max(3, Math.round(obj.sides || 6));
    const starRatio = obj.starRatio || 0;
    const pts = [];
    if (starRatio > 0 && starRatio < 1) {
      const total = sides * 2;
      for (let i = 0; i < total; i++) {
        const a = Math.PI / 2 + (i / total) * Math.PI * 2;
        const mult = i % 2 === 0 ? 1 : starRatio;
        pts.push({ x: Math.cos(a) * hw * mult, y: Math.sin(a) * hh * mult });
      }
    } else {
      for (let i = 0; i < sides; i++) {
        const a = Math.PI / 2 + (i / sides) * Math.PI * 2;
        pts.push({ x: Math.cos(a) * hw, y: Math.sin(a) * hh });
      }
    }
    return [{ closed: true, points: pts }];
  }

  if (obj.type === 'text') {
    const built = buildRichVectorText(obj.text || 'Atelier', {
      fontId: obj.fontId || 'hershey',
      fontSize: obj.fontSize || 20,
      letterSpacing: obj.letterSpacing ?? 1.2,
      arcDeg: obj.arcDeg || 0,
    });
    const sx = built.width > 0 ? (obj.w || built.width) / built.width : 1;
    const sy = built.height > 0 ? (obj.h || built.height) / built.height : 1;
    return built.subpaths.map(sp => ({
      closed: sp.closed,
      points: sp.points.map(p => ({ x: p.x * sx, y: p.y * sy })),
    }));
  }

  if (obj.type === 'path' && Array.isArray(obj.subpaths)) {
    const baseW = obj.baseW || obj.w || 1;
    const baseH = obj.baseH || obj.h || 1;
    const sx = baseW > 1e-6 ? (obj.w / baseW) : 1;
    const sy = baseH > 1e-6 ? (obj.h / baseH) : 1;
    return obj.subpaths.map(sp => ({
      closed: !!sp.closed,
      points: sp.points.map(p => ({ x: p.x * sx, y: p.y * sy })),
    }));
  }

  if (obj.type === 'image') {
    return [{
      closed: true,
      points: [
        { x: -hw, y: -hh },
        { x: hw, y: -hh },
        { x: hw, y: hh },
        { x: -hw, y: hh },
      ],
    }];
  }

  return [];
}

/**
 * Returns world-space mm polylines for any object.
 */
export function getWorldPolylines(obj) {
  const local = getLocalPolylines(obj);
  return local.map(sp => ({
    closed: sp.closed,
    points: sp.points.map(p => transformLocalToWorld(p.x, p.y, obj)),
  }));
}

/**
 * Computes world-space axis-aligned bounding box for an object.
 */
export function getObjectBounds(obj) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

  if (obj.type === 'image' || obj.type === 'rect') {
    const hw = (obj.w || 0) / 2;
    const hh = (obj.h || 0) / 2;
    const corners = [
      { x: -hw, y: -hh },
      { x: hw, y: -hh },
      { x: hw, y: hh },
      { x: -hw, y: hh },
    ];
    for (const c of corners) {
      const w = transformLocalToWorld(c.x, c.y, obj);
      if (w.x < minX) minX = w.x;
      if (w.x > maxX) maxX = w.x;
      if (w.y < minY) minY = w.y;
      if (w.y > maxY) maxY = w.y;
    }
  } else {
    const polys = getWorldPolylines(obj);
    for (const sp of polys) {
      for (const p of sp.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }

  if (!isFinite(minX)) {
    return {
      minX: obj.cx - (obj.w || 0) / 2,
      maxX: obj.cx + (obj.w || 0) / 2,
      minY: obj.cy - (obj.h || 0) / 2,
      maxY: obj.cy + (obj.h || 0) / 2,
      width: obj.w || 0,
      height: obj.h || 0,
      cx: obj.cx,
      cy: obj.cy,
    };
  }

  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

export function getCombinedBounds(objects) {
  if (!objects || !objects.length) return null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const obj of objects) {
    const b = getObjectBounds(obj);
    if (b.minX < minX) minX = b.minX;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

export function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function pointInPolygon(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

export function hitTestObject(wx, wy, obj, toleranceMm = 2.0, treatClosedAsFilled = false) {
  const b = getObjectBounds(obj);
  if (wx < b.minX - toleranceMm || wx > b.maxX + toleranceMm ||
      wy < b.minY - toleranceMm || wy > b.maxY + toleranceMm) {
    return false;
  }

  if (obj.type === 'image') {
    const lp = transformWorldToLocal(wx, wy, obj);
    return Math.abs(lp.x) <= obj.w / 2 + toleranceMm && Math.abs(lp.y) <= obj.h / 2 + toleranceMm;
  }

  if (obj.type === 'text') {
    const lp = transformWorldToLocal(wx, wy, obj);
    return Math.abs(lp.x) <= obj.w / 2 + toleranceMm && Math.abs(lp.y) <= obj.h / 2 + toleranceMm;
  }

  const polys = getWorldPolylines(obj);
  for (const sp of polys) {
    const pts = sp.points;
    if (pts.length < 2) continue;
    for (let i = 0; i < pts.length - 1; i++) {
      if (distToSegment(wx, wy, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y) <= toleranceMm) {
        return true;
      }
    }
    if (sp.closed && pts.length >= 3) {
      if (distToSegment(wx, wy, pts[pts.length - 1].x, pts[pts.length - 1].y, pts[0].x, pts[0].y) <= toleranceMm) {
        return true;
      }
      if (treatClosedAsFilled && pointInPolygon(wx, wy, pts)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Exact Liang-Barsky test: returns true if segment (ax,ay)-(bx,by) intersects axis-aligned rect.
 */
export function segmentIntersectsRect(ax, ay, bx, by, rect) {
  const dx = bx - ax, dy = by - ay;
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - rect.minX, rect.maxX - ax, ay - rect.minY, rect.maxY - ay];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

/**
 * LightBurn-style directional marquee selection check:
 * - mode === 'enclosing' (Left -> Right, Red solid box): object must be 100% inside rect.
 * - mode === 'crossing'  (Right -> Left, Green dashed box): object is selected if touched/crossed by rect.
 */
export function testMarqueeSelection(obj, rect, mode = 'enclosing', treatClosedAsFilled = false) {
  const b = getObjectBounds(obj);
  if (mode === 'enclosing') {
    return b.minX >= rect.minX && b.maxX <= rect.maxX && b.minY >= rect.minY && b.maxY <= rect.maxY;
  }

  // Crossing mode: fast AABB reject
  if (b.maxX < rect.minX || b.minX > rect.maxX || b.maxY < rect.minY || b.minY > rect.maxY) {
    return false;
  }

  // If object is completely inside rect, it's definitely selected
  if (b.minX >= rect.minX && b.maxX <= rect.maxX && b.minY >= rect.minY && b.maxY <= rect.maxY) {
    return true;
  }

  const rcx = (rect.minX + rect.maxX) / 2;
  const rcy = (rect.minY + rect.maxY) / 2;

  if (obj.type === 'image') {
    const lp = transformWorldToLocal(rcx, rcy, obj);
    if (Math.abs(lp.x) <= obj.w / 2 && Math.abs(lp.y) <= obj.h / 2) return true;
  }

  const polys = getWorldPolylines(obj);
  for (const sp of polys) {
    const pts = sp.points;
    if (!pts || pts.length < 2) continue;
    const count = sp.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i], c = pts[(i + 1) % pts.length];
      if (segmentIntersectsRect(a.x, a.y, c.x, c.y, rect)) return true;
    }
    if (sp.closed && treatClosedAsFilled && pts.length >= 3) {
      if (pointInPolygon(rcx, rcy, pts)) return true;
    }
  }
  return false;
}

/**
 * Signed area of polygon (>0 means CCW in standard Cartesian Y-up coordinates).
 */
export function polygonSignedArea(pts) {
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += (pts[j].x * pts[i].y - pts[i].x * pts[j].y);
  }
  return area * 0.5;
}

/**
 * Offsets closed polylines outward (delta > 0) or inward (delta < 0) with miter limiting.
 * Used for kerf compensation and the interactive Offset Outline tool.
 */
export function offsetPolyline(sp, deltaMm) {
  if (!deltaMm || Math.abs(deltaMm) < 1e-4 || !sp.closed || sp.points.length < 3) {
    return sp;
  }
  // Remove consecutive duplicate points
  const pts = [];
  for (const p of sp.points) {
    if (!pts.length || dist(pts[pts.length - 1], p) > 1e-4) {
      pts.push(p);
    }
  }
  if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-4) {
    pts.pop();
  }
  if (pts.length < 3) return sp;

  // Ensure CCW orientation so right-hand normal points outward
  const area = polygonSignedArea(pts);
  const ccw = area >= 0 ? pts : [...pts].reverse();
  const n = ccw.length;
  const out = [];
  const miterLimit = 3.0;

  for (let i = 0; i < n; i++) {
    const prev = ccw[(i - 1 + n) % n];
    const curr = ccw[i];
    const next = ccw[(i + 1) % n];

    const e1x = curr.x - prev.x, e1y = curr.y - prev.y;
    const l1 = Math.hypot(e1x, e1y) || 1;
    const n1x = e1y / l1, n1y = -e1x / l1; // outward normal for CCW

    const e2x = next.x - curr.x, e2y = next.y - curr.y;
    const l2 = Math.hypot(e2x, e2y) || 1;
    const n2x = e2y / l2, n2y = -e2x / l2;

    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-5) {
      out.push({ x: curr.x + n1x * deltaMm, y: curr.y + n1y * deltaMm });
      continue;
    }
    bx /= bl;
    by /= bl;
    const cosHalf = bx * n1x + by * n1y;
    const miterLen = cosHalf > 0.2 ? Math.min(deltaMm / cosHalf, Math.abs(deltaMm) * miterLimit * Math.sign(deltaMm)) : deltaMm;
    out.push({ x: curr.x + bx * miterLen, y: curr.y + by * miterLen });
  }

  return { closed: true, points: area >= 0 ? out : out.reverse() };
}

/**
 * Generates bi-directional / cross-hatch scanline fill segments for a set of closed polylines.
 * Properly handles nested holes via even-odd scanline parity!
 * Returns Array<{ a: {x,y}, b: {x,y}, leadIn?: {x,y}, leadOut?: {x,y} }>
 */
export function generateFillHatch(polylines, {
  lineInterval = 0.15,
  scanAngle = 0,
  crossHatch = false,
  bidirectional = true,
  overscan = 0,
} = {}) {
  const closedPolys = polylines.filter(sp => sp.closed && sp.points.length >= 3);
  if (!closedPolys.length) return [];

  const interval = Math.max(0.03, Number(lineInterval) || 0.15);
  const angles = crossHatch ? [scanAngle, scanAngle + 90] : [scanAngle];
  const allSegments = [];

  for (const angle of angles) {
    // Rotate polygons into scanline-horizontal space
    const rotPolys = closedPolys.map(sp =>
      sp.points.map(p => rotatePoint(p.x, p.y, -angle))
    );

    let minY = Infinity, maxY = -Infinity;
    for (const poly of rotPolys) {
      for (const p of poly) {
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    if (!isFinite(minY) || maxY - minY < 1e-4) continue;

    // Build edge list
    const edges = [];
    for (const poly of rotPolys) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        if (Math.abs(b.y - a.y) < 1e-7) continue;
        edges.push(a.y < b.y ? { y0: a.y, y1: b.y, x0: a.x, x1: b.x } : { y0: b.y, y1: a.y, x0: b.x, x1: a.x });
      }
    }

    let lineIndex = 0;
    for (let y = minY + interval * 0.5; y <= maxY; y += interval) {
      const xs = [];
      for (const e of edges) {
        if (y >= e.y0 && y < e.y1) {
          const t = (y - e.y0) / (e.y1 - e.y0);
          xs.push(e.x0 + t * (e.x1 - e.x0));
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);

      const rowSegs = [];
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const xStart = xs[i];
        const xEnd = xs[i + 1];
        if (xEnd - xStart < 0.01) continue;
        rowSegs.push({ x0: xStart, x1: xEnd, y });
      }

      const reverseRow = bidirectional && (lineIndex % 2 === 1);
      if (reverseRow) rowSegs.reverse();

      for (const seg of rowSegs) {
        const startX = reverseRow ? seg.x1 : seg.x0;
        const endX = reverseRow ? seg.x0 : seg.x1;
        const dir = reverseRow ? -1 : 1;

        const a = rotatePoint(startX, seg.y, angle);
        const b = rotatePoint(endX, seg.y, angle);
        const item = { a, b };
        if (overscan > 0) {
          item.leadIn = rotatePoint(startX - dir * overscan, seg.y, angle);
          item.leadOut = rotatePoint(endX + dir * overscan, seg.y, angle);
        }
        allSegments.push(item);
      }
      lineIndex++;
    }
  }

  return allSegments;
}

/**
 * Optimizes polyline cutting order:
 * 1) Cut Inner Shapes First (polygons nested inside other polygons are cut before outer parents)
 * 2) Greedy Nearest-Neighbor travel minimization with direction/entry-point optimization
 */
export function optimizePathOrder(polylines, { cutInnerFirst = true, optimizeTravel = true, startPos = { x: 0, y: 0 } } = {}) {
  if (!polylines.length) return [];
  if (!cutInnerFirst && !optimizeTravel) return polylines;

  // Compute nesting depth for closed polylines
  const items = polylines.map((sp, idx) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of sp.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    return { sp, idx, depth: 0, bbox: { minX, maxX, minY, maxY }, area: sp.closed ? Math.abs(polygonSignedArea(sp.points)) : 0 };
  });

  if (cutInnerFirst) {
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (!a.sp.points.length) continue;
      const sample = a.sp.points[0];
      for (let j = 0; j < items.length; j++) {
        if (i === j) continue;
        const b = items[j];
        if (!b.sp.closed || b.sp.points.length < 3) continue;
        if (a.sp.closed && b.area <= a.area) continue;
        if (sample.x < b.bbox.minX || sample.x > b.bbox.maxX || sample.y < b.bbox.minY || sample.y > b.bbox.maxY) continue;
        if (pointInPolygon(sample.x, sample.y, b.sp.points)) {
          a.depth++;
        }
      }
    }
  }

  // Group by nesting depth (deepest first = inner holes first!)
  const maxDepth = items.reduce((m, it) => Math.max(m, it.depth), 0);
  const result = [];
  let cur = { ...startPos };

  for (let d = maxDepth; d >= 0; d--) {
    const group = items.filter(it => it.depth === d);
    if (!optimizeTravel) {
      for (const it of group) {
        result.push(it.sp);
        const pts = it.sp.points;
        cur = it.sp.closed ? pts[0] : pts[pts.length - 1];
      }
      continue;
    }

    const remaining = [...group];
    while (remaining.length) {
      let bestIdx = 0;
      let bestDist = Infinity;
      let bestReverse = false;
      let bestShift = 0;

      for (let i = 0; i < remaining.length; i++) {
        const sp = remaining[i].sp;
        const pts = sp.points;
        if (!pts.length) continue;

        if (sp.closed && pts.length > 2) {
          // Sample up to 24 candidate start vertices for fast optimal entry
          const step = Math.max(1, Math.floor(pts.length / 24));
          for (let k = 0; k < pts.length; k += step) {
            const d0 = dist(cur, pts[k]);
            if (d0 < bestDist) {
              bestDist = d0;
              bestIdx = i;
              bestReverse = false;
              bestShift = k;
            }
          }
        } else {
          const dStart = dist(cur, pts[0]);
          if (dStart < bestDist) {
            bestDist = dStart;
            bestIdx = i;
            bestReverse = false;
            bestShift = 0;
          }
          const dEnd = dist(cur, pts[pts.length - 1]);
          if (dEnd < bestDist) {
            bestDist = dEnd;
            bestIdx = i;
            bestReverse = true;
            bestShift = 0;
          }
        }
      }

      const chosen = remaining.splice(bestIdx, 1)[0].sp;
      let orderedPts = chosen.points;
      if (chosen.closed && bestShift > 0) {
        orderedPts = [...orderedPts.slice(bestShift), ...orderedPts.slice(0, bestShift)];
      } else if (!chosen.closed && bestReverse) {
        orderedPts = [...orderedPts].reverse();
      }
      result.push({ closed: chosen.closed, points: orderedPts });
      cur = chosen.closed ? orderedPts[0] : orderedPts[orderedPts.length - 1];
    }
  }

  return result;
}

/**
 * Computes 2D Convex Hull (Andrew's monotone chain) for Rubber-Band Framing.
 */
export function convexHull(points) {
  if (points.length <= 3) return [...points];
  const pts = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/**
 * Normalizes raw world-space subpaths into a canonical 'path' object centered at its bbox center.
 */
export function createPathObjectFromWorldSubpaths(subpaths, props = {}) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const clean = [];
  for (const sp of subpaths) {
    if (!sp.points || sp.points.length < 2) continue;
    for (const p of sp.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    clean.push(sp);
  }
  if (!clean.length || !isFinite(minX)) return null;

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const w = Math.max(0.1, maxX - minX);
  const h = Math.max(0.1, maxY - minY);

  return {
    type: 'path',
    name: props.name || 'Traseu Vector',
    layerId: props.layerId || 'C00',
    cx,
    cy,
    w,
    h,
    baseW: w,
    baseH: h,
    rotation: 0,
    flipX: false,
    flipY: false,
    subpaths: clean.map(sp => ({
      closed: !!sp.closed,
      points: sp.points.map(p => ({ x: p.x - cx, y: p.y - cy })),
    })),
  };
}

/**
 * Converts any vector object (rect, ellipse, polygon, text, path) into a canonical editable 'path' object.
 */
export function convertObjectToEditablePath(obj) {
  if (!obj || obj.type === 'image') return null;
  const worldPolys = getWorldPolylines(obj);
  const converted = createPathObjectFromWorldSubpaths(worldPolys, {
    name: obj.name || 'Traseu Editabil',
    layerId: obj.layerId || 'C00',
  });
  if (converted && obj.id) converted.id = obj.id;
  return converted;
}

/**
 * Applies Chaikin corner-cutting curve smoothing to a polyline (ideal for rounding sharp corners/curves).
 */
export function smoothPolylineChaikin(sp, iterations = 1) {
  if (!sp || !sp.points || sp.points.length < 3) return sp;
  let pts = sp.points.map(p => ({ x: p.x, y: p.y }));
  for (let it = 0; it < iterations; it++) {
    const next = [];
    const n = pts.length;
    if (sp.closed) {
      for (let i = 0; i < n; i++) {
        const p0 = pts[i];
        const p1 = pts[(i + 1) % n];
        next.push(
          { x: 0.75 * p0.x + 0.25 * p1.x, y: 0.75 * p0.y + 0.25 * p1.y },
          { x: 0.25 * p0.x + 0.75 * p1.x, y: 0.25 * p0.y + 0.75 * p1.y }
        );
      }
    } else {
      next.push(pts[0]);
      for (let i = 0; i < n - 1; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        next.push(
          { x: 0.75 * p0.x + 0.25 * p1.x, y: 0.75 * p0.y + 0.25 * p1.y },
          { x: 0.25 * p0.x + 0.75 * p1.x, y: 0.25 * p0.y + 0.75 * p1.y }
        );
      }
      next.push(pts[n - 1]);
    }
    pts = next;
    if (pts.length > 1500) break;
  }
  return { closed: !!sp.closed, points: pts };
}

// ---------- Precision CAD Measurement & Smart Snapping Engine ----------

export function polylineLength(sp) {
  const pts = sp?.points;
  if (!pts || pts.length < 2) return 0;
  let total = 0;
  const count = sp.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    total += dist(pts[i], pts[(i + 1) % pts.length]);
  }
  return total;
}

/**
 * Exact 3-point circumcircle fit. Returns { cx, cy, r } or null if points are collinear.
 */
export function fitCircle3Points(a, b, c) {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  if (!isFinite(r) || r > 1e5 || r < 0.05) return null;
  return { cx, cy, r };
}

function normAngleDiff(a1, a2) {
  let d = a2 - a1;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Projects point (px, py) onto segment (ax,ay)-(bx,by), returning { x, y, dist }.
 */
export function closestPointOnSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return { x: ax, y: ay, dist: Math.hypot(px - ax, py - ay) };
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx;
  const y = ay + t * dy;
  return { x, y, dist: Math.hypot(px - x, py - y) };
}

/**
 * Finds the nearest snap target (vertex, midpoint, center, or nearest point on any edge) within snapRadiusMm.
 * Priority: exact vertex > midpoint > center > nearest point on edge.
 */
export function findNearestSnapPoint(wx, wy, objects, layers, snapRadiusMm = 4.0) {
  let bestPoint = null;
  let bestPointD = snapRadiusMm;
  let bestEdge = null;
  let bestEdgeD = snapRadiusMm;

  for (const obj of objects) {
    const l = layers[obj.layerId];
    if (!l || !l.show) continue;

    // Object center snap
    const dc = Math.hypot(wx - obj.cx, wy - obj.cy);
    if (dc < bestPointD) {
      bestPointD = dc;
      bestPoint = { x: obj.cx, y: obj.cy, kind: 'center' };
    }

    const polys = getWorldPolylines(obj);
    for (const sp of polys) {
      const pts = sp.points;
      if (!pts || pts.length < 2) continue;
      for (let i = 0; i < pts.length; i++) {
        const dv = Math.hypot(wx - pts[i].x, wy - pts[i].y);
        if (dv <= bestPointD) {
          bestPointD = dv - 1e-4;
          bestPoint = { x: pts[i].x, y: pts[i].y, kind: 'vertex' };
        }
      }
      const count = sp.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const segL = dist(a, b);
        if (segL >= 1.5) {
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          const dm = Math.hypot(wx - mx, wy - my);
          if (dm < bestPointD) {
            bestPointD = dm;
            bestPoint = { x: mx, y: my, kind: 'midpoint' };
          }
        }
        // Nearest point along the edge itself (so parallel sides always snap cleanly!)
        const cp = closestPointOnSegment(wx, wy, a.x, a.y, b.x, b.y);
        if (cp.dist < bestEdgeD) {
          bestEdgeD = cp.dist;
          bestEdge = { x: cp.x, y: cp.y, kind: 'edge' };
        }
      }
    }
  }
  return bestPoint || bestEdge;
}

/**
 * Finds exact snap point along a Shift-constrained ray starting at (x0, y0) with direction angleRad.
 * Intersects the ray with every visible edge AND projects nearby vertices onto the ray,
 * so measuring horizontally/vertically between parallel edges snaps with 0.00mm precision!
 */
export function findSnapAlongRay(x0, y0, angleRad, wx, wy, objects, layers, snapRadiusMm = 5.0) {
  const ux = Math.cos(angleRad);
  const uy = Math.sin(angleRad);
  const approxT = (wx - x0) * ux + (wy - y0) * uy;

  let best = null;
  let bestErr = snapRadiusMm;

  for (const obj of objects) {
    const l = layers[obj.layerId];
    if (!l || !l.show) continue;

    const polys = getWorldPolylines(obj);
    for (const sp of polys) {
      const pts = sp.points;
      if (!pts || pts.length < 2) continue;

      // 1. Exact ray vs segment intersection (e.g. horizontal ray hitting opposite vertical wall!)
      const count = sp.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const sx = b.x - a.x, sy = b.y - a.y;
        const denom = ux * sy - uy * sx;
        if (Math.abs(denom) < 1e-8) continue;
        const qx = a.x - x0, qy = a.y - y0;
        const t = (qx * sy - qy * sx) / denom;
        const s = (qx * uy - qy * ux) / denom;
        if (s >= -1e-4 && s <= 1 + 1e-4) {
          const err = Math.abs(t - approxT);
          if (err < bestErr) {
            bestErr = err;
            best = { x: x0 + t * ux, y: y0 + t * uy, kind: 'edge' };
          }
        }
      }

      // 2. Nearby vertex projected onto the constrained ray
      for (let i = 0; i < pts.length; i++) {
        const v = pts[i];
        if (Math.hypot(v.x - wx, v.y - wy) > snapRadiusMm * 2.2) continue;
        const t = (v.x - x0) * ux + (v.y - y0) * uy;
        const err = Math.abs(t - approxT);
        if (err <= bestErr) {
          bestErr = err - 1e-4;
          best = { x: x0 + t * ux, y: y0 + t * uy, kind: 'vertex' };
        }
      }
    }
  }
  return best;
}

/**
 * Inspects vector geometry at (wx, wy) within tolMm:
 * - Detects straight edges (merges collinear segments) -> length, angle, dX, dY, perimeter, area
 * - Detects curved corners / arcs / circles -> exact radius R, diameter Ø, arc length, sweep angle, center, perimeter, area
 */
export function inspectGeometryAtPoint(wx, wy, objects, layers, tolMm = 3.0) {
  let hit = null;
  let bestD = tolMm;

  for (let oi = objects.length - 1; oi >= 0; oi--) {
    const obj = objects[oi];
    const l = layers[obj.layerId];
    if (!l || !l.show || obj.type === 'image') continue;

    const b = getObjectBounds(obj);
    if (wx < b.minX - tolMm || wx > b.maxX + tolMm || wy < b.minY - tolMm || wy > b.maxY + tolMm) continue;

    const polys = getWorldPolylines(obj);
    for (const sp of polys) {
      const pts = sp.points;
      if (!pts || pts.length < 2) continue;
      const count = sp.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i], c = pts[(i + 1) % pts.length];
        if (dist(a, c) < 1e-4) continue;
        const d = distToSegment(wx, wy, a.x, a.y, c.x, c.y);
        if (d < bestD) {
          bestD = d;
          hit = { obj, sp, segIdx: i };
        }
      }
    }
  }

  if (!hit) return null;

  const { obj, sp, segIdx } = hit;
  // Deduplicate consecutive identical points for clean curvature analysis
  const rawPts = sp.points;
  const pts = [];
  for (const p of rawPts) {
    if (!pts.length || dist(pts[pts.length - 1], p) > 1e-3) pts.push(p);
  }
  if (sp.closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-3) pts.pop();
  if (pts.length < 2) return null;

  const n = pts.length;
  const segCount = sp.closed ? n : n - 1;
  const perimeterMm = polylineLength({ closed: sp.closed, points: pts });
  const areaMm2 = sp.closed && n >= 3 ? Math.abs(polygonSignedArea(pts)) : 0;

  // Exact circle shortcut for native circular ellipse
  if (obj.type === 'ellipse' && Math.abs(obj.w - obj.h) < 0.05) {
    const r = obj.w / 2;
    return {
      kind: 'arc',
      obj,
      radiusMm: r,
      diameterMm: obj.w,
      center: { x: obj.cx, y: obj.cy },
      arcPoints: [...pts, pts[0]],
      arcLengthMm: Math.PI * obj.w,
      sweepDeg: 360,
      perimeterMm: Math.PI * obj.w,
      areaMm2: Math.PI * r * r,
      anchor: { x: wx, y: wy },
    };
  }

  // Re-locate closest segment in cleaned pts
  let bestIdx = 0, minSegD = Infinity;
  for (let i = 0; i < segCount; i++) {
    const d = distToSegment(wx, wy, pts[i].x, pts[i].y, pts[(i + 1) % n].x, pts[(i + 1) % n].y);
    if (d < minSegD) { minSegD = d; bestIdx = i; }
  }

  const segDir = (i) => {
    const a = pts[i], b = pts[(i + 1) % n];
    return Math.atan2(b.y - a.y, b.x - a.x);
  };
  const segLen = (i) => dist(pts[i], pts[(i + 1) % n]);

  const baseDir = segDir(bestIdx);
  const baseLen = segLen(bestIdx);

  // Check neighbor turns at start and end of bestIdx
  const prevIdx = sp.closed ? (bestIdx - 1 + segCount) % segCount : (bestIdx > 0 ? bestIdx - 1 : -1);
  const nextIdx = sp.closed ? (bestIdx + 1) % segCount : (bestIdx + 1 < segCount ? bestIdx + 1 : -1);

  const turnPrev = prevIdx >= 0 ? normAngleDiff(segDir(prevIdx), baseDir) : 0;
  const turnNext = nextIdx >= 0 ? normAngleDiff(baseDir, segDir(nextIdx)) : 0;

  const CURVE_MIN_RAD = 1.2 * DEG2RAD;
  const CURVE_MAX_RAD = 38 * DEG2RAD;

  const isSmoothTurn = (turn) => Math.abs(turn) >= CURVE_MIN_RAD && Math.abs(turn) <= CURVE_MAX_RAD;
  const looksCurved = (isSmoothTurn(turnPrev) || isSmoothTurn(turnNext)) &&
    !(prevIdx >= 0 && nextIdx >= 0 && Math.abs(turnPrev) < CURVE_MIN_RAD && Math.abs(turnNext) < CURVE_MIN_RAD);

  // Also ensure a long straight side of a rounded rect (e.g. length >> curve step) isn't misclassified as part of the corner arc
  const neighborMinLen = Math.min(
    prevIdx >= 0 ? segLen(prevIdx) : Infinity,
    nextIdx >= 0 ? segLen(nextIdx) : Infinity
  );
  const isLongStraightAdjacentToFillet = isFinite(neighborMinLen) && baseLen > neighborMinLen * 2.5;

  if (looksCurved && !isLongStraightAdjacentToFillet) {
    // Determine dominant turn sign
    const sign = Math.abs(turnNext) >= Math.abs(turnPrev)
      ? Math.sign(turnNext || turnPrev)
      : Math.sign(turnPrev);

    const runIndices = [bestIdx];
    const visited = new Set([bestIdx]);

    // Walk backward along smooth same-sign curvature
    let cur = bestIdx;
    while (runIndices.length < segCount) {
      const pIdx = sp.closed ? (cur - 1 + segCount) % segCount : (cur - 1);
      if (pIdx < 0 || visited.has(pIdx)) break;
      const tr = normAngleDiff(segDir(pIdx), segDir(cur));
      const lenRatio = segLen(pIdx) / Math.max(1e-4, segLen(cur));
      if (!isSmoothTurn(tr) || Math.sign(tr) !== sign || lenRatio > 2.4 || lenRatio < 0.4) break;
      visited.add(pIdx);
      runIndices.unshift(pIdx);
      cur = pIdx;
    }

    // Walk forward along smooth same-sign curvature
    cur = bestIdx;
    while (runIndices.length < segCount) {
      const nIdx = sp.closed ? (cur + 1) % segCount : (cur + 1);
      if (nIdx >= segCount || visited.has(nIdx)) break;
      const tr = normAngleDiff(segDir(cur), segDir(nIdx));
      const lenRatio = segLen(nIdx) / Math.max(1e-4, segLen(cur));
      if (!isSmoothTurn(tr) || Math.sign(tr) !== sign || lenRatio > 2.4 || lenRatio < 0.4) break;
      visited.add(nIdx);
      runIndices.push(nIdx);
      cur = nIdx;
    }

    if (runIndices.length >= 2) {
      const arcPoints = [pts[runIndices[0]]];
      let arcLengthMm = 0;
      let sweepRad = 0;
      for (let k = 0; k < runIndices.length; k++) {
        const idx = runIndices[k];
        const nextPt = pts[(idx + 1) % n];
        arcLengthMm += dist(arcPoints[arcPoints.length - 1], nextPt);
        arcPoints.push(nextPt);
        if (k > 0) {
          sweepRad += Math.abs(normAngleDiff(segDir(runIndices[k - 1]), segDir(idx)));
        }
      }

      const pA = arcPoints[0];
      const pM = arcPoints[Math.floor(arcPoints.length / 2)];
      const pB = arcPoints[arcPoints.length - 1];
      const circle = fitCircle3Points(pA, pM, pB);

      if (circle) {
        const fullLoop = runIndices.length === segCount && sp.closed;
        return {
          kind: 'arc',
          obj,
          radiusMm: circle.r,
          diameterMm: circle.r * 2,
          center: { x: circle.cx, y: circle.cy },
          arcPoints,
          arcLengthMm,
          sweepDeg: fullLoop ? 360 : (sweepRad * RAD2DEG),
          perimeterMm,
          areaMm2,
          anchor: pM,
        };
      }
    }
  }

  // Straight edge: merge collinear contiguous segments (< 1.2 deg deviation)
  let startIdx = bestIdx;
  let endIdx = bestIdx;
  const visited = new Set([bestIdx]);

  while (true) {
    const pIdx = sp.closed ? (startIdx - 1 + segCount) % segCount : (startIdx - 1);
    if (pIdx < 0 || visited.has(pIdx)) break;
    if (Math.abs(normAngleDiff(segDir(pIdx), baseDir)) > CURVE_MIN_RAD) break;
    visited.add(pIdx);
    startIdx = pIdx;
  }
  while (true) {
    const nIdx = sp.closed ? (endIdx + 1) % segCount : (endIdx + 1);
    if (nIdx >= segCount || visited.has(nIdx)) break;
    if (Math.abs(normAngleDiff(segDir(nIdx), baseDir)) > CURVE_MIN_RAD) break;
    visited.add(nIdx);
    endIdx = nIdx;
  }

  const p0 = pts[startIdx];
  const p1 = pts[(endIdx + 1) % n];
  const lengthMm = dist(p0, p1);
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const angleDeg = Math.atan2(dy, dx) * RAD2DEG;

  return {
    kind: 'edge',
    obj,
    p0,
    p1,
    lengthMm,
    dx,
    dy,
    angleDeg,
    perimeterMm,
    areaMm2,
    anchor: { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 },
  };
}
