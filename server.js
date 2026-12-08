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
  const urlPath = (req.url || '/').split('?')[0];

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
        const outDir = path.join(os.tmpdir(), 'LaserBurn_Elna');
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
  console.log(`LaserBurn Studio ruleaza la ${url}`);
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
