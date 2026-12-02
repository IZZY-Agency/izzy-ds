import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { readBytesSafe, resolveInside, UnsafePathError } from '../../../core/safe-fs.js';
import { LOOPBACK, type Running } from './server.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

// The path under `dir` that a request path names, or null: '/' and a path ending in '/' map to its index.html, and the
// rest goes through resolveInside, which refuses '..', '.', empty segments and symlinks that leave the directory.
async function fileFor(dir: string, urlPath: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (!decoded.startsWith('/')) return null;
  const rel = decoded.endsWith('/') ? `${decoded.slice(1)}index.html` : decoded.slice(1);
  try {
    await resolveInside(dir, rel);
  } catch (err) {
    if (err instanceof UnsafePathError) return null;
    throw err;
  }
  return rel;
}

/** A static file server for `dir` on LOOPBACK (127.0.0.1) and a random port. GET and HEAD only; whatever isn't inside `dir` is a 404. */
export async function serveStatic(dir: string): Promise<Running> {
  const server: Server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' }).end();
        return;
      }
      try {
        const urlPath = (req.url ?? '/').split(/[?#]/)[0]!;
        const rel = await fileFor(dir, urlPath);
        if (rel === null) {
          res.writeHead(404).end('not found');
          return;
        }
        const body = await readBytesSafe(dir, rel);
        const type = TYPES[path.extname(rel).toLowerCase()] ?? 'application/octet-stream';
        res.writeHead(200, { 'content-type': type, 'content-length': body.byteLength });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const notFound = code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR' || err instanceof UnsafePathError;
        res.writeHead(notFound ? 404 : 500).end(notFound ? 'not found' : 'error');
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the static server has no port');
  return {
    url: `http://${LOOPBACK}:${address.port}`,
    pid: null,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
