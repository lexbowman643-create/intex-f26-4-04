// SRCA Field service worker.
// 1. Keeps the app's own files on the phone so it opens with no signal.
// 2. Sends saved entries in the background when Android regains signal
//    (Background Sync), even if the app is closed.
//
// Updates show up on the next open with signal (network first). Change
// VERSION when files are added or removed so the old cache is cleared.

importScripts('/app/sync.js');

const VERSION = 'srca-field-v9';
const FILES = ['/app/', '/app/app.css', '/app/sync.js', '/app/app.js', '/app/manifest.webmanifest', '/app/icon-192.png', '/app/icon-512.png', '/app/emblem.png'];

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

// App files: when there's signal, use the server's latest copy (so an update
// shows up on the very next open) and save it on the phone. If the network
// fails or takes longer than a few seconds, use the phone's copy, so the app
// still opens instantly with no signal. API calls and everything outside /app/
// go straight to the network.
const NETWORK_WAIT_MS = 4000;

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith('/app/')) return;
  const key = event.request.mode === 'navigate' ? '/app/' : url.pathname;
  event.respondWith(
    caches.open(VERSION).then(async cache => {
      const network = fetch(event.request, { cache: 'no-cache' })
        .then(response => {
          if (response.ok && response.type === 'basic' && !response.redirected) cache.put(key, response.clone());
          return response.ok ? response : null;
        })
        .catch(() => null);
      const timeout = new Promise(resolve => setTimeout(() => resolve(null), NETWORK_WAIT_MS));
      const fresh = await Promise.race([network, timeout]);
      if (fresh) return fresh;
      event.waitUntil(network); // slow network: still save the new copy for next time
      return (await cache.match(key)) || (await network) || new Response('Offline', { status: 503 });
    }),
  );
});

self.addEventListener('sync', event => {
  if (event.tag === 'srca-sync') event.waitUntil(self.SrcaSync.run().then(status => {
    // Ask Android to try again later if there was no connection after all.
    if (status.offline || status.problem) throw new Error('retry');
  }));
});
