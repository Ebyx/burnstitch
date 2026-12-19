const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec, spawn } = require('child_process');

const PORT = process.env.PORT ? Number(process.env.PORT) : 8765;
const ROOT = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function findEmbroideryEditorExe() {
  const candidates = [
    'C:\\Program Files (x86)\\elna\\EmbroideryEditor\\EmbroideryEditor.exe',
    'C:\\Program Files\\elna\\EmbroideryEditor\\EmbroideryEditor.exe',
    'C:\\Program Files (x86)\\elna\\Embroidery Editor\\EmbroideryEditor.exe',
    'C:\\Program Files (x86)\\Janome\\EmbroideryEditor\\EmbroideryEditor.exe',
    'C:\\Program Files\\Janome\\EmbroideryEditor\\EmbroideryEditor.exe',
    'C:\\Program Files (x86)\\Janome\\Embroidery Editor\\EmbroideryEditor.exe',
    'C:\\Program Files (x86)\\elna\\eXpressive\\EmbroideryEditor.exe',
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return null;
}

function findInkscapeExe() {
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(localApp, 'Microsoft', 'WindowsApps', 'inkscape.exe'),
    'C:\\Program Files\\Inkscape\\bin\\inkscape.exe',
    'C:\\Program Files\\Inkscape\\inkscape.exe',
    'C:\\Program Files (x86)\\Inkscape\\bin\\inkscape.exe',
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return null;
}

const server = http.createServer((req, res) => {
  const fullUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const urlPath = fullUrl.pathname;

  // --- Inkscape Live Auto-Sync (Ctrl+S File Watcher!) ---
  if (!server._inkState) {
    server._inkState = { version: 0, filePath: '', projectName: '', svg: '', lastMtimeMs: 0, lastSize: 0, updatedAt: 0, lastPollAt: 0 };
  }
  if (!server._bsSnapshot) {
    server._bsSnapshot = { svg: '', projectName: 'BurnStitch_Design', updatedAt: 0 };
  }
  const ink = server._inkState;
  const bsSnap = server._bsSnapshot;

  const inlineLinkedSvgImages = (svgText, svgFilePath) => {
    if (!svgText || !svgFilePath || !/<image\b/i.test(svgText)) return svgText;
    const baseDir = path.dirname(svgFilePath);
    const imgMime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' };
    return svgText.replace(/(<image\b[^>]*?(?:xlink:)?href\s*=\s*)(["'])([^"']+)\2/gi, (match, prefix, quote, href) => {
      const trimmed = href.trim();
      if (!trimmed || /^(data:|https?:)/i.test(trimmed)) return match;
      try {
        let localPath = trimmed;
        if (/^file:\/\//i.test(localPath)) {
          localPath = decodeURIComponent(localPath.replace(/^file:\/\/\/?/i, ''));
          if (/^[A-Za-z]:/.test(localPath)) localPath = localPath.replace(/\//g, path.sep);
        } else {
          localPath = path.resolve(baseDir, decodeURIComponent(localPath));
        }
        if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
          const ext = path.extname(localPath).toLowerCase();
          const mime = imgMime[ext] || 'image/png';
          const b64 = fs.readFileSync(localPath).toString('base64');
          return `${prefix}${quote}data:${mime};base64,${b64}${quote}`;
        }
      } catch { /* keep original href if unreadable */ }
      return match;
    });
  };

  const refreshWatchedInkFile = () => {
    if (!ink.filePath) return;
    try {
      const st = fs.statSync(ink.filePath);
      if (st.mtimeMs !== ink.lastMtimeMs || st.size !== ink.lastSize) {
        const content = fs.readFileSync(ink.filePath, 'utf8');
        if (content && content.includes('<svg')) {
          ink.svg = inlineLinkedSvgImages(content, ink.filePath);
          ink.lastMtimeMs = st.mtimeMs;
          ink.lastSize = st.size;
          ink.version += 1;
          ink.updatedAt = Date.now();
        }
      }
    } catch { /* file might be mid-write during Ctrl+S; retry on next poll */ }
  };

  if (req.method === 'POST' && urlPath === '/api/inkscape-sync') {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (data.filePath && fs.existsSync(data.filePath)) {
          ink.filePath = data.filePath;
          try {
            const st = fs.statSync(data.filePath);
            ink.lastMtimeMs = st.mtimeMs;
            ink.lastSize = st.size;
          } catch {
            ink.lastMtimeMs = Date.now();
            ink.lastSize = 0;
          }
        }
        if (typeof data.svg === 'string' && data.svg.trim()) {
          ink.svg = inlineLinkedSvgImages(data.svg, ink.filePath);
        } else if (ink.filePath && fs.existsSync(ink.filePath)) {
          ink.svg = inlineLinkedSvgImages(fs.readFileSync(ink.filePath, 'utf8'), ink.filePath);
        }
        ink.projectName = data.projectName || (ink.filePath ? path.basename(ink.filePath, path.extname(ink.filePath)) : 'Inkscape');
        ink.version += 1;
        ink.updatedAt = Date.now();
        const clientActive = (Date.now() - (ink.lastPollAt || 0)) < 2500;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, version: ink.version, watching: !!ink.filePath, filePath: ink.filePath, clientActive }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/inkscape-sync/poll') {
    ink.lastPollAt = Date.now();
    refreshWatchedInkFile();
    const since = Number(fullUrl.searchParams.get('since') || '0');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    if (ink.version > since && ink.svg) {
      res.end(JSON.stringify({
        changed: true,
        version: ink.version,
        filePath: ink.filePath,
        projectName: ink.projectName,
        svg: ink.svg,
        updatedAt: ink.updatedAt,
      }));
    } else {
      res.end(JSON.stringify({ changed: false, version: ink.version, filePath: ink.filePath, projectName: ink.projectName }));
    }
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/inkscape-stop-watch') {
    ink.filePath = '';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // Two-way Live Snapshot: BurnStitch pushes its active canvas SVG so Inkscape can Pull it with 1 click!
  if (req.method === 'POST' && urlPath === '/api/burnstitch-snapshot') {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (typeof data.svg === 'string' && data.svg.includes('<svg')) {
          bsSnap.svg = data.svg;
          bsSnap.projectName = String(data.projectName || 'BurnStitch_Design');
          bsSnap.updatedAt = Date.now();
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, updatedAt: bsSnap.updatedAt }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/burnstitch-snapshot') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({
      ok: !!bsSnap.svg,
      svg: bsSnap.svg,
      projectName: bsSnap.projectName,
      updatedAt: bsSnap.updatedAt,
      filePath: ink.filePath || '',
    }));
    return;
  }

  // BurnStitch -> Inkscape 1-click Round-Trip: writes 1:1 SVG, arms Ctrl+S Auto-Sync, and opens Inkscape!
  if (req.method === 'POST' && urlPath === '/api/open-in-inkscape') {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const svg = String(data.svg || '');
        if (!svg.includes('<svg')) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Continut SVG invalid.' }));
          return;
        }
        const rawProj = String(data.projectName || 'BurnStitch_Design').replace(/\.lburn$/i, '').replace(/\.svg$/i, '');
        const safeName = rawProj.replace(/[<>:"/\\|?*]/g, '_').trim() || 'BurnStitch_Design';
        let outDir = '';
        if (data.preferredDir && fs.existsSync(data.preferredDir)) {
          outDir = data.preferredDir;
        } else if (ink.filePath && fs.existsSync(path.dirname(ink.filePath))) {
          outDir = path.dirname(ink.filePath);
        } else {
          outDir = path.join(os.homedir(), 'Documents', 'BurnStitch_Inkscape');
          fs.mkdirSync(outDir, { recursive: true });
        }
        const outPath = path.join(outDir, `${safeName}.svg`);
        fs.writeFileSync(outPath, svg, 'utf8');

        // Arm Ctrl+S Auto-Sync immediately on this exported SVG (without triggering an immediate re-import loop)
        const st = fs.statSync(outPath);
        ink.filePath = outPath;
        ink.projectName = safeName;
        ink.svg = svg;
        ink.lastMtimeMs = st.mtimeMs;
        ink.lastSize = st.size;
        bsSnap.svg = svg;
        bsSnap.projectName = safeName;
        bsSnap.updatedAt = Date.now();

        const inkExe = findInkscapeExe();
        if (inkExe) {
          const child = spawn(inkExe, [outPath], { detached: true, stdio: 'ignore' });
          child.unref();
        } else if (process.platform === 'win32') {
          exec(`start "" "${outPath}"`);
        } else if (process.platform === 'darwin') {
          exec(`open -a Inkscape "${outPath}"`);
        } else {
          exec(`inkscape "${outPath}"`);
        }

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: true,
          filePath: outPath,
          projectName: safeName,
          launchedVia: inkExe ? 'Inkscape' : 'default',
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  // Save project (.lburn) / G-code (.nc) / embroidery (.jef/.dst) directly in the Inkscape source folder!
  if (req.method === 'POST' && urlPath === '/api/save-in-source-dir') {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const encoding = data.encoding === 'base64' ? 'base64' : 'utf8';
        let outPath = '';
        if (data.targetPath && typeof data.targetPath === 'string') {
          const parentDir = path.dirname(data.targetPath);
          if (fs.existsSync(parentDir)) outPath = data.targetPath;
        }
        if (!outPath) {
          const sourceDir = ink.filePath ? path.dirname(ink.filePath) : '';
          if (!sourceDir || !fs.existsSync(sourceDir)) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, noSourceDir: true }));
            return;
          }
          const rawName = path.basename(String(data.fileName || 'proiect.lburn')).replace(/[<>:"/\\|?*]/g, '_');
          outPath = path.join(sourceDir, rawName);
        }
        const buf = Buffer.from(String(data.content || ''), encoding);
        fs.writeFileSync(outPath, buf);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: true,
          savedPath: outPath,
          dirPath: path.dirname(outPath),
          fileName: path.basename(outPath),
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  // Native Windows Save-As dialog pre-opened directly inside the Inkscape source folder!
  if (req.method === 'POST' && urlPath === '/api/save-as-dialog') {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const initialDir = (ink.filePath && fs.existsSync(path.dirname(ink.filePath)))
          ? path.dirname(ink.filePath)
          : path.join(os.homedir(), 'Documents');
        const suggestedName = path.basename(String(data.suggestedName || 'proiect.lburn')).replace(/[<>:"/\\|?*]/g, '_');
        const filterLabel = String(data.filterLabel || 'BurnStitch Project').replace(/[|'"]/g, '');
        const filterExt = String(data.filterExt || 'lburn').replace(/[^a-z0-9]/gi, '') || 'lburn';
        const encoding = data.encoding === 'base64' ? 'base64' : 'utf8';

        if (process.platform !== 'win32') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, unsupported: true }));
          return;
        }

        const psScript = [
          'Add-Type -AssemblyName System.Windows.Forms',
          '$f = New-Object System.Windows.Forms.Form',
          '$f.TopMost = $true',
          '$d = New-Object System.Windows.Forms.SaveFileDialog',
          `$d.InitialDirectory = $env:BS_INIT_DIR`,
          `$d.FileName = $env:BS_SUGG_NAME`,
          `$d.Filter = "${filterLabel} (*.${filterExt})|*.${filterExt}|All files (*.*)|*.*"`,
          '$d.OverwritePrompt = $true',
          'if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }',
          '$f.Dispose()',
        ].join('; ');

        const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
          env: { ...process.env, BS_INIT_DIR: initialDir, BS_SUGG_NAME: suggestedName },
          windowsHide: true,
        });
        let out = '';
        child.stdout.on('data', d => { out += d.toString('utf8'); });
        child.on('close', () => {
          const chosen = out.trim();
          if (!chosen) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, cancelled: true }));
            return;
          }
          try {
            const buf = Buffer.from(String(data.content || ''), encoding);
            fs.writeFileSync(chosen, buf);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
              ok: true,
              savedPath: chosen,
              dirPath: path.dirname(chosen),
              fileName: path.basename(chosen),
            }));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  // Local capability probe
  if (req.method === 'GET' && urlPath === '/api/local-capabilities') {
    const exe = findEmbroideryEditorExe();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ localServer: true, wifiSdProxy: true, embroideryEditorFound: !!exe, embroideryEditorPath: exe }));
    return;
  }

  // Auto-detect current laptop Wi-Fi SSID (Windows netsh) to pre-fill laser Wi-Fi setup
  if (req.method === 'GET' && urlPath === '/api/wifi-info') {
    if (process.platform !== 'win32') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, currentSsid: '' }));
      return;
    }
    exec('netsh wlan show interfaces', { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      let currentSsid = '';
      if (!err && stdout) {
        const m = stdout.match(/^\s*SSID\s*:\s*(.+)$/m);
        if (m && m[1]) currentSsid = m[1].trim();
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify({ ok: true, currentSsid }));
    });
    return;
  }

  // ---------- Mecpow X5 Pro / MKS DLC32 (ESP3D) Wi-Fi SD Card Proxy ----------
  if (req.method === 'POST' && urlPath.startsWith('/api/wifi-sd/')) {
    const normalizeLaserHost = (raw) => {
      const cleaned = String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      if (!cleaned) throw new Error('Introdu adresa IP a laserului (ex. 192.168.1.150).');
      const [host, portStr] = cleaned.split(':');
      if (!/^[a-zA-Z0-9._-]+$/.test(host)) throw new Error('Adresa IP / hostname invalida.');
      const port = portStr ? Math.max(1, Math.min(65535, Number(portStr) || 80)) : 80;
      return { host, port };
    };

    const sanitizeSdName = (raw) => {
      const base = String(raw || 'job')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/\.(nc|gcode|gc)$/i, '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 24) || 'job';
      return `${base}.nc`;
    };

    const wifiHttp = ({ host, port, method = 'GET', reqPath = '/', headers = {}, bodyBuf = null, timeoutMs = 6000 }) =>
      new Promise((resolve, reject) => {
        const reqOut = http.request({ host, port, method, path: reqPath, headers, timeout: timeoutMs }, (resp) => {
          const bufs = [];
          resp.on('data', c => bufs.push(c));
          resp.on('end', () => {
            resolve({
              status: resp.statusCode || 0,
              text: Buffer.concat(bufs).toString('utf8'),
            });
          });
        });
        reqOut.on('timeout', () => { reqOut.destroy(new Error(`Timeout conectare laser (${host}:${port}).`)); });
        reqOut.on('error', reject);
        if (bodyBuf) reqOut.write(bodyBuf);
        reqOut.end();
      });

    const uploadMultipartToEsp3d = async ({ host, port, fileName, contentStr, fieldName = 'myfiles' }) => {
      const boundary = '----BurnStitchSD' + Date.now().toString(16);
      const parts = [
        `--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\n/\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="/${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ];
      const headBuf = Buffer.from(parts.join(''), 'utf8');
      const fileBuf = Buffer.from(contentStr, 'utf8');
      const tailBuf = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
      const bodyBuf = Buffer.concat([headBuf, fileBuf, tailBuf]);
      return wifiHttp({
        host,
        port,
        method: 'POST',
        reqPath: '/upload',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': bodyBuf.length,
        },
        bodyBuf,
        timeoutMs: 30000,
      });
    };

    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const { host, port } = normalizeLaserHost(data.ip);

        if (urlPath === '/api/wifi-sd/test') {
          let r;
          try {
            r = await wifiHttp({ host, port, reqPath: '/command?plain=' + encodeURIComponent('[ESP200]'), timeoutMs: 4500 });
          } catch (err) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, reachable: false, error: err.message }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            ok: r.status >= 200 && r.status < 400,
            reachable: r.status >= 200 && r.status < 500,
            status: r.status,
            response: (r.text || '').trim().slice(0, 300),
            ip: port === 80 ? host : `${host}:${port}`,
          }));
          return;
        }

        if (urlPath === '/api/wifi-sd/command') {
          const cmd = String(data.cmd || '').trim();
          if (!cmd) throw new Error('Comanda goala.');
          const r = await wifiHttp({ host, port, reqPath: '/command?plain=' + encodeURIComponent(cmd), timeoutMs: 6000 });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            ok: r.status >= 200 && r.status < 400,
            status: r.status,
            response: (r.text || '').trim(),
          }));
          return;
        }

        if (urlPath === '/api/wifi-sd/list') {
          let files = [];
          try {
            const r = await wifiHttp({ host, port, reqPath: '/upload?path=/', timeoutMs: 6000 });
            if (r.status >= 200 && r.status < 400) {
              try {
                const parsed = JSON.parse(r.text);
                if (Array.isArray(parsed?.files)) {
                  files = parsed.files
                    .filter(f => f && f.name && String(f.size) !== '-1')
                    .map(f => ({ name: String(f.name).replace(/^\/+/, ''), size: String(f.size || '') }));
                }
              } catch { /* fallback below */ }
            }
          } catch { /* fallback below */ }

          if (!files.length) {
            const r2 = await wifiHttp({ host, port, reqPath: '/command?plain=' + encodeURIComponent('$SD/List'), timeoutMs: 6000 });
            const lines = (r2.text || '').split(/\r?\n/);
            for (const line of lines) {
              const m = line.match(/\[FILE:\s*\/?([^|\]]+)(?:\|SIZE:([^\]]+))?\]/i);
              if (m) files.push({ name: m[1].trim(), size: (m[2] || '').trim() });
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, files }));
          return;
        }

        if (urlPath === '/api/wifi-sd/upload') {
          const gcode = String(data.gcode || '');
          if (!gcode.trim()) throw new Error('Nu exista G-code de trimis pe cardul SD.');
          const fileName = sanitizeSdName(data.fileName || 'burnstitch_job');
          let up = await uploadMultipartToEsp3d({ host, port, fileName, contentStr: gcode, fieldName: 'myfiles' });
          if (up.status < 200 || up.status >= 400) {
            up = await uploadMultipartToEsp3d({ host, port, fileName, contentStr: gcode, fieldName: 'data' });
          }
          const uploaded = up.status >= 200 && up.status < 400;
          let started = false;
          let startResp = '';
          if (uploaded && data.autoStart) {
            const rRun = await wifiHttp({
              host,
              port,
              reqPath: '/command?plain=' + encodeURIComponent(`$SD/Run=/${fileName}`),
              timeoutMs: 6000,
            });
            startResp = (rRun.text || '').trim();
            if (rRun.status >= 200 && rRun.status < 400 && !/error/i.test(startResp)) {
              started = true;
            } else {
              const rRun2 = await wifiHttp({
                host,
                port,
                reqPath: '/command?plain=' + encodeURIComponent(`[ESP220]/${fileName}`),
                timeoutMs: 6000,
              });
              startResp = (rRun2.text || '').trim();
              started = rRun2.status >= 200 && rRun2.status < 400;
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            ok: uploaded,
            uploaded,
            started,
            fileName,
            bytes: Buffer.byteLength(gcode, 'utf8'),
            response: (startResp || up.text || '').trim().slice(0, 300),
          }));
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Ruta Wi-Fi SD necunoscuta.' }));
      } catch (err) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  // Save .JEF and launch directly in Elna EmbroideryEditor (for USB-B cable transfer)
  if (req.method === 'POST' && urlPath === '/api/open-embroidery-editor') {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks);
        if (!body.length) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Fisier .JEF gol.' }));
          return;
        }
        const rawName = String(req.headers['x-filename'] || 'broderie.jef');
        const safeName = rawName.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_jef$/i, '') + '.jef';
        const outDir = path.join(os.tmpdir(), 'BurnStitch_Elna');
        fs.mkdirSync(outDir, { recursive: true });
        const outPath = path.join(outDir, safeName);
        fs.writeFileSync(outPath, body);

        const exe = findEmbroideryEditorExe();
        if (exe) {
          const child = spawn(exe, [outPath], { detached: true, stdio: 'ignore' });
          child.unref();
        } else if (process.platform === 'win32') {
          exec(`start "" "${outPath}"`);
        } else if (process.platform === 'darwin') {
          exec(`open "${outPath}"`);
        } else {
          exec(`xdg-open "${outPath}"`);
        }

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, path: outPath, launchedVia: exe ? 'EmbroideryEditor' : 'default' }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  const safePath = path.normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(ROOT, safePath);

  if (!fullPath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err.code === 'ENOENT' ? 'Not Found' : 'Internal Server Error');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

function openBurnStitchBrowser(url) {
  if (process.env.NO_OPEN) return;
  const cmd = process.platform === 'win32'
    ? `start "" "${url}"`
    : process.platform === 'darwin'
      ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(cmd);
}

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    const url = `http://localhost:${PORT}`;
    console.log(`BurnStitch ruleaza deja la ${url} — deschid fereastra in browser...`);
    openBurnStitchBrowser(url);
    setTimeout(() => process.exit(0), 600);
    return;
  }
  console.error('Eroare pornire server BurnStitch:', err);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`BurnStitch ruleaza la ${url}`);
  console.log('Deschide adresa in Google Chrome sau Microsoft Edge pentru conectare USB GRBL & Elna EmbroideryEditor.');
  console.log('Apasa Ctrl+C pentru a opri serverul.');
  openBurnStitchBrowser(url);
});
