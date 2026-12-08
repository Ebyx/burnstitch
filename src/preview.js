// Interactive G-code Toolpath Previewer & Animated Laser Simulator

/**
 * Parses GRBL G-code text into drawable move segments { x0, y0, x1, y1, rapid, powerNorm, distMm, cumDist }.
 */
export function parseGcodeToSegments(gcodeText, sMax = 1000) {
  const lines = String(gcodeText || '').split(/\r?\n/);
  const segments = [];
  let x = 0, y = 0;
  let relative = false;
  let laserModeOn = false;
  let sVal = 0;
  let motionMode = 0; // 0 = G0, 1 = G1
  let cumDist = 0;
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

  for (const raw of lines) {
    const line = raw.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim().toUpperCase();
    if (!line) continue;

    if (/\bG91\b/.test(line)) relative = true;
    if (/\bG90\b/.test(line)) relative = false;
    if (/\bM3\b|\bM4\b/.test(line)) laserModeOn = true;
    if (/\bM5\b/.test(line)) { laserModeOn = false; sVal = 0; }

    if (/\bG0\b|\bG00\b/.test(line)) motionMode = 0;
    else if (/\bG1\b|\bG01\b/.test(line)) motionMode = 1;

    const sMatch = line.match(/S([+-]?\d*\.?\d+)/);
    if (sMatch) sVal = parseFloat(sMatch[1]);

    const xMatch = line.match(/X([+-]?\d*\.?\d+)/);
    const yMatch = line.match(/Y([+-]?\d*\.?\d+)/);

    if (xMatch || yMatch) {
      const nx = xMatch ? (relative ? x + parseFloat(xMatch[1]) : parseFloat(xMatch[1])) : x;
      const ny = yMatch ? (relative ? y + parseFloat(yMatch[1]) : parseFloat(yMatch[1])) : y;
      const d = Math.hypot(nx - x, ny - y);
      if (d > 1e-4) {
        const isBurn = motionMode === 1 && laserModeOn && sVal > 0;
        cumDist += d;
        segments.push({
          x0: x, y0: y, x1: nx, y1: ny,
          rapid: !isBurn,
          powerNorm: isBurn ? Math.min(1, sVal / Math.max(1, sMax)) : 0,
          distMm: d,
          cumDist,
        });
        updateBounds(x, y);
        updateBounds(nx, ny);
      }
      x = nx;
      y = ny;
    }
  }

  return {
    segments,
    totalDist: cumDist,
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

    // 1. Rapid travel moves
    if (this.showTravels) {
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < maxSegIdx; i++) {
        const s = this.segments[i];
        if (!s.rapid) continue;
        ctx.moveTo(toX(s.x0), toY(s.y0));
        ctx.lineTo(toX(s.x1), toY(s.y1));
      }
      ctx.stroke();
    }

    // 2. Burn moves (shaded by laser power intensity)
    ctx.lineWidth = Math.max(1.1, Math.min(2.2, scale * 0.12));
    for (let i = 0; i < maxSegIdx; i++) {
      const s = this.segments[i];
      if (s.rapid) continue;
      const alpha = 0.25 + 0.75 * s.powerNorm;
      ctx.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(2)})`;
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
