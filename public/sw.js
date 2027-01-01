/* Service worker: guarda el shell para que la app abra sin internet. */
var CACHE = 'habitos-entreno-v101';
var ASSETS = ['./', 'index.html', 'app.js', 'temas.js', 'iconos.js', 'vendor/anime.min.js', 'vendor/confetti.min.js', 'manifest.webmanifest', 'icon.jpg', 'fonts/barlow-condensed-600.woff2', 'fonts/barlow-condensed-700.woff2', 'fonts/manrope-latin.woff2', 'fonts/jetbrains-mono-600.woff2'];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(ASSETS); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);

  // La API siempre va a la red: nunca se cachea.
  if (url.pathname.indexOf('/api/') === 0 || url.pathname === '/api') return;

  // Navegación: red primero, y si falla usamos el index guardado.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(function () { return caches.match('index.html'); })
    );
    return;
  }

  // Mismo origen: cache primero.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
          return res;
        });
      })
    );
  }
});
