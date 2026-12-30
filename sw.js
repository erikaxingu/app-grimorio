// Mi Grimorio — service worker prudente: HTML siempre desde la red para no servir versiones viejas.
const CACHE = 'mi-grimorio-v1';
const ESTATICOS = ['icono-192.png', 'icono-app.png', 'apple-touch-icon.png', 'favicon.png', 'og-mi-grimorio.jpg', 'logo-mi-grimorio-transparente.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ESTATICOS)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase, Mercado Pago, etc.: directo a la red
  const esHTML = req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html');
  if (esHTML) {
    // Network-first: la app siempre actualizada; caché solo como respaldo sin conexión.
    e.respondWith(
      fetch(req)
        .then((r) => {
          const copia = r.clone();
          caches.open(CACHE).then((c) => c.put(req, copia)).catch(() => {});
          return r;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match('/')))
    );
    return;
  }
  // Estáticos: caché primero, refresco en segundo plano.
  e.respondWith(
    caches.match(req).then((enCache) => {
      const red = fetch(req)
        .then((r) => {
          if (r && r.ok) {
            const copia = r.clone();
            caches.open(CACHE).then((c) => c.put(req, copia)).catch(() => {});
          }
          return r;
        })
        .catch(() => enCache);
      return enCache || red;
    })
  );
});
