// CAM Engine & GRBL G-code Generator (Line, Fill, Fill+Line, Raster Dither/Grayscale, Framing)
import {
  getWorldPolylines,
  getCombinedBounds,
  offsetPolyline,
  generateFillHatch,
  optimizePathOrder,
  convexHull,
  dist,
  rotatePoint,
} from './geometry.js';
import { processRasterImage } from './importers.js';

function fmt(n) {
  const v = Math.abs(n) < 1e-4 ? 0 : n;
  return v.toFixed(3).replace(/\.?0+$/, '') || '0';
}

export function getOriginAnchor(bounds, jobOrigin = 'bl') {
  const mapX = { l: bounds.minX, c: bounds.cx, r: bounds.maxX };
  const mapY = { b: bounds.minY, m: bounds.cy, t: bounds.maxY };
  const yKey = jobOrigin[0] || 'b';
  const xKey = jobOrigin[1] || 'l';
  return { x: mapX[xKey] ?? bounds.minX, y: mapY[yKey] ?? bounds.minY };
}

/**
 * Converts a workspace point (mm, Y-up) into output G-code coordinates depending on
 * machine origin, Start From mode, and optional Print & Cut 2-point alignment transform.
 */
function makeCoordMapper(bounds, machine, job, alignTransform = null) {
  const anchor = bounds ? getOriginAnchor(bounds, job.jobOrigin || 'bl') : { x: 0, y: 0 };
  const flipY = machine.originCorner === 'top-left';

  return (wx, wy) => {
    if (alignTransform) {
      const aligned = alignTransform.transformPoint(wx, wy);
      return {
        x: aligned.x,
        y: flipY ? (machine.bedHeight - aligned.y) : aligned.y,
      };
    }

    let x = wx;
    let y = flipY ? (machine.bedHeight - wy) : wy;

    if (job.startFrom === 'current') {
      const ay = flipY ? (machine.bedHeight - anchor.y) : anchor.y;
      x -= anchor.x;
      y -= ay;
    } else if (job.startFrom === 'user') {
      const ay = flipY ? (machine.bedHeight - anchor.y) : anchor.y;
      x = (x - anchor.x) + (job.userOrigin?.x || 0);
      y = (y - ay) + (job.userOrigin?.y || 0);
    }
    return { x, y };
  };
}

/**
 * Generates complete GRBL 1.1 G-code for all enabled layers/objects, plus accurate statistics.
 */
