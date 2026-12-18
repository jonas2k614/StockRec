const CACHE_NAME = 'stocklog-v4';

const CORE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './db.js',
  './ocr.js',
  './export.js',
  './sync.js',
  './manifest.json',
  './icons/icon.svg'
];

const CDN_ASSETS = [
  'https://unpkg.com/dexie@4.0.11/dist/dexie.min.js',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(CORE_ASSETS);
      await Promise.all(
        CDN_ASSETS.map(async (url) => {
          try {
            const response = await fetch(url, { mode: 'cors' });
            if (response.ok) {
              await cache.put(url, response);
            }
          } catch (err) {
            // 若安裝當下離線或 CDN 暫時無法連線，不中斷核心靜態檔安裝
            console.warn('[SW] Failed to precache CDN asset:', url, err);
          }
        })
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const isSameOrigin = request.url.startsWith(self.location.origin);
  const isCdnAsset = CDN_ASSETS.includes(request.url);

  // 同源靜態檔採 Network-First（確保更新即時生效，離線時自動降級讀取快取）
  if (isSameOrigin) {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(() =>
          caches.match(request).then((cached) => {
            if (cached) return cached;
            if (request.mode === 'navigate') {
              return caches.match('./index.html');
            }
            return new Response('Offline', {
              status: 503,
              statusText: 'Service Unavailable'
            });
          })
        )
    );
    return;
  }

  // CDN 依賴採 Cache-First
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok && isCdnAsset) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(() => new Response('Offline', {
          status: 503,
          statusText: 'Service Unavailable'
        }));
    })
  );
});
