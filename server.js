// Minimal Node static server for Railway.
// No dependencies. Serves the One Flesh PWA on process.env.PORT (defaults to 3000).
// Sets the right Content-Type for each file and falls back to index.html so the
// PWA shell loads even on deep links.

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm':  'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico':  'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt':  'text/plain; charset=utf-8',
  '.md':   'text/markdown; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN'
};

function safeJoin(root, urlPath) {
  // Prevent path traversal.
  const decoded = decodeURIComponent(urlPath);
  const cleaned = decoded.split('?')[0].split('#')[0];
  const target = path.normalize(path.join(root, cleaned));
  if (!target.startsWith(root)) return null;
  return target;
}

function sendFile(res, filePath, statusCode) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';

    // Long cache for static assets, short for service worker and HTML
    let cacheControl = 'public, max-age=3600';
    if (filePath.endsWith('service-worker.js')) {
      cacheControl = 'no-cache, no-store, must-revalidate';
    } else if (ext === '.html' || ext === '.json') {
      cacheControl = 'public, max-age=300';
    } else if (ext === '.css' || ext === '.js' || ext === '.svg' || ext === '.png' || ext === '.woff2') {
      cacheControl = 'public, max-age=86400';
    }

    const headers = Object.assign({
      'Content-Type': mime,
      'Content-Length': stat.size,
      'Cache-Control': cacheControl
    }, SECURITY_HEADERS);

    res.writeHead(statusCode || 200, headers);
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Allow': 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }

  const parsed = url.parse(req.url || '/');
  let urlPath = parsed.pathname || '/';
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

  const target = safeJoin(ROOT, urlPath);
  if (!target) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }

  fs.stat(target, (err, stat) => {
    if (err) {
      // Fall back to index.html for unknown paths so the PWA shell loads
      const fallback = path.join(ROOT, 'index.html');
      sendFile(res, fallback, 200);
      return;
    }
    if (stat.isDirectory()) {
      sendFile(res, path.join(target, 'index.html'), 200);
      return;
    }
    sendFile(res, target, 200);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`One Flesh PWA listening on http://0.0.0.0:${PORT}`);
});
