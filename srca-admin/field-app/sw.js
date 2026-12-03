// SRCA Staff service worker.
// 1. Keeps the app's own files on the phone so it opens with no signal.
// 2. Sends saved entries in the background when Android regains signal
//    (Background Sync), even if the app is closed.
//
// Updates show up on the next open with signal (network first). Change
// VERSION when files are added or removed so the old cache is cleared.

importScripts('/app/sync.js');

const VERSION = 'srca-field-v18';
const FILES = ['/app/', '/app/app.css', '/app/sync.js', '/app/photo.js', '/app/app.js', '/app/manifest.webmanifest', '/app/icon-192.png', '/app/icon-512.png', '/app/emblem.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(FILES.map(path => new Request(path, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
  if (event.request.method !== 'GET' || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  const key = url.pathname;
  const cache = caches.open(VERSION);
  const network = fetch(event.request, { cache: 'no-cache' }).then(response => {
    if (!response.ok) return null;
    let saved;
    if (response.type === 'basic' && !response.redirected) {
      const copy = response.clone();
      saved = cache.then(store => store.put(key, copy)).catch(() => {});
    }
    return { response, saved };
  }).catch(() => null);
  event.waitUntil(network.then(result => result?.saved));
  event.respondWith((async () => {
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), NETWORK_WAIT_MS); });
    const fresh = await Promise.race([network, timeout]).finally(() => clearTimeout(timer));
    if (fresh) return fresh.response;
    const cached = await cache.then(store => store.match(key)).catch(() => null);
    return cached || new Response('SRCA Staff could not load. Try again when connected.', { status: 503 });
  })());
});

self.addEventListener('sync', event => {
  if (event.tag === 'srca-sync') event.waitUntil(self.SrcaSync.run().then(status => {
    // Ask Android to try again later if there was no connection after all.
    if (status.problem || status.photoProblem) throw new Error('retry');
  }));
});
