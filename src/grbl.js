// Real GRBL v1.1 USB Serial Controller using Web Serial API (Chrome/Edge)
// Implements GRBL character-counting RX buffer streaming (128 bytes) for smooth high-speed engraving.

const GRBL_ERRORS = {
  1: 'Comanda G-code nu incepe cu o litera valida.',
  2: 'Format numeric invalid in G-code.',
  3: 'Comanda de sistem ($) necunoscuta.',
  4: 'Valoare negativa acolo unde era asteptata pozitiva.',
  5: 'Ciclul de Homing ($H) nu este activat in firmware ($22=0).',
  8: 'Comanda permisa doar cand masina este in starea Idle.',
  9: 'G-code blocat in timpul starii Alarm sau Jog. Foloseste Unlock ($X).',
  20: 'Comanda G-code nesuportata de GRBL.',
  22: 'Viteza de avans (Feed rate F) nu a fost definita.',
  33: 'Tinta miscarii invalida (depaseste limitele).',
};

const GRBL_ALARMS = {
  1: 'Hard limit atins! Laserul a lovit un limitator de cursa.',
  2: 'Soft limit depasit! Traseul iese din suprafata de lucru.',
  3: 'Reset in timpul miscarii. Pozitia a fost pierduta — ruleaza Home ($H).',
  8: 'Homing esuat — limitatorul nu s-a eliberat.',
  9: 'Homing esuat — limitatorul nu a fost gasit.',
};

const RX_BUFFER_SIZE = 120; // Safe margin below GRBL's 128-byte serial RX buffer

export class GrblController {
  constructor({ onLog, onStatus, onProgress, onSettings, onDisconnect }) {
    this.onLog = onLog || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onSettings = onSettings || (() => {});
    this.onDisconnect = onDisconnect || (() => {});

    this.port = null;
    this.reader = null;
    this.writer = null;
    this.connected = false;
    this.pollTimer = null;

    // Streaming state (character-counting protocol)
    this.streaming = false;
    this.paused = false;
    this.abortRequested = false;
    this.queue = [];
    this.queueIdx = 0;
    this.inFlightLengths = [];
    this.inFlightBytes = 0;
    this.wco = { x: 0, y: 0, z: 0 };
    this.settings = {};
    this._readBuf = '';
  }

  static isSupported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  static formatPortName(port, idx = 0) {
    const info = typeof port?.getInfo === 'function' ? (port.getInfo() || {}) : {};
    const vid = info.usbVendorId;
    const pid = info.usbProductId;
    const chipNames = {
      0x1a86: 'CH340 / GRBL (Mecpow)',
      0x10c4: 'CP2102 / GRBL',
      0x0403: 'FTDI USB-Serial',
      0x2341: 'Arduino GRBL',
      0x303a: 'ESP32 USB-Serial',
      0x067b: 'Prolific USB-Serial',
    };
    if (vid && chipNames[vid]) {
      return `${chipNames[vid]} (#${idx + 1})`;
    }
    if (vid) {
      return `USB Serial ${vid.toString(16).toUpperCase()}:${(pid || 0).toString(16).toUpperCase()} (#${idx + 1})`;
    }
    return `Port Serial #${idx + 1}`;
  }

  static async listAuthorizedPorts() {
    if (!GrblController.isSupported()) return [];
    try {
      return await navigator.serial.getPorts();
    } catch {
      return [];
    }
  }

