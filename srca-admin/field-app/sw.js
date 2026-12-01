// SRCA Field service worker.
// 1. Keeps the app's own files on the phone so it opens with no signal.
// 2. Sends saved entries in the background when Android regains signal
//    (Background Sync), even if the app is closed.
//
// To ship an update, change VERSION: phones fetch the new files the next time
// they have signal, and the old cache is removed.

importScripts('/app/sync.js');

const VERSION = 'srca-field-v2';
const FILES = ['/app/', '/app/app.css', '/app/sync.js', '/app/app.js', '/app/manifest.webmanifest', '/app/icon-192.png', '/app/icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('srca-field-') && k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// App files: answer from the phone's copy immediately (fast, no data used),
// and refresh that copy in the background when online. API calls and
// everything outside /app/ go straight to the network.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith('/app/')) return;
  const key = event.request.mode === 'navigate' ? '/app/' : url.pathname;
  event.respondWith(
    caches.open(VERSION).then(async cache => {
      const cached = await cache.match(key);
      const network = fetch(event.request)
        .then(response => {
          if (response.ok && response.type === 'basic' && !response.redirected) cache.put(key, response.clone());
          return response;
        })
        .catch(() => null);
      if (cached) {
        event.waitUntil(network);
        return cached;
      }
      return (await network) || new Response('Offline', { status: 503 });
    }),
  );
});

self.addEventListener('sync', event => {
  if (event.tag === 'srca-sync') event.waitUntil(self.SrcaSync.run().then(status => {
    // Ask Android to try again later if there was no connection after all.
    if (status.offline || status.problem) throw new Error('retry');
  }));
});
