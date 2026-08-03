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

// Echte Web-Push-Nachricht vom Server (Supabase Edge Function, laeuft
// per Cron jede Minute) - funktioniert auch wenn kein Tab offen ist.
self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {
    data = { titel: 'Erinnerung', text: event.data ? event.data.text() : '' };
  }
  var title = data.titel || 'Erinnerung';
  var options = { body: data.text || '', tag: data.tag || undefined };
  event.waitUntil(self.registration.showNotification(title, options));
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
