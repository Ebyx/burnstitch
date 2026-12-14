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
  const closedPolys = polylines.filter(sp =>
    sp.points && sp.points.length >= 3 && (sp.closed || dist(sp.points[0], sp.points[sp.points.length - 1]) <= 0.05)
  );
  if (!closedPolys.length) return [];

  const interval = Math.max(0.03, Number(lineInterval) || 0.15);
  const angles = crossHatch ? [scanAngle, scanAngle + 90] : [scanAngle];
  const allSegments = [];
  // Keep all letters/shapes on the same horizontal row in ONE continuous end-to-end sweep (LightBurn Fill All At Once)
  const maxContinuousGap = Math.max(35, overscan * 6);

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
      if (!rowSegs.length) continue;

      const reverseRow = bidirectional && (lineIndex % 2 === 1);
      if (reverseRow) rowSegs.reverse();
      const dir = reverseRow ? -1 : 1;

      // Group row segments into continuous horizontal sweeps (overscan ONLY at outer start & end of each sweep!)
      let prevEndX = null;
      for (let i = 0; i < rowSegs.length; i++) {
        const seg = rowSegs[i];
        const startX = reverseRow ? seg.x1 : seg.x0;
        const endX = reverseRow ? seg.x0 : seg.x1;
        const nextSeg = i + 1 < rowSegs.length ? rowSegs[i + 1] : null;
        const nextStartX = nextSeg ? (reverseRow ? nextSeg.x1 : nextSeg.x0) : null;

        const gapBefore = prevEndX === null ? Infinity : Math.abs(startX - prevEndX);
        const gapAfter = nextStartX === null ? Infinity : Math.abs(nextStartX - endX);
        const startsNewRun = gapBefore > maxContinuousGap;
        const endsRun = gapAfter > maxContinuousGap;

        const a = rotatePoint(startX, seg.y, angle);
        const b = rotatePoint(endX, seg.y, angle);
        const item = { a, b, continuous: !startsNewRun };
        if (overscan > 0 && startsNewRun) {
          item.leadIn = rotatePoint(startX - dir * overscan, seg.y, angle);
        }
        if (overscan > 0 && endsRun) {
          item.leadOut = rotatePoint(endX + dir * overscan, seg.y, angle);
        }
        allSegments.push(item);
        prevEndX = endX;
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
let _pathObjSeq = 1;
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
    id: props.id || `path_${Date.now().toString(36)}_${_pathObjSeq++}`,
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

// ---------- LightBurn-Style Vector Operations: Exact Boolean (Weld/Subtract/Intersect), Auto-Join & Break Apart ----------

function pointInClosedPolys(px, py, polys) {
  let inside = false;
  for (const sp of polys) {
    if (!sp.closed || sp.points.length < 3) continue;
    const pts = sp.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y;
      const xj = pts[j].x, yj = pts[j].y;
      if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-15) + xi)) {
        inside = !inside;
      }
    }
  }
  return inside;
}

function evalBoolOp(inA, inB, op) {
  if (op === 'union' || op === 'weld') return inA || inB;
  if (op === 'subtract' || op === 'difference') return inA && !inB;
  if (op === 'intersect') return inA && inB;
  if (op === 'xor') return inA !== inB;
  return inA || inB;
}

/**
 * Exact 2D vector Boolean engine (Union/Weld, Subtract/Difference, Intersect, XOR)
 * supporting arbitrary concave polygons, circles, and shapes with holes.
 * Returns Array<{ closed: true, points: [{x, y}] }> in world mm.
 */
