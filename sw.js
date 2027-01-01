// Service Worker BOANR — consultation hors-ligne basique
// Stratégie : cache-first pour les assets statiques, network-only pour l'API
var CACHE_NAME = 'boanr-v40';
var STATIC_ASSETS = ['/', '/manifest.json', '/services/weight-estimation.js', '/services/gerant-parcours.js', '/services/cycle-sales.js', '/services/sop-protocol.js', '/services/treasury-ledger.js', '/services/calendrier.js', '/services/calendar-reminders.js', '/services/calendar-push.js'];

self.addEventListener('install', function(e) {
  e.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.addAll(STATIC_ASSETS);
    }).then(function() {
      return self.skipWaiting();
    })
  );
});
self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.filter(function(k) { return k !== CACHE_NAME; })
            .map(function(k) { return caches.delete(k); })
      );
    }).then(function() {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function(e) {
  var url = new URL(e.request.url);
  // Ne jamais mettre en cache les appels API (données sensibles) ni les requêtes externes
  if (url.pathname.startsWith('/api/') || url.origin !== self.location.origin) {
    e.respondWith(fetch(e.request));
    return;
  }
  // Assets statiques : network-first avec fallback cache (consultation offline)
  e.respondWith(
    fetch(e.request).then(function(response) {
      // Mettre à jour le cache si la réponse est valide
      if (response && response.status === 200) {
        var clone = response.clone();
        caches.open(CACHE_NAME).then(function(cache) { cache.put(e.request, clone); });
      }
      return response;
    }).catch(function() {
      // Réseau indisponible → retourner version cachée (mode consultation)
      return caches.match(e.request).then(function(cached) {
        return cached || new Response(
          '<html><body style="font-family:sans-serif;text-align:center;padding:40px;background:#0f1a0f;color:#88aa88">'
          + '<h2>📶 Hors ligne</h2>'
          + '<p>Reconnectez-vous pour accéder à BOANR.</p>'
          + '</body></html>',
          { headers: { 'Content-Type': 'text/html' } }
        );
      });

    })
  );
});

self.addEventListener('push', function(e) {
  var data = {};
  try { data = e.data ? e.data.json() : {}; } catch (error) {
    console.error('[calendar-push] notification invalide', error);
  }
  var tag = typeof data.tag === 'string' && /^[a-f0-9]{64}$/.test(data.tag) ? data.tag : 'calendar-reminder';
  var role = ['fondateur', 'rga', 'fallou', 'gerant'].indexOf(data.role) >= 0 ? data.role : '';
  var daily = data.kind === 'daily' && role === 'gerant';
  var title = typeof data.title === 'string'
    ? data.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0,120) : '';
  e.waitUntil(self.registration.showNotification(daily ? 'Rappel quotidien' : 'Calendrier', {
    body:daily ? 'Ouvre BOANR pour répondre aux questions du jour.'
      : (title || 'Événement') + (data.lead === 'day' ? ' · Dans environ 24 h' : ' · Commence bientôt'),
    tag:tag, data:{role:role}
  }));
});

self.addEventListener('notificationclick', function(e) {
  e.notification.close();
  var role = e.notification.data && e.notification.data.role;
  e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(function(clients) {
    var sameOrigin = clients.filter(function(item) { return new URL(item.url).origin === self.location.origin; });
    if (!role || typeof MessageChannel === 'undefined') return self.clients.openWindow('/');
    return Promise.all(sameOrigin.map(function(client) {
      return new Promise(function(resolve) {
        var channel = new MessageChannel();
        var timeout = setTimeout(function() { channel.port1.close(); resolve(false); }, 500);
        channel.port1.onmessage = function(event) {
          clearTimeout(timeout);
          channel.port1.close();
          resolve(event.data === true);
        };
        client.postMessage({type:'calendar-push-check', role:role}, [channel.port2]);
      });
    })).then(function(matches) {
      var index = matches.indexOf(true);
      if (index < 0) return self.clients.openWindow('/');
      sameOrigin[index].postMessage({type:'calendar-push-open', role:role});
      return sameOrigin[index].focus();
    });
  }));
});
