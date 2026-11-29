// Keeps the app's own files on the device so it opens quickly. Business data (/api) is never stored.
const CACHE = 'app-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api')) return;
  const keep = (key, res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy))); }
    return res;
  };
  if (request.mode === 'navigate') {
    // Newest page when online; the saved one only when the network is down.
    e.respondWith(fetch(request).then((res) => keep('/', res)).catch(async () => (await caches.match('/')) || Response.error()));
  } else if (url.pathname.startsWith('/assets/')) {
    // Asset names change whenever their content changes, so a saved copy is always right.
    e.respondWith(caches.match(request).then((hit) => hit || fetch(request).then((res) => keep(request, res))));
  }
});