  async connect(baudRate = 115200, existingPort = null, { usbOnly = true } = {}) {
    if (!GrblController.isSupported()) {
      throw new Error('Web Serial API nu este disponibil. Deschide BurnStitch in Google Chrome sau Microsoft Edge (pe http://localhost sau https://).');
    }

    try {
      if (existingPort) {
        this.port = existingPort;
      } else if (usbOnly) {
        // Filter to real USB-Serial laser chips so Bluetooth headphones/COM ports don't clutter the picker!
        this.port = await navigator.serial.requestPort({
          filters: [
            { usbVendorId: 0x1a86 }, // CH340 / CH341 (Mecpow X5 Pro, Atomstack, Sculpfun, Ortur)
            { usbVendorId: 0x10c4 }, // Silicon Labs CP2102 / CP2104 (ESP32 / MKS DLC32)
            { usbVendorId: 0x0403 }, // FTDI FT232R
            { usbVendorId: 0x2341 }, // Arduino GRBL
            { usbVendorId: 0x303a }, // Espressif ESP32-S3 native USB
            { usbVendorId: 0x067b }, // Prolific PL2303
            { usbVendorId: 0x2e8a }, // Raspberry Pi Pico / RP2040
          ],
        });
      } else {
        this.port = await navigator.serial.requestPort();
      }
    } catch (err) {
      if (err?.name === 'NotFoundError') {
        throw new Error('Nu a fost selectat niciun port COM. Verifica cablul USB, porneste laserul si instaleaza driverul CH340 daca nu apare in lista.');
      }
      throw err;
    }

    const baud = Number(baudRate) || 115200;
    try {
      await this.port.open({ baudRate: baud });
    } catch (err) {
      this.port = null;
      if (err?.name === 'NetworkError' || err?.name === 'InvalidStateError') {
        throw new Error('Portul COM nu poate fi deschis (este deja ocupat de LightBurn / LaserGRBL sau cablul s-a deconectat). Inchide alte programe de laser si incearca din nou.');
      }
      throw err;
    }

    this.connected = true;
    this.writer = this.port.writable.getWriter();
    this.onLog('sys', `Conectat prin USB Serial (${GrblController.formatPortName(this.port)}) la ${baud} baud.`);

    this._startReadLoop();
    this._startPolling();

    // Wake GRBL and query firmware version + settings
    await this.sendRaw('\r\n');
    setTimeout(() => {
      if (this.connected) {
        this.sendLine('$I');
        this.sendLine('$$');
      }
    }, 350);
  }

  async disconnect() {
    if (this.connected) {
      try { await this.sendRaw('M5\n'); } catch { /* ignore */ }
    }
    this.stopStream();
    this._stopPolling();
    this.connected = false;

    try {
      if (this.reader) {
        await this.reader.cancel();
        this.reader.releaseLock();
      }
    } catch { /* ignore */ }
    this.reader = null;

    try {
      if (this.writer) {
        this.writer.releaseLock();
      }
    } catch { /* ignore */ }
    this.writer = null;

    try {
      if (this.port) await this.port.close();
    } catch { /* ignore */ }
    this.port = null;

    this.onLog('sys', 'Deconectat de la laser.');
    this.onDisconnect();
  }

  _startPolling() {
    this._stopPolling();
    this.pollTimer = setInterval(() => {
      if (this.connected) {
        this.sendRealtime('?');
      }
    }, 220);
  }

  _stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async _startReadLoop() {
    const decoder = new TextDecoder();
    try {
      while (this.port && this.port.readable && this.connected) {
        this.reader = this.port.readable.getReader();
        try {
          while (true) {
            const { value, done } = await this.reader.read();
            if (done) break;
            if (value) {
              this._readBuf += decoder.decode(value, { stream: true });
              const lines = this._readBuf.split(/\r?\n/);
              this._readBuf = lines.pop() || '';
              for (const line of lines) {
                const trimmed = line.trim();
                if (trimmed) this._handleLine(trimmed);
              }
            }
          }
        } finally {
          this.reader.releaseLock();
          this.reader = null;
        }
      }
    } catch (err) {
      if (this.connected) {
        this.onLog('err', `Eroare citire USB: ${err.message}`);
        await this.disconnect();
      }
    }
  }

