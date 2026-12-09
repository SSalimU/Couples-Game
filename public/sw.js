// Игры для пар — офлайн-кэш. Страница берётся из сети, а без сети — из кэша;
// шрифты и значки сразу из кэша. Режим «Вместе» так работает без интернета.
const CACHE = 'pary-v2';
const CORE = [
  '/', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png',
  '/fonts/unbounded-cyrillic.woff2', '/fonts/unbounded-latin.woff2',
  '/fonts/nunito-cyrillic.woff2', '/fonts/nunito-latin.woff2'
];
const PAGE = /^\/(\d{6})?$/;   // главная и ссылки с кодом игры отдают одну и ту же страницу

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function fromNet(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then(r => { clearTimeout(t); resolve(r); }, e => { clearTimeout(t); reject(e); });
  });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (req.mode === 'navigate' && PAGE.test(url.pathname)) {
    e.respondWith(fromNet(req, 4000).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put('/', copy)); }
      return res;
    }).catch(() => caches.match('/').then(r => r || Response.error())));
    return;
  }
  if (CORE.includes(url.pathname)) {
    e.respondWith(caches.match(url.pathname).then(r => r || fetch(req)));
  }
});
