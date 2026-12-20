/* Each version is installed atomically. Keep caches from other sites on this origin. */
const VERSION = 'tuner-v10';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'instruments.js', 'tracking.js', 'listening.js', 'studio.js',
  'bg.js', 'headstock.js', 'head3d.js', 'dsp.js', 'worker.js', 'capture-worklet.js',
  'manifest.webmanifest', 'fonts/Vazirmatn.woff2', 'icons/icon.svg', 'icons/icon-192.png',
  'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png'];
const assets = new Set(FILES.map(f => new URL(f, self.registration.scope).pathname));
self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(VERSION);
  await cache.addAll(FILES.map(f => new Request(f, {cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (/^tuner-v\d+$/.test(key) && key !== VERSION) await caches.delete(key);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !assets.has(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const cached = await cache.match(e.request, {ignoreSearch:true});
    return cached || fetch(e.request, {cache:'no-cache'});
  })());
});
