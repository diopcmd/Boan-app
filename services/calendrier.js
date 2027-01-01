(function(root) {
  'use strict';

  var categories = {
    'Réunion': '#2b7cd3',
    'Formation': '#8a5cc2',
    'Client': '#d9822b',
    'Interne': '#2f9e6e'
  };
  var views = ['Jour', 'Semaine de travail', 'Semaine', 'Mois'];
  var loadSequence = 0;
  var modalOpen = false;
  var agendaTimer = null;
  var state = {
    view: 'Mois',
    cursor: dakarToday(),
    events: [],
    loading: false,
    error: '',
    warning: '',
    writeBlocked: false,
    uncertain: null,
    role: '',
    filter: '',
    editor: null,
    scopeAction: '',
    busy: false
  };

  function dakarToday() {
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Dakar', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    var values = {};
    parts.forEach(function(part) { values[part.type] = part.value; });
    return values.year + '-' + values.month + '-' + values.day;
  }

  function dateAtNoon(iso) {
    var parts = iso.split('-').map(Number);
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12));
  }

  function iso(date) {
    return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0')
      + '-' + String(date.getUTCDate()).padStart(2, '0');
  }

  function addDays(value, count) {
    var date = dateAtNoon(value);
    date.setUTCDate(date.getUTCDate() + count);
    return iso(date);
  }

  function monday(value) {
    var weekday = dateAtNoon(value).getUTCDay();
    return addDays(value, -((weekday + 6) % 7));
  }

  function formatDate(value, options) {
    return dateAtNoon(value).toLocaleDateString('fr-FR', Object.assign({ timeZone: 'UTC' }, options || {}));
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function(char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function roleName(role) {
    return {
      fondateur: 'Direction',
      gerant: 'Gérant',
      rga: 'RGA',
      fallou: 'Commerciale',
      commerciale: 'Commerciale',
      cnaas: 'CNAAS',
      veto: 'Véto',
      autre: 'Autre'
    }[role] || 'Utilisateur';
  }

  function normalizeRole(role) {
    return role === 'commerciale' ? 'fallou' : role;
  }

  function canEditEvent(event) {
    var selected = normalizeRole(root.S && root.S.user);
    return !!event && !!state.role && state.role === selected
      && selected !== 'gerant' && (event._new || normalizeRole(event.creatorRole) === selected);
  }

  function inviteableRoles(event) {
    var organizer = normalizeRole(event.creatorRole || state.role);
    return ['fondateur', 'gerant', 'rga', 'fallou', 'cnaas', 'veto', 'autre'].filter(function(role) { return role !== organizer; });
  }

  function renderParticipantPicker(event) {
    var attendees = Array.isArray(event.attendees) ? event.attendees : [];
    return '<div class="calendar-invite"><div><div class="calendar-section-label">Participants</div>'
      + '<div class="calendar-editor-note">L’organisateur, les participants avec un compte et les rôles choisis pour les rappels voient l’événement.</div>'
      + (event._new ? '' : '<div class="calendar-editor-note">'
        + (canEditEvent(event) ? 'Choisis les participants à cet événement.' : 'Participants invités à cet événement.')
        + ' CNAAS, Véto et Autre ne reçoivent pas de notification et ne répondent pas dans l’application.</div>')
      + '</div>'
      + '<div class="calendar-person-chips" role="group" aria-label="Inviter des participants">'
      + inviteableRoles(event).map(function(role) {
        var selected = attendees.indexOf(role) >= 0;
        return '<button type="button" class="calendar-person-chip' + (selected ? ' is-selected' : '') + '"'
          + ' aria-pressed="' + (selected ? 'true' : 'false') + '" onclick="BoanCalendar.toggleAttendee(\''
          + role + '\',this)">' + escapeHtml(roleName(role))
          + (selected ? '<span aria-hidden="true">✓</span>' : '') + '</button>';
      }).join('') + '</div></div>';
  }

  function renderConcernedPicker(event) {
    var selectedRoles = Array.isArray(event.concernedRoles)
      ? event.concernedRoles : ['fondateur', 'gerant', 'rga', 'fallou'];
    return '<div class="calendar-invite"><div><div class="calendar-section-label">Rôles concernés par les rappels</div>'
      + '<div class="calendar-editor-note">Les rappels sont indépendants des invitations. Le Gérant ne reçoit pas de rappel d’événement.</div>'
      + '</div>'
      + '<div class="calendar-person-chips" role="group" aria-label="Rôles concernés par les rappels">'
      + ['fondateur', 'gerant', 'rga', 'fallou'].map(function(role) {
        var selected = role !== 'gerant' && selectedRoles.indexOf(role) >= 0;
        return '<button type="button" class="calendar-person-chip' + (selected ? ' is-selected' : '') + '"'
          + ' aria-pressed="' + (selected ? 'true' : 'false') + '"'
          + (role === 'gerant' ? ' disabled title="Rappels indisponibles pour le Gérant"' : '')
          + ' onclick="BoanCalendar.toggleConcerned(\'' + role + '\',this)">' + escapeHtml(roleName(role))
          + (selected ? '<span aria-hidden="true">✓</span>' : '') + '</button>';
      }).join('') + '</div></div>';
  }

  function renderMeetingLink(event) {
    return event.meetUrl
      ? '<a class="calendar-meet-link" href="' + escapeHtml(event.meetUrl)
        + '" target="_blank" rel="noopener noreferrer"><span class="calendar-meet-icon" aria-hidden="true">↗</span>'
        + '<span><strong>Rejoindre la réunion</strong><small>Google Meet</small></span></a>' : '';
  }

  function renderResponse(event) {
    var attendees = Array.isArray(event.attendees) ? event.attendees : [];
    var selectedRole = normalizeRole(root.S && root.S.user);
    if (event._new || selectedRole === normalizeRole(event.creatorRole)
      || attendees.indexOf(selectedRole) < 0 || eventIsCancelled(event)) return '';
    var responses = event.responses && typeof event.responses === 'object' ? event.responses : {};
    var selectedResponse = event._pendingResponse || responses[selectedRole] || '';
    return '<div class="calendar-rsvp"><span class="calendar-rsvp-prompt" role="status">'
      + (event._pendingResponse ? 'Enregistrement…' : selectedResponse === 'confirmed' ? 'Disponibilité confirmée' : selectedResponse === 'tentative'
        ? 'Réponse provisoire enregistrée' : selectedResponse === 'unavailable'
          ? 'Indisponibilité enregistrée' : 'Serez-vous disponible ?') + '</span><div class="calendar-rsvp-actions">'
      + '<button type="button" class="calendar-rsvp-button' + (selectedResponse === 'confirmed' ? ' is-active' : '') + '"'
      + ' aria-pressed="' + (selectedResponse === 'confirmed' ? 'true' : 'false') + '"'
      + ' onclick="BoanCalendar.respond(\'confirmed\')"'
      + (state.busy || state.writeBlocked ? ' disabled' : '') + '>Disponible</button>'
      + '<button type="button" class="calendar-rsvp-button' + (selectedResponse === 'tentative' ? ' is-active' : '') + '"'
      + ' aria-pressed="' + (selectedResponse === 'tentative' ? 'true' : 'false') + '"'
      + ' onclick="BoanCalendar.respond(\'tentative\')"'
      + (state.busy || state.writeBlocked ? ' disabled' : '') + '>Peut-être</button>'
      + '<button type="button" class="calendar-rsvp-button' + (selectedResponse === 'unavailable' ? ' is-active' : '') + '"'
      + ' aria-pressed="' + (selectedResponse === 'unavailable' ? 'true' : 'false') + '"'
      + ' onclick="BoanCalendar.respond(\'unavailable\')"'
      + (state.busy || state.writeBlocked ? ' disabled' : '') + '>Indisponible</button></div></div>';
  }

  function renderAttendance(event) {
    var attendees = Array.isArray(event.attendees) ? event.attendees : [];
    if (!attendees.length) return '';
    var responses = event.responses && typeof event.responses === 'object' ? event.responses : {};
    var respondents = attendees.filter(function(role) { return ['fondateur', 'gerant', 'rga', 'fallou'].indexOf(role) >= 0; });
    var confirmed = respondents.filter(function(role) { return responses[role] === 'confirmed'; }).length;
    var tentative = respondents.filter(function(role) { return responses[role] === 'tentative'; }).length;
    var unavailable = respondents.filter(function(role) { return responses[role] === 'unavailable'; }).length;
    var pending = respondents.length - confirmed - tentative - unavailable;
    var summary = confirmed + ' confirmé' + (confirmed === 1 ? '' : 's') + ' · '
      + pending + ' en attente' + (tentative ? ' · ' + tentative + ' provisoire' + (tentative === 1 ? '' : 's') : '')
      + (unavailable ? ' · ' + unavailable + ' indisponible' + (unavailable === 1 ? '' : 's') : '');
    var rows = '';
    if (event.creatorRole) {
      rows += '<div class="calendar-person-row"><span class="calendar-person-dot">'
        + escapeHtml(roleName(event.creatorRole).slice(0, 1)) + '</span><span class="calendar-person-name">'
        + escapeHtml(roleName(event.creatorRole)) + '</span><span class="calendar-attendee-status is-organizer">Organisateur</span></div>';
    }
    rows += attendees.map(function(role) {
      var response = responses[role];
      var external = respondents.indexOf(role) < 0;
      var status = external ? 'Participant externe' : response === 'confirmed' ? 'Confirmé' : response === 'tentative' ? 'Provisoire'
        : response === 'unavailable' ? 'Indisponible' : 'En attente';
      var statusClass = response === 'confirmed' ? 'is-confirmed' : response === 'unavailable' ? 'is-unavailable' : 'is-pending';
      return '<div class="calendar-person-row"><span class="calendar-person-dot">'
        + escapeHtml(roleName(role).slice(0, 1)) + '</span><span class="calendar-person-name">'
        + escapeHtml(roleName(role)) + '</span><span class="calendar-attendee-status ' + statusClass + '">'
        + escapeHtml(status) + '</span></div>';
    }).join('');
    return '<section class="calendar-attendance" aria-label="Participants et présences">'
      + '<div class="calendar-attendance-header"><div class="calendar-section-label">Présences</div>'
      + '<span class="calendar-attendance-summary">' + escapeHtml(summary) + '</span></div>'
      + '<div class="calendar-attendee-list">' + rows + '</div></section>';
  }

  function period() {
    var cursor = state.cursor;
    if (state.view === 'Jour') return { from: cursor, to: cursor };
    if (state.view === 'Mois') {
      var first = cursor.slice(0, 7) + '-01';
      var start = monday(first);
      return { from: start, to: addDays(start, 41) };
    }
    var weekStart = monday(cursor);
    var count = state.view === 'Semaine de travail' ? 5 : 7;
    return { from: weekStart, to: addDays(weekStart, count - 1) };
  }

  function post(payload) {
    var session = root.S || {};
    if (!session.sessionToken) return Promise.reject(new Error('Session expirée. Reconnectez-vous.'));
    return fetch('/api/calendrier', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Token': session.sessionToken
      },
      body: JSON.stringify(Object.assign({}, payload, { actorRole: session.user }))
    }).then(function(response) {
      return response.json().then(function(data) {
        if (!response.ok || !data || !data.ok) {
          var error = new Error(data && data.error || 'Opération calendrier impossible.');
          error.status = response.status;
          error.data = data || {};
          throw error;
        }
        return data;
      });
    });
  }

  function load() {
    var dates = period();
    var sequence = ++loadSequence;
    var session = root.S;
    var selected = normalizeRole(session && session.user);
    var token = session && session.sessionToken;
    if (state.role && state.role !== selected) {
      state.events = [];
      state.editor = null;
      state.role = '';
    }
    function current() {
      return sequence === loadSequence && root.S === session
        && normalizeRole(session && session.user) === selected
        && session && session.sessionToken === token;
    }
    state.loading = true;
    state.error = '';
    render();
    return post({ action: 'list', from: dates.from, to: dates.to })
      .then(function(data) {
        if (!current()) return;
        state.events = data.events || [];
        state.role = data.role || '';
        state.writeBlocked = !!data.writeBlocked;
        state.warning = data.warning || '';
        state.uncertain = data.uncertain || null;
      })
      .catch(function(error) {
        if (!current()) return;
        state.error = error.message || 'Impossible de charger le calendrier.';
      })
      .then(function() {
        if (!current()) return;
        state.loading = false;
        render();
      });
  }

  function visibleEvents(date) {
    return state.events.filter(function(event) {
      return event.date === date && (!state.filter || event.category === state.filter);
    }).sort(function(a, b) { return a.start.localeCompare(b.start) || a.title.localeCompare(b.title); });
  }

  function eventIsCancelled(event) {
    return !!(event.cancelled || event.seriesCancelled);
  }

  function needsRsvp(event) {
    var role = normalizeRole(root.S && root.S.user);
    return !eventIsCancelled(event) && role !== normalizeRole(event.creatorRole)
      && Array.isArray(event.attendees) && event.attendees.indexOf(role) >= 0
      && !(event.responses && event.responses[role]);
  }

  function endMinutes(event) {
    return event.end === '00:00' ? 1440 : Number(event.end.slice(0, 2)) * 60 + Number(event.end.slice(3));
  }

  function recurrenceLabel(event) {
    return {
      weekly: 'Chaque semaine',
      'weekly-2': 'Toutes les 2 semaines',
      'weekly-3': 'Toutes les 3 semaines',
      monthly: 'Chaque mois'
    }[event.parentRecurrence || event.recurrence] || 'Répété';
  }

  function eventChip(event, index, mode) {
    var cancelled = eventIsCancelled(event);
    var repeated = event.recurring ? ' · ' + recurrenceLabel(event) : '';
    var rsvpMarker = needsRsvp(event)
      ? '<span class="calendar-rsvp-dot" title="À confirmer" aria-label="Présence à confirmer"></span>' : '';
    var status = cancelled ? ' · Annulé' : '';
    var label = event.start + ' ' + event.title + repeated + status
      + (rsvpMarker ? ' · Présence à confirmer' : '');
    var classes = 'calendar-event' + (cancelled ? ' is-cancelled' : '');
    if (mode === 'month') {
      return '<button type="button" class="' + classes + '" style="--event-color:' + categories[event.category] + '"'
        + ' title="' + escapeHtml(label) + '" onclick="event.stopPropagation();BoanCalendar.open(' + index + ');return false">'
        + '<span>' + escapeHtml(event.start) + '</span> ' + escapeHtml(event.title)
        + (event.recurring ? ' ↻' : '') + rsvpMarker + (cancelled ? ' <span>Annulé</span>' : '') + '</button>';
    }
    var startMinutes = Number(event.start.slice(0, 2)) * 60 + Number(event.start.slice(3));
    var end = endMinutes(event);
    var top = Math.min(startMinutes * 0.8, 1152 - 22);
    var height = Math.min(Math.max(22, (end - startMinutes) * 0.8), 1152 - top);
    return '<button type="button" class="' + classes + ' calendar-event-positioned"'
      + ' style="--event-color:' + categories[event.category] + ';top:' + top + 'px;height:' + height + 'px"'
      + ' title="' + escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '"'
      + ' onclick="event.stopPropagation();BoanCalendar.open(' + index + ');return false">'
      + escapeHtml(event.start + '–' + event.end) + '<br>' + escapeHtml(event.title)
      + (event.recurring ? ' ↻' : '') + rsvpMarker + (cancelled ? '<br>Annulé' : '') + '</button>';
  }

  function eventIndex(event) {
    return state.events.indexOf(event);
  }

  function renderMonth() {
    var dates = period();
    var html = '<div class="calendar-grid calendar-month-grid">';
    for (var i = 0; i < 7; i++) {
      var headingDate = addDays(dates.from, i);
      html += '<div class="calendar-heading"><span class="calendar-heading-long">'
        + escapeHtml(formatDate(headingDate, { weekday: 'long' })) + '</span><span class="calendar-heading-short">'
        + escapeHtml(formatDate(headingDate, { weekday: 'short' }).replace(/\.$/, '')) + '</span></div>';
    }
    for (var d = 0; d < 42; d++) {
      var day = addDays(dates.from, d);
      var outside = day.slice(0, 7) !== state.cursor.slice(0, 7);
      var today = day === dakarToday();
      var items = visibleEvents(day);
      html += '<div class="calendar-day-cell' + (outside ? ' is-outside' : '') + (today ? ' is-today' : '')
        + '" onclick="BoanCalendar.' + (items.length ? 'openDay(\'' + day + '\')' : 'newAt(\'' + day + '\',9)')
        + '"><span class="calendar-day-number">'
        + escapeHtml(formatDate(day, { day: 'numeric' })) + '</span>';
      items.forEach(function(event) { html += eventChip(event, eventIndex(event), 'month'); });
      if (items.length) {
        html += '<span class="calendar-day-indicators" aria-hidden="true">'
          + items.slice(0, 3).map(function(event) {
            return '<span class="calendar-day-indicator" style="--event-color:'
              + (categories[event.category] || '#88aa88') + '"></span>';
          }).join('') + (items.length > 3 ? '<span class="calendar-day-more">+' + (items.length - 3) + '</span>' : '')
          + '</span>';
      }
      html += '</div>';
    }
    return html + '</div>';
  }

  function eventEndTime(event) {
    return Date.parse(event.date + 'T' + event.end + ':00Z') + (event.end === '00:00' ? 86400000 : 0);
  }

  function renderMobileAgenda(now) {
    var dates = period();
    var groups = '';
    for (var day = dates.from; day <= dates.to; day = addDays(day, 1)) {
      var items = visibleEvents(day).filter(function(event) { return eventEndTime(event) > now; });
      if (!items.length) continue;
      groups += '<div class="calendar-agenda-day"><h3>'
        + escapeHtml(formatDate(day, { weekday: 'long', day: 'numeric', month: 'long' })) + '</h3>'
        + items.map(function(event) {
          var cancelled = eventIsCancelled(event);
          return '<button type="button" class="calendar-agenda-event' + (cancelled ? ' is-cancelled' : '')
            + '" style="--event-color:' + (categories[event.category] || '#88aa88') + '"'
            + ' onclick="BoanCalendar.open(' + eventIndex(event) + ')">'
            + '<span class="calendar-agenda-time">' + escapeHtml(event.start) + '<small>'
            + escapeHtml(event.end) + '</small></span><span class="calendar-agenda-details"><strong>'
            + escapeHtml(event.title) + '</strong><small>' + escapeHtml(event.category)
            + (event.recurring ? ' · ' + recurrenceLabel(event) : '') + (cancelled ? ' · Annulé' : '')
            + (needsRsvp(event) ? ' · Présence à confirmer' : '')
            + '</small></span><span class="calendar-agenda-arrow" aria-hidden="true">›</span></button>';
        }).join('') + '</div>';
    }
    return '<section class="calendar-mobile-agenda" aria-label="Événements affichés">'
      + '<div class="calendar-mobile-agenda-header"><h2>À l’agenda</h2><span>Événements affichés</span></div>'
      + (groups || '<p class="calendar-agenda-empty">'
        + (state.loading ? 'Chargement des événements…' : state.error
          ? 'Les événements ne sont pas disponibles.' : 'Aucun événement à venir pour cette période.')
        + '</p>') + '</section>';
  }

  function scheduleAgendaRefresh(now) {
    clearTimeout(agendaTimer);
    agendaTimer = null;
    if (state.view === 'Jour') return;
    var dates = period();
    var nextEnd = Infinity;
    state.events.forEach(function(event) {
      if (event.date < dates.from || event.date > dates.to || (state.filter && event.category !== state.filter)) return;
      var end = eventEndTime(event);
      if (end > now && end < nextEnd) nextEnd = end;
    });
    if (nextEnd === Infinity) return;
    agendaTimer = setTimeout(function() {
      agendaTimer = null;
      var section = document.querySelector('#calendar-content .calendar-mobile-agenda');
      if (!section) return;
      var currentTime = Date.now();
      section.outerHTML = renderMobileAgenda(currentTime);
      scheduleAgendaRefresh(currentTime);
    }, Math.min(Math.max(0, nextEnd - Date.now()), 2147483647));
  }

  function renderTimeGrid() {
    var dates = period();
    var count = state.view === 'Jour' ? 1 : state.view === 'Semaine de travail' ? 5 : 7;
    var days = [];
    for (var i = 0; i < count; i++) days.push(addDays(dates.from, i));
    var html = '<div class="calendar-grid calendar-time-grid' + (count === 1 ? ' is-day' : '')
      + '" style="--day-count:' + count + '"><div class="calendar-heading"></div>';
    days.forEach(function(day) {
      var isToday = day === dakarToday();
      var label = formatDate(day, { weekday: 'short', day: 'numeric', month: 'short' })
        + (isToday ? ' · Aujourd’hui' : '');
      html += '<div class="calendar-heading' + (isToday ? ' is-today' : '') + '">'
        + '<span class="calendar-heading-long">' + escapeHtml(label) + '</span>'
        + '<span class="calendar-heading-short" aria-label="' + escapeHtml(label) + '">'
        + escapeHtml(formatDate(day, { weekday: 'short' }).replace(/\.$/, ''))
        + '<strong>' + escapeHtml(formatDate(day, { day: 'numeric' })) + '</strong></span></div>';
    });
    html += '<div class="calendar-hours">';
    for (var hour = 0; hour < 24; hour++) html += '<div class="calendar-hour-label">' + String(hour).padStart(2, '0') + ':00</div>';
    html += '<div class="calendar-hour-label calendar-hour-end">00:00</div></div>';
    days.forEach(function(day) {
      html += '<div class="calendar-time-column" onclick="BoanCalendar.slot(event,\'' + day + '\')">';
      var items = visibleEvents(day);
      var lanes = [];
      var placed = [];
      items.forEach(function(event) {
        var start = Number(event.start.slice(0, 2)) * 60 + Number(event.start.slice(3));
        var end = endMinutes(event);
        var lane = lanes.findIndex(function(laneEnd) { return laneEnd <= start; });
        if (lane < 0) lane = lanes.length;
        lanes[lane] = end;
        placed.push({ event: event, lane: lane });
      });
      placed.forEach(function(item) {
        var event = item.event;
        var total = lanes.length || 1;
        html += eventChip(event, eventIndex(event), 'time').replace(
          'top:', 'left:' + (item.lane * 100 / total) + '%;width:' + (100 / total) + '%;top:'
        );
      });
      html += '</div>';
    });
    return html + '</div>';
  }

  function renderScopeChoices() {
    if (!state.scopeAction) return '';
    return '<div class="calendar-scope" role="group" aria-label="Portée de l’action">'
      + '<strong>Appliquer à :</strong>'
      + '<button type="button" class="btn-sec" onclick="BoanCalendar.applyScope(\'occurrence\')">Cette occurrence</button>'
      + '<button type="button" class="btn-sec" onclick="BoanCalendar.applyScope(\'series\')">Toute la série</button>'
      + '<button type="button" class="btn-sec" onclick="BoanCalendar.cancelScope()">Retour</button></div>';
  }

  function timeSelect(name, value, label) {
    var parts = (value || '09:00').split(':');
    function options(first, last, selected) {
      var html = '';
      for (var i = first; i <= last; i++) {
        var option = String(i).padStart(2, '0');
        html += '<option value="' + option + '"' + (option === selected ? ' selected' : '') + '>' + option + '</option>';
      }
      return html;
    }
    return '<span class="calendar-time-input"><select name="' + name + 'Hour" aria-label="Heure de ' + label + '">'
      + options(0, 23, parts[0])
      + '</select><span aria-hidden="true">:</span>'
      + '<select name="' + name + 'Minute" aria-label="Minute de ' + label + '">'
      + options(0, 59, parts[1]) + '</select></span>';
  }

  function renderCompact(event) {
    var dateLabel = formatDate(event.date, { weekday: 'long', day: 'numeric', month: 'long' });
    var response = renderResponse(event);
    return '<div class="calendar-editor-backdrop calendar-compact-backdrop' + (event._closing ? ' is-closing' : '')
      + '" onclick="if(event.target===this)BoanCalendar.close()"'
      + ' onkeydown="BoanCalendar.dialogKey(event)"><section class="card calendar-editor calendar-compact'
      + (event._closing ? ' is-closing' : '') + '"'
      + ' role="dialog" aria-modal="true" aria-labelledby="calendar-editor-title" onclick="event.stopPropagation()">'
      + '<div class="calendar-editor-header"><div><p class="calendar-compact-date">' + escapeHtml(dateLabel)
      + ' · ' + escapeHtml(event.start + '–' + event.end) + '</p><h2 id="calendar-editor-title">'
      + escapeHtml(event.title) + '</h2><p class="calendar-editor-note">Organisé par '
      + escapeHtml(roleName(event.creatorRole)) + '</p></div>'
      + '<button type="button" class="calendar-editor-close" aria-label="Fermer" onclick="BoanCalendar.close()">×</button></div>'
      + (state.error ? '<div class="al al-r calendar-editor-error" role="alert">' + escapeHtml(state.error) + '</div>' : '')
      + (eventIsCancelled(event) ? '<p class="calendar-compact-note">Événement annulé</p>'
        : response || '<p class="calendar-compact-note">Vous n’êtes pas invité à cet événement.</p>')
      + renderMeetingLink(event) + '</section></div>';
  }

  function renderDayChoice(day) {
    return '<div class="calendar-editor-backdrop calendar-compact-backdrop" onclick="if(event.target===this)BoanCalendar.close()"'
      + ' onkeydown="BoanCalendar.dialogKey(event)"><section class="card calendar-editor calendar-compact"'
      + ' role="dialog" aria-modal="true" aria-labelledby="calendar-editor-title" onclick="event.stopPropagation()">'
      + '<div class="calendar-editor-header"><h2 id="calendar-editor-title">'
      + escapeHtml(formatDate(day, { weekday: 'long', day: 'numeric', month: 'long' }))
      + '</h2><button type="button" class="calendar-editor-close" aria-label="Fermer" onclick="BoanCalendar.close()">×</button></div>'
      + '<div class="calendar-day-choices">' + visibleEvents(day).map(function(item) {
        return '<button type="button" class="calendar-day-choice" onclick="BoanCalendar.open(' + eventIndex(item) + ')">'
          + '<span>' + escapeHtml(item.start) + '</span><strong>' + escapeHtml(item.title) + '</strong>'
          + (eventIsCancelled(item) ? ' <small>Annulé</small>' : '') + '</button>';
      }).join('') + '</div></section></div>';
  }

  function renderEditor() {
    if (!state.editor) return '';
    var event = state.editor;
    if (event._day) return renderDayChoice(event._day);
    if (!event._new && normalizeRole(event.creatorRole) !== normalizeRole(root.S && root.S.user)) return renderCompact(event);
    var create = event._new;
    var canEdit = canEditEvent(event);
    var readOnly = !canEdit && !create && state.role
      && state.role === normalizeRole(root.S && root.S.user);
    return '<div class="calendar-editor-backdrop" onclick="if(event.target===this)BoanCalendar.close()"'
      + ' onkeydown="BoanCalendar.dialogKey(event)">'
      + '<section class="card calendar-editor" role="dialog" aria-modal="true" aria-labelledby="calendar-editor-title"'
      + ' onclick="event.stopPropagation()">'
      + '<div class="calendar-editor-header"><div><h2 id="calendar-editor-title">'
      + (create ? 'Nouvel événement' : canEdit ? 'Modifier l’événement' : 'Détails de l’événement') + '</h2>'
      + (create ? '' : '<p class="calendar-editor-note">Créé par : '
        + escapeHtml(roleName(event.creatorRole)) + '</p>') + '</div>'
      + '<button type="button" class="calendar-editor-close" aria-label="Fermer" onclick="BoanCalendar.close()">×</button></div>'
      + (state.error ? '<div class="al al-r calendar-editor-error" role="alert">' + escapeHtml(state.error) + '</div>' : '')
      + renderResponse(event)
      + (readOnly ? '<p class="calendar-editor-note" role="status">Lecture seule : seul le rôle créateur ou la Direction peut modifier, annuler ou supprimer cet événement.</p>' : '')
      + '<form oninput="BoanCalendar.updateDraft(this)" onchange="BoanCalendar.updateDraft(this)" onsubmit="BoanCalendar.save(event)">'
      + '<fieldset' + (!canEdit ? ' disabled' : '') + '>'
      + '<label>Titre<input name="title" maxlength="120" required value="' + escapeHtml(event.title || '') + '"></label>'
      + '<div class="calendar-form-row"><label>Date<input name="date" type="date" required value="' + escapeHtml(event.date == null ? dakarToday() : event.date) + '"></label>'
      + '<label>Début · heure de Dakar (24 h)' + timeSelect('start', event.start, 'début') + '</label></div>'
      + '<div class="calendar-form-row"><label>Fin · heure de Dakar (24 h)' + timeSelect('end', event.end || '10:00', 'fin') + '</label>'
      + '<label>Catégorie<select name="category">' + Object.keys(categories).map(function(category) {
        return '<option value="' + escapeHtml(category) + '"' + (event.category === category ? ' selected' : '') + '>'
          + escapeHtml(category) + '</option>';
      }).join('') + '</select></label></div>'
      + '<label class="calendar-recurrence">Répétition<select name="recurrence">'
      + [['', 'Ne pas répéter'], ['weekly', 'Chaque semaine'], ['weekly-2', 'Toutes les 2 semaines'],
        ['weekly-3', 'Toutes les 3 semaines'], ['monthly', 'Chaque mois']].map(function(option) {
          return '<option value="' + option[0] + '"' + ((event.recurrence || '') === option[0] ? ' selected' : '')
            + '>' + option[1] + '</option>';
        }).join('') + '</select>'
      + (create ? '' : '<span class="calendar-editor-note">Sans date de fin. En fin de mois, la date s’adapte au dernier jour disponible.'
        + (event.recurring ? ' Pour changer la fréquence, applique la modification à toute la série.' : '') + '</span>') + '</label>'
      + renderParticipantPicker(event)
      + renderConcernedPicker(event)
      + '<label>Lien Google Meet (facultatif)<input name="meetUrl" type="url" maxlength="300"'
      + ' placeholder="https://meet.google.com/…" value="' + escapeHtml(event.meetUrl || '') + '">'
      + (create ? '' : '<span class="calendar-editor-note">Colle le lien de la réunion pour le partager avec les invités.</span>') + '</label>'
      + '</fieldset>' + renderMeetingLink(event) + renderAttendance(event)
      + '<div class="calendar-editor-actions">' + (canEdit ? '<button type="submit" class="btn-pri"'
      + (state.busy || state.writeBlocked ? ' disabled' : '') + '>Enregistrer</button>'
      + (!create ? '<button type="button" class="btn-sec" onclick="BoanCalendar.chooseAction(\'cancel\')"'
        + (state.busy || state.writeBlocked || eventIsCancelled(event) ? ' disabled' : '') + '>'
        + (eventIsCancelled(event) ? 'Annulé' : 'Annuler')
        + '</button><button type="button" class="btn-sec calendar-danger" onclick="BoanCalendar.chooseAction(\'delete\')"'
          + (state.busy || state.writeBlocked ? ' disabled' : '') + '>Supprimer</button>' : '') : '')
      + '<button type="button" class="btn-sec" onclick="BoanCalendar.close()">Fermer</button></div></form>'
      + renderScopeChoices() + '</section></div>';
  }

  function focusEditor() {
    if (!root.document || !root.document.querySelector) return;
    var dialog = root.document.querySelector('.calendar-editor');
    if (!dialog || !dialog.querySelector) return;
    var target = dialog.querySelector('[name="title"]:not(:disabled)')
      || dialog.querySelector('.calendar-editor-close');
    if (target && target.focus) target.focus({ preventScroll: true });
  }

  function focusCalendarToolbar() {
    if (!root.document || !root.document.querySelector) return;
    var button = root.document.querySelector('.calendar-toolbar > .btn-pri');
    if (button && button.focus) button.focus({ preventScroll: true });
  }

  function dialogKey(event) {
    if (!state.editor || !event) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    var dialog = event.currentTarget && event.currentTarget.querySelector
      ? event.currentTarget.querySelector('.calendar-editor') : null;
    if (!dialog || !dialog.querySelectorAll) return;
    var candidates = dialog.querySelectorAll(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
    );
    var focusable = Array.prototype.filter.call(candidates, function(element) {
      return element.offsetParent !== null;
    });
    if (!focusable.length) {
      event.preventDefault();
      return;
    }
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (event.shiftKey && root.document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && root.document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function titleText() {
    if (state.view === 'Jour') return formatDate(state.cursor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    var dates = period();
    if (state.view === 'Mois') return formatDate(state.cursor, { month: 'long', year: 'numeric' });
    return formatDate(dates.from, { day: 'numeric', month: 'short' }) + ' – '
      + formatDate(dates.to, { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function render() {
    var mount = document.getElementById('calendar-content');
    if (!mount) return;
    var focused = document.activeElement;
    var focusedName = focused && focused.name && mount.contains(focused) ? focused.name : '';
    var restoreEditorFocus = !focusedName && focused && focused.closest
      && focused.closest('.calendar-editor') && mount.contains(focused);
    var selectionStart = null, selectionEnd = null;
    if (focusedName) {
      try { selectionStart = focused.selectionStart; selectionEnd = focused.selectionEnd; } catch (error) {}
    }
    var categoryOptions = '<option value="">Toutes les catégories</option>'
      + Object.keys(categories).map(function(category) {
        return '<option value="' + escapeHtml(category) + '"' + (state.filter === category ? ' selected' : '') + '>'
          + escapeHtml(category) + '</option>';
      }).join('');
    var viewButtons = views.map(function(view) {
      return '<button type="button" class="btn-sec' + (state.view === view ? ' calendar-view-on' : '')
        + '" onclick="BoanCalendar.setView(\'' + view + '\')">' + escapeHtml(view) + '</button>';
    }).join('');
    var dates = period();
    var agendaNow = Date.now();
    var grid = state.view === 'Mois' ? renderMonth() : renderTimeGrid();
    mount.innerHTML = '<div class="calendar-app"><div class="calendar-toolbar">' + (state.role !== 'gerant' ? '<button type="button" class="btn-pri" aria-label="Nouvel événement" onclick="BoanCalendar.newAt(\''
      + state.cursor + '\',9)"' + (state.writeBlocked ? ' disabled' : '') + '><span class="calendar-create-long">Nouvel événement</span><span class="calendar-create-short" aria-hidden="true">+ Événement</span></button>'
      : '<span class="calendar-editor-note">Mes invitations</span>')
      + '<div class="calendar-navigation"><h1>' + escapeHtml(titleText()) + '</h1>'
      + '<div class="calendar-navigation-controls"><button type="button" class="btn-sec" aria-label="Période précédente"'
      + ' onclick="BoanCalendar.move(-1)">‹</button><button type="button" class="btn-sec" onclick="BoanCalendar.today()">Aujourd’hui</button>'
      + '<button type="button" class="btn-sec" aria-label="Période suivante" onclick="BoanCalendar.move(1)">›</button>'
      + '</div></div><div class="calendar-filters">'
      + '<label class="calendar-category-filter">Catégorie<select onchange="BoanCalendar.filter(this.value)">'
      + categoryOptions + '</select></label><div class="calendar-views">' + viewButtons + '</div></div></div>'
      + '<div data-calendar-push>' + (root.BoanPush ? root.BoanPush.controlHtml() : '') + '</div>'
      + (state.warning ? '<div class="al al-o" role="status">' + escapeHtml(state.warning) + '</div>' : '')
      + (state.error && !state.editor ? '<div class="al al-r" role="alert">' + escapeHtml(state.error)
        + '<button type="button" class="btn-sec" onclick="BoanCalendar.load()">Réessayer</button></div>' : '')
      + (state.writeBlocked && state.uncertain ? '<div class="al al-r" role="alert">Les modifications sont temporairement bloquées. La Direction doit vérifier l’écriture incertaine dans la feuille « Calendrier » avant de débloquer.</div>'
        + (state.uncertain && state.role === 'fondateur' ? '<div class="card"><strong>Vérification requise</strong><p>Vérifiez dans Google Sheets les identifiants concernés (' + escapeHtml(state.uncertain.reference || 'Calendrier') + ') avant tout déblocage. La demande est conservée jusqu’à cette vérification.</p>'
          + '<button type="button" class="btn-sec" onclick="BoanCalendar.resolve()">J’ai vérifié la feuille et débloquer</button></div>' : '')
        : state.uncertain && state.role === 'fondateur' ? '<div class="card"><strong>Vérification requise</strong><p>Vérifiez dans Google Sheets les identifiants concernés (' + escapeHtml(state.uncertain.reference || 'Calendrier') + ') avant tout déblocage. La demande est conservée jusqu’à cette vérification.</p>'
          + '<button type="button" class="btn-sec" onclick="BoanCalendar.resolve()">J’ai vérifié la feuille et débloquer</button></div>' : '')
      + (state.loading ? '<div class="calendar-loading" role="status">Chargement du calendrier…</div>' : '')
      + '<div class="calendar-scroll" aria-label="Calendrier ' + escapeHtml(titleText()) + '">' + grid + '</div>'
      + (state.view !== 'Jour' ? renderMobileAgenda(agendaNow) : '')
      + renderEditor() + '<p class="calendar-timezone">Horaires affichés en heure de Dakar (Africa/Dakar).</p></div>';
    scheduleAgendaRefresh(agendaNow);
    if (focusedName) {
      var restored = mount.querySelector('.calendar-editor [name="' + focusedName + '"]');
      if (restored) {
        restored.focus({ preventScroll: true });
        if (selectionStart !== null && restored.setSelectionRange) {
          try { restored.setSelectionRange(selectionStart, selectionEnd); } catch (error) {}
        }
      }
    } else if (restoreEditorFocus && state.editor) focusEditor();
    syncModalOpen();
  }

  function syncModalOpen() {
    var open = !!state.editor;
    if (open === modalOpen) return;
    modalOpen = open;
    if (typeof root.r === 'function') root.r();
  }

  function freshEvent() {
    return {
      _new: true,
      creatorRole: state.role,
      title: '',
      date: state.cursor,
      start: '09:00',
      end: '10:00',
      category: 'Réunion',
      recurrence: '',
      attendees: [],
      concernedRoles: [state.role],
      responses: {},
      meetUrl: ''
    };
  }

  function newAt(date, hour) {
    if (state.writeBlocked || !state.role || state.role === 'gerant'
      || state.role !== normalizeRole(root.S && root.S.user)) return;
    var h = hour == null ? 9 : Number(hour);
    if (!Number.isFinite(h)) h = 9;
    h = Math.max(0, Math.min(23, Math.floor(h)));
    state.editor = Object.assign(freshEvent(), {
      date: date || state.cursor,
      start: String(h).padStart(2, '0') + ':00',
      end: String((h + 1) % 24).padStart(2, '0') + ':00'
    });
    state.scopeAction = '';
    render();
    focusEditor();
  }

  function open(index) {
    var event = state.events[index];
    if (!event) return;
    state.editor = Object.assign({}, event, {
      _initialDate: event.date,
      recurrence: event.parentRecurrence || event.recurrence || ''
    });
    state.scopeAction = '';
    render();
    focusEditor();
  }

  function openDay(day) {
    var items = visibleEvents(day);
    if (items.length === 1) {
      open(eventIndex(items[0]));
    } else if (items.length > 1) {
      state.editor = { _day: day };
      state.scopeAction = '';
      render();
      focusEditor();
    }
  }

  function close() {
    state.editor = null;
    state.scopeAction = '';
    render();
    focusCalendarToolbar();
  }

  function updateDraft(form) {
    if (!state.editor) return;
    var values = new FormData(form);
    var current = state.editor;
    current.title = values.get('title');
    current.date = values.get('date');
    current.start = values.get('startHour') + ':' + values.get('startMinute');
    current.end = values.get('endHour') + ':' + values.get('endMinute');
    current.category = values.get('category');
    current.recurrence = values.get('recurrence') || '';
    current.meetUrl = values.get('meetUrl') || '';
  }

  function toggleAttendee(role, button) {
    var event = state.editor;
    if (!canEditEvent(event) || inviteableRoles(event).indexOf(role) < 0) return;
    var attendees = Array.isArray(event.attendees) ? event.attendees.slice() : [];
    var index = attendees.indexOf(role);
    if (index >= 0) attendees.splice(index, 1);
    else attendees.push(role);
    event.attendees = attendees;
    var selected = attendees.indexOf(role) >= 0;
    if (button) {
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      button.innerHTML = escapeHtml(roleName(role)) + (selected ? '<span aria-hidden="true">✓</span>' : '');
    } else render();
  }

  function toggleConcerned(role, button) {
    var event = state.editor;
    if (!canEditEvent(event) || ['fondateur', 'rga', 'fallou'].indexOf(role) < 0) return;
    var roles = Array.isArray(event.concernedRoles) ? event.concernedRoles.slice() : ['fondateur', 'gerant', 'rga', 'fallou'];
    var index = roles.indexOf(role);
    if (index >= 0) roles.splice(index, 1);
    else roles.push(role);
    event.concernedRoles = roles;
    if (button) {
      var selected = roles.indexOf(role) >= 0;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      button.innerHTML = escapeHtml(roleName(role)) + (selected ? '<span aria-hidden="true">✓</span>' : '');
    } else render();
  }

  function save(formEvent) {
    formEvent.preventDefault();
    if (state.busy || !canEditEvent(state.editor)) return;
    updateDraft(formEvent.currentTarget);
    var current = state.editor;
    if (current._new) {
      requestAction('create', 'occurrence', false, false);
      return;
    }
    if (!current._new && current.recurring) {
      state.scopeAction = 'update';
      render();
      return;
    }
    requestAction('update', 'occurrence', false, false);
  }

  function chooseAction(action) {
    if (state.busy || !canEditEvent(state.editor)) return;
    if (action === 'delete' && !window.confirm('Supprimer cet événement ? Cette action est définitive.')) return;
    if (state.editor.recurring) {
      state.scopeAction = action;
      render();
    } else {
      applyScope('occurrence', action);
    }
  }

  function applyScope(scope, overrideAction) {
    var event = state.editor;
    if (!canEditEvent(event)) return;
    var action = overrideAction || state.scopeAction;
    if (!action) return;
    if (action === 'update' && scope === 'occurrence' && event.recurring
      && event.parentRecurrence && event.recurrence !== event.parentRecurrence) {
      state.error = 'Pour modifier la fréquence, choisis « Toute la série ».';
      render();
      return;
    }
    if (action === 'delete' && scope === 'series') {
      requestAction(action, scope, false, false);
      return;
    }
    requestAction(action, scope, false, false);
  }

  function requestAction(action, scope, confirmDelete, confirmExceptionsStay) {
    var event = state.editor;
    if (!canEditEvent(event)) return;
    var payload = { action: action, scope: scope };
    if (event._new && action === 'create') {
      payload.event = {
        title: event.title, date: event.date, start: event.start, end: event.end,
        category: event.category, recurrence: event.recurrence,
        attendees: event.attendees || [], concernedRoles: event.concernedRoles, meetUrl: event.meetUrl || ''
      };
    } else {
      payload.id = event.recurring && scope === 'occurrence' ? event.seriesId || event.id : event.seriesId || event.id;
      payload.expectedVersion = scope === 'series' && event.seriesId
        ? event.parentVersion : event.version;
      if (event.recurring && scope === 'occurrence') payload.occurrenceDate = event.occurrenceDate;
      if (action === 'update') payload.event = {
        title: event.title, date: scope === 'series' && event.parentDate && event.date === event._initialDate
          ? event.parentDate : event.date, start: event.start, end: event.end,
        category: event.category, recurrence: event.recurrence,
        attendees: event.attendees || [], concernedRoles: event.concernedRoles, meetUrl: event.meetUrl || ''
      };
      if (confirmDelete) payload.confirmDelete = true;
      if (confirmExceptionsStay) payload.confirmExceptionsStay = true;
    }
    state.busy = true;
    state.error = '';
    render();
    post(payload).then(function(data) {
      state.busy = false;
      state.editor = null;
      state.scopeAction = '';
      if (root.BoanReminders) root.BoanReminders.refresh(true);
      return load();
    }).catch(function(error) {
      state.busy = false;
      if (error.data && error.data.confirmationRequired === 'deleteSeries' && action === 'delete') {
        var count = Number(error.data.exceptionsCount) || 0;
        var message = 'Supprimer toute la série et ses ' + count
          + ' exception(s), y compris les occurrences modifiées, annulées, supprimées ou déplacées ?';
        if (window.confirm(message)) requestAction(action, scope, true, false);
        else render();
        return;
      }
      if (error.data && error.data.confirmationRequired === 'exceptionsStay' && action === 'update') {
        var affected = Number(error.data.exceptionsCount) || 0;
        var explain = 'La répétition change. ' + affected + ' occurrence(s) modifiée(s), annulée(s) ou supprimée(s) resteront à leurs dates propres. Continuer ?';
        if (window.confirm(explain)) requestAction(action, scope, false, true);
        else render();
        return;
      }
      state.error = error.message || 'Opération calendrier impossible.';
      if (error.status === 503 && /écriture à vérifier|verrou/i.test(state.error)) state.writeBlocked = true;
      render();
    });
  }

  function respond(response) {
    var event = state.editor;
    var role = normalizeRole(root.S && root.S.user);
    if (state.busy || state.writeBlocked || !event || event._new
      || ['confirmed', 'tentative', 'unavailable'].indexOf(response) < 0
      || !Array.isArray(event.attendees) || event.attendees.indexOf(role) < 0
      || role === normalizeRole(event.creatorRole) || eventIsCancelled(event)) return;
    var payload = {
      action: 'rsvp',
      scope: 'occurrence',
      id: event.seriesId || event.id,
      expectedVersion: event.version,
      response: response
    };
    if (event.recurring) payload.occurrenceDate = event.occurrenceDate;
    state.busy = true;
    state.error = '';
    event._pendingResponse = response;
    render();
    focusEditor();
    post(payload).then(function(data) {
      delete event._pendingResponse;
      function sameOccurrence(item) {
        return item && item.id === event.id
          && (!event.recurring || item.occurrenceDate === event.occurrenceDate);
      }
      function applyResponse(item) {
        if (sameOccurrence(item) && item.version <= data.event.version) {
          item.responses = Object.assign({}, data.event.responses);
          item.version = data.event.version;
        }
      }
      state.events.forEach(applyResponse);
      applyResponse(state.editor);
      if (state.editor === event) {
        event._closing = true;
        render();
        var reducedMotion = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
        setTimeout(function() {
          state.busy = false;
          if (state.editor === event) close();
          load();
        }, reducedMotion ? 0 : 400);
      } else {
        state.busy = false;
        return load();
      }
    }).catch(function(error) {
      state.busy = false;
      delete event._pendingResponse;
      state.error = error.message || 'Réponse de présence impossible à enregistrer.';
      if (error.status === 503 && /écriture à vérifier|verrou/i.test(state.error)) state.writeBlocked = true;
      render();
    });
  }

  function setView(view) {
    if (views.indexOf(view) < 0) return;
    state.view = view;
    load();
  }

  function move(direction) {
    if (state.view === 'Mois') {
      var parts = state.cursor.split('-').map(Number);
      var month = new Date(Date.UTC(parts[0], parts[1] - 1 + direction, 1, 12));
      state.cursor = iso(month);
    } else {
      state.cursor = addDays(state.cursor, direction * (state.view === 'Jour' ? 1 : 7));
    }
    load();
  }

  function today() {
    state.cursor = dakarToday();
    load();
  }

  function filter(value) {
    state.filter = value;
    render();
  }

  function slot(event, date) {
    var rect = event.currentTarget.getBoundingClientRect();
    newAt(date, Math.floor((event.clientY - rect.top) / 48));
  }

  function resolve() {
    if (!state.uncertain || state.role !== 'fondateur') return;
    if (!window.confirm('Assurez-vous d’avoir vérifié dans la feuille Calendrier les lignes et identifiants indiqués avant de débloquer les écritures.')) return;
    state.busy = true;
    render();
    post({
      action: 'resolveUncertain',
      confirmationId: state.uncertain.confirmationId,
      confirmedSheetReview: true
    }).then(function() {
      state.busy = false;
      state.uncertain = null;
      state.writeBlocked = false;
      return load();
    }).catch(function(error) {
      state.busy = false;
      state.error = error.message || 'Déblocage impossible.';
      render();
    });
  }

  function enter() {
    state.cursor = dakarToday();
    state.events = [];
    state.editor = null;
    state.error = '';
    state.role = '';
    state.warning = '';
    state.uncertain = null;
    state.writeBlocked = true;
    load();
  }

  function openReminder(item) {
    if (!item || !root.S || !root.USERS[root.S.user]
      || root.USERS[root.S.user].tabs.indexOf('calendrier') < 0) return;
    root.chTab('calendrier');
    state.cursor = item.date;
    state.view = 'Jour';
    load().then(function() {
      if (!root.S || root.S.tab !== 'calendrier') return;
      var index = state.events.findIndex(function(event) {
        return (event.seriesId || event.id) === (item.seriesId || item.id)
          && (!event.recurring || event.occurrenceDate === item.occurrenceDate);
      });
      if (!state.error && index >= 0 && !eventIsCancelled(state.events[index])) open(index);
      else { state.error = 'Événement indisponible ou modifié. Actualisez le calendrier.'; render(); }
    });
  }

  root.BoanCalendar = {
    applyScope: applyScope,
    cancelScope: function() { state.scopeAction = ''; render(); },
    chooseAction: chooseAction,
    close: close,
    dialogKey: dialogKey,
    enter: enter,
    isEditorOpen: function() { return !!state.editor; },
    filter: filter,
    load: load,
    move: move,
    newAt: newAt,
    open: open,
    openReminder: openReminder,
    openDay: openDay,
    resolve: resolve,
    save: save,
    setView: setView,
    slot: slot,
    today: today,
    toggleAttendee: toggleAttendee,
    toggleConcerned: toggleConcerned,
    updateDraft: updateDraft,
    respond: respond
  };
})(window);
