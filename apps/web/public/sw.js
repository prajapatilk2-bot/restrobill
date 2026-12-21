/*
 * Keeps the screens of RestroBill in the phone, so a screen still OPENS when the cloud cannot be reached and can then move
 * to the shop PC by itself. Only the screen files are kept. Orders, bills and logins (/api, /ws) always go to the server and
 * are never answered from here.
 */
const CACHE = 'restrobill-screens-v1';

self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return;

  if (url.pathname.startsWith('/assets/')) {
    // file names change with every version, so a kept copy is always right
    e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(req)) || fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; })));
    return;
  }
  if (req.mode === 'navigate') {
    // the newest page when the cloud answers, the kept one when it does not
    e.respondWith(
      fetch(req)
        .then((r) => { if (r.ok) caches.open(CACHE).then((c) => c.put(req, r.clone())); return r; })
        .catch(async () => (await caches.match(req)) || (await caches.match(url.pathname.split('/').slice(0, 2).join('/'))) || Response.error()),
    );
  }
});
