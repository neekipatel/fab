#!/usr/bin/env node
// Serves site/public the way GitHub Pages does, for local previews. Zero dependencies.
//
//   node site/serve.mjs [port]    then open http://localhost:4173/fab/
//
// Like Pages it serves the site under /fab/ (the repository name) and answers a missing
// address with 404.html and status 404, so relative links and the 404 page behave as they
// will in production. Nothing is cached, so a reload always shows your latest edit.
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const BASE = '/fab/';
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** The file to serve for a path under public/, or null when there is none. */
async function resolve(file) {
  try {
    const info = await stat(file);
    return info.isDirectory() ? resolve(path.join(file, 'index.html')) : file;
  } catch {
    return null;
  }
}

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/' || pathname === '/fab') {
    res.writeHead(302, { location: BASE }).end();
    return;
  }
  // normalize('/' + rest) drops any ../ that would climb out of public/.
  const rest = pathname.startsWith(BASE) ? decodeURIComponent(pathname.slice(BASE.length)) : null;
  const found = rest === null ? null : await resolve(path.join(PUBLIC, path.normalize(`/${rest}`)));
  const file = found ?? path.join(PUBLIC, '404.html');
  res.writeHead(found ? 200 : 404, {
    'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  res.end(await readFile(file));
}).listen(PORT, '127.0.0.1', () => console.log(`fab site: http://localhost:${PORT}${BASE}`));