export function generateGcode(state, { onlySelected = false, alignTransform = null } = {}) {
  const { machine, job, layers, objects } = state;
  const selectedSet = new Set(state.editor.selectedIds);

  const activeObjects = objects.filter(o => {
    const l = layers[o.layerId];
    if (!l || l.isTool || !l.output || !l.show) return false;
    if (onlySelected && selectedSet.size > 0 && !selectedSet.has(o.id)) return false;
    return true;
  });

  if (!activeObjects.length) {
    return { gcode: '', lines: [], stats: { cutDistMm: 0, travelDistMm: 0, estimatedSec: 0, lineCount: 0, bounds: null } };
  }

  const bounds = getCombinedBounds(activeObjects);
  const mapPt = makeCoordMapper(bounds, machine, job, alignTransform);
  const sMax = Math.max(1, Number(machine.sMax) || 1000);
  const laserOnCmd = machine.laserMode === 'M3' ? 'M3' : 'M4';
  const airOnCmd = machine.airAssistCmd === 'M8' ? 'M8' : 'M7';
  const travelSpeed = Math.max(100, Number(machine.travelSpeed) || 4000);

  const lines = [];
  lines.push(`; BurnStitch - GRBL G-code`);
  lines.push(`; Proiect: ${state.projectName}`);
  lines.push(`; Mod coordonate: ${job.startFrom} | Limite: ${fmt(bounds.width)}x${fmt(bounds.height)} mm`);

  if (job.startFrom === 'current') {
    lines.push('G21');
    lines.push('G91'); // Wait: we emit absolute coords relative to zeroed position using G92 or G90 relative?
    // Even safer for GRBL: use G90 with G92 X0 Y0? Better yet, keep G90 if absolute/user, or relative deltas if current!
    // Actually in GRBL, emitting G90 after saving relative moves avoids touching G92 offsets!
    // Let's handle 'current' cleanly by converting every coordinate into G91 incremental deltas OR G90 for absolute/user.
  }

  const useRelative = job.startFrom === 'current';
  // Reset header cleanly
  lines.length = 3;
  const startLines = (machine.startGcode || 'G21\nG90')
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean);
  for (const sl of startLines) {
    if (useRelative && sl.toUpperCase() === 'G90') continue;
    lines.push(sl);
  }
  lines.push(useRelative ? 'G91' : 'G90');
  lines.push('M5');

  let curX = 0, curY = 0;
  let cutDistMm = 0;
  let travelDistMm = 0;
  let estimatedSec = 0;
  let lastFeed = -1;
  let lastS = -1;
  let laserActive = false;

  const emitMove = (tx, ty, isBurn, feed, sVal = 0) => {
    const dx = tx - curX;
    const dy = ty - curY;
    const d = Math.hypot(dx, dy);
    if (d < 1e-4 && (!isBurn || sVal === lastS)) return;

    if (isBurn) {
      if (!laserActive) {
        lines.push(`${laserOnCmd} S0`);
        laserActive = true;
        lastS = 0;
      }
      const parts = ['G1'];
      if (useRelative) {
        if (Math.abs(dx) >= 1e-4) parts.push(`X${fmt(dx)}`);
        if (Math.abs(dy) >= 1e-4) parts.push(`Y${fmt(dy)}`);
      } else {
        parts.push(`X${fmt(tx)}`, `Y${fmt(ty)}`);
      }
      if (sVal !== lastS) {
        parts.push(`S${Math.round(sVal)}`);
        lastS = sVal;
      }
      if (feed !== lastFeed) {
        parts.push(`F${Math.round(feed)}`);
        lastFeed = feed;
      }
      lines.push(parts.join(' '));
      cutDistMm += d;
      estimatedSec += (d / Math.max(10, feed)) * 60 + 0.008;
    } else {
      if (laserActive && lastS !== 0) {
        lines.push('S0');
        lastS = 0;
      }
      const parts = ['G0'];
      if (useRelative) {
        if (Math.abs(dx) >= 1e-4) parts.push(`X${fmt(dx)}`);
        if (Math.abs(dy) >= 1e-4) parts.push(`Y${fmt(dy)}`);
      } else {
        parts.push(`X${fmt(tx)}`, `Y${fmt(ty)}`);
      }
      if (parts.length > 1) lines.push(parts.join(' '));
      travelDistMm += d;
      estimatedSec += (d / travelSpeed) * 60 + 0.015;
    }
    curX = tx;
    curY = ty;
  };

  // Sort active layers by Cut Order
  const usedLayers = Object.values(layers)
    .filter(l => !l.isTool && l.output && l.show)
    .sort((a, b) => a.order - b.order);

  for (const layer of usedLayers) {
    const layerObjs = activeObjects.filter(o => o.layerId === layer.id);
    if (!layerObjs.length) continue;

    const feed = Math.max(10, Number(layer.speed) || 1000);
    const maxS = Math.round((Math.max(0, Math.min(100, Number(layer.maxPower) || 0)) / 100) * sMax);
    const minS = Math.round((Math.max(0, Math.min(100, Number(layer.minPower) || 0)) / 100) * sMax);
    const passes = Math.max(1, Math.min(50, Math.round(layer.passes || 1)));
    const zStep = Number(layer.zStepPerPass) || 0;

    lines.push('');
    lines.push(`; === Layer ${layer.id}: ${layer.name} (${layer.mode.toUpperCase()}) F${feed} S${maxS} x${passes} ===`);
    if (layer.airAssist) lines.push(airOnCmd);

    const vectorObjs = layerObjs.filter(o => o.type !== 'image');
    const imageObjs = layerObjs.filter(o => o.type === 'image');

    // --- 1. RASTER IMAGE ENGRAVING ---
    for (const imgObj of imageObjs) {
      const processed = processRasterImage(imgObj, layer);
      if (!processed) continue;
      const { widthPx, heightPx, pixelSizeMm, burn } = processed;
      const overscan = Math.max(0, Number(layer.overscan) || 0);
      const bidir = layer.bidirectional !== false;

      lines.push(`; Raster: ${imgObj.name} (${widthPx}x${heightPx}px @ ${layer.dpi} DPI, ${layer.dither})`);

      // Iterate bottom-to-top so Y progresses naturally upward (good smoke extraction)
      for (let pass = 0; pass < passes; pass++) {
        if (pass > 0 && zStep !== 0) {
          if (useRelative) {
            lines.push(`G0 Z${fmt(zStep)}`);
          } else {
            lines.push('G91', `G0 Z${fmt(zStep)}`, 'G90');
          }
        }
        let scanRowIdx = 0;
        for (let py = heightPx - 1; py >= 0; py--) {
          const rowOff = py * widthPx;
          // Find first & last non-zero pixel on this scanline (skip empty white margins!)
          let firstX = -1, lastX = -1;
          for (let px = 0; px < widthPx; px++) {
            if (burn[rowOff + px] > 0) {
              if (firstX === -1) firstX = px;
              lastX = px;
            }
          }
          if (firstX === -1) continue;

          const reverse = bidir && (scanRowIdx % 2 === 1);
          scanRowIdx++;

          // Local Y coordinate (top of image is +h/2, bottom is -h/2)
          const localY = (imgObj.h / 2) - (py + 0.5) * pixelSizeMm;

          const toWorldMapped = (lx) => {
            const r = rotatePoint(lx, localY, imgObj.rotation || 0);
            return mapPt(r.x + imgObj.cx, r.y + imgObj.cy);
          };

          const xStartLocal = (-imgObj.w / 2) + (reverse ? (lastX + 1) : firstX) * pixelSizeMm;
          const xEndLocal = (-imgObj.w / 2) + (reverse ? firstX : (lastX + 1)) * pixelSizeMm;
          const dir = reverse ? -1 : 1;

          // Rapid to overscan lead-in
          const leadIn = toWorldMapped(xStartLocal - dir * overscan);
          emitMove(leadIn.x, leadIn.y, false, feed, 0);
          if (overscan > 0) {
            const pStart = toWorldMapped(xStartLocal);
            emitMove(pStart.x, pStart.y, true, feed, 0);
          }

          // Run-Length Encode (RLE) identical burn values along this scanline
          let runStart = reverse ? lastX : firstX;
          const step = reverse ? -1 : 1;
          const endIdx = reverse ? firstX - 1 : lastX + 1;

          while (runStart !== endIdx) {
            const val = burn[rowOff + runStart];
            let runEnd = runStart + step;
            while (runEnd !== endIdx && burn[rowOff + runEnd] === val) {
              runEnd += step;
            }
            const segEndLocal = (-imgObj.w / 2) + (reverse ? (runEnd + 1) : runEnd) * pixelSizeMm;
            const target = toWorldMapped(segEndLocal);
            const sOut = val === 0 ? 0 : Math.round(minS + (val / 255) * (maxS - minS));
            emitMove(target.x, target.y, true, feed, sOut);
            runStart = runEnd;
          }

          if (overscan > 0) {
            const leadOut = toWorldMapped(xEndLocal + dir * overscan);
            emitMove(leadOut.x, leadOut.y, true, feed, 0);
          }
        }
      }
    }

    // --- 2. VECTOR FILL & LINE ---
    if (vectorObjs.length) {
      let worldPolys = [];
      for (const obj of vectorObjs) {
        const polys = getWorldPolylines(obj);
        worldPolys.push(...polys);
      }

      const doFill = layer.mode === 'fill' || layer.mode === 'fill+line';
      const doLine = layer.mode === 'line' || layer.mode === 'fill+line';

      for (let pass = 0; pass < passes; pass++) {
        if (passes > 1) lines.push(`; Trecerea ${pass + 1} / ${passes}`);
        if (pass > 0 && zStep !== 0) {
          if (useRelative) {
            lines.push(`G0 Z${fmt(zStep)}`);
          } else {
            lines.push('G91', `G0 Z${fmt(zStep)}`, 'G90');
          }
        }

        if (doFill) {
          const segments = generateFillHatch(worldPolys, {
            lineInterval: layer.lineInterval || 0.12,
            scanAngle: layer.scanAngle || 0,
            crossHatch: !!layer.crossHatch,
            bidirectional: layer.bidirectional !== false,
            overscan: Math.max(0, Number(layer.overscan) || 0),
          });
          for (const seg of segments) {
            const pA = mapPt(seg.a.x, seg.a.y);
            const pB = mapPt(seg.b.x, seg.b.y);
            if (seg.continuous) {
              // Stay in smooth constant-speed horizontal sweep (G1 S0) across gaps between letters!
              emitMove(pA.x, pA.y, true, feed, 0);
            } else if (seg.leadIn) {
              const pIn = mapPt(seg.leadIn.x, seg.leadIn.y);
              emitMove(pIn.x, pIn.y, false, feed, 0);
              emitMove(pA.x, pA.y, true, feed, 0);
            } else {
              emitMove(pA.x, pA.y, false, feed, 0);
            }
            emitMove(pB.x, pB.y, true, feed, maxS);
            if (seg.leadOut) {
              const pOut = mapPt(seg.leadOut.x, seg.leadOut.y);
              emitMove(pOut.x, pOut.y, true, feed, 0);
            }
          }
          // Engrave genuinely open strokes (e.g. single-line vector text) even if placed on a Fill-only layer
          if (!doLine) {
            const openPolys = worldPolys.filter(sp =>
              sp.points.length >= 2 && !sp.closed && !(sp.points.length >= 3 && dist(sp.points[0], sp.points[sp.points.length - 1]) <= 0.05)
            );
            for (const sp of openPolys) {
              const p0 = mapPt(sp.points[0].x, sp.points[0].y);
              emitMove(p0.x, p0.y, false, feed, 0);
              for (let k = 1; k < sp.points.length; k++) {
                const pk = mapPt(sp.points[k].x, sp.points[k].y);
                emitMove(pk.x, pk.y, true, feed, maxS);
              }
            }
          }
        }

        if (doLine) {
          const kerf = Number(layer.kerf) || 0;
          let linePolys = kerf !== 0
            ? worldPolys.map(sp => offsetPolyline(sp, kerf))
            : worldPolys;

          linePolys = optimizePathOrder(linePolys, {
            cutInnerFirst: machine.cutInnerFirst !== false,
            optimizeTravel: machine.optimizePaths !== false,
            startPos: { x: curX, y: curY },
          });

          for (const sp of linePolys) {
            if (!sp.points || sp.points.length < 2) continue;
            const p0 = mapPt(sp.points[0].x, sp.points[0].y);
            emitMove(p0.x, p0.y, false, feed, 0);
            for (let k = 1; k < sp.points.length; k++) {
              const pk = mapPt(sp.points[k].x, sp.points[k].y);
              emitMove(pk.x, pk.y, true, feed, maxS);
            }
            if (sp.closed) {
              emitMove(p0.x, p0.y, true, feed, maxS);
            }
          }
        }
      }
    }

    if (layer.airAssist) lines.push('M9');
    if (laserActive) {
      lines.push('M5');
      laserActive = false;
      lastS = -1;
    }
  }

  // Return to origin / End G-code
  if (useRelative) {
    if (Math.hypot(curX, curY) > 1e-3) {
      lines.push(`G0 X${fmt(-curX)} Y${fmt(-curY)}`);
    }
    lines.push('M5');
    lines.push('M9');
    lines.push('G90');
  } else {
    const endLines = (machine.endGcode || 'M5\nM9\nG0 X0 Y0')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
    for (const el of endLines) lines.push(el);
  }

  return {
    gcode: lines.join('\n'),
    lines,
    stats: {
      cutDistMm,
      travelDistMm,
      estimatedSec,
      lineCount: lines.length,
      bounds,
    },
  };
}

