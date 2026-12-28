const VERSION = '__CACHE_VERSION__';
const APP_CACHE = `bergwork-app-${VERSION}`;
const RUNTIME_CACHE = `bergwork-runtime-${VERSION}`;
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  // Retire only old site caches; leave any data from the former editors alone.
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) =>
    (key.startsWith('bergwork-app-') || key.startsWith('bergwork-runtime-'))
      && key !== APP_CACHE && key !== RUNTIME_CACHE,
  ).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});

async function trim(cacheName, maximum) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - maximum)).map((key) => cache.delete(key)));
}

async function networkFirst(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    const response = await fetch(request);
    if (response.status === 200) await cache.put(request, response.clone());
    return response;
  } catch {
    // German pages fall back to the German offline page.
    const offline = new URL(request.url).pathname.startsWith('/de/') ? '/de/offline/' : '/offline/';
    return (await cache.match(request)) || (await cache.match(offline));
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  const update = fetch(request).then(async (response) => {
    // Only whole responses: Cache.put rejects a 206, and the rejection would fail the request.
    if (response.status === 200) {
      await cache.put(request, response.clone());
      await trim(RUNTIME_CACHE, 36);
    }
    return response;
  }).catch(() => cached);
  return cached || update;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  // Legacy app URLs must reach the Worker's redirects, including with an older site's cache.
  if (url.pathname.startsWith('/app/')) return;
  // The Projects sample is an app of its own with its own storage; the site's cache stays out of it.
  if (url.pathname.startsWith('/demo/')) return;
  if (event.request.mode === 'navigate' || event.request.destination === 'document') {
    event.respondWith(networkFirst(event.request));
    return;
  }
  // Video is fetched in byte ranges (206), which the Cache API cannot store: let the browser fetch it directly.
  if (event.request.destination === 'video' || event.request.headers.has('range')) return;
  if (event.request.destination === 'image') {
    event.respondWith(staleWhileRevalidate(event.request));
    return;
  }
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});
