/**
 * RestroBill Doctor window. A tiny local web page (127.0.0.1 only, secret link) with big green / red lines.
 * It runs by itself, NOT inside the RestroBill service, so it still works when the service is dead.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import * as crypto from 'crypto';
import { runChecks, formatReport, autoFix, type CheckResult } from './lib/doctor-core';
import { layout, readPort, realCtl, realProbes, logTail, computerName } from './lib/runtime';
import { appVersion } from '../version';

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>RestroBill Doctor</title><style>
body{font-family:Segoe UI,Arial,sans-serif;background:#f3f4f6;margin:0;color:#111}
header{background:#111827;color:#fff;padding:14px 22px;font-size:22px;font-weight:700}
main{max-width:820px;margin:18px auto;padding:0 14px}
.row{display:flex;align-items:center;gap:16px;background:#fff;border-radius:12px;padding:16px 18px;margin:10px 0;box-shadow:0 1px 3px #0002;border-left:12px solid #9ca3af}
.row.green{border-left-color:#16a34a}.row.red{border-left-color:#dc2626}.row.amber{border-left-color:#f59e0b}
.dot{font-size:34px;line-height:1}.t{font-size:20px;font-weight:700}.d{font-size:16px;color:#374151;margin-top:2px}
button{font-size:17px;padding:12px 20px;border:0;border-radius:10px;background:#ea580c;color:#fff;cursor:pointer;margin:6px 8px 6px 0}
button.g{background:#374151}button:disabled{opacity:.5}
pre{background:#111827;color:#e5e7eb;border-radius:10px;padding:14px;white-space:pre-wrap;font-size:14px}
#msg{margin:10px 0;font-size:17px}
</style></head><body><header>🩺 RestroBill Doctor <span id="ver" style="font-weight:400;font-size:15px;opacity:.7"></span></header><main>
<div id="summary" style="font-size:22px;font-weight:700;margin:6px 0">Checking…</div>
<div id="rows"></div>
<div><button id="again">Check again</button><button id="print" class="g">Check again + test print</button>
<button id="fix">🔧 Auto-fix</button><button id="save" class="g">Save report to send to support</button></div>
<div id="msg"></div><pre id="report" style="display:none"></pre></main>
<script>
const K=new URLSearchParams(location.search).get('k');
const api=(p,m)=>fetch(p,{method:m||'GET',headers:{'x-doctor-token':K}}).then(r=>r.json());
const icon={green:'🟢',amber:'🟡',red:'🔴'};
function show(r){document.getElementById('ver').textContent=r.version||'';
 const bad=r.results.filter(x=>x.light==='red').length, chk=r.results.filter(x=>x.light==='amber').length;
 document.getElementById('summary').textContent=bad?('🔴 '+bad+' problem(s) found. Press "Auto-fix".'):chk?'🟡 Working, with things to look at':'🟢 Everything is working';
 document.getElementById('rows').innerHTML=r.results.map(x=>'<div class="row '+x.light+'"><div class="dot">'+icon[x.light]+'</div><div><div class="t">'+x.title+'</div><div class="d">'+x.detail+'</div></div></div>').join('');}
async function check(p){document.getElementById('summary').textContent='Checking…';document.getElementById('msg').textContent='';show(await api('/api/checks'+(p?'?print=1':'')));}
document.getElementById('again').onclick=()=>check(false);
document.getElementById('print').onclick=()=>check(true);
document.getElementById('fix').onclick=async()=>{const b=document.getElementById('fix');b.disabled=true;document.getElementById('msg').textContent='Fixing… this takes about a minute.';
 const r=await api('/api/autofix','POST');document.getElementById('msg').textContent=r.said.join(' ');b.disabled=false;await check(false);};
document.getElementById('save').onclick=async()=>{const r=await api('/api/report','POST');const p=document.getElementById('report');p.style.display='block';p.textContent=r.text;
 document.getElementById('msg').textContent='Saved. Send the file "'+r.file+'" to support.';};
window.addEventListener('beforeunload',()=>navigator.sendBeacon('/api/exit?k='+K));
check(false);
</script></body></html>`;

export async function runDoctorServer(rootDir: string, dataDir: string, opts: { open?: boolean } = {}): Promise<void> {
  const l = layout(rootDir, dataDir);
  const probes = realProbes(l);
  const token = crypto.randomBytes(16).toString('hex');
  let lastResults: CheckResult[] = [];
  let idle = setTimeout(() => process.exit(0), 20 * 60_000);

  const server = http.createServer(async (req, res) => {
    clearTimeout(idle);
    idle = setTimeout(() => process.exit(0), 20 * 60_000);
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const ok = u.searchParams.get('k') === token || req.headers['x-doctor-token'] === token;
    const json = (code: number, body: unknown): void => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/') {
      if (!ok) { res.writeHead(403); res.end('Open RestroBill Doctor from its shortcut.'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); return;
    }
    if (!ok) { json(403, { error: 'forbidden' }); return; }
    try {
      if (u.pathname === '/api/checks') {
        lastResults = await runChecks(probes, { port: readPort(dataDir), testPrint: u.searchParams.get('print') === '1' });
        json(200, { results: lastResults, version: appVersion() }); return;
      }
      if (u.pathname === '/api/autofix' && req.method === 'POST') {
        json(200, { said: await autoFix(realCtl(l), readPort(dataDir)) }); return;
      }
      if (u.pathname === '/api/report' && req.method === 'POST') {
        const results = lastResults.length ? lastResults : await runChecks(probes, { port: readPort(dataDir), testPrint: false });
        const text = formatReport(results, { version: appVersion(), computer: computerName(), when: new Date().toLocaleString(), logTail: logTail(dataDir) });
        const file = writeReport(dataDir, text);
        json(200, { text, file }); return;
      }
      if (u.pathname === '/api/exit') { json(200, { ok: true }); setTimeout(() => process.exit(0), 300); return; }
      json(404, { error: 'not found' });
    } catch (e) { json(500, { error: (e as Error).message }); }
  });

  let port = 3999;
  await new Promise<void>((resolve, reject) => {
    const tryListen = (): void => {
      server.once('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EADDRINUSE' && port < 4020) { port++; tryListen(); } else reject(e); });
      server.listen(port, '127.0.0.1', () => resolve());
    };
    tryListen();
  });
  const url = `http://127.0.0.1:${port}/?k=${token}`;
  console.log(JSON.stringify({ url }));
  if (opts.open) fs.writeFileSync(path.join(dataDir, 'doctor-url.txt'), url);
}

/** Saves the report in the data folder and, if possible, on the Public Desktop (visible to every user). */
export function writeReport(dataDir: string, text: string): string {
  const inData = path.join(dataDir, 'RestroBill-Doctor-Report.txt');
  fs.writeFileSync(inData, text, 'utf8');
  for (const desk of [path.join(process.env.PUBLIC ?? 'C:\\Users\\Public', 'Desktop'), path.join(process.env.USERPROFILE ?? '', 'Desktop')]) {
    try { if (desk && fs.existsSync(desk)) { const f = path.join(desk, 'RestroBill-Doctor-Report.txt'); fs.writeFileSync(f, text, 'utf8'); return f; } } catch { /* try next */ }
  }
  return inData;
}
