// GrimorIA — service worker prudente: HTML siempre desde la red para no servir versiones viejas.
const CACHE = 'grimoria-v23';
const ESTATICOS = ['tarjeta-2027-appia.png','icono-192.png', 'icono-app.png', 'apple-touch-icon.png', 'favicon.png', 'og-mi-grimorio.jpg', 'logo-grimoria-rosa.png','logo-grimoria-crema.png','logo-grimoria-verde.png','logo-grimoria-multi.png'];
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

// ===== Notificaciones push diarias =====
const TEXTOS_PUSH = {
  horoscopo: {
    titulo: 'Tu cielo tiene un mensaje para ti',
    cuerpo: 'Tu horóscopo de hoy está listo. Descubre qué energías acompañan tu signo',
    url: '/?seccion=horoscopo'
  },
  carta: {
    titulo: 'Tu carta del día te espera',
    cuerpo: 'El tarot tiene un mensaje para ti. Descubre qué carta acompaña tu jornada',
    url: '/?seccion=carta'
  },
  portal: {
    titulo: 'Hoy se abre el Portal 11:11',
    cuerpo: 'Mes 1, día 1 y 2+0+2+7=11. A las 11:11 nombra tu intención en GrimorIA',
    url: '/?portal=1111'
  }
};
self.addEventListener('push', (e) => {
  let datos = {};
  try { datos = e.data ? e.data.json() : {}; } catch { datos = {}; }
  const tipo = TEXTOS_PUSH[datos.tipo] ? datos.tipo : 'carta';
  const base = TEXTOS_PUSH[tipo];
  const titulo = datos.titulo || base.titulo;
  const cuerpo = datos.cuerpo || base.cuerpo;
  const url = datos.url || base.url;
  e.waitUntil(self.registration.showNotification(titulo, {
    body: cuerpo,
    icon: 'icono-192.png',
    badge: 'favicon.png',
    tag: 'mi-grimorio-' + tipo,
    renotify: true,
    data: { tipo, url }
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const datos = e.notification.data || {};
  const tipo = TEXTOS_PUSH[datos.tipo] ? datos.tipo : 'carta';
  const url = datos.url || TEXTOS_PUSH[tipo].url;
  e.waitUntil((async () => {
    const clientes = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of clientes) {
      if (new URL(c.url).origin === self.location.origin) {
        // La carta la asigna el sistema existente al abrir: nunca se genera otra aquí.
        c.postMessage({ tipo: 'abrir-seccion', seccion: tipo });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
self.addEventListener('pushsubscriptionchange', (e) => {
  // Si el navegador renueva la suscripción, se re-suscribe con la misma clave;
  // la app vuelve a guardarla asociada a la usuaria al abrirse.
  const opciones = e.oldSubscription && e.oldSubscription.options;
  if (!opciones) return;
  e.waitUntil(self.registration.pushManager.subscribe(opciones).catch(() => {}));
});
