import { createReadStream, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const mime = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'], ['.txt', 'text/plain; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'], ['.ttf', 'font/ttf'], ['.mp4', 'video/mp4'], ['.webm', 'video/webm'],
]);
const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self'; script-src 'self'; font-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=()',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function safePath(urlPath) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(urlPath, 'http://local').pathname); } catch { return null; }
  const relative = pathname.replace(/^\/+/, '');
  const candidates = pathname.endsWith('/') ? [path.join(relative, 'index.html')] : [relative, path.join(relative, 'index.html')];
  for (const candidate of candidates) {
    const resolved = path.resolve(dist, candidate);
    if (!resolved.startsWith(`${path.resolve(dist)}${path.sep}`) && resolved !== path.resolve(dist)) continue;
    if (existsSync(resolved)) return resolved;
  }
  // Like Cloudflare: the nearest 404.html, so unknown /de/ addresses get the German one.
  const german = path.join(dist, 'de', '404.html');
  return pathname.startsWith('/de/') && existsSync(german) ? german : path.join(dist, '404.html');
}

export async function startServer({ port = Number(process.env.PORT || 8080), host = '127.0.0.1', quiet = false } = {}) {
  const server = createServer(async (request, response) => {
    const file = safePath(request.url || '/');
    const notFound = file?.endsWith('404.html') && !/^\/(?:de\/)?404\.html/.test(String(request.url));
    try {
      const info = await stat(file);
      const extension = path.extname(file).toLowerCase();
      const headers = {
        ...securityHeaders,
        'Content-Type': mime.get(extension) || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
      };
      // Match the dedicated /demo/projects/* rules in _headers, so the real sample also works in local checks.
      if (file.startsWith(path.join(dist, 'demo', 'projects') + path.sep)) {
        headers['Content-Security-Policy'] = securityHeaders['Content-Security-Policy']
          .replace("frame-ancestors 'none'", "frame-ancestors 'self'")
          .replace("img-src 'self' data:", "img-src 'self' data: blob:")
          .replace("media-src 'self'", "media-src 'self' blob:")
          .replace("worker-src 'self'", "worker-src 'self' blob:");
        headers['X-Frame-Options'] = 'SAMEORIGIN';
        headers['X-Robots-Tag'] = 'noindex';
      }
      // Byte ranges as Cloudflare serves them: browsers fetch video in ranges, and the service worker must cope with 206.
      const range = !notFound && /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
        if (start > end || start >= info.size) {
          response.writeHead(416, { ...securityHeaders, 'Content-Range': `bytes */${info.size}` });
          response.end();
          return;
        }
        response.writeHead(206, { ...headers, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 });
        if (request.method === 'HEAD') response.end(); else createReadStream(file, { start, end }).pipe(response);
        return;
      }
      response.writeHead(notFound ? 404 : 200, { ...headers, 'Accept-Ranges': 'bytes' });
      if (request.method === 'HEAD') response.end(); else createReadStream(file).pipe(response);
    } catch {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Server error');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const url = `http://${host}:${address.port}`;
  if (!quiet) console.log(`berg:work preview: ${url}`);
  return { server, url };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startServer();
}
