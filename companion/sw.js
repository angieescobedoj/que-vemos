/* Companion · service worker del control (v8.06; v8.10 · cada aviso con su propia etiqueta: en iPhone uno con la misma etiqueta reemplazaba al anterior sin sonar). Solo para los avisos push: no guarda nada en caché.
   Al tocar el aviso abre (o trae al frente) el control de esa sala. */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'Sala TV', body: e.data ? e.data.text() : '' }; }
  var opt = { body: d.body || '', icon: 'img/icon-192.png', badge: 'img/icon-192.png', tag: (d.tag || 'tv-now') + '-' + Date.now(), renotify: true, data: { url: d.url || './' } };
  if (d.image) opt.image = d.image;
  e.waitUntil(self.registration.showNotification(d.title || 'Sala TV', opt));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf('tv.html') < 0 && 'focus' in c) {
        return c.focus().then(function (w) { return w && w.navigate && w.url !== url ? w.navigate(url) : w; }).catch(function () { return self.clients.openWindow(url); });
      }
    }
    return self.clients.openWindow(url);
  }));
});
