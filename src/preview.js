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

  const pushSeg = (ax, ay, bx, by, isBurn, powerNorm) => {
    const d = Math.hypot(bx - ax, by - ay);
    if (d <= 1e-4) return;
    cumDist += d;
    if (isBurn) {
      cutDistMm += d;
      estimatedSec += (d / Math.max(10, feed)) * 60 + 0.004;
    } else {
      travelDistMm += d;
      estimatedSec += (d / Math.max(100, travelSpeed)) * 60 + 0.01;
    }
    segments.push({ x0: ax, y0: ay, x1: bx, y1: by, rapid: !isBurn, powerNorm, distMm: d, cumDist });
    updateBounds(ax, ay);
    updateBounds(bx, by);
  };

  for (const raw of lines) {
    const line = raw.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim().toUpperCase();
    if (!line) continue;

    if (/\bG20\b/.test(line)) unitScale = 25.4;
    if (/\bG21\b/.test(line)) unitScale = 1.0;
    if (/\bG91\b/.test(line)) relative = true;
    if (/\bG90\b/.test(line)) relative = false;
    if (/\bM3\b|\bM03\b|\bM4\b|\bM04\b/.test(line)) laserModeOn = true;
    if (/\bM5\b|\bM05\b/.test(line)) { laserModeOn = false; sVal = 0; }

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

export class PreviewSimulator {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.segments = [];
    this.bounds = { minX: 0, maxX: 400, minY: 0, maxY: 400, width: 400, height: 400 };
    this.bedWidth = 400;
    this.bedHeight = 400;
    this.simMode = 'laser'; // 'laser' | 'embroidery'
    this.hoop = null;
    this.showTravels = true;
    this.progress = 1.0; // 0..1
    this.playing = false;
    this.speedMultiplier = 15;
    this._raf = null;
    this._lastTs = 0;
    this.onProgressChange = null;
  }

  load(gcodeText, { sMax = 1000, bedWidth = 400, bedHeight = 400 } = {}) {
    this.stop();
    this.simMode = 'laser';
    this.hoop = null;
    const parsed = parseGcodeToSegments(gcodeText, sMax);
    this.segments = parsed.segments;
    this.bounds = parsed.bounds;
    this.bedWidth = bedWidth;
    this.bedHeight = bedHeight;
    this.progress = 1.0;
    this.resize();
    this.render();
    return parsed;
  }

  loadEmbroidery(plan) {
    this.stop();
    this.simMode = 'embroidery';
    this.hoop = plan.hoop || { width: 200, height: 200, name: 'SQ20b' };
    const segs = [];
    let x = 0, y = 0;
    for (const s of plan.stitches) {
      if (s.type === 'color') continue;
      segs.push({
        x0: x, y0: y, x1: s.x, y1: s.y,
        rapid: s.type === 'jump',
        colorHex: s.colorHex || '#38bdf8',
        powerNorm: 1,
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
    if (this.progress >= 0.999) this.progress = 0;
    this.playing = true;
    this._lastTs = performance.now();
    const tick = (ts) => {
      if (!this.playing) return;
      const dt = Math.min(0.1, (ts - this._lastTs) / 1000);
      this._lastTs = ts;
      this.progress = Math.min(1, this.progress + dt * 0.04 * this.speedMultiplier);
      this.render();
      if (this.onProgressChange) this.onProgressChange(this.progress);
      if (this.progress >= 1) {
        this.playing = false;
        return;
      }
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  stop() {
    this.playing = false;
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
  }

  setProgress(p) {
    this.progress = Math.max(0, Math.min(1, p));
    this.render();
  }

  render() {
    const ctx = this.ctx;
    const w = this.viewW || this.canvas.clientWidth || 600;
    const h = this.viewH || this.canvas.clientHeight || 400;

    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, w, h);

    // Compute viewport fitting the toolpath bounds + margin
    const pad = 32;
    const bw = Math.max(10, this.bounds.width);
    const bh = Math.max(10, this.bounds.height);
    const scale = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
    const ox = (w - bw * scale) / 2 - this.bounds.minX * scale;
    const oy = (h + bh * scale) / 2 + this.bounds.minY * scale;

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

    const maxSegIdx = Math.floor(this.segments.length * this.progress);
    let headX = 0, headY = 0;
    let headBurning = false;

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

    if (maxSegIdx > 0 && maxSegIdx <= this.segments.length) {
      const last = this.segments[maxSegIdx - 1];
      headX = last.x1;
      headY = last.y1;
      headBurning = !last.rapid;
    }

    // Draw simulated laser head dot
    const hx = toX(headX), hy = toY(headY);
    ctx.save();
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
    ctx.restore();
  }
}
