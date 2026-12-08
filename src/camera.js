// Webcam Alignment Overlay & 4-Point Perspective Homography Calibration (LightBurn-style Camera Control)

const STORAGE_KEY = 'laserburn_camera_cal_v1';

/**
 * Solves Ax = b via Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-12) throw new Error('Punctele de calibrare sunt coliniare.');

    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map(row => row[n]);
}

/**
 * Computes 3x3 perspective homography H mapping 4 source points -> 4 destination points.
 * src & dst are arrays of 4 points: [{x,y}, {x,y}, {x,y}, {x,y}].
 */
export function computeHomography(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const sx = src[i].x, sy = src[i].y;
    const dx = dst[i].x, dy = dst[i].y;
    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
    b.push(dx);
    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
    b.push(dy);
  }
  const h = solveLinearSystem(A, b);
  return [
    h[0], h[1], h[2],
    h[3], h[4], h[5],
    h[6], h[7], 1,
  ];
}

export function applyHomography(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w,
  };
}

/**
 * Perspective-warps a captured webcam frame into a rectified top-down bed image
 * using the 4 calibrated camera corner pins (normalized 0..1 on the webcam frame).
 */
export function warpCameraToBedCanvas(srcCanvas, camPinsNorm, outWidth = 900, outHeight = 900) {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const srcData = sctx.getImageData(0, 0, sw, sh).data;

  // Map output bed canvas corners (TL, TR, BR, BL) -> webcam pixel coordinates (inverse warp!)
  const dstBedCorners = [
    { x: 0, y: 0 },
    { x: outWidth, y: 0 },
    { x: outWidth, y: outHeight },
    { x: 0, y: outHeight },
  ];
  const srcCamPts = camPinsNorm.map(p => ({ x: p.x * sw, y: p.y * sh }));
  const H = computeHomography(dstBedCorners, srcCamPts);

  const out = document.createElement('canvas');
  out.width = outWidth;
  out.height = outHeight;
  const octx = out.getContext('2d');
  const outImg = octx.createImageData(outWidth, outHeight);
  const dst = outImg.data;

  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const w = H[6] * x + H[7] * y + 1;
      const sx = (H[0] * x + H[1] * y + H[2]) / w;
      const sy = (H[3] * x + H[4] * y + H[5]) / w;
      const ix = Math.round(sx);
      const iy = Math.round(sy);
      const di = (y * outWidth + x) * 4;
      if (ix >= 0 && ix < sw && iy >= 0 && iy < sh) {
        const si = (iy * sw + ix) * 4;
        dst[di] = srcData[si];
        dst[di + 1] = srcData[si + 1];
        dst[di + 2] = srcData[si + 2];
        dst[di + 3] = 255;
      } else {
        dst[di + 3] = 0;
      }
    }
  }
  octx.putImageData(outImg, 0, 0);
  return out;
}

export class CameraManager {
  constructor() {
    this.stream = null;
    this.videoEl = null;
    this.rawSnapshot = null;     // Unwarped webcam frame canvas
    this.bedOverlay = null;      // Rectified bed-space canvas drawn under CAD grid
    this.enabled = false;
    this.opacity = 0.55;
    this.flipH = false;
    this.flipV = false;
    // Normalized 0..1 corner pins on webcam image matching Bed TL, TR, BR, BL
    this.pins = [
      { x: 0.08, y: 0.08 }, // Bed Top-Left (0, bedH)
      { x: 0.92, y: 0.08 }, // Bed Top-Right (bedW, bedH)
      { x: 0.92, y: 0.92 }, // Bed Bottom-Right (bedW, 0)
      { x: 0.08, y: 0.92 }, // Bed Bottom-Left (0, 0)
    ];
    this._loadCal();
  }

  static isSupported() {
    return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  }

  async listDevices() {
    if (!CameraManager.isSupported()) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'videoinput');
  }

  async start(videoEl, deviceId = '') {
    if (!CameraManager.isSupported()) {
      throw new Error('Browserul nu suporta accesul la camera web.');
    }
    this.stop();
    this.videoEl = videoEl;
    const constraints = {
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    };
    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    videoEl.srcObject = this.stream;
    await videoEl.play();
    return this.listDevices();
  }

  stop() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }

  captureSnapshot(bedWidth = 600, bedHeight = 600) {
    if (!this.videoEl || this.videoEl.videoWidth < 2) {
      throw new Error('Camera nu este pornita.');
    }
    const vw = this.videoEl.videoWidth;
    const vh = this.videoEl.videoHeight;
    const snap = document.createElement('canvas');
    snap.width = vw;
    snap.height = vh;
    const ctx = snap.getContext('2d');
    ctx.save();
    ctx.translate(this.flipH ? vw : 0, this.flipV ? vh : 0);
    ctx.scale(this.flipH ? -1 : 1, this.flipV ? -1 : 1);
    ctx.drawImage(this.videoEl, 0, 0, vw, vh);
    ctx.restore();
    this.rawSnapshot = snap;
    this.rebuildOverlay(bedWidth, bedHeight);
    this.enabled = true;
    return this.bedOverlay;
  }

  rebuildOverlay(bedWidth = 600, bedHeight = 600) {
    if (!this.rawSnapshot) return null;
    const maxDim = 900;
    const aspect = bedWidth / Math.max(1, bedHeight);
    const outW = aspect >= 1 ? maxDim : Math.round(maxDim * aspect);
    const outH = aspect >= 1 ? Math.round(maxDim / aspect) : maxDim;
    this.bedOverlay = warpCameraToBedCanvas(this.rawSnapshot, this.pins, outW, outH);
    return this.bedOverlay;
  }

  saveCal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        pins: this.pins,
        opacity: this.opacity,
        flipH: this.flipH,
        flipV: this.flipV,
      }));
    } catch { /* ignore */ }
  }

  _loadCal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (Array.isArray(d.pins) && d.pins.length === 4) this.pins = d.pins;
      if (typeof d.opacity === 'number') this.opacity = d.opacity;
      if (typeof d.flipH === 'boolean') this.flipH = d.flipH;
      if (typeof d.flipV === 'boolean') this.flipV = d.flipV;
    } catch { /* ignore */ }
  }
}