  _handleLine(line) {
    // 1. Real-time status report: <Idle|MPos:0.000,0.000,0.000|FS:0,0|WCO:0.000,0.000,0.000>
    if (line.startsWith('<') && line.endsWith('>')) {
      this._parseStatus(line.slice(1, -1));
      return;
    }

    // 2. Streaming ACK
    if (line === 'ok') {
      if (this.inFlightLengths.length > 0) {
        const len = this.inFlightLengths.shift();
        this.inFlightBytes = Math.max(0, this.inFlightBytes - len);
        if (this.streaming) {
          this._pumpStream();
        }
      } else {
        this.onLog('rx', 'ok');
      }
      return;
    }

    // 3. Error
    if (line.toLowerCase().startsWith('error:')) {
      const code = parseInt(line.split(':')[1], 10);
      const desc = GRBL_ERRORS[code] || '';
      this.onLog('err', `${line} ${desc}`);
      if (this.inFlightLengths.length > 0) {
        const len = this.inFlightLengths.shift();
        this.inFlightBytes = Math.max(0, this.inFlightBytes - len);
      }
      if (this.streaming) {
        this.pauseStream();
      }
      return;
    }

    // 4. Alarm
    if (line.toUpperCase().startsWith('ALARM:')) {
      const code = parseInt(line.split(':')[1], 10);
      const desc = GRBL_ALARMS[code] || '';
      this.onLog('err', `${line} ${desc}`);
      this.stopStream();
      return;
    }

    // 5. GRBL $$ settings line ($30=1000)
    const setMatch = line.match(/^\$(\d+)=([+-]?\d*\.?\d+)/);
    if (setMatch) {
      this.settings[setMatch[1]] = parseFloat(setMatch[2]);
      this.onSettings({ ...this.settings });
      this.onLog('rx', line);
      return;
    }

    this.onLog('rx', line);
  }

  _parseStatus(body) {
    const parts = body.split('|');
    const state = parts[0].split(':')[0];
    let mpos = null;
    let wpos = null;
    let feed = 0, spindle = 0;

    for (let i = 1; i < parts.length; i++) {
      const [key, val] = parts[i].split(':');
      if (!val) continue;
      if (key === 'MPos') {
        const [x, y, z] = val.split(',').map(Number);
        mpos = { x: x || 0, y: y || 0, z: z || 0 };
      } else if (key === 'WPos') {
        const [x, y, z] = val.split(',').map(Number);
        wpos = { x: x || 0, y: y || 0, z: z || 0 };
      } else if (key === 'WCO') {
        const [x, y, z] = val.split(',').map(Number);
        this.wco = { x: x || 0, y: y || 0, z: z || 0 };
      } else if (key === 'FS') {
        const [f, s] = val.split(',').map(Number);
        feed = f || 0;
        spindle = s || 0;
      } else if (key === 'F') {
        feed = Number(val) || 0;
      }
    }

    if (mpos && !wpos) {
      wpos = { x: mpos.x - this.wco.x, y: mpos.y - this.wco.y, z: mpos.z - this.wco.z };
    } else if (wpos && !mpos) {
      mpos = { x: wpos.x + this.wco.x, y: wpos.y + this.wco.y, z: wpos.z + this.wco.z };
    }

    this.onStatus({ state, mpos: mpos || { x: 0, y: 0, z: 0 }, wpos: wpos || { x: 0, y: 0, z: 0 }, feed, spindle });
  }

  async sendRaw(str) {
    if (!this.connected || !this.writer) return;
    const data = new TextEncoder().encode(str);
    await this.writer.write(data);
  }

  async sendRealtime(byteOrChar) {
    if (!this.connected || !this.writer) return;
    const bytes = typeof byteOrChar === 'number'
      ? new Uint8Array([byteOrChar])
      : new TextEncoder().encode(byteOrChar);
    try {
      await this.writer.write(bytes);
    } catch { /* ignore transient poll errors */ }
  }

  async sendLine(cmd, logIt = true) {
    if (!this.connected || !this.writer) {
      this.onLog('err', 'Laserul nu este conectat!');
      return;
    }
    const clean = cmd.replace(/;.*$/, '').trim();
    if (!clean) return;
    if (logIt) this.onLog('tx', clean);
    await this.sendRaw(clean + '\n');
  }

