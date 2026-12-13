/* Offline cache. Bump VERSION on every release so phones pick up the update. */
const VERSION = 'tuner-v5';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'bg.js', 'headstock.js', 'head3d.js', 'dsp.js', 'worker.js', 'capture-worklet.js',
  'manifest.webmanifest', 'fonts/Vazirmatn.woff2', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));

/* network first (so updates show up), cache when offline */
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
