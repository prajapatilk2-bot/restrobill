#!/usr/bin/env node
/**
 * Fake network receipt printer for the browser tests.
 *
 *  - TCP  :9100  receives ESC/POS print jobs, exactly like a real thermal printer.
 *  - HTTP :9101  control + inspection for the tests:
 *      GET  /jobs            → [{ id, at, text }]   (printed text, control codes removed)
 *      GET  /history         → same, but never cleared by /reset
 *      POST /reset           → forget all jobs
 *      POST /offline         → stop accepting connections (printer "switched off")
 *      POST /online          → accept connections again
 */
const net = require('net');
const http = require('http');

const PRINT_PORT = parseInt(process.env.FAKE_PRINTER_PORT || '9100', 10);
const CONTROL_PORT = parseInt(process.env.FAKE_PRINTER_CONTROL_PORT || '9101', 10);

const jobs = [];      // what is on the paper roll now (tests may clear it)
const history = [];   // everything ever printed (never cleared)
let nextId = 1;
const open = new Set();
let tcp = null;

/** Turn ESC/POS bytes into the text a person would read on the paper (and note if it was a picture / was cut). */
function decode(buf) {
  let out = '';
  let cut = false;
  let raster = false;
  let rasterRows = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0x1b) {              // ESC  @ | a n | E n | ! n | - n | t n   (3 bytes, except ESC @ = 2)
      i += buf[i + 1] === 0x40 ? 1 : 2;
    } else if (b === 0x1d && buf[i + 1] === 0x76) {     // GS v 0 m xL xH yL yH <data>  = a picture
      const wBytes = buf[i + 4] + buf[i + 5] * 256;
      const h = buf[i + 6] + buf[i + 7] * 256;
      raster = true; rasterRows += h;
      i += 7 + wBytes * h;
    } else if (b === 0x1d) {       // GS V m n  (cut) = 4 bytes
      if (buf[i + 1] === 0x56) cut = true;
      i += 3;
    } else if (b === 0x0a || b >= 0x20) {
      out += String.fromCharCode(b);
    }
  }
  // utf8 text (e.g. ₹) – re-decode printable part properly
  return { text: Buffer.from(out, 'latin1').toString('utf8'), cut, raster, rasterRows };
}

function startTcp() {
  return new Promise((resolve, reject) => {
    tcp = net.createServer((sock) => {
      open.add(sock);
      const chunks = [];
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        open.delete(sock);
        if (chunks.length) {
          const raw = Buffer.concat(chunks);
          const job = { id: nextId++, at: new Date().toISOString(), bytes: raw.length, ...decode(raw) };
          jobs.push(job);
          history.push(job);
        }
      };
      sock.on('data', (d) => chunks.push(d));
      sock.on('end', finish);
      sock.on('close', finish);
      sock.on('error', finish);
    });
    tcp.once('error', reject);
    tcp.listen(PRINT_PORT, '127.0.0.1', () => resolve());
  });
}

function stopTcp() {
  return new Promise((resolve) => {
    if (!tcp) return resolve();
    for (const s of open) s.destroy();
    tcp.close(() => resolve());
    tcp = null;
  });
}

const control = http.createServer(async (req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  try {
    if (req.method === 'GET' && req.url === '/jobs') return send(200, jobs);
    if (req.method === 'GET' && req.url === '/history') return send(200, history);
    if (req.method === 'POST' && req.url === '/reset') { jobs.length = 0; return send(200, { ok: true }); }
    if (req.method === 'POST' && req.url === '/offline') { await stopTcp(); return send(200, { ok: true }); }
    if (req.method === 'POST' && req.url === '/online') { if (!tcp) await startTcp(); return send(200, { ok: true }); }
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true, online: !!tcp });
    send(404, { error: 'not found' });
  } catch (e) {
    send(500, { error: String(e) });
  }
});

startTcp()
  .then(() => control.listen(CONTROL_PORT, '127.0.0.1', () => console.log(`fake printer: tcp ${PRINT_PORT}, control ${CONTROL_PORT}`)))
  .catch((e) => { console.error('fake printer failed to start:', e.message); process.exit(1); });
