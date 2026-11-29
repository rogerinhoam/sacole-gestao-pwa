/* Service Worker do PWA Sacolé Fácil V2.0 — Offline-First e atualização controlada */
const CACHE_NAME = 'sacole-facil-v2.0.0';

const APP_SHELL_ASSETS = [
  './index.html',
  './manifest.webmanifest',
  './assets/banner-cardapio.png',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-192-maskable.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
  './styles/tokens.css',
  './styles/base.css',
  './styles/components.css',
  './styles/views.css',
  './src/main.js',
  './src/utils/money.js',
  './src/utils/text.js',
  './src/utils/dates.js',
  './src/utils/haptics.js',
  './src/utils/icons.js',
  './src/db/schema.js',
  './src/db/repository.js',
  './src/services/stockService.js',
  './src/services/salesService.js',
  './src/services/debtService.js',
  './src/services/reportService.js',
  './src/services/backupService.js',
  './src/services/expenseService.js',
  './src/services/orderService.js',
  './src/services/comboService.js',
  './src/services/receiptService.js',
  './src/state/store.js',
  './src/ui/appShell.js',
  './src/ui/bottomSheet.js',
  './src/ui/components/currencyInput.js',
  './src/ui/views/sellView.js',
  './src/ui/views/stockView.js',
  './src/ui/views/debtView.js',
  './src/ui/views/summaryView.js',
];

/**
 * Remove a flag `redirected` de respostas cacheadas caso algum servidor tenha redirecionado,
 * mantendo compatibilidade com navegações `request.redirect === 'manual'`.
 * @param {Response} response
 * @returns {Response}
 */
function ensureNonRedirectedResponse(response) {
  if (!response.redirected) return response;
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_SHELL_ASSETS.map((url) => cache.add(new Request(url, { cache: 'no-cache' })))
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('sacole-facil-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Nunca interceptar ou cachear arquivos da suíte de testes
  if (url.pathname.includes('/tests/')) return;

  // Navegação HTML: Cache-First com ./index.html sem sobrescrever cache antigo em segundo plano (evita split-brain)
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match('./index.html');
        if (cached) {
          return ensureNonRedirectedResponse(cached);
        }
        try {
          const networkRes = await fetch(request);
          if (networkRes && networkRes.status === 200 && !networkRes.redirected) {
            await cache.put('./index.html', networkRes.clone()).catch(() => undefined);
          }
          return networkRes;
        } catch {
          return new Response('Aplicativo indisponível offline no momento.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
      })()
    );
    return;
  }

  // Demais ativos estáticos do App Shell: Cache-First com gravação resiliente em caso de cache miss
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;

      try {
        const networkRes = await fetch(request);
        if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
          await cache.put(request, networkRes.clone()).catch(() => undefined);
        }
        return networkRes;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })()
  );
});
