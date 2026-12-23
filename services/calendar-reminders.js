(function(root) {
  'use strict';

  var POLL_MS = 5 * 60 * 1000;
  var DAY_MS = 24 * 60 * 60 * 1000;
  var LEAD_MS = 15 * 60 * 1000;
  var state = null;
  var host = null;

  function occurrenceKey(event) {
    return (event.seriesId || event.id) + '|' + (event.recurring ? event.occurrenceDate : '');
  }

  function startTime(event) {
    return Date.parse(event.date + 'T' + event.start + ':00Z');
  }

  function availableEvents(events, now) {
    return events.filter(function(event) {
      var delta = startTime(event) - now;
      return !event.cancelled && !event.seriesCancelled && !event.deleted && delta > 0 && delta <= DAY_MS;
    }).sort(function(a, b) { return startTime(a) - startTime(b); });
  }

  function canDisplay() {
    return !!(state && root.S && root.S.page === 'app' && root.S.sessionToken === state.token
      && root.USERS && root.USERS[root.S.user]
      && root.USERS[root.S.user].tabs.indexOf('calendrier') >= 0
      && !root.document.querySelector('.modal-overlay, .confirm-box, .calendar-editor-backdrop, .sb-overlay'));
  }

  function updateBadge(count) {
    var badges = root.document.querySelectorAll('[data-calendar-reminder-count]');
    Array.prototype.forEach.call(badges, function(badge) {
      badge.hidden = count === 0;
      badge.textContent = count ? String(count) : '';
      badge.setAttribute('aria-label', count + ' événement' + (count === 1 ? '' : 's') + ' dans les prochaines 24 heures');
    });
  }

  function ensureHost() {
    host = root.document.getElementById('calendar-reminder-host');
    return host;
  }

  function positionHost() {
    if (!host) return;
    var navigation = root.document.querySelector('.tabs') || root.document.querySelector('.hdr');
    var bottom = navigation ? navigation.getBoundingClientRect().bottom : 0;
    host.style.setProperty('--reminder-top', Math.max(12, bottom + 10) + 'px');
  }

  function clearCard() {
    if (host) host.innerHTML = '';
    if (state) state.rendered = '';
  }

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function showCard(card, upcoming, now) {
    var box = ensureHost();
    if (!box) return;
    var key = card.kind + '|' + occurrenceKey(card.event);
    if (state.rendered !== key) {
      box.innerHTML = '<div class="calendar-reminder">'
        + '<button type="button" class="calendar-reminder-open"><span class="calendar-reminder-kicker"></span>'
        + '<strong class="calendar-reminder-title"></strong><span class="calendar-reminder-detail"></span></button>'
        + '<button type="button" class="calendar-reminder-close" aria-label="Fermer le rappel">×</button></div>';
      var element = box.querySelector('.calendar-reminder');
      element.addEventListener('mouseenter', function() { if (state) state.paused = true; });
      element.addEventListener('mouseleave', function() { if (state) state.paused = false; });
      element.addEventListener('touchstart', function() { if (state) state.paused = true; }, { passive: true });
      element.addEventListener('touchend', function() { if (state) state.paused = false; }, { passive: true });
      element.addEventListener('touchcancel', function() { if (state) state.paused = false; }, { passive: true });
      element.addEventListener('focusin', function() { if (state) state.paused = true; });
      element.addEventListener('focusout', function(event) {
        if (state && !element.contains(event.relatedTarget)) state.paused = false;
      });
      box.querySelector('.calendar-reminder-open').addEventListener('click', function() {
        var selected = state && state.card && state.card.event;
        if (!selected || !canDisplay()) return;
        state.card = null;
        state.paused = false;
        clearCard();
        if (selected.meetUrl) root.open(selected.meetUrl, '_blank', 'noopener,noreferrer');
        else root.BoanCalendar.openReminder(selected);
      });
      box.querySelector('.calendar-reminder-close').addEventListener('click', function() {
        if (!state) return;
        var returnFocus = root.document.activeElement === this;
        state.card = null;
        state.paused = false;
        clearCard();
        tick();
        if (returnFocus) {
          var tab = root.document.querySelector('[data-calendar-tab]');
          if (tab) tab.focus({ preventScroll: true });
        }
      });
      state.rendered = key;
    }
    var today = new Date(now).toISOString().slice(0, 10);
    var minutes = Math.max(0, Math.ceil((startTime(card.event) - now) / 60000));
    setText(box.querySelector('.calendar-reminder-kicker'), card.kind === 'due'
      ? (minutes ? 'Dans ' + minutes + ' min' : 'Maintenant') : 'À venir');
    setText(box.querySelector('.calendar-reminder-title'), card.event.title);
    setText(box.querySelector('.calendar-reminder-detail'),
      (card.event.date === today ? 'Aujourd’hui' : 'Demain') + ' · ' + card.event.start
      + (card.kind === 'opening' && upcoming.length > 1 ? ' · + ' + (upcoming.length - 1) + ' autres' : ''));
    box.querySelector('.calendar-reminder-open').setAttribute('aria-label',
      box.querySelector('.calendar-reminder-kicker').textContent + '. '
      + (card.event.meetUrl ? 'Rejoindre sur Google Meet : ' : 'Ouvrir l’événement : ') + card.event.title
      + ', ' + box.querySelector('.calendar-reminder-detail').textContent);
    positionHost();
  }

  function tick() {
    if (!state) return;
    if (!root.S || root.S.page !== 'app' || root.S.sessionToken !== state.token) { stop(); return; }
    var now = Date.now();
    var elapsed = Math.max(0, now - state.lastTick);
    state.lastTick = now;
    var upcoming = availableEvents(state.events, now);
    updateBadge(upcoming.length);
    if (!canDisplay() || root.document.hidden) { clearCard(); return; }
    if (state.card && state.card.kind === 'opening' && !state.paused) {
      state.card.remaining -= elapsed;
      if (state.card.remaining <= 0) state.card = null;
    }
    if (state.card) {
      var current = state.events.find(function(event) {
        return occurrenceKey(event) === occurrenceKey(state.card.event)
          && !event.cancelled && !event.seriesCancelled && !event.deleted;
      });
      if (!current || (startTime(current) !== startTime(state.card.event)
        && (startTime(current) <= now || startTime(current) - now > (state.card.kind === 'due' ? LEAD_MS : DAY_MS)))) {
        state.card = null;
      } else state.card.event = current;
    }
    var due = upcoming.find(function(event) {
      return startTime(event) - now <= LEAD_MS && !state.seen[occurrenceKey(event)];
    });
    if (due && (!state.card || state.card.kind === 'opening')) {
      state.openingShown = true;
      state.seen[occurrenceKey(due)] = true;
      state.card = { kind: 'due', event: due };
      state.paused = false;
    }
    if (!state.card && !state.openingShown && now - state.startedAt >= 4000 && state.loaded && upcoming.length) {
      state.openingShown = true;
      var remaining = startTime(upcoming[0]) - state.startedAt > 30 * 60000
        ? Math.max(0, 6000 - (now - state.startedAt)) : 6000;
      if (remaining > 0) state.card = { kind: 'opening', event: upcoming[0], remaining: remaining };
    }
    if (state.card) showCard(state.card, upcoming, now);
    else clearCard();
  }

  function refresh(force) {
    if (!state || !root.S || root.S.page !== 'app' || root.S.sessionToken !== state.token) return Promise.resolve();
    var now = Date.now();
    if (state.loading) {
      if (force) {
        state.pendingRefresh = true;
        state.events = [];
        state.loaded = false;
        state.card = null;
        tick();
      }
      return Promise.resolve();
    }
    if (!force && now - state.lastRequest < POLL_MS) return Promise.resolve();
    var active = state;
    active.loading = true;
    active.lastRequest = now;
    var from = new Date(now).toISOString().slice(0, 10);
    var to = new Date(now + DAY_MS).toISOString().slice(0, 10);
    return root.fetch('/api/calendrier', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Session-Token': active.token },
      body: JSON.stringify({ action: 'reminders', from: from, to: to, actorRole: root.S.authRole })
    }).then(function(response) {
      return response.json().then(function(data) {
        if (!response.ok || !data || !data.ok || !Array.isArray(data.events)) {
          throw new Error(data && data.error || 'Chargement des rappels impossible.');
        }
        return data.events;
      });
    }).then(function(events) {
      if (state !== active || active.pendingRefresh) return;
      active.events = events;
      active.loaded = true;
      tick();
    }).catch(function(error) {
      if (state !== active) return;
      active.events = [];
      active.loaded = false;
      active.card = null;
      console.error('[calendrier] rappels indisponibles', error);
      tick();
    }).then(function() {
      if (state === active) {
        active.loading = false;
        if (active.pendingRefresh) {
          active.pendingRefresh = false;
          return refresh(true);
        }
      }
    });
  }

  function start() {
    stop();
    if (!root.S || !root.S.sessionToken || root.S.authRole === 'gerant') return;
    var now = Date.now();
    state = { token: root.S.sessionToken, startedAt: now, lastTick: now, lastRequest: 0,
      loading: false, loaded: false, events: [], openingShown: false, seen: {}, card: null, paused: false, rendered: '' };
    state.timer = root.setInterval(function() {
      tick();
      if (state && !root.document.hidden) refresh(false);
    }, 1000);
    refresh(true);
  }

  function stop() {
    if (state) root.clearInterval(state.timer);
    state = null;
    clearCard();
    updateBadge(0);
  }

  root.document.addEventListener('visibilitychange', function() {
    if (state && !root.document.hidden) { state.lastTick = Date.now(); refresh(false); tick(); }
  });
  root.addEventListener('resize', positionHost);
  root.addEventListener('scroll', positionHost, { passive: true });
  root.BoanReminders = { start: start, stop: stop, refresh: refresh, sync: tick };
})(window);
