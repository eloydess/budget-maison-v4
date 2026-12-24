/* Budget Maison — service worker : l'application s'ouvre même hors connexion (données du dernier passage). */
var CACHE = 'bm-5.3';
var FILES = ['./', 'index.html', 'styles.css?v=5.3', 'config.js?v=5.3', 'engine.js?v=5.3', 'importer.js?v=5.3', 'charts.js?v=5.3', 'core.js?v=5.3', 'ui.js?v=5.3', 'ui2.js?v=5.3', 'app.js?v=5.3',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // l'API Google n'est jamais mise en cache
  if (/version\.json$/.test(u.pathname)) return; // numéro de la version en ligne : toujours lu sur le réseau
  // Site privé (Cloudflare Access) : l'ouverture de la page et la connexion passent directement par le réseau, sinon Safari refuse la redirection
  if (/\.pages\.dev$/.test(u.hostname) && (e.request.mode === 'navigate' || u.pathname.indexOf('/cdn-cgi/') === 0)) return;
  // réseau d'abord (mises à jour immédiates), cache en secours
  e.respondWith(fetch(e.request).then(function (r) {
    if (r.ok && !r.redirected) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); } return r;
  }).catch(function () { return caches.match(e.request, { ignoreSearch: false }).then(function (r) { return r || caches.match('index.html'); }); }));
});
