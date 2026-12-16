// Service worker: only for notifications (no offline copy: the lists always come live from the server).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'Movies', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Movies', { body: d.body || '', tag: d.tag, data: { url: d.url || '/' }, icon: '/icon-192.png?v=2', badge: '/icon-192.png?v=2' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) { await c.focus(); c.postMessage({ type: 'open', url }); return; }
    }
    await self.clients.openWindow(url);
  })());
});
