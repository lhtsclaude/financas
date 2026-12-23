// Rede primeiro (atualiza sozinho), cópia local quando não há conexão.
const CACHE = 'financas-4'; // mude ao trocar algo em vendor/ ou nesta lista
const FILES = ['./', 'style.css', 'app.js', 'parse.js', 'classify.js', 'bills.js', 'sync.js', 'vault.js', 'manifest.webmanifest',
  'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable.png', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs',
  'vendor/qrcode.mjs', ...['tesseract.esm.min.js', 'worker.min.js', 'tesseract-core-simd-lstm.wasm.js', 'por.traineddata.gz'].map(f => 'vendor/ocr/' + f)];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith('financas') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (e.request.url.includes('/vendor/')) { // arquivos fixos e grandes: cópia local primeiro
    e.respondWith(caches.match(e.request).then(r => r ?? fetch(e.request)));
    return;
  }
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(async r => {
    if (r.ok) await (await caches.open(CACHE)).put(e.request, r.clone());
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) ?? Response.error()));
});
