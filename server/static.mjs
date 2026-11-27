import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const demo = fileURLToPath(new URL('../public/demo/', import.meta.url));
const mime = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

export async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const path = url.pathname;
  let root = dist;
  let requested;
  try {
    requested = decodeURIComponent(path);
  } catch {
    return false;
  }
  if (requested.startsWith('/demo/')) {
    if (process.env.USTATAP_DEMO_MODE === '0' || process.env.NODE_ENV === 'production') return false;
    root = demo;
    requested = requested.slice('/demo/'.length);
  } else {
    requested = requested.slice(1);
    if (requested === '' || requested === 'account-deletion' || requested === 'account-deletion/') {
      requested = 'index.html';
    }
  }

  const file = resolve(root, requested);
  if (!file.startsWith(resolve(root) + sep)) return false;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return false;

  const extension = extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': mime[extension] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': path.includes('/_expo/static/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}
