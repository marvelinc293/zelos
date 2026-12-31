const CACHE_NAME = 'zelos-pwa-v14';
const STATIC_ASSETS = ['/', '/index.html'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS)).catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))
  ));
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).pathname.startsWith('/api/')) return;

  // HTML must be network-first so users do not stay trapped on an old
  // cached homepage after a deployment. Keep the last good page for offline use.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy)).catch(() => undefined);
        }
        return response;
      }).catch(() =>
        caches.match(event.request).then(cached => cached || caches.match('/'))
      )
    );
    return;
  }

  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
});

self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = { body: event.data?.text() || '' }; }
  const title = payload.title || 'ZELOS notification';
  const options = {
    body: payload.body || 'You have a new update.',
    // A unique tag prevents unrelated messages from replacing one another.
    tag: payload.tag || `zelos-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    data: { url: payload.url || '/' },
    badge: '/coin.webp',
    icon: '/coin.webp',
    // Request the normal Android/browser notification sound and vibration.
    // The site cannot override the sound or heads-up policy chosen by Android.
    silent: false,
    vibrate: payload.call_id ? [700, 250, 700, 250, 700, 250, 700] : [300, 120, 300, 120, 300],
    renotify: true,
    // Let Android/browser show a brief heads-up banner, then dismiss it naturally.
    requireInteraction: false,
    timestamp: Date.now(),
    category: payload.call_id ? 'call' : 'message',
    dir: 'auto'
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windows => {
    const existing = windows.find(client => client.url.startsWith(self.location.origin));
    if (existing) { existing.navigate(target); return existing.focus(); }
    return clients.openWindow(target);
  }));
});
