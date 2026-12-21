import http from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

/** Serve the actual release web bundle and proxy only to the isolated loopback API. */
export async function startWebServer({ port = 4380, apiPort = 4381, directory = path.join(root, 'dist-web', 'public_html') } = {}) {
  directory = path.resolve(directory);
  if (!existsSync(path.join(directory, 'index.html'))) throw new Error('Build the web client with pnpm build:web first');
  // Browser permission checks must use the same policy as the published bundle.
  const permissionsPolicy = readFileSync(path.join(directory, '.htaccess'), 'utf8')
    .match(/^\s*Header always set Permissions-Policy "([^"]+)"/m)?.[1];
  if (!permissionsPolicy) throw new Error('The release bundle is missing Permissions-Policy');
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith('/api/')) {
      const upstream = http.request({ hostname: '127.0.0.1', port: apiPort, path: url.pathname + url.search, method: request.method, headers: { ...request.headers, host: `127.0.0.1:${port}` } }, incoming => {
        response.writeHead(incoming.statusCode, incoming.headers);
        incoming.pipe(response);
      });
      upstream.on('error', () => {
        if (response.destroyed || response.writableEnded) return;
        if (response.headersSent) { response.destroy(); return; }
        response.writeHead(502);
        response.end('Isolated API unavailable');
      });
      request.pipe(upstream);
      return;
    }
    let candidate;
    try { candidate = path.resolve(directory, `.${decodeURIComponent(url.pathname)}`); }
    catch { response.writeHead(400); response.end(); return; }
    if (candidate !== directory && !candidate.startsWith(directory + path.sep)) { response.writeHead(403); response.end(); return; }
    if (/^\/orthodox(?:\/index\.html|\/)?$/.test(url.pathname)) {
      response.writeHead(302, { Location: '/orthodox/app' + url.search, 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    // Match public HTML rewrites in production, including queries without JS.
    const publicDocument = url.pathname.match(/^\/(ru\/)?(login|terms|privacy|refund|support|delete-account)(?:\.html)?\/?$/);
    const publicHome = /^\/(?:ru\/?|(?:ru\/)?index\.html)?$/.test(url.pathname);
    if (publicDocument || publicHome) {
      if(url.pathname==='/ru'||url.pathname.startsWith('/ru/')){
        if(!url.searchParams.has('lang'))url.searchParams.set('lang','ru');
        response.writeHead(302,{'Location':`/${publicDocument?.[2]??''}${url.search}`,'Cache-Control':'no-store'});response.end();return;
      }
      const requested = url.searchParams.get('lang');
      const language = ['ru','en','el','de','fr','es','it','pt','pl','sr','uk','zh','tr','ja','he','ar','ko','nl'].includes(requested) ? requested : 'en';
      const localeDirectory = language === 'en' ? '' : `_public-locales/${language}`;
      candidate = path.join(directory, localeDirectory, `${publicDocument?.[2] ?? 'index'}.html`);
    }
    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
      if (path.extname(candidate)) { response.writeHead(404); response.end(); return; }
      candidate = path.join(directory, 'index.html');
    }
    const stream = createReadStream(candidate);
    stream.on('error', () => { if (!response.headersSent) response.writeHead(503); response.end('Bundle temporarily unavailable'); });
    stream.once('open', () => { response.writeHead(200, { 'Content-Type': types[path.extname(candidate)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'Permissions-Policy': permissionsPolicy }); stream.pipe(response); });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startWebServer();
  console.log('Isolated release preview listening on http://127.0.0.1:4380');
}
