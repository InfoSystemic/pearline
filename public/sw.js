// Only for notifications. Keeps nothing and reads nothing.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let n = {};
  try { n = e.data.json(); } catch { /* an empty push */ }
  e.waitUntil(self.registration.showNotification(n.title || 'Pearline', { body: n.body || 'Something needs you.', icon: '{{path}}/assets/icon-192.png', badge: '{{path}}/assets/badge.png', tag: n.tag, renotify: !!n.tag, data: { url: n.url || '{{path}}/app' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data.url, self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    const w = open.find((c) => new URL(c.url).pathname.startsWith('{{path}}/app'));
    return w ? w.focus().then((c) => c.navigate(url.href)) : self.clients.openWindow(url.href);
  }));
});
