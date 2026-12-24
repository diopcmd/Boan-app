(function(root) {
  'use strict';
  var state = null;
  var roleLabels = {fondateur:'Direction', rga:'RGA', fallou:'Commerciale', gerant:'Gérant'};
  var promptRoles = ['gerant', 'rga', 'fallou'];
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
  function active(item) {
    return !!(item.enabled && root.Notification && root.Notification.permission === 'granted');
  }
  function controlHtml() {
    if (!state) return '';
    if (state.phase === 'error') {
      return '<div class="calendar-push-control"><button type="button" class="calendar-push-toggle"'
        + ' aria-label="Réessayer les notifications" onclick="BoanPush.retry()">Réessayer</button>'
        + '<span role="alert" aria-live="assertive">' + escapeHtml(state.message) + '</span></div>';
    }
    if (state.role === 'gerant' && active(state)) {
      return '<div class="calendar-push-control is-enabled"><span role="status">✓ Notifications activées sur cet appareil.</span></div>';
    }
    var disabled = state.phase !== 'ready' ? ' disabled' : '';
    var saving = state.phase === 'saving';
    var enabled = active(state) || (state.enabled && state.role === 'fondateur' && state.permissionBlocked);
    var label = state.phase === 'loading' ? 'Vérification…'
      : saving ? (enabled ? 'Désactivation…' : 'Activation…')
      : enabled ? 'Désactiver' : 'Activer';
    var action = enabled ? 'Désactiver' : 'Activer';
    var accessibleLabel = state.phase === 'loading' ? 'Vérification des notifications'
      : saving ? (enabled ? 'Désactivation des notifications en cours' : 'Activation des notifications en cours')
      : action + ' les notifications';
    var classes = 'calendar-push-control' + (enabled ? ' is-enabled' : '')
      + (state.permissionBlocked ? ' is-permission-blocked' : '')
      + (saving ? ' is-saving' : '');
    return '<div class="' + classes + '" aria-busy="' + (state.phase === 'loading' || saving) + '">'
      + '<button type="button" class="calendar-push-toggle" aria-label="' + accessibleLabel + '"'
      + disabled + ' onclick="BoanPush.toggle()">' + label + '</button>'
      + '<span role="status" aria-live="polite" aria-atomic="true">'
      + escapeHtml(state.message || ('Pour ' + (roleLabels[state.role] || 'votre compte'))) + '</span></div>';
  }
  function syncPrompt() {
    var target = root.document.querySelector('[data-push-prompt]');
    if (!target) return;
    var html = '';
    if (state && current(state) && promptRoles.indexOf(state.role) >= 0 && !state.dismissed
      && state.justEnabled) {
      html = '<section class="push-prompt" aria-label="Notifications activées">'
        + '<strong>Notifications activées</strong><p>Les rappels sont activés sur cet appareil.</p>'
        + '<div class="push-prompt-actions"><button type="button" class="push-prompt-primary"'
        + ' onclick="BoanPush.dismiss()">Compris</button></div></section>';
    } else if (state && current(state) && promptRoles.indexOf(state.role) >= 0 && !active(state)) {
      var loading = state.phase === 'loading' || state.phase === 'saving';
      var retry = state.phase === 'error';
      var description = state.role === 'gerant'
        ? 'Reçois un rappel si ta fiche du jour n’est pas terminée.'
        : 'Reçois les rappels du calendrier sur cet appareil.';
      html = '<section class="push-prompt" aria-label="Notifications non activées">'
        + '<strong>Notifications non activées</strong><p>' + description + '</p>'
        + '<div class="push-prompt-actions"><button type="button" class="push-prompt-primary"'
        + (loading ? ' disabled' : '') + ' onclick="BoanPush.' + (retry ? 'retry' : 'toggle') + '()">'
        + (state.phase === 'loading' ? 'Vérification…' : state.phase === 'saving' ? 'Activation en cours…'
          : retry ? 'Réessayer' : 'Activer') + '</button>'
        + (state.deferred ? '' : '<button type="button" class="push-prompt-later"'
          + ' onclick="BoanPush.defer()">Continuer sans notifications</button>')
        + '</div><span role="' + (retry ? 'alert' : 'status') + '">' + escapeHtml(state.message) + '</span></section>';
    }
    if (target.innerHTML !== html) target.innerHTML = html;
  }
  function update() {
    var target = root.document.querySelector('[data-calendar-push]');
    if (target) target.innerHTML = controlHtml();
    syncPrompt();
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
  function start(preserveDeferred) {
    if (!root.S || !root.S.sessionToken || !roleLabels[root.S.authRole]) { state=null; update(); return; }
    var deferred = !!(preserveDeferred && state && current(state) && state.deferred);
    var item = state = {token:root.S.sessionToken, role:root.S.authRole, phase:'loading',
      enabled:false, message:'Vérification des notifications…', registration:null, subscription:null, key:null,
      dismissed:false, deferred:deferred};
    // An older cached page may still render the former mandatory gate.
    if (root.S._pushRequired) {
      root.S._pushRequired=false;
      root.r();
      if (root.BoanReminders) root.BoanReminders.start();
    }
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
        if (item.permissionBlocked && (promptRoles.indexOf(item.role) >= 0 || !item.enabled)) {
          fail(item, new Error(permissionMessage), true);
          return;
        }
        item.phase='ready';
        item.message=item.permissionBlocked ? permissionMessage
          : item.enabled && root.Notification.permission === 'granted' ? '✓ Notifications activées sur cet appareil.'
          : 'Rappels disponibles même lorsque BOANR est fermé.';
        update();
      });
    }).catch(function(error) { fail(item,error); });
  }
  function toggle() {
    var item=state;
    if (!item || !current(item) || item.phase!=='ready') return;
    if (item.role === 'gerant' && active(item)) return;
    if (!active(item) && root.Notification.permission === 'denied' && (item.role !== 'fondateur' || !item.enabled)) {
      fail(item, new Error(permissionMessage), true);
      return;
    }
    var disabling = item.enabled && item.subscription && (active(item) || item.role === 'fondateur' && item.permissionBlocked);
    item.phase='saving';
    item.message=disabling ? 'Désactivation en cours…' : 'Activation en cours…';
    update();
    if (disabling) {
      api(item,'unsubscribe',item.subscription.toJSON()).then(function() {
        return item.subscription.unsubscribe();
      }).then(function(removed) {
        if (!current(item)) return;
        if (!removed) throw new Error('Désactivation locale non confirmée. Vérifiez les réglages du navigateur.');
        item.subscription=null; item.enabled=false; item.permissionBlocked=false; item.dismissed=true; item.deferred=true;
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
      if (root.Notification.permission !== 'granted') throw new Error('Autorisez les notifications pour recevoir les rappels.');
      return api(item,'subscribe',subscription.toJSON()).then(function() {
        if (!current(item)) return;
        item.enabled=true; item.justEnabled=true; item.dismissed=false; item.phase='ready'; item.message='✓ Notifications activées sur cet appareil.';
        update();
      });
    }).catch(function(error) { fail(item,error,root.Notification.permission === 'denied'); });
  }
  function dismiss() {
    if (!state || !current(state)) return;
    state.dismissed=true;
    syncPrompt();
  }
  function defer() {
    if (!state || !current(state)) return;
    state.deferred=true;
    syncPrompt();
  }
  function retry() { start(true); }
  function gateHtml() {
    return '<div class="push-gate"><div class="push-gate-card"><p>Ouverture de BOANR…</p></div></div>';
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
  root.BoanPush={start:start,retry:retry,toggle:toggle,dismiss:dismiss,defer:defer,sync:syncPrompt,controlHtml:controlHtml,gateHtml:gateHtml};
})(window);
