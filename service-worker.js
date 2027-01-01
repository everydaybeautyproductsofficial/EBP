// =============================================
// SERVICE-WORKER.JS
// Network first: every visitor gets the latest version of the site.
// The saved copy is used only when there is no internet, the server is
// down, or the network takes longer than TIMEOUT_MS.
// Nothing to edit or version-bump when you change the site.
// =============================================

const CACHE_NAME = 'ebp-v2';
const OLD_CACHE = 'ebp-cache';   // the earlier "saved copy first" worker
const TIMEOUT_MS = 3000;
const OFFLINE_URL = '/offline.html';
const PRECACHE = [OFFLINE_URL, '/assets/images/logo.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const upgrading = keys.includes(OLD_CACHE);
    await Promise.all(keys.filter((k) => k.startsWith('ebp-') && k !== CACHE_NAME).map((k) => caches.delete(k)));
    await self.clients.claim();
    // Returning visitors were just shown an old page by the previous worker:
    // reload it once. Not awaited, because the reload waits for activation.
    if (upgrading) {
      const windows = await self.clients.matchAll({ type: 'window' });
      windows.forEach((w) => { w.navigate(w.url).catch(() => {}); });
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Amazon, analytics, fonts: untouched

  const isHTML = request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html');

  // Icon fonts never change, so the saved copy is fine for them.
  if (url.pathname.startsWith('/assets/vendor/')) {
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    }));
    return;
  }

  const cacheReady = caches.open(CACHE_NAME);

  // 'no-cache' makes the browser ask the server whether the file changed,
  // instead of reusing its own copy. Unchanged files are not re-downloaded.
  const network = fetch(request, { cache: 'no-cache' }).then(async (response) => {
    if (response.ok) {
      const cache = await cacheReady;
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  });
  event.waitUntil(network.catch(() => {})); // finish saving even if we answered from cache

  event.respondWith((async () => {
    const cache = await cacheReady;
    const cached = await cache.match(request);

    if (!cached) {
      try {
        return await network;
      } catch (_) {
        return (isHTML && await cache.match(OFFLINE_URL)) || Response.error();
      }
    }

    const slow = new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS, null));
    try {
      const response = await Promise.race([network, slow]);
      return response && response.status < 500 ? response : cached;
    } catch (_) {
      return cached;
    }
  })());
});
