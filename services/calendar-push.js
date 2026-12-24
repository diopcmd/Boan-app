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
  function controlHtml() {
    if (!state) return '';
    if (state.phase === 'error') {
      return '<div class="calendar-push-control"><button type="button" class="calendar-push-toggle"'
        + ' aria-label="Réessayer les notifications" onclick="BoanPush.start()">Réessayer</button>'
        + '<span role="alert" aria-live="assertive">' + escapeHtml(state.message) + '</span></div>';
    }
    if (promptRoles.indexOf(state.role) >= 0 && state.enabled && !state.permissionBlocked) {
      return '<div class="calendar-push-control is-enabled"><span role="status">✓ Notifications activées sur cet appareil.</span></div>';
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
    }
    if (target.innerHTML !== html) target.innerHTML = html;
  }
  function gateHtml() {
    var item = state && current(state) ? state : null;
    var phase = item ? item.phase : 'loading';
    var description = root.S && root.S.authRole === 'gerant'
      ? 'Reçois un rappel pour répondre aux questions du jour si ta fiche n’est pas terminée.'
      : 'Reçois les rappels du calendrier sur cet appareil.';
    var message = item ? item.message : 'Vérification des notifications…';
    var action = phase === 'error' ? 'start' : 'toggle';
    var label = phase === 'loading' ? 'Vérification…' : phase === 'saving' ? 'Activation en cours…'
      : phase === 'error' ? 'Réessayer' : 'Activer les notifications';
    return '<div class="push-gate"><div class="push-gate-card"><h1>Active les notifications</h1>'
      + '<p>' + description + ' L’activation est nécessaire pour accéder à BOANR.</p>'
      + '<span role="' + (phase === 'error' ? 'alert' : 'status') + '" aria-live="polite">'
      + escapeHtml(message) + '</span><div class="push-gate-actions">'
      + '<button type="button" class="push-prompt-primary" onclick="BoanPush.' + action + '()"'
      + (phase === 'loading' || phase === 'saving' ? ' disabled' : '') + '>' + label + '</button>'
      + '<button type="button" class="push-gate-logout"'
      + ' onclick="S.page=\'login\';S.user=null;S.sessionToken=null;r()">Déconnexion</button></div></div></div>';
  }
  function update() {
    var target = root.document.querySelector('[data-calendar-push]');
    if (target) target.innerHTML = controlHtml();
    var gate = root.document.querySelector('[data-push-gate]');
    if (gate) gate.innerHTML = gateHtml();
    syncPrompt();
  }
  function releaseGate(item) {
    if (!current(item) || !root.S._pushRequired || !item.enabled || root.Notification.permission !== 'granted') return;
    root.S._pushRequired = false;
    root.r();
    if (root.BoanReminders) root.BoanReminders.start();
    if (root.S.tab === 'calendrier' && root.BoanCalendar) root.BoanCalendar.enter();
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
      enabled:false, message:'Vérification des notifications…', registration:null, subscription:null, key:null,
      dismissed:false};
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
        if (item.permissionBlocked && (root.S._pushRequired || !item.enabled)) {
          fail(item, new Error(permissionMessage), true);
          return;
        }
        item.phase='ready';
        item.message=item.permissionBlocked ? permissionMessage
          : item.enabled && root.Notification.permission === 'granted' ? '✓ Notifications activées sur cet appareil.'
          : 'Rappels disponibles même lorsque BOANR est fermé.';
        releaseGate(item);
        update();
      });
    }).catch(function(error) { fail(item,error); });
  }
  function toggle() {
    var item=state;
    if (!item || !current(item) || item.phase!=='ready') return;
    if (item.enabled && promptRoles.indexOf(item.role) >= 0 && !root.S._pushRequired) return;
    if (!item.enabled && root.Notification.permission === 'denied') {
      fail(item, new Error(permissionMessage), true);
      return;
    }
    item.phase='saving';
    item.message=item.enabled && !root.S._pushRequired ? 'Désactivation en cours…' : 'Activation en cours…';
    update();
    if (item.enabled && item.subscription && !root.S._pushRequired) {
      api(item,'unsubscribe',item.subscription.toJSON()).then(function() {
        return item.subscription.unsubscribe();
      }).then(function(removed) {
        if (!current(item)) return;
        if (!removed) throw new Error('Désactivation locale non confirmée. Vérifiez les réglages du navigateur.');
        item.subscription=null; item.enabled=false; item.permissionBlocked=false; item.dismissed=true;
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
      if (root.Notification.permission !== 'granted') throw new Error('Autorisez les notifications pour accéder à BOANR.');
      return api(item,'subscribe',subscription.toJSON()).then(function() {
        if (!current(item)) return;
        item.enabled=true; item.justEnabled=true; item.phase='ready'; item.message='✓ Notifications activées sur cet appareil.';
        releaseGate(item);
        update();
      });
    }).catch(function(error) { fail(item,error,root.Notification.permission === 'denied'); });
  }
  function dismiss() {
    if (!state || !current(state)) return;
    state.dismissed=true;
    syncPrompt();
  }
  if (root.navigator.serviceWorker) {
    root.navigator.serviceWorker.addEventListener('message', function(event) {
      if (event.data && event.data.type === 'calendar-push-check' && event.ports && event.ports[0]) {
        event.ports[0].postMessage(!!(root.S && root.S.page === 'app' && !root.S._pushRequired && root.S.authRole === event.data.role));
      } else if (event.data && event.data.type === 'calendar-push-open' && root.S && root.S.page === 'app'
        && !root.S._pushRequired && root.S.authRole === event.data.role
        && roleLabels[root.S.authRole] && root.USERS[root.S.user]
        && root.USERS[root.S.user].tabs.indexOf('calendrier') >= 0) root.chTab('calendrier');
    });
  }
  root.BoanPush={start:start,toggle:toggle,dismiss:dismiss,sync:syncPrompt,controlHtml:controlHtml,gateHtml:gateHtml};
})(window);