export function booleanPolygons(polysA, polysB, op = 'union') {
  const closedA = polysA.filter(sp => sp.closed && sp.points.length >= 3);
  const closedB = polysB.filter(sp => sp.closed && sp.points.length >= 3);
  if (!closedA.length && !closedB.length) return [];

  const segs = [];
  const pushPolys = (polys) => {
    for (const sp of polys) {
      const pts = sp.points;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        if (dist(a, b) > 1e-5) segs.push({ a, b, splits: [0, 1] });
      }
    }
  };
  pushPolys(closedA);
  pushPolys(closedB);

  const EPS_T = 1e-6;
  const EPS_COL = 1e-4;

  // 1. Find all segment-segment intersections & collinear overlaps and record split parameters t in (0, 1)
  for (let i = 0; i < segs.length; i++) {
    const s1 = segs[i];
    const rX = s1.b.x - s1.a.x, rY = s1.b.y - s1.a.y;
    const rLen2 = rX * rX + rY * rY;
    const min1X = Math.min(s1.a.x, s1.b.x) - EPS_COL;
    const max1X = Math.max(s1.a.x, s1.b.x) + EPS_COL;
    const min1Y = Math.min(s1.a.y, s1.b.y) - EPS_COL;
    const max1Y = Math.max(s1.a.y, s1.b.y) + EPS_COL;

    for (let j = i + 1; j < segs.length; j++) {
      const s2 = segs[j];
      if (Math.max(s2.a.x, s2.b.x) < min1X || Math.min(s2.a.x, s2.b.x) > max1X ||
          Math.max(s2.a.y, s2.b.y) < min1Y || Math.min(s2.a.y, s2.b.y) > max1Y) continue;

      const qX = s2.b.x - s2.a.x, qY = s2.b.y - s2.a.y;
      const denom = rX * qY - rY * qX;
      const dx = s2.a.x - s1.a.x, dy = s2.a.y - s1.a.y;

      if (Math.abs(denom) > 1e-9) {
        const t = (dx * qY - dy * qX) / denom;
        const u = (dx * rY - dy * rX) / denom;
        if (t >= -EPS_T && t <= 1 + EPS_T && u >= -EPS_T && u <= 1 + EPS_T) {
          if (t > EPS_T && t < 1 - EPS_T) s1.splits.push(t);
          if (u > EPS_T && u < 1 - EPS_T) s2.splits.push(u);
        }
      } else {
        // Collinear or parallel: project endpoints onto opposite segment
        const cross = Math.abs(dx * rY - dy * rX) / Math.sqrt(rLen2);
        if (cross < EPS_COL) {
          const qLen2 = qX * qX + qY * qY;
          for (const p of [s2.a, s2.b]) {
            const t = ((p.x - s1.a.x) * rX + (p.y - s1.a.y) * rY) / rLen2;
            if (t > EPS_T && t < 1 - EPS_T) s1.splits.push(t);
          }
          for (const p of [s1.a, s1.b]) {
            const u = ((p.x - s2.a.x) * qX + (p.y - s2.a.y) * qY) / qLen2;
            if (u > EPS_T && u < 1 - EPS_T) s2.splits.push(u);
          }
        }
      }
    }
  }

  // 2. Classify each split sub-segment by sampling tiny left/right normal offsets at its midpoint
  const QUANT = 1000; // 0.001 mm snap precision
  const vKey = (p) => `${Math.round(p.x * QUANT)},${Math.round(p.y * QUANT)}`;
  const canonPts = new Map();
  const getCanon = (p) => {
    const k = vKey(p);
    if (!canonPts.has(k)) canonPts.set(k, { x: Math.round(p.x * QUANT) / QUANT, y: Math.round(p.y * QUANT) / QUANT });
    return { key: k, pt: canonPts.get(k) };
  };

  const edgeSet = new Set();
  const directedEdges = [];

  for (const s of segs) {
    s.splits.sort((a, b) => a - b);
    const uniqueT = [s.splits[0]];
    for (let k = 1; k < s.splits.length; k++) {
      if (s.splits[k] - uniqueT[uniqueT.length - 1] > 1e-6) uniqueT.push(s.splits[k]);
    }
    for (let k = 0; k < uniqueT.length - 1; k++) {
      const t0 = uniqueT[k], t1 = uniqueT[k + 1];
      const p0 = { x: s.a.x + (s.b.x - s.a.x) * t0, y: s.a.y + (s.b.y - s.a.y) * t0 };
      const p1 = { x: s.a.x + (s.b.x - s.a.x) * t1, y: s.a.y + (s.b.y - s.a.y) * t1 };
      const len = dist(p0, p1);
      if (len < 2e-3) continue;

      const mx = (p0.x + p1.x) / 2, my = (p0.y + p1.y) / 2;
      const nx = -(p1.y - p0.y) / len, ny = (p1.x - p0.x) / len;
      const eps = Math.min(2e-3, len * 0.2);

      const inL = evalBoolOp(
        pointInClosedPolys(mx + nx * eps, my + ny * eps, closedA),
        pointInClosedPolys(mx + nx * eps, my + ny * eps, closedB),
        op
      );
      const inR = evalBoolOp(
        pointInClosedPolys(mx - nx * eps, my - ny * eps, closedA),
        pointInClosedPolys(mx - nx * eps, my - ny * eps, closedB),
        op
      );
      if (inL === inR) continue;

      // Orient so interior (true) is ALWAYS on the left side of the directed edge
      const u = getCanon(inL ? p0 : p1);
      const v = getCanon(inL ? p1 : p0);
      if (u.key === v.key) continue;
      const ek = `${u.key}->${v.key}`;
      if (edgeSet.has(ek)) continue;
      edgeSet.add(ek);
      directedEdges.push({
        uKey: u.key,
        vKey: v.key,
        u: u.pt,
        v: v.pt,
        angle: Math.atan2(v.pt.y - u.pt.y, v.pt.x - u.pt.x),
        used: false,
      });
    }
  }

  // 3. Chain surviving directed boundary edges into clean closed polygons
  const outByVertex = new Map();
  for (const e of directedEdges) {
    if (!outByVertex.has(e.uKey)) outByVertex.set(e.uKey, []);
    outByVertex.get(e.uKey).push(e);
  }

  const loops = [];
  for (const startEdge of directedEdges) {
    if (startEdge.used) continue;
    const pts = [];
    let cur = startEdge;
    let guard = 0;
    let closedOk = false;

    while (cur && !cur.used && guard++ < directedEdges.length + 2) {
      cur.used = true;
      pts.push(cur.u);
      if (cur.vKey === startEdge.uKey) {
        closedOk = true;
        break;
      }
      const candidates = (outByVertex.get(cur.vKey) || []).filter(c => !c.used);
      if (!candidates.length) break;
      if (candidates.length === 1) {
        cur = candidates[0];
      } else {
        // Pick sharpest right turn (keeps kissing/shared vertices as clean non-crossing simple loops)
        const backAng = Math.atan2(cur.u.y - cur.v.y, cur.u.x - cur.v.x);
        let best = candidates[0], bestDelta = Infinity;
        for (const cand of candidates) {
          let d = cand.angle - backAng;
          while (d <= 0) d += Math.PI * 2;
          if (d < bestDelta) { bestDelta = d; best = cand; }
        }
        cur = best;
      }
    }

    if (closedOk && pts.length >= 3) {
      // Remove redundant collinear vertices along straight merged edges
      const cleaned = [];
      for (let i = 0; i < pts.length; i++) {
        const prev = pts[(i - 1 + pts.length) % pts.length];
        const p = pts[i];
        const next = pts[(i + 1) % pts.length];
        const v1x = p.x - prev.x, v1y = p.y - prev.y;
        const v2x = next.x - p.x, v2y = next.y - p.y;
        const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
        if (l1 < 1e-4 || l2 < 1e-4) continue;
        const cross = Math.abs((v1x * v2y - v1y * v2x) / (l1 * l2));
        const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
        if (cross < 1e-3 && dot > 0) continue;
        cleaned.push(p);
      }
      if (cleaned.length >= 3 && Math.abs(polygonSignedArea(cleaned)) > 0.01) {
        loops.push({ closed: true, points: cleaned });
      }
    }
  }
  return loops;
}

