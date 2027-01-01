// Interface sempre fresca: rede primeiro, cache só como reserva
// offline. Versão nova apaga TODOS os caches antigos e assume na
// hora (skipWaiting + clients.claim) — nada de interface velha
// presa no celular depois de atualizar o app.
const VERSION = '3.8.0';
const CACHE = 'musicas-shell-v' + VERSION;
const SHELL = ['/', '/index.html', '/styles.css?v=' + VERSION,
  '/profile-sync.js?v=' + VERSION, '/device-resolver.js?v=' + VERSION,
  '/app.js?v=' + VERSION];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys
      .filter((key) => key !== CACHE && key !== 'musicas-offline')
      .map((key) => caches.delete(key))))
    .then(() => self.clients.claim())
));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Nunca interceptar navegação para outro site (login Google/Spotify):
  // o navegador segue na mesma guia, sem o service worker no caminho.
  if (url.origin !== self.location.origin) return;
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/auth/')) return; // API/login sempre da rede
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok && url.origin === self.location.origin) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return r;
    }).catch(() => caches.match(e.request)
      .then((hit) => hit || caches.match('/index.html')))
  );
});
