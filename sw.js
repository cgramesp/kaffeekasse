// Service Worker: hält die App-Dateien vor, damit die Kasse auch ohne WLAN
// startet. Erst Netz (damit Updates sofort ankommen), sonst Zwischenspeicher.
// Anfragen an GitHub (Sicherung) werden nie zwischengespeichert.

const CACHE = 'kaffeekasse-d0fb14a';
const DATEIEN = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css', 'icons/icon.svg',
  'js/app.js', 'js/logik.js', 'js/karte.js', 'js/sicherung.js', 'js/speicher.js', 'js/sprache.js',
];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(DATEIEN)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((namen) => Promise.all(namen.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== self.location.origin) return;
  ev.respondWith(
    fetch(ev.request)
      .then((antwort) => {
        if (antwort.ok) {
          const kopie = antwort.clone();
          caches.open(CACHE).then((c) => c.put(ev.request, kopie));
        }
        return antwort;
      })
      .catch(() => caches.match(ev.request, { ignoreSearch: true })),
  );
});
