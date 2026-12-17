// Local test copy of the site: serves index.html (pointed at /exec instead of
// the live Google script) and runs apps-script/Code.gs behind /exec with the
// stand-in Sheet from tests/gas.js. Nothing here touches the live Sheet.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { makeRunner } = require('./gas');

const ROOT = path.join(__dirname, '..');

function start(book, port = 0) {
  const run = makeRunner(book);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace(/apiUrl:\s*"[^"]*"/, 'apiUrl: "/exec"');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/exec') {
      if (req.method === 'GET') {
        const out = run.get(url.searchParams.get('token') || '');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(out));
      }
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        let out;
        try { out = run.post(JSON.parse(body || '{}')); } catch (e) { out = { ok: false, error: 'server', message: String(e) }; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out));
      });
      return;
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(html);
    }
    const f = path.join(ROOT, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (f.startsWith(ROOT) && fs.existsSync(f) && fs.statSync(f).isFile()) {
      const type = f.endsWith('.json') ? 'application/json' : f.endsWith('.jpg') ? 'image/jpeg' : f.endsWith('.mp3') ? 'audio/mpeg' : 'text/plain';
      res.writeHead(200, { 'content-type': type });
      return fs.createReadStream(f).pipe(res);
    }
    res.writeHead(404); res.end();
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok({ server, run, url: 'http://127.0.0.1:' + server.address().port + '/' })));
}

module.exports = { start };
