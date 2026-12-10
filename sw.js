// Offline support: app shell cached on install, catalog network-first, covers cache-first.
const SHELL = 'shell-v8';
const COVERS = 'covers-v1';
const FILES = ['./', 'index.html', 'reading_order.json', 'styles.css', 'app.js', 'catalog.js', 'store.js', 'scanner.js', 'drive.js', 'config.js', 'vendor/zbar.mjs', 'manifest.webmanifest', 'icons/icon-192.png', 'vendor/fonts/oswald-latin-500-normal.woff2', 'vendor/fonts/oswald-latin-700-normal.woff2'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => ![SHELL, COVERS].includes(k)).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.hostname === 'images.darkhorse.com' || url.hostname.endsWith('comics.org') || url.hostname.endsWith('comicvine.gamespot.com')) {
    e.respondWith(caches.open(COVERS).then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { c.put(e.request, r.clone()); return r; })));
    return;
  }
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith('catalog.json')) {
    e.respondWith(fetch(e.request).then((r) => { const cl = r.clone(); caches.open(SHELL).then((c) => c.put('catalog.json', cl)); return r; }).catch(() => caches.match('catalog.json')));
    return;
  }
  // Network first for app files so updates arrive, cache when offline
  e.respondWith(fetch(e.request).then((r) => { const cl = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, cl)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
