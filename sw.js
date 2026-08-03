/*
 * sw.js – Service Worker
 * Wird nur fuer lokale Benachrichtigungen genutzt (showNotification),
 * es gibt KEINEN Server, KEIN Push-Backend und KEINE KI-Anbindung.
 */
self.addEventListener('install', function (event) {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

// Klick auf eine Benachrichtigung oeffnet/fokussiert die App
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./index.html');
    })
  );
});
