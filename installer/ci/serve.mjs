// Tiny static file server for the CI update tests:  node serve.mjs <folder> <port>
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
const [root, port] = [path.resolve(process.argv[2]), Number(process.argv[3] ?? 8099)];
http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-length': fs.statSync(p).size });
  fs.createReadStream(p).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`serving ${root} on ${port}`));