  // ---------- High-Speed Character-Counting G-code Streamer ----------
  async streamGcode(lines) {
    if (!this.connected) throw new Error('Laserul nu este conectat prin USB.');
    if (this.streaming) throw new Error('O lucrare ruleaza deja.');

    const cleanLines = [];
    const layerBoundaries = new Map(); // queueIdx -> layer label
    for (const raw of lines) {
      const str = String(raw || '');
      const lm = str.match(/^\s*;\s*===\s*Layer\s+(.+?)\s*===/i) || str.match(/^\s*;\s*Layer\s+([^;\r\n]+)/i);
      if (lm) {
        layerBoundaries.set(cleanLines.length, lm[1].trim());
      }
      const cmd = str.replace(/;.*$/, '').replace(/\(.*?\)/g, '').trim();
      if (cmd) cleanLines.push(cmd);
    }

    if (!cleanLines.length) return;

    this.queue = cleanLines;
    this.queueIdx = 0;
    this.inFlightLengths = [];
    this.inFlightBytes = 0;
    this.streaming = true;
    this.paused = false;
    this.abortRequested = false;
    this.stopAfterLayer = false;
    this._layerBoundaries = layerBoundaries;
    this.currentLayerName = '';
    this._stoppingAtLayerBoundary = false;

    this.onLog('sys', `Start transmisie G-code (${cleanLines.length} linii)...`);
    this.onProgress({
      streaming: true,
      paused: false,
      stopAfterLayer: false,
      currentLayerName: '',
      sent: 0,
      total: cleanLines.length,
      percent: 0,
    });
    this._pumpStream();
  }

  setStopAfterLayer(enabled) {
    if (!this.streaming) return false;
    this.stopAfterLayer = !!enabled;
    this.onLog(
      'sys',
      this.stopAfterLayer
        ? `Oprire programata dupa terminarea stratului curent${this.currentLayerName ? ` (${this.currentLayerName})` : ''}.`
        : 'Oprirea dupa stratul curent a fost anulata — lucrarea continua normal.'
    );
    const completed = Math.max(0, this.queueIdx - this.inFlightLengths.length);
    this.onProgress({
      streaming: this.streaming,
      paused: this.paused,
      stopAfterLayer: this.stopAfterLayer,
      currentLayerName: this.currentLayerName,
      sent: completed,
      total: this.queue.length,
      percent: Math.min(100, Math.round((completed / Math.max(1, this.queue.length)) * 100)),
    });
    return this.stopAfterLayer;
  }

  async _pumpStream() {
    if (!this.streaming || this.paused || this.abortRequested || !this.connected) return;

    while (this.queueIdx < this.queue.length) {
      if (this._layerBoundaries?.has(this.queueIdx)) {
        const nextLayer = this._layerBoundaries.get(this.queueIdx);
        if (this.currentLayerName && this.stopAfterLayer) {
          // Stop cleanly right before the next layer starts (let in-flight moves of current layer drain first!)
          this._stoppingAtLayerBoundary = true;
          break;
        }
        this.currentLayerName = nextLayer;
      }

      const nextCmd = this.queue[this.queueIdx];
      const byteLen = nextCmd.length + 1; // + \n
      if (this.inFlightBytes + byteLen > RX_BUFFER_SIZE) {
        break;
      }
      this.queueIdx++;
      this.inFlightLengths.push(byteLen);
      this.inFlightBytes += byteLen;
      if (this.queue.length <= 25) this.onLog('tx', nextCmd);
      try {
        await this.sendRaw(nextCmd + '\n');
      } catch (err) {
        this.onLog('err', `Eroare trimitere: ${err.message}`);
        this.stopStream();
        return;
      }
    }

    const completed = this.queueIdx - this.inFlightLengths.length;
    const percent = Math.min(100, Math.round((completed / Math.max(1, this.queue.length)) * 100));

    if (this._stoppingAtLayerBoundary && this.inFlightLengths.length === 0) {
      const finishedLayer = this.currentLayerName || 'Strat curent';
      this.streaming = false;
      this.paused = false;
      this.stopAfterLayer = false;
      this._stoppingAtLayerBoundary = false;
      this.queue = [];
      this.queueIdx = 0;
      if (this.connected) {
        await this.sendRaw('M5\nM9\nG90\n');
      }
      this.onLog('sys', `Oprit in siguranta dupa terminarea stratului: ${finishedLayer} (Laser OFF, Air OFF).`);
      this.onProgress({
        streaming: false,
        paused: false,
        stopAfterLayer: false,
        currentLayerName: finishedLayer,
        stoppedAfterLayer: finishedLayer,
        sent: completed,
        total: Math.max(1, completed),
        percent,
      });
      return;
    }

    this.onProgress({
      streaming: true,
      paused: this.paused,
      stopAfterLayer: this.stopAfterLayer,
      currentLayerName: this.currentLayerName,
      sent: completed,
      total: this.queue.length,
      percent,
    });

    if (this.queueIdx >= this.queue.length && this.inFlightLengths.length === 0) {
      this.streaming = false;
      this.stopAfterLayer = false;
      this.onLog('sys', 'Lucrare finalizata cu succes!');
      this.onProgress({
        streaming: false,
        paused: false,
        stopAfterLayer: false,
        currentLayerName: this.currentLayerName,
        sent: this.queue.length,
        total: this.queue.length,
        percent: 100,
      });
    }
  }