/**
 * Auto-Joins open polylines whose endpoints lie within toleranceMm (LightBurn Alt+J).
 * Closed subpaths are kept as-is; open chains whose start & end meet within tolerance become closed loops!
 */
export function autoJoinPolylines(subpaths, toleranceMm = 0.5) {
  const closed = [];
  const open = [];
  for (const sp of subpaths) {
    if (!sp.points || sp.points.length < 2) continue;
    const pts = sp.points.map(p => ({ x: p.x, y: p.y }));
    if (sp.closed || (pts.length >= 3 && dist(pts[0], pts[pts.length - 1]) <= toleranceMm)) {
      if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) <= 1e-4) pts.pop();
      closed.push({ closed: true, points: pts });
    } else {
      open.push(pts);
    }
  }

  let merged = true;
  while (merged && open.length > 1) {
    merged = false;
    for (let i = 0; i < open.length && !merged; i++) {
      const a = open[i];
      for (let j = i + 1; j < open.length && !merged; j++) {
        const b = open[j];
        const aStart = a[0], aEnd = a[a.length - 1];
        const bStart = b[0], bEnd = b[b.length - 1];
        let joined = null;
        if (dist(aEnd, bStart) <= toleranceMm) {
          joined = [...a, ...b.slice(1)];
        } else if (dist(aEnd, bEnd) <= toleranceMm) {
          joined = [...a, ...b.slice(0, -1).reverse()];
        } else if (dist(aStart, bEnd) <= toleranceMm) {
          joined = [...b, ...a.slice(1)];
        } else if (dist(aStart, bStart) <= toleranceMm) {
          joined = [...b.slice(1).reverse(), ...a];
        }
        if (joined) {
          open.splice(j, 1);
          open.splice(i, 1);
          if (joined.length >= 3 && dist(joined[0], joined[joined.length - 1]) <= toleranceMm) {
            if (dist(joined[0], joined[joined.length - 1]) <= 1e-4) joined.pop();
            closed.push({ closed: true, points: joined });
          } else {
            open.push(joined);
          }
          merged = true;
        }
      }
    }
  }

  for (const pts of open) {
    const isLoop = pts.length >= 3 && dist(pts[0], pts[pts.length - 1]) <= toleranceMm;
    if (isLoop && dist(pts[0], pts[pts.length - 1]) <= 1e-4) pts.pop();
    closed.push({ closed: isLoop, points: pts });
  }
  return closed;
}