/**
 * Generates low-power Framing G-code:
 * - hull=false: Bounding Box of all active objects
 * - hull=true with 1 selected object: exact real contour of that selected object (including curves & concave cutouts),
 *   keeping the full project's Job Origin unchanged!
 * - hull=true with 0 or 2+ selected objects: Rubber-Band Convex Hull of all active objects
 */
export function generateFrameGcode(state, { hull = false } = {}) {
  const { machine, job, layers, objects } = state;
  const active = objects.filter(o => {
    const l = layers[o.layerId];
    return l && l.show && (l.output || l.isTool);
  });
  const selSet = new Set(state.editor?.selectedIds || []);
  const selVisible = objects.filter(o => selSet.has(o.id) && layers[o.layerId]?.show);
  const singleSelected = (hull && selVisible.length === 1) ? selVisible[0] : null;

  const refObjs = active.length ? active : (singleSelected ? [singleSelected] : []);
  if (!refObjs.length) return [];

  // Always anchor Job Origin to the full active design so single-object contour frame stays 1:1 aligned!
  const bounds = getCombinedBounds(refObjs);
  const mapPt = makeCoordMapper(bounds, machine, job);
  const sMax = Math.max(1, Number(machine.sMax) || 1000);
  const fireEnabled = machine.frameFire !== false;
  const clampedPct = Math.max(1, Math.min(5, Number(machine.framePower) || 2.0));
  const frameS = fireEnabled ? Math.max(1, Math.round((clampedPct / 100) * sMax)) : 0;
  const frameF = Math.max(100, Number(machine.frameSpeed) || 2000);
  const useRelative = job.startFrom === 'current';

  const cmds = ['G21', useRelative ? 'G91' : 'G90', 'M5'];
  let curX = 0, curY = 0;

  const move = (p, isFire) => {
    const dx = p.x - curX, dy = p.y - curY;
    if (isFire) {
      cmds.push(useRelative
        ? `G1 X${fmt(dx)} Y${fmt(dy)} S${frameS} F${frameF}`
        : `G1 X${fmt(p.x)} Y${fmt(p.y)} S${frameS} F${frameF}`);
    } else {
      cmds.push(useRelative
        ? `G0 X${fmt(dx)} Y${fmt(dy)}`
        : `G0 X${fmt(p.x)} Y${fmt(p.y)}`);
    }
    curX = p.x; curY = p.y;
  };

  if (singleSelected) {
    const polys = getWorldPolylines(singleSelected).filter(sp => sp.points && sp.points.length >= 2);
    if (!polys.length) return [];
    for (const sp of polys) {
      const mapped = sp.points.map(p => mapPt(p.x, p.y));
      if (!useRelative || Math.hypot(mapped[0].x - curX, mapped[0].y - curY) > 1e-4) {
        move(mapped[0], false);
      }
      if (frameS > 0) {
        cmds.push(`G1 F${frameF}`);
        cmds.push(`M3 S${frameS}`);
      }
      for (let i = 1; i < mapped.length; i++) move(mapped[i], frameS > 0);
      if (sp.closed) move(mapped[0], frameS > 0);
      cmds.push('M5');
    }
    cmds.push('G0');
    if (useRelative) {
      if (Math.hypot(curX, curY) > 1e-3) {
        cmds.push(`G0 X${fmt(-curX)} Y${fmt(-curY)}`);
      }
      cmds.push('G90');
    }
    return cmds;
  }

  let loopPts;
  if (hull) {
    const allPts = [];
    for (const o of active) {
      const polys = getWorldPolylines(o);
      for (const sp of polys) allPts.push(...sp.points);
    }
    loopPts = convexHull(allPts);
  } else {
    loopPts = [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ];
  }
  if (loopPts.length < 2) return [];

  const mapped = loopPts.map(p => mapPt(p.x, p.y));
  if (!useRelative || Math.hypot(mapped[0].x, mapped[0].y) > 1e-4) {
    move(mapped[0], false);
  }
  if (frameS > 0) {
    // Enter G1 modal state BEFORE M3 so GRBL 1.1 ($32=1 Laser Mode) activates the diode beam reliably!
    cmds.push(`G1 F${frameF}`);
    cmds.push(`M3 S${frameS}`);
  }
  for (let i = 1; i < mapped.length; i++) move(mapped[i], frameS > 0);
  move(mapped[0], frameS > 0);
  cmds.push('M5');
  cmds.push('G0');
  if (useRelative) {
    if (Math.hypot(curX, curY) > 1e-3) {
      cmds.push(`G0 X${fmt(-curX)} Y${fmt(-curY)}`);
    }
    cmds.push('G90');
  }
  return cmds;
}
