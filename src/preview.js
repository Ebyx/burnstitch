// Interactive G-code Toolpath Previewer & Animated Laser Simulator
import { tessellateGcodeArc } from './importers.js';

/**
 * Parses GRBL G-code text into drawable move segments { x0, y0, x1, y1, rapid, powerNorm, distMm, cumDist }.
 * Supports G0, G1, G2/G3 arcs, G20/G21 units, G90/G91 modes, and time estimation.
 */
export function parseGcodeToSegments(gcodeText, sMax = 1000, travelSpeed = 8000) {
  const lines = String(gcodeText || '').split(/\r?\n/);
  const segments = [];
  let x = 0, y = 0;
  let relative = false;
  let unitScale = 1.0;
  let laserModeOn = false;
  let laserCmd = 'M4';
  let airCmd = null; // 'M7' | 'M8' | null
  let sVal = 0;
  let feed = 1000;
  let motionMode = 0; // 0 = G0, 1 = G1, 2 = G2, 3 = G3
  let cumDist = 0;
  let cutDistMm = 0;
  let travelDistMm = 0;
  let estimatedSec = 0;
  let minX = 0, maxX = 0, minY = 0, maxY = 0;
  let hasBounds = false;

  const updateBounds = (px, py) => {
    if (!hasBounds) {
      minX = maxX = px;
      minY = maxY = py;
      hasBounds = true;
    } else {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  };

  let curLineIdx = 0;
  const pushSeg = (ax, ay, bx, by, isBurn, powerNorm) => {
    const d = Math.hypot(bx - ax, by - ay);
    if (d <= 1e-4) return;
    cumDist += d;
    let segTime;
    if (isBurn) {
      cutDistMm += d;
      segTime = (d / Math.max(10, feed)) * 60 + 0.004;
    } else {
      travelDistMm += d;
      segTime = (d / Math.max(100, travelSpeed)) * 60 + 0.01;
    }
    estimatedSec += segTime;
    segments.push({
      x0: ax, y0: ay, x1: bx, y1: by,
      rapid: !isBurn, powerNorm, distMm: d, cumDist,
      segTime, cumTime: estimatedSec,
      lineIdx: curLineIdx,
      relative,
      laserCmd,
      airCmd,
      feed,
      sVal,
    });
    updateBounds(ax, ay);
    updateBounds(bx, by);
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    curLineIdx = lineIdx;
    const raw = lines[lineIdx];
    const line = raw.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim().toUpperCase();
    if (!line) continue;

    if (/\bG20\b/.test(line)) unitScale = 25.4;
    if (/\bG21\b/.test(line)) unitScale = 1.0;
    if (/\bG91\b/.test(line)) relative = true;
    if (/\bG90\b/.test(line)) relative = false;
    if (/\bM3\b|\bM03\b/.test(line)) { laserModeOn = true; laserCmd = 'M3'; }
    if (/\bM4\b|\bM04\b/.test(line)) { laserModeOn = true; laserCmd = 'M4'; }
    if (/\bM5\b|\bM05\b/.test(line)) { laserModeOn = false; sVal = 0; }
    if (/\bM7\b|\bM07\b/.test(line)) airCmd = 'M7';
    if (/\bM8\b|\bM08\b/.test(line)) airCmd = 'M8';
    if (/\bM9\b|\bM09\b/.test(line)) airCmd = null;

    if (/\bG0\b|\bG00\b/.test(line)) motionMode = 0;
    else if (/\bG1\b|\bG01\b/.test(line)) motionMode = 1;
    else if (/\bG2\b|\bG02\b/.test(line)) motionMode = 2;
    else if (/\bG3\b|\bG03\b/.test(line)) motionMode = 3;

    const fMatch = line.match(/F([+-]?\d*\.?\d+)/);
    if (fMatch) feed = Math.max(10, parseFloat(fMatch[1]) * unitScale);

    const sMatch = line.match(/S([+-]?\d*\.?\d+)/);
    if (sMatch) sVal = parseFloat(sMatch[1]);

    const xMatch = line.match(/X([+-]?\d*\.?\d+)/);
    const yMatch = line.match(/Y([+-]?\d*\.?\d+)/);
    const iMatch = line.match(/I([+-]?\d*\.?\d+)/);
    const jMatch = line.match(/J([+-]?\d*\.?\d+)/);

    if (xMatch || yMatch || ((motionMode === 2 || motionMode === 3) && (iMatch || jMatch))) {
      const dxVal = xMatch ? parseFloat(xMatch[1]) * unitScale : 0;
      const dyVal = yMatch ? parseFloat(yMatch[1]) * unitScale : 0;
      const nx = xMatch ? (relative ? x + dxVal : dxVal) : x;
      const ny = yMatch ? (relative ? y + dyVal : dyVal) : y;
      const isBurn = motionMode >= 1 && laserModeOn && sVal > 0;
      const powerNorm = isBurn ? Math.min(1, sVal / Math.max(1, sMax)) : 0;

      if (motionMode === 2 || motionMode === 3) {
        const arcPts = tessellateGcodeArc(
          x, y, nx, ny,
          iMatch ? parseFloat(iMatch[1]) * unitScale : 0,
          jMatch ? parseFloat(jMatch[1]) * unitScale : 0,
          motionMode === 2
        );
        let px = x, py = y;
        for (const ap of arcPts) {
          pushSeg(px, py, ap.x, ap.y, isBurn, powerNorm);
          px = ap.x; py = ap.y;
        }
      } else {
        pushSeg(x, y, nx, ny, isBurn, powerNorm);
      }
      x = nx;
      y = ny;
    }
  }

  return {
    segments,
    totalDist: cumDist,
    cutDistMm,
    travelDistMm,
    estimatedSec,
    lineCount: lines.filter(l => l.trim() && !l.trim().startsWith(';')).length,
    bounds: hasBounds ? { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY } : { minX: 0, maxX: 100, minY: 0, maxY: 100, width: 100, height: 100 },
  };
}

/**
 * Builds a complete, safe GRBL resume G-code starting from ANY segment index chosen in the simulator ("Start Here").
 * Works cleanly for both G90 (Absolute/User Origin) and G91 (Current Position) jobs!
 */
export function buildResumeGcodeFromSegment(gcodeText, parsed, startSegIdx) {
  const rawLines = String(gcodeText || '').split(/\r?\n/);
  const segs = parsed?.segments || [];
  if (!segs.length || !rawLines.length) return { gcode: '', lines: [], startSegIdx: 0 };

  const idx = Math.max(0, Math.min(segs.length - 1, Math.floor(startSegIdx)));
  if (idx <= 0) {
    const clean = rawLines.filter(l => l.trim());
    return { gcode: clean.join('\n'), lines: clean, startSegIdx: 0, startPos: { x: segs[0].x0, y: segs[0].y0 } };
  }

  const seg = segs[idx];
  const fmt = (n) => (Math.abs(n) < 1e-4 ? '0' : n.toFixed(3).replace(/\.?0+$/, ''));
  const pre = [
    `; === BurnStitch Start Here (segment ${idx + 1}/${segs.length}, line ${seg.lineIdx + 1}) ===`,
    'G21',
    seg.relative ? 'G91' : 'G90',
    'M5',
    `G0 X${fmt(seg.x0)} Y${fmt(seg.y0)}`,
  ];
  if (seg.airCmd) pre.push(seg.airCmd);
  pre.push(`${seg.laserCmd || 'M4'} S0`);
  pre.push(`G1 F${Math.round(seg.feed || 1000)}`);

  const tail = rawLines.slice(seg.lineIdx).filter(l => l.trim().length > 0);
  const combined = [...pre, ...tail];
  return {
    gcode: combined.join('\n'),
    lines: combined,
    startSegIdx: idx,
    startPos: { x: seg.x0, y: seg.y0 },
    remainingCount: segs.length - idx,
  };
}

export class PreviewSimulator {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.segments = [];
    this.rawGcode = '';
    this.parsed = null;
    this.bounds = { minX: 0, maxX: 400, minY: 0, maxY: 400, width: 400, height: 400 };
    this.bedWidth = 400;
    this.bedHeight = 400;
    this.simMode = 'laser'; // 'laser' | 'embroidery'
    this.hoop = null;
    this.showTravels = true;
    this.progress = 1.0; // 0..1 (time-normalized)
    this.totalTimeSec = 1.0;
    this.curTimeSec = 1.0;
    this.playing = false;
    this.speedMultiplier = 10;
    this._raf = null;
    this._scrubRaf = null;
    this._lastTs = null;
    this.onProgressChange = null;

    // Interactive Simulator Zoom & Pan (LightBurn-style!)
    this.viewZoom = 1.0;
    this.viewPanX = 0;
    this.viewPanY = 0;
    this._panning = false;
    this._panStart = null;
    this._bindInteraction();
  }

  _bindInteraction() {
    if (!this.canvas || typeof window === 'undefined') return;
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (e.ctrlKey) {
        this.zoomAt(sx, sy, Math.exp(-e.deltaY * 0.008));
        return;
      }
      const looksLikeTouchpad = e.deltaX !== 0 || (e.deltaMode === 0 && Math.abs(e.deltaY) < 48);
      if (looksLikeTouchpad && !e.shiftKey) {
        this.viewPanX -= e.deltaX;
        this.viewPanY -= e.deltaY;
        this.render();
        return;
      }
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      this.zoomAt(sx, sy, factor);
    }, { passive: false });

    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0 || e.button === 1 || e.button === 2) {
        this._panning = true;
        this._panStart = { x: e.clientX, y: e.clientY, px: this.viewPanX, py: this.viewPanY };
        this.canvas.style.cursor = 'grabbing';
      }
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousemove', (e) => {
      if (!this._panning || !this._panStart) return;
      this.viewPanX = this._panStart.px + (e.clientX - this._panStart.x);
      this.viewPanY = this._panStart.py + (e.clientY - this._panStart.y);
      this.render();
    });
    window.addEventListener('mouseup', () => {
      if (!this._panning) return;
      this._panning = false;
      this._panStart = null;
      this.canvas.style.cursor = 'grab';
    });
    this.canvas.style.cursor = 'grab';
  }

  zoomAt(sx, sy, factor) {
    const w = this.viewW || this.canvas.clientWidth || 600;
    const h = this.viewH || this.canvas.clientHeight || 400;
    const oldZ = this.viewZoom;
    const newZ = Math.max(0.5, Math.min(40, oldZ * factor));
    const ratio = newZ / oldZ;
    // Keep world point under (sx, sy) anchored cleanly while zooming
    this.viewPanX = (sx - w / 2) * (1 - ratio) + this.viewPanX * ratio;
    this.viewPanY = (sy - h / 2) * (1 - ratio) + this.viewPanY * ratio;
    this.viewZoom = newZ;
    this.render();
  }

  zoomBy(factor) {
    const w = this.viewW || this.canvas.clientWidth || 600;
    const h = this.viewH || this.canvas.clientHeight || 400;
    this.zoomAt(w / 2, h / 2, factor);
  }

  resetView() {
    this.viewZoom = 1.0;
    this.viewPanX = 0;
    this.viewPanY = 0;
    this.render();
  }

  getHeadState() {
    const n = this.segments.length;
    if (!n) {
      return { segIdx: 0, completedCount: 0, frac: 0, x: 0, y: 0, burning: false, relative: false, curTimeSec: 0, totalTimeSec: this.totalTimeSec };
    }
    const t = Math.max(0, Math.min(this.totalTimeSec, this.curTimeSec));
    if (t <= 0) {
      const s0 = this.segments[0];
      return { segIdx: 0, completedCount: 0, frac: 0, x: s0.x0, y: s0.y0, burning: false, relative: !!s0.relative, curTimeSec: 0, totalTimeSec: this.totalTimeSec };
    }
    if (t >= this.totalTimeSec - 1e-6) {
      const last = this.segments[n - 1];
      return { segIdx: n - 1, completedCount: n, frac: 1, x: last.x1, y: last.y1, burning: !last.rapid, relative: !!last.relative, curTimeSec: this.totalTimeSec, totalTimeSec: this.totalTimeSec };
    }
    // Binary search first segment whose cumTime >= t
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.segments[mid].cumTime || 0) < t) lo = mid + 1;
      else hi = mid;
    }
    const seg = this.segments[lo];
    const tEnd = seg.cumTime || 0;
    const tStart = lo > 0 ? (this.segments[lo - 1].cumTime || 0) : 0;
    const span = Math.max(1e-6, tEnd - tStart);
    const frac = Math.max(0, Math.min(1, (t - tStart) / span));
    return {
      segIdx: lo,
      completedCount: lo,
      frac,
      x: seg.x0 + (seg.x1 - seg.x0) * frac,
      y: seg.y0 + (seg.y1 - seg.y0) * frac,
      burning: !seg.rapid,
      relative: !!seg.relative,
      curTimeSec: t,
      totalTimeSec: this.totalTimeSec,
    };
  }

  getCurrentSegmentIndex() {
    if (!this.segments.length) return 0;
    return this.getHeadState().segIdx;
  }

  getCurrentHeadPosition() {
    const hs = this.getHeadState();
    return { x: hs.x, y: hs.y, relative: hs.relative, segIdx: hs.segIdx, burning: hs.burning };
  }

  getResumeGcode() {
    if (this.simMode !== 'laser' || !this.rawGcode || !this.parsed) return null;
    const idx = this.progress >= 0.999 ? 0 : this.getCurrentSegmentIndex();
    return buildResumeGcodeFromSegment(this.rawGcode, this.parsed, idx);
  }

  load(gcodeText, { sMax = 1000, bedWidth = 400, bedHeight = 400 } = {}) {
    this.stop();
    this.stopScrub();
    this.simMode = 'laser';
    this.hoop = null;
    this.rawGcode = gcodeText || '';
    const parsed = parseGcodeToSegments(gcodeText, sMax);
    this.parsed = parsed;
    this.segments = parsed.segments;
    this.bounds = parsed.bounds;
    this.bedWidth = bedWidth;
    this.bedHeight = bedHeight;
    this.totalTimeSec = Math.max(0.25, parsed.estimatedSec || (this.segments.length * 0.02) || 1);
    this.curTimeSec = this.totalTimeSec;
    this.progress = 1.0;
    this.viewZoom = 1.0;
    this.viewPanX = 0;
    this.viewPanY = 0;
    this.resize();
    this.render();
    return parsed;
  }

  loadEmbroidery(plan) {
    this.stop();
    this.stopScrub();
    this.simMode = 'embroidery';
    this.hoop = plan.hoop || { width: 200, height: 200, name: 'SQ20b' };
    const segs = [];
    let x = 0, y = 0, cumTime = 0;
    const secPerStitch = 60 / 700;
    for (const s of plan.stitches) {
      if (s.type === 'color') continue;
      const segTime = s.type === 'jump' ? 0.15 : secPerStitch;
      cumTime += segTime;
      segs.push({
        x0: x, y0: y, x1: s.x, y1: s.y,
        rapid: s.type === 'jump',
        colorHex: s.colorHex || '#38bdf8',
        powerNorm: 1,
        segTime,
        cumTime,
      });
      x = s.x; y = s.y;
    }
    this.segments = segs;
    const hw = this.hoop.width / 2;
    const hh = this.hoop.height / 2;
    const b = plan.bounds || { minX: -hw, maxX: hw, minY: -hh, maxY: hh };
    const minX = Math.min(-hw, b.minX);
    const maxX = Math.max(hw, b.maxX);
    const minY = Math.min(-hh, b.minY);
    const maxY = Math.max(hh, b.maxY);
    this.bounds = { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
    this.totalTimeSec = Math.max(0.25, cumTime || 1);
    this.curTimeSec = this.totalTimeSec;
    this.progress = 1.0;
    this.resize();
    this.render();
  }

  resize() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width < 10) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(rect.width * dpr);
    this.canvas.height = Math.floor(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.viewW = rect.width;
    this.viewH = rect.height;
  }

  play() {
    if (!this.segments.length) return;
    this.stop();
    this.stopScrub();
    if (this.progress >= 0.999 || this.curTimeSec >= this.totalTimeSec - 1e-4) {
      this.curTimeSec = 0;
      this.progress = 0;
      this.render();
      if (this.onProgressChange) this.onProgressChange(0);
    }
    this.playing = true;
    this._lastTs = null;
    const tick = (ts) => {
      if (!this.playing) return;
      if (this._lastTs === null) {
        this._lastTs = ts;
        this._raf = requestAnimationFrame(tick);
        return;
      }
      const dt = Math.max(0, Math.min(0.1, (ts - this._lastTs) / 1000));
      this._lastTs = ts;
      const mult = Math.max(0.25, Number(this.speedMultiplier) || 10);
      this.curTimeSec = Math.min(this.totalTimeSec, this.curTimeSec + dt * mult);
      this.progress = this.totalTimeSec > 0 ? (this.curTimeSec / this.totalTimeSec) : 1;
      this.render();
      if (this.onProgressChange) this.onProgressChange(this.progress);
      if (this.curTimeSec >= this.totalTimeSec - 1e-6) {
        this.playing = false;
        this._raf = null;
        return;
      }
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  stop() {
    this.playing = false;
    this._lastTs = null;
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
  }

  setProgress(p) {
    this.progress = Math.max(0, Math.min(1, p));
    this.curTimeSec = this.progress * this.totalTimeSec;
    this.render();
    if (this.onProgressChange) this.onProgressChange(this.progress);
  }

  stepSegments(delta = 1) {
    if (!this.segments.length) return;
    this.stop();
    const n = this.segments.length;
    const hs = this.getHeadState();
    let targetCompleted;
    if (this.curTimeSec <= 1e-6) {
      targetCompleted = delta;
    } else if (this.curTimeSec >= this.totalTimeSec - 1e-6) {
      targetCompleted = n + delta;
    } else if (hs.frac > 1e-4 && hs.frac < 0.9999) {
      // Mid-segment: +1 finishes current segment, -1 returns to start of current segment
      targetCompleted = delta > 0 ? (hs.segIdx + delta) : (hs.segIdx + 1 + delta);
    } else {
      const completed = hs.frac >= 0.9999 ? hs.segIdx + 1 : hs.segIdx;
      targetCompleted = completed + delta;
    }
    targetCompleted = Math.max(0, Math.min(n, targetCompleted));
    if (targetCompleted <= 0) {
      this.curTimeSec = 0;
      this.progress = 0;
    } else {
      this.curTimeSec = Math.min(this.totalTimeSec, this.segments[targetCompleted - 1].cumTime || 0);
      this.progress = this.totalTimeSec > 0 ? (this.curTimeSec / this.totalTimeSec) : 0;
    }
    this.render();
    if (this.onProgressChange) this.onProgressChange(this.progress);
  }

  startScrub(dir = 1, fast = false) {
    if (!this.segments.length) return;
    this.stop();
    this.stopScrub();
    let lastTs = null;
    // Smooth fine real-time scrub: glides visibly along every curve & letter!
    const baseRate = fast
      ? Math.max(5, Number(this.speedMultiplier) || 10)
      : Math.max(0.8, Math.min(3.0, this.totalTimeSec / 45));
    const step = (ts) => {
      if (lastTs === null) {
        lastTs = ts;
        this._scrubRaf = requestAnimationFrame(step);
        return;
      }
      const dt = Math.max(0, Math.min(0.1, (ts - lastTs) / 1000));
      lastTs = ts;
      this.curTimeSec = Math.max(0, Math.min(this.totalTimeSec, this.curTimeSec + dir * dt * baseRate));
      this.progress = this.totalTimeSec > 0 ? (this.curTimeSec / this.totalTimeSec) : 0;
      this.render();
      if (this.onProgressChange) this.onProgressChange(this.progress);
      if ((dir > 0 && this.curTimeSec >= this.totalTimeSec) || (dir < 0 && this.curTimeSec <= 0)) {
        this._scrubRaf = null;
        return;
      }
      this._scrubRaf = requestAnimationFrame(step);
    };
    this._scrubRaf = requestAnimationFrame(step);
  }

  stopScrub() {
    if (this._scrubRaf) {
      cancelAnimationFrame(this._scrubRaf);
      this._scrubRaf = null;
    }
  }

  render() {
    const ctx = this.ctx;
    const w = this.viewW || this.canvas.clientWidth || 600;
    const h = this.viewH || this.canvas.clientHeight || 400;

    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, w, h);

    // Compute viewport fitting the toolpath bounds + interactive Zoom & Pan!
    const pad = 32;
    const bw = Math.max(10, this.bounds.width);
    const bh = Math.max(10, this.bounds.height);
    const baseScale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
    const scale = baseScale * this.viewZoom;
    const centerWx = this.bounds.minX + bw / 2;
    const centerWy = this.bounds.minY + bh / 2;
    const ox = w / 2 + this.viewPanX - centerWx * scale;
    const oy = h / 2 + this.viewPanY + centerWy * scale;

    const toX = wx => ox + wx * scale;
    const toY = wy => oy - wy * scale;

    // Draw subtle grid
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    const step = bw > 200 ? 50 : bw > 50 ? 10 : 5;
    const gx0 = Math.floor(this.bounds.minX / step) * step;
    const gx1 = Math.ceil(this.bounds.maxX / step) * step;
    const gy0 = Math.floor(this.bounds.minY / step) * step;
    const gy1 = Math.ceil(this.bounds.maxY / step) * step;
    ctx.beginPath();
    for (let gx = gx0; gx <= gx1; gx += step) {
      ctx.moveTo(toX(gx), toY(gy0));
      ctx.lineTo(toX(gx), toY(gy1));
    }
    for (let gy = gy0; gy <= gy1; gy += step) {
      ctx.moveTo(toX(gx0), toY(gy));
      ctx.lineTo(toX(gx1), toY(gy));
    }
    ctx.stroke();

    // Draw origin cross (0,0)
    ctx.strokeStyle = 'rgba(34,197,94,0.5)';
    ctx.beginPath();
    ctx.moveTo(toX(0) - 8, toY(0));
    ctx.lineTo(toX(0) + 8, toY(0));
    ctx.moveTo(toX(0), toY(0) - 8);
    ctx.lineTo(toX(0), toY(0) + 8);
    ctx.stroke();

    const hs = this.getHeadState();
    const maxSegIdx = hs.completedCount;
    const headX = hs.x;
    const headY = hs.y;
    const headBurning = hs.burning;

    // Draw Elna Hoop outline in embroidery simulation mode
    if (this.simMode === 'embroidery' && this.hoop) {
      const hw = this.hoop.width / 2, hh = this.hoop.height / 2;
      const hx0 = toX(-hw), hy0 = toY(hh);
      const hx1 = toX(hw), hy1 = toY(-hh);
      ctx.save();
      ctx.strokeStyle = 'rgba(34, 197, 94, 0.7)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(hx0, hy0, hx1 - hx0, hy1 - hy0);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(34, 197, 94, 0.85)';
      ctx.font = '11px monospace';
      ctx.fillText(`Elna 830L · ${this.hoop.name}`, hx0 + 6, hy0 - 6);
      ctx.restore();
    }

    // 1. Rapid travel / Jump stitches
    if (this.showTravels) {
      ctx.strokeStyle = this.simMode === 'embroidery' ? 'rgba(148, 163, 184, 0.4)' : 'rgba(239, 68, 68, 0.35)';
      ctx.lineWidth = 1;
      if (this.simMode === 'embroidery') ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let i = 0; i < maxSegIdx; i++) {
        const s = this.segments[i];
        if (!s.rapid) continue;
        ctx.moveTo(toX(s.x0), toY(s.y0));
        ctx.lineTo(toX(s.x1), toY(s.y1));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 1b. Faint preview of remaining (not yet executed) burn moves so "Start Here" positioning is crystal clear!
    if (maxSegIdx < this.segments.length) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = maxSegIdx; i < this.segments.length; i++) {
        const s = this.segments[i];
        if (s.rapid) continue;
        ctx.moveTo(toX(s.x0), toY(s.y0));
        ctx.lineTo(toX(s.x1), toY(s.y1));
      }
      ctx.stroke();
    }

    // 2. Burn moves OR Colored Embroidery Stitches
    ctx.lineWidth = this.simMode === 'embroidery'
      ? Math.max(1.3, Math.min(2.6, scale * 0.25))
      : Math.max(1.1, Math.min(2.2, scale * 0.12));
    ctx.lineCap = 'round';
    for (let i = 0; i < maxSegIdx; i++) {
      const s = this.segments[i];
      if (s.rapid) continue;
      if (this.simMode === 'embroidery') {
        ctx.strokeStyle = s.colorHex || '#38bdf8';
      } else {
        const alpha = 0.25 + 0.75 * s.powerNorm;
        ctx.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(2)})`;
      }
      ctx.beginPath();
      ctx.moveTo(toX(s.x0), toY(s.y0));
      ctx.lineTo(toX(s.x1), toY(s.y1));
      ctx.stroke();
    }

    // 2b. Partial active segment right up to the smoothly interpolated laser head position!
    if (maxSegIdx < this.segments.length && hs.frac > 0.001) {
      const s = this.segments[maxSegIdx];
      if (!s.rapid) {
        ctx.strokeStyle = this.simMode === 'embroidery'
          ? (s.colorHex || '#38bdf8')
          : `rgba(56, 189, 248, ${(0.25 + 0.75 * s.powerNorm).toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(toX(s.x0), toY(s.y0));
        ctx.lineTo(toX(headX), toY(headY));
        ctx.stroke();
      } else if (this.showTravels) {
        ctx.strokeStyle = this.simMode === 'embroidery' ? 'rgba(148, 163, 184, 0.4)' : 'rgba(239, 68, 68, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(toX(s.x0), toY(s.y0));
        ctx.lineTo(toX(headX), toY(headY));
        ctx.stroke();
      }
    }

    // Draw simulated laser head dot + subtle crosshair & live zoom badge
    const hx = toX(headX), hy = toY(headY);
    ctx.save();
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx - 14, hy); ctx.lineTo(hx + 14, hy);
    ctx.moveTo(hx, hy - 14); ctx.lineTo(hx, hy + 14);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hx, hy, headBurning ? 6 : 4, 0, Math.PI * 2);
    ctx.fillStyle = headBurning ? '#f97316' : '#ef4444';
    ctx.fill();
    if (headBurning) {
      ctx.beginPath();
      ctx.arc(hx, hy, 12, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(249, 115, 22, 0.25)';
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(8, 8, 195, 20);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px monospace';
    ctx.fillText(`Zoom ${Math.round(this.viewZoom * 100)}% · X${headX.toFixed(1)} Y${headY.toFixed(1)}`, 14, 22);
    ctx.restore();
  }
}