  pauseStream() {
    if (!this.connected) return;
    this.paused = true;
    this.sendRealtime('!'); // GRBL Feed Hold (immediately pauses motion & turns off laser!)
    this.onLog('sys', 'Pauza (Feed Hold !).');
    this.onProgress({
      streaming: this.streaming,
      paused: true,
      stopAfterLayer: this.stopAfterLayer,
      currentLayerName: this.currentLayerName,
      sent: Math.max(0, this.queueIdx - this.inFlightLengths.length),
      total: this.queue.length,
      percent: Math.round(((this.queueIdx - this.inFlightLengths.length) / Math.max(1, this.queue.length)) * 100),
    });
  }

  resumeStream() {
    if (!this.connected) return;
    this.paused = false;
    this.sendRealtime('~'); // GRBL Cycle Start / Resume
    this.onLog('sys', 'Reluare (Cycle Start ~).');
    this._pumpStream();
  }

  async stopStream() {
    this.abortRequested = true;
    this.streaming = false;
    this.paused = false;
    this.stopAfterLayer = false;
    this._stoppingAtLayerBoundary = false;
    this.currentLayerName = '';
    this.queue = [];
    this.queueIdx = 0;
    this.inFlightLengths = [];
    this.inFlightBytes = 0;
    if (this.connected) {
      await this.sendRealtime('!');     // Hold immediately
      await new Promise(r => setTimeout(r, 60));
      await this.sendRealtime(0x18);    // Ctrl-X Soft Reset (turns laser off & clears planner)
      this.onLog('sys', 'OPRIT DE URGENTA (Soft Reset Ctrl+X + Laser OFF).');
    }
    this.onProgress({ streaming: false, paused: false, stopAfterLayer: false, currentLayerName: '', sent: 0, total: 0, percent: 0 });
  }

  async jog(dx, dy, feed = 2000) {
    if (!this.connected) return;
    const parts = ['$J=G91 G21'];
    if (dx) parts.push(`X${dx}`);
    if (dy) parts.push(`Y${dy}`);
    parts.push(`F${Math.round(feed)}`);
    await this.sendLine(parts.join(' '));
  }

  async goToAbs(x, y, feed = 3000) {
    if (!this.connected) return;
    await this.sendLine(`$J=G90 G21 X${x.toFixed(2)} Y${y.toFixed(2)} F${Math.round(feed)}`);
  }

  async home() {
    await this.sendLine('$H');
  }

  async unlock() {
    await this.sendLine('$X');
  }

  async setZeroHere() {
    await this.sendLine('G92 X0 Y0');
  }

  async fireLaser(on, powerPercent = 2.0, sMax = 1000) {
    if (!this.connected) return;
    if (on) {
      const s = Math.max(1, Math.round((Math.min(10, powerPercent) / 100) * sMax));
      // GRBL 1.1 ($32=1 Laser Mode) requires G1 modal motion BEFORE M3 so the spotting beam turns ON!
      await this.sendLine('G1 F100');
      await this.sendLine(`M3 S${s}`);
    } else {
      await this.sendLine('M5');
      await this.sendLine('G0');
    }
  }
}
