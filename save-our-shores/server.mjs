import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const routes = new Set(['/', '/about', '/join', '/blog', '/contact']);
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
}));

const server = createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end('This preview does not accept submissions.');
    return;
  }
  const path = new URL(request.url, 'http://localhost').pathname.replace(/\/$/, '') || '/';
  const file = routes.has(path) ? `${path === '/' ? '' : path}/index.html` : path;
  const kind = types.get(extname(file));
  if (!kind || !(routes.has(path) || path === '/preview.js' || /^\/assets\/[a-z]+\/[\w.~%-]+$/.test(path))) {
    response.writeHead(404).end('Page not found.');
    return;
  }
  try {
    const content = await readFile(new URL(`./public${file}`, import.meta.url));
    response.writeHead(200, {
      'Content-Type': kind,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://static.parastorage.com https://fonts.googleapis.com; img-src 'self' data: https://static.wixstatic.com https://images.unsplash.com; font-src 'self' data: https://static.parastorage.com https://static.wixstatic.com https://fonts.gstatic.com; form-action 'none'; base-uri 'none'",
    }).end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500).end('File unavailable.');
  }
});

server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => {
  console.log(`Save Our Shores preview: http://127.0.0.1:${server.address().port}`);
});
