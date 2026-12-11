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

const server = http.createServer((req, res) => {
  const fullUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const urlPath = fullUrl.pathname;

  // --- Inkscape Live Auto-Sync (Ctrl+S File Watcher!) ---
  if (!server._inkState) {
    server._inkState = { version: 0, filePath: '', projectName: '', svg: '', lastMtimeMs: 0, lastSize: 0, updatedAt: 0 };
  }
  const ink = server._inkState;

  const refreshWatchedInkFile = () => {
    if (!ink.filePath) return;
    try {
      const st = fs.statSync(ink.filePath);
      if (st.mtimeMs !== ink.lastMtimeMs || st.size !== ink.lastSize) {
        const content = fs.readFileSync(ink.filePath, 'utf8');
        if (content && content.includes('<svg')) {
          ink.svg = content;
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
          ink.svg = data.svg;
        } else if (ink.filePath && fs.existsSync(ink.filePath)) {
          ink.svg = fs.readFileSync(ink.filePath, 'utf8');
        }
        ink.projectName = data.projectName || (ink.filePath ? path.basename(ink.filePath, path.extname(ink.filePath)) : 'Inkscape');
        ink.version += 1;
        ink.updatedAt = Date.now();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, version: ink.version, watching: !!ink.filePath, filePath: ink.filePath }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/inkscape-sync/poll') {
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

  // Local capability probe
  if (req.method === 'GET' && urlPath === '/api/local-capabilities') {
    const exe = findEmbroideryEditorExe();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({ localServer: true, embroideryEditorFound: !!exe, embroideryEditorPath: exe }));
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

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`BurnStitch ruleaza la ${url}`);
  console.log('Deschide adresa in Google Chrome sau Microsoft Edge pentru conectare USB GRBL & Elna EmbroideryEditor.');
  console.log('Apasa Ctrl+C pentru a opri serverul.');

  if (!process.env.NO_OPEN) {
    const cmd = process.platform === 'win32'
      ? `start "" "${url}"`
      : process.platform === 'darwin'
        ? `open "${url}"`
        : `xdg-open "${url}"`;
    exec(cmd);
  }
});
