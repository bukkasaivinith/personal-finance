self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Let the browser serve the app's versioned static assets. Keep origin API reads off caches.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin && (url.pathname === '/api' || url.pathname.startsWith('/api/'))) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
  }
});


self.addEventListener('push', (event) => {
  let tag;
  try { tag = event.data?.json()?.tag; } catch { tag = undefined; }
  event.waitUntil(self.registration.showNotification('Whiteboard reminder', {
    body: 'Open Whiteboard to see your reminder.',
    icon: '/icon-192.png',
    tag: typeof tag === 'string' ? tag : 'whiteboard-reminder',
    vibrate: [180, 100, 180],
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL('/mobile?view=whiteboard', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
    const client = clients.find((item) => new URL(item.url).pathname === '/mobile');
    if (client) {
      await client.navigate(url);
      return client.focus();
    }
    return self.clients.openWindow(url);
  }));
});
