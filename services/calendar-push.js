(function(root) {
  'use strict';
  var state = null;
  var roleLabels = {fondateur:'Direction', rga:'RGA', fallou:'Commerciale'};
  var permissionMessage = 'Notifications bloquées par le navigateur. Autorisez-les dans les paramètres du site, puis réessayez.';

  function current(item) {
    return state === item && root.S && root.S.page === 'app'
      && root.S.sessionToken === item.token && root.S.authRole === item.role;
  }
  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, function(c) {
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  }
  function controlHtml() {
    if (!state) return '';
    if (state.phase === 'error') {
      return '<div class="calendar-push-control"><button type="button" class="calendar-push-toggle"'
        + ' aria-label="Réessayer les notifications" onclick="BoanPush.start()">Réessayer</button>'
        + '<span role="alert" aria-live="assertive">' + escapeHtml(state.message) + '</span></div>';
    }
    var disabled = state.phase !== 'ready' ? ' disabled' : '';
    var saving = state.phase === 'saving';
    var label = state.phase === 'loading' ? 'Vérification…'
      : saving ? (state.enabled ? 'Désactivation…' : 'Activation…')
      : state.enabled ? 'Désactiver' : 'Activer';
    var action = state.enabled ? 'Désactiver' : 'Activer';
    var accessibleLabel = state.phase === 'loading' ? 'Vérification des notifications'
      : saving ? (state.enabled ? 'Désactivation des notifications en cours' : 'Activation des notifications en cours')
      : action + ' les notifications';
    var classes = 'calendar-push-control' + (state.enabled ? ' is-enabled' : '')
      + (state.permissionBlocked ? ' is-permission-blocked' : '')
      + (saving ? ' is-saving' : '');
    return '<div class="' + classes + '" aria-busy="' + (state.phase === 'loading' || saving) + '">'
      + '<button type="button" class="calendar-push-toggle" aria-label="' + accessibleLabel + '"'
      + disabled + ' onclick="BoanPush.toggle()">' + label + '</button>'
      + '<span role="status" aria-live="polite" aria-atomic="true">'
      + escapeHtml(state.message || ('Pour ' + (roleLabels[state.role] || 'votre compte'))) + '</span></div>';
  }
  function update() {
    var target = root.document.querySelector('[data-calendar-push]');
    if (target) target.innerHTML = controlHtml();
  }
  function api(item, action, subscription) {
    return root.fetch('/api/calendar-push-subscription', {
      method:'POST',
      headers:{'Content-Type':'application/json','X-Session-Token':item.token},
      body:JSON.stringify({action:action, subscription:subscription || undefined})
    }).then(function(response) {
      return response.json().then(function(data) {
        if (!response.ok || !data || !data.ok) throw new Error(data && data.error || 'Service indisponible.');
        return data;
      });
    });
  }
  function applicationKey(value) {
    var normalized = value.replace(/-/g,'+').replace(/_/g,'/');
    var decoded = root.atob(normalized + '='.repeat((4-normalized.length%4)%4));
    return Uint8Array.from(decoded, function(c) { return c.charCodeAt(0); });
  }
  function fail(item, error, permissionDenied) {
    if (!current(item)) return;
    console.error('[calendar-push]', error);
    item.phase = 'error';
    item.message = permissionDenied ? permissionMessage
      : error && error.message || 'Notifications indisponibles.';
    update();
  }
  function serviceWorkerReady() {
    return new Promise(function(resolve, reject) {
      var timeout = root.setTimeout(function() {
        reject(new Error('Service de notifications indisponible. Réessayez après avoir actualisé la page.'));
      }, 10000);
      root.navigator.serviceWorker.ready.then(function(registration) {
        root.clearTimeout(timeout);
        resolve(registration);
      }, function(error) {
        root.clearTimeout(timeout);
        reject(error);
      });
    });
  }
  function start() {
    if (!root.S || !root.S.sessionToken || !roleLabels[root.S.authRole]) { state=null; update(); return; }
    var item = state = {token:root.S.sessionToken, role:root.S.authRole, phase:'loading',
      enabled:false, message:'Vérification des notifications…', registration:null, subscription:null, key:null};
    update();
    if (!root.isSecureContext || !root.navigator.serviceWorker || !root.PushManager || !root.Notification) {
      item.phase='error';
      item.message='Notifications indisponibles. Sur iPhone, ajoutez BOANR à l’écran d’accueil.';
      update(); return;
    }
    Promise.all([api(item,'config'), serviceWorkerReady()]).then(function(results) {
      if (!current(item)) return;
      item.key=applicationKey(results[0].publicKey);
      item.registration=results[1];
      return item.registration.pushManager.getSubscription().then(function(subscription) {
        if (!current(item)) return;
        item.subscription=subscription;
        return subscription ? api(item,'status',subscription.toJSON()) : {enabled:false};
      }).then(function(status) {
        if (!current(item)) return;
        item.enabled=!!(status && status.enabled);
        item.permissionBlocked=root.Notification.permission === 'denied';
        if (item.permissionBlocked && !item.enabled) {
          fail(item, new Error(permissionMessage), true);
          return;
        }
        item.phase='ready';
        item.message=item.permissionBlocked ? permissionMessage
          : item.enabled ? '✓ Notifications activées sur cet appareil.'
          : 'Rappels disponibles même lorsque BOANR est fermé.';
        update();
      });
    }).catch(function(error) { fail(item,error); });
  }
  function toggle() {
    var item=state;
    if (!item || !current(item) || item.phase!=='ready') return;
    if (!item.enabled && root.Notification.permission === 'denied') {
      fail(item, new Error(permissionMessage), true);
      return;
    }
    item.phase='saving';
    item.message=item.enabled ? 'Désactivation en cours…' : 'Activation en cours…';
    update();
    if (item.enabled && item.subscription) {
      api(item,'unsubscribe',item.subscription.toJSON()).then(function() {
        return item.subscription.unsubscribe();
      }).then(function(removed) {
        if (!current(item)) return;
        if (!removed) throw new Error('Désactivation locale non confirmée. Vérifiez les réglages du navigateur.');
        item.subscription=null; item.enabled=false; item.permissionBlocked=false;
        item.phase='ready'; item.message='✓ Notifications désactivées.';
        update();
      }).catch(function(error) { fail(item,error); });
      return;
    }
    var pending;
    try {
      pending=item.registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:item.key});
    } catch (error) { fail(item,error,root.Notification.permission === 'denied'); return; }
    pending.then(function(subscription) {
      if (!current(item)) return;
      item.subscription=subscription;
      return api(item,'subscribe',subscription.toJSON()).then(function() {
        if (!current(item)) return;
        item.enabled=true; item.phase='ready'; item.message='✓ Notifications activées sur cet appareil.';
        update();
      });
    }).catch(function(error) { fail(item,error,root.Notification.permission === 'denied'); });
  }
  if (root.navigator.serviceWorker) {
    root.navigator.serviceWorker.addEventListener('message', function(event) {
      if (event.data && event.data.type === 'calendar-push-check' && event.ports && event.ports[0]) {
        event.ports[0].postMessage(!!(root.S && root.S.page === 'app' && root.S.authRole === event.data.role));
      } else if (event.data && event.data.type === 'calendar-push-open' && root.S && root.S.page === 'app'
        && root.S.authRole === event.data.role
        && roleLabels[root.S.authRole] && root.USERS[root.S.user]
        && root.USERS[root.S.user].tabs.indexOf('calendrier') >= 0) root.chTab('calendrier');
    });
  }
  root.BoanPush={start:start,toggle:toggle,controlHtml:controlHtml};
})(window);
