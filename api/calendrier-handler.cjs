'use strict';

const { createHmac, createSign, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const idempotency = require('./parcours-idempotency.cjs');
const core = require('./calendrier-core.cjs');
const parcours = require('../services/gerant-parcours.js');
const projection = require('./parcours-projection.cjs');
const quarantine = require('./parcours-quarantine.cjs');

const SHEET = 'Calendrier';
const LEGACY_HEADERS = core.HEADERS.slice(0, 15);
const PREVIOUS_HEADERS = core.HEADERS.slice(0, 18);
const LOCK_TTL_SECONDS = 120;

function createHandler(dependencies) {
  const deps = dependencies || {};
  const env = deps.env || process.env;
  const request = deps.fetch || fetch;
  const now = deps.now || function() { return new Date(); };
  const makeId = deps.randomUUID || randomUUID;
  const storeFactory = deps.createStore || idempotency.createIdempotencyStore;
  let tokenCache = null;

  async function googleToken() {
    if (tokenCache && tokenCache.expires > Date.now() + 30000) return tokenCache.value;
    const privateKey = String(env.SA_PRIVATE_KEY || '').replace(/\\n/g, '\n');
    const email = String(env.SA_CLIENT_EMAIL || '');
    if (!privateKey || !email) throw new Error('Accès Google Sheets non configuré');
    const issued = Math.floor(Date.now() / 1000);
    const b64 = function(value) {
      return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    };
    const header = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = b64(JSON.stringify({
      iss: email,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: 'https://oauth2.googleapis.com/token',
      exp: issued + 3600,
      iat: issued
    }));
    const signer = createSign('RSA-SHA256');
    signer.update(header + '.' + payload);
    const assertion = header + '.' + payload + '.'
      + signer.sign(privateKey, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    const response = await request('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion='
        + encodeURIComponent(assertion)
    });
    const data = await response.json();
    if (!response.ok || !data || !data.access_token) throw new Error('Jeton Google indisponible');
    tokenCache = { value: data.access_token, expires: Date.now() + Number(data.expires_in || 3600) * 1000 };
    return tokenCache.value;
  }

  async function createMissingSheet(token) {
    // Validate test isolation before any request that can modify Sheets.
    createStore();
    const root = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(env.SID_FONDATEUR || '');
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const metadataResponse = await request(root + '?fields=sheets.properties(title)', { headers: headers });
    const metadata = await metadataResponse.json();
    if (!metadataResponse.ok || !metadata || metadata.error || !Array.isArray(metadata.sheets)
      || metadata.sheets.some(function(sheet) { return !sheet.properties || typeof sheet.properties.title !== 'string'; })) {
      throw new Error('Impossible de vérifier les feuilles du classeur Calendrier.');
    }
    if (metadata.sheets.some(function(sheet) { return sheet.properties.title === SHEET; })) return;

    const sheetId = randomInt(1, 2147483647);
    try {
      const response = await request(root + ':batchUpdate', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ requests: [
          { addSheet: { properties: { sheetId: sheetId, title: SHEET } } },
          { updateCells: {
            start: { sheetId: sheetId, rowIndex: 0, columnIndex: 0 },
            rows: [{ values: core.HEADERS.map(function(value) {
              return { userEnteredValue: { stringValue: value } };
            }) }],
            fields: 'userEnteredValue'
          } }
        ] })
      });
      const data = await response.json();
      if (!response.ok || !data || data.error) {
        console.error('[calendrier] création non confirmée', response.status);
      }
    } catch (error) {
      console.error('[calendrier] création non confirmée', error);
    }
    // Another request may have created the sheet, or the response may have been lost.
    // The caller must reread and validate the header before proceeding.
  }

  async function googleRead(initialize) {
    const token = await googleToken();
    const url = 'https://sheets.googleapis.com/v4/spreadsheets/'
      + encodeURIComponent(env.SID_FONDATEUR || '') + '/values/'
      + encodeURIComponent(SHEET) + '!A:S?valueRenderOption=UNFORMATTED_VALUE';
    let response = await request(url, { headers: { Authorization: 'Bearer ' + token } });
    let data = await response.json();
    if (initialize && !response.ok && response.status === 400) {
      await createMissingSheet(token);
      response = await request(url, { headers: { Authorization: 'Bearer ' + token } });
      data = await response.json();
    }
    if (initialize && response.ok && data && Array.isArray(data.values) && data.values.length) {
      const first = data.values[0];
      const legacyLength = [LEGACY_HEADERS, PREVIOUS_HEADERS].find(function(headers) {
        return first.length === headers.length && headers.every(function(header, index) { return first[index] === header; });
      });
      if (legacyLength) {
        if (data.values.slice(1).some(function(row) {
          return row.slice(legacyLength.length).some(function(value) { return value !== '' && value != null; });
        })) throw new Error('Colonnes Calendrier supplémentaires occupées : migration refusée.');
        const start = legacyLength.length === 15 ? 'P' : 'S';
        await googleWrite([{ range: SHEET + '!' + start + '1:S1', values: [core.HEADERS.slice(legacyLength.length)] }]);
        response = await request(url, { headers: { Authorization: 'Bearer ' + token } });
        data = await response.json();
      }
    }
    if (!response.ok || !data || data.error || !Array.isArray(data.values) || !data.values.length
      || data.values[0].length < core.HEADERS.length
      || core.HEADERS.some(function(header, index) { return data.values[0][index] !== header; })) {
      throw new Error('La feuille Calendrier est absente ou son en-tête est invalide');
    }
    const entries = data.values.slice(1).map(function(row, index) {
      return { rowNumber: index + 2, values: row };
    }).filter(function(entry) {
      return Array.isArray(entry.values) && entry.values[0];
    });
    const ids = new Set();
    entries.forEach(function(entry) {
      const id = String(entry.values[0]);
      if (ids.has(id)) throw new Error('Identifiant Calendrier en double : ' + id);
      ids.add(id);
    });
    return entries;
  }

  async function googleWrite(updates) {
    const token = await googleToken();
    const url = 'https://sheets.googleapis.com/v4/spreadsheets/'
      + encodeURIComponent(env.SID_FONDATEUR || '') + '/values:batchUpdate?valueInputOption=RAW';
    const response = await request(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueInputOption: 'RAW', data: updates })
    });
    const data = await response.json();
    if (!response.ok || !data || data.error) throw new Error('Écriture de la feuille Calendrier impossible');
  }

  function verifySession(token) {
    const secret = String(env.SESSION_SECRET || '');
    if (secret.length < 32 || !token) return null;
    try {
      const parts = String(token).split('.');
      if (parts.length !== 2) return null;
      const payload = JSON.parse(Buffer.from(parts[0], 'base64').toString());
      if (!payload || payload.exp < Date.now()) return null;
      const expected = createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');
      const suppliedBuffer = Buffer.from(parts[1]);
      const expectedBuffer = Buffer.from(expected);
      if (suppliedBuffer.length !== expectedBuffer.length
        || !timingSafeEqual(suppliedBuffer, expectedBuffer)) return null;
      const role = core.normalizeRole(payload.role);
      return core.ROLES.indexOf(role) >= 0 ? { role: role } : null;
    } catch (error) {
      return null;
    }
  }

  function createStore() {
    let url;
    let token;
    if (env.CALENDAR_TEST_MODE === '1') {
      const testUrl = String(env.CALENDAR_TEST_REDIS_URL || '');
      const testToken = String(env.CALENDAR_TEST_REDIS_TOKEN || '');
      const testSheet = String(env.CALENDAR_TEST_SPREADSHEET_ID || '');
      const productionSheet = String(env.CALENDAR_PRODUCTION_SPREADSHEET_ID || '');
      const productionUrls = [
        env.CALENDAR_REDIS_REST_URL,
        env.UPSTASH_REDIS_REST_URL,
        env.KV_REST_API_URL
      ].filter(Boolean).map(function(value) { return String(value).replace(/\/+$/, ''); });
      if (!testUrl || !testToken || !testSheet || !productionSheet
        || testSheet === productionSheet || testSheet !== String(env.SID_FONDATEUR || '')
        || productionUrls.indexOf(testUrl.replace(/\/+$/, '')) >= 0
        || testToken === String(env.CALENDAR_REDIS_REST_TOKEN || '')
        || testToken === String(env.UPSTASH_REDIS_REST_TOKEN || '')
        || testToken === String(env.KV_REST_API_TOKEN || '')) {
        throw new Error('Configuration calendrier de test non isolée');
      }
      url = testUrl;
      token = testToken;
    } else {
      const direct = env.CALENDAR_REDIS_REST_URL || env.CALENDAR_REDIS_REST_TOKEN
        || env.UPSTASH_REDIS_REST_URL || env.UPSTASH_REDIS_REST_TOKEN;
      url = direct ? env.CALENDAR_REDIS_REST_URL || env.UPSTASH_REDIS_REST_URL : env.KV_REST_API_URL;
      token = direct ? env.CALENDAR_REDIS_REST_TOKEN || env.UPSTASH_REDIS_REST_TOKEN : env.KV_REST_API_TOKEN;
    }
    return storeFactory({
      url: url,
      token: token,
      fetch: request
    });
  }

  function recordFor(entry) {
    return core.rowToRecord(entry.values);
  }

  function eventById(entries, id) {
    return entries.find(function(entry) { return String(entry.values[0]) === String(id); }) || null;
  }

  function makeRecord(input, id, kind, creatorRole, modifiedAt, version, extras) {
    return Object.assign({
      id: id,
      kind: kind,
      seriesId: '',
      occurrenceDate: '',
      title: input.title,
      date: input.date,
      start: input.start,
      end: input.end,
      category: input.category,
      recurrence: input.recurrence || '',
      attendees: input.attendees || [],
      concernedRoles: input.concernedRoles === undefined ? [] : input.concernedRoles,
      responses: {},
      meetUrl: input.meetUrl || '',
      cancelled: false,
      creatorRole: creatorRole,
      modifiedAt: modifiedAt,
      version: version,
      deleted: false
    }, extras || {});
  }

  function rowUpdate(rowNumber, record) {
    return {
      range: SHEET + '!A' + rowNumber + ':S' + rowNumber,
      values: [record ? core.recordToRow(record) : Array(core.HEADERS.length).fill('')]
    };
  }

  function buildTargetIds(records) {
    return records.map(function(record) { return record.id; });
  }

  function keepResponses(attendees, responses) {
    const retained = {};
    attendees.forEach(function(role) {
      if (responses && responses[role]) retained[role] = responses[role];
    });
    return retained;
  }

  function equalRecord(entry, expected) {
    if (!entry || !expected) return !entry && !expected;
    return JSON.stringify(core.recordToRow(core.rowToRecord(entry.values)))
      === JSON.stringify(core.recordToRow(expected));
  }

  function matchesExpected(entries, expectedById) {
    return Object.keys(expectedById).every(function(id) {
      const actual = eventById(entries, id);
      const expected = expectedById[id];
      return expected === null ? !actual : equalRecord(actual, expected);
    });
  }

  function matchesPrevious(beforeEntries, afterEntries, ids) {
    return ids.every(function(id) {
      const before = eventById(beforeEntries, id);
      const after = eventById(afterEntries, id);
      return (!before && !after) || (before && after
        && JSON.stringify(before.values) === JSON.stringify(after.values));
    });
  }

  function confirmedResult(entries) {
    return { ok: true };
  }

  function errorResponse(res, status, message, extra) {
    return res.status(status).json(Object.assign({ ok: false, error: message }, extra || {}));
  }

  async function withMutationLock(sid, operation) {
    let store;
    try {
      store = createStore();
      const issue = await store.get(uncertainKey(sid));
      if (issue) {
        let parsed;
        try { parsed = JSON.parse(issue); } catch (error) {
          return { status: 503, error: 'Verrou illisible; contactez la Direction avant toute modification.' };
        }
        const activeLock = parsed.status === 'pending' && await store.get(lockKeyFor(sid));
        if (activeLock) return { status: 409, error: 'Une écriture du calendrier est en cours; réessayez après actualisation.' };
        return { status: 503, error: 'Écriture à vérifier : consultez la Direction avant toute nouvelle modification.' };
      }
    } catch (error) {
      return { status: 503, error: 'Verrou Redis indisponible; écriture refusée.' };
    }

    const lockKey = 'boanr:calendar:lock:' + encodeURIComponent(sid);
    const lockRecord = { status: 'pending', eventId: makeId(), row: 'Calendrier' };
    let lock;
    try {
      lock = await store.reserve(lockKey, lockRecord, LOCK_TTL_SECONDS);
    } catch (error) {
      return { status: 503, error: 'Verrou Redis indisponible; écriture refusée.' };
    }
    if (!lock || lock.state !== 'reserved') {
      return { status: 409, error: 'Une écriture du calendrier est déjà en cours; réessayez après actualisation.' };
    }

    let durableMarker;
    try {
      durableMarker = await store.reserve(uncertainKey(sid), {
        status: 'pending',
        eventId: lockRecord.eventId,
        row: 'Calendrier',
        startedAt: now().toISOString()
      }, 0);
    } catch (error) {
      try { await store.release(lockKey, lock.value); } catch (releaseError) {
        console.error('[calendrier] libération du verrou impossible', releaseError);
      }
      return { status: 503, error: 'Verrou Redis indisponible; écriture refusée.' };
    }
    if (!durableMarker || durableMarker.state !== 'reserved') {
      try { await store.release(lockKey, lock.value); } catch (releaseError) {
        console.error('[calendrier] libération du verrou impossible', releaseError);
      }
      return { status: 503, error: 'Écriture à vérifier : consultez la Direction avant toute nouvelle modification.' };
    }

    let outcome;
    try {
      outcome = await operation(store, durableMarker, lockRecord);
    } catch (error) {
      outcome = { status: 500, error: 'Opération calendrier impossible; vérifiez son état avant de réessayer.' };
      console.error('[calendrier] mutation impossible', error);
    }

    if (outcome && outcome.uncertain) {
      const updated = Object.assign({}, durableMarker, {
        status: 'uncertain',
        eventId: lockRecord.eventId,
        row: outcome.reference || 'Calendrier',
        error: outcome.message
      });
      try {
        if (!await store.replace(uncertainKey(sid), durableMarker.value, updated)) {
          outcome = { status: 503, error: 'Écriture à vérifier : verrou conservé; consultez la Direction.' };
        } else {
          outcome = { status: 503, error: 'Écriture incertaine : verrou conservé; la Direction doit vérifier la feuille Calendrier.' };
        }
      } catch (error) {
        outcome = { status: 503, error: 'Écriture à vérifier : verrou conservé; consultez la Direction.' };
      }
    } else {
      try {
        if (!await store.release(uncertainKey(sid), durableMarker.value)) {
          outcome = { status: 503, error: 'Écriture possiblement enregistrée; verrou conservé pour vérification par la Direction.' };
        }
      } catch (error) {
        outcome = { status: 503, error: 'Écriture possiblement enregistrée; verrou conservé pour vérification par la Direction.' };
      }
    }

    try {
      if (!await store.release(lockKey, lock.value)) {
        if (outcome && outcome.ok) outcome = { status: 503, error: 'Écriture enregistrée mais verrou à vérifier par la Direction.' };
      }
    } catch (error) {
      if (outcome && outcome.ok) outcome = { status: 503, error: 'Écriture enregistrée mais verrou à vérifier par la Direction.' };
    }
    return outcome || { status: 500, error: 'Opération calendrier impossible.' };
  }

  function uncertainKey(sid) {
    return 'boanr:calendar:uncertain:' + encodeURIComponent(sid);
  }

  function lockKeyFor(sid) {
    return 'boanr:calendar:lock:' + encodeURIComponent(sid);
  }

  async function resolveUncertain(body, role, sid) {
    if (role !== 'fondateur') return { status: 403, error: 'Action réservée à la Direction.' };
    if (body.confirmedSheetReview !== true || typeof body.confirmationId !== 'string') {
      return { status: 400, error: 'Confirmez la vérification manuelle de la feuille Calendrier.' };
    }
    let store;
    try { store = createStore(); }
    catch (error) { return { status: 503, error: 'Verrou Redis indisponible; déblocage refusé.' }; }
    let current;
    try { current = await store.get(uncertainKey(sid)); }
    catch (error) { return { status: 503, error: 'Verrou Redis indisponible; déblocage refusé.' }; }
    if (!current) return { ok: true, resolved: false };
    let parsed;
    try { parsed = JSON.parse(current); }
    catch (error) { return { status: 503, error: 'Verrou illisible; contactez le support technique.' }; }
    if (parsed.eventId !== body.confirmationId) {
      return { status: 409, error: 'La référence du verrou a changé; actualisez la page.' };
    }
    try {
      if (await store.get(lockKeyFor(sid))) {
        return { status: 409, error: 'Une écriture est encore en cours; attendez sa fin avant le déblocage.' };
      }
      if (!await store.release(uncertainKey(sid), current)) {
        return { status: 503, error: 'Verrou non libéré; contactez le support technique.' };
      }
    } catch (error) {
      return { status: 503, error: 'Verrou Redis indisponible; déblocage refusé.' };
    }
    return { ok: true, resolved: true };
  }

  async function performWrite(sid, beforeEntries, updates, expectedById) {
    try {
      await googleWrite(updates);
    } catch (writeError) {
      let afterFailure;
      try { afterFailure = await googleRead(); }
      catch (readError) {
        return { uncertain: true, reference: Object.keys(expectedById).join(','), message: 'État Google Sheets non vérifiable' };
      }
      if (matchesExpected(afterFailure, expectedById)) return confirmedResult(afterFailure);
      const isOld = matchesPrevious(beforeEntries, afterFailure, Object.keys(expectedById));
      if (isOld) return { status: 502, error: 'Écriture refusée par Google Sheets; aucune modification confirmée.' };
      return { uncertain: true, reference: Object.keys(expectedById).join(','), message: 'Réponse Sheets incertaine' };
    }

    let after;
    try { after = await googleRead(); }
    catch (error) {
      return { uncertain: true, reference: Object.keys(expectedById).join(','), message: 'Relecture Google Sheets impossible' };
    }
    if (!matchesExpected(after, expectedById)) {
      return { uncertain: true, reference: Object.keys(expectedById).join(','), message: 'Valeurs enregistrées différentes de la demande' };
    }
    return confirmedResult(after);
  }

  async function mutate(body, role, sid) {
    return withMutationLock(sid, async function(store, marker) {
      const entries = await googleRead(role !== 'gerant');
      const action = body.action;
      const timestamp = now().toISOString();
      const updates = [];
      const expected = {};

      if (action === 'create') {
        const parsed = core.validateEvent(body.event);
        if (!parsed.ok) return { status: 400, error: parsed.error };
        if (parsed.event.attendees.indexOf(role) >= 0) {
          return { status: 400, error: 'L’organisateur ne peut pas être invité à sa propre réunion.' };
        }
        const id = makeId();
        const record = makeRecord(parsed.event, id, parsed.event.recurrence ? 'series' : 'event',
          role, timestamp, 1);
        const appendAt = entries.reduce(function(max, entry) { return Math.max(max, entry.rowNumber); }, 1) + 1;
        updates.push(rowUpdate(appendAt, record));
        expected[id] = record;
        const result = await performWrite(sid, entries, updates, expected);
        if (result.ok) result.event = Object.assign({}, record, { recurring: !!record.recurrence });
        return result;
      }

      if (!['update', 'cancel', 'delete', 'rsvp'].includes(action)) {
        return { status: 400, error: 'Action calendrier inconnue.' };
      }
      const scope = body.scope;
      if (scope !== 'series' && scope !== 'occurrence') {
        return { status: 400, error: 'Précisez cette occurrence ou toute la série.' };
      }
      if (action === 'rsvp' && scope !== 'occurrence') {
        return { status: 400, error: 'La réponse concerne une seule occurrence.' };
      }

      const target = eventById(entries, body.id);
      if (!target) return { status: 404, error: 'Événement introuvable; actualisez le calendrier.' };
      const selected = recordFor(target);
      const isSeries = selected.kind === 'series';
      const occurrenceDate = body.occurrenceDate;
      const repeatedOccurrence = scope === 'occurrence' && isSeries;
      if (scope === 'series' && !isSeries && selected.kind !== 'event') {
        return { status: 400, error: 'Série invalide.' };
      }
      if (repeatedOccurrence && !core.isDate(occurrenceDate)) {
        return { status: 400, error: 'Date d’occurrence invalide.' };
      }
      if (repeatedOccurrence) {
        const existingException = entries.some(function(entry) {
          const record = recordFor(entry);
          return record.kind === 'exception' && record.seriesId === selected.id
            && record.occurrenceDate === occurrenceDate;
        });
        const scheduled = core.isScheduledOccurrence(selected, occurrenceDate);
        if (!existingException && !scheduled) {
          return { status: 404, error: 'Occurrence introuvable; actualisez le calendrier.' };
        }
      }
      if (!repeatedOccurrence && scope === 'occurrence' && isSeries) {
        return { status: 400, error: 'Date d’occurrence requise.' };
      }

      const exceptionEntry = repeatedOccurrence ? entries.find(function(entry) {
        const record = recordFor(entry);
        return record.kind === 'exception' && record.seriesId === selected.id
          && record.occurrenceDate === occurrenceDate;
      }) : null;
      const current = exceptionEntry ? recordFor(exceptionEntry) : selected;
      if (!core.isVisibleToRole(current, role)) {
        return { status: 403, error: 'Vous n’avez pas accès à cet événement.' };
      }
      if (Number(body.expectedVersion) !== current.version) {
        return { status: 409, error: 'Cet événement a été modifié ailleurs; actualisez avant de continuer.' };
      }
      if (action === 'rsvp') {
        if (!['confirmed', 'tentative', 'unavailable'].includes(body.response)) {
          return { status: 400, error: 'Réponse de présence invalide.' };
        }
        if (!Array.isArray(current.attendees) || current.attendees.indexOf(role) < 0) {
          return { status: 403, error: 'Vous n’êtes pas invité à cette réunion.' };
        }
        if (role === current.creatorRole) {
          return { status: 403, error: 'L’organisateur ne peut pas répondre à sa propre invitation.' };
        }
        if (selected.cancelled || current.cancelled || current.deleted) {
          return { status: 409, error: 'Cette réunion est annulée; la réponse ne peut plus être modifiée.' };
        }
        if (current.responses && current.responses[role] === body.response) {
          return { ok: true, event: current };
        }
        const responses = Object.assign({}, current.responses || {});
        responses[role] = body.response;
        if (repeatedOccurrence) {
          const next = Object.assign({}, current, {
            id: exceptionEntry ? current.id : makeId(),
            kind: 'exception',
            seriesId: selected.id,
            occurrenceDate: occurrenceDate,
            date: exceptionEntry ? current.date : occurrenceDate,
            recurrence: '',
            responses: responses,
            version: current.version + 1,
            modifiedAt: timestamp
          });
          const appendAt = entries.reduce(function(max, entry) { return Math.max(max, entry.rowNumber); }, 1) + 1;
          updates.push(rowUpdate(exceptionEntry ? exceptionEntry.rowNumber : appendAt, next));
          expected[next.id] = next;
        } else {
          const next = Object.assign({}, current, {
            responses: responses,
            version: current.version + 1,
            modifiedAt: timestamp
          });
          updates.push(rowUpdate(target.rowNumber, next));
          expected[next.id] = next;
        }
        const result = await performWrite(sid, entries, updates, expected);
        if (result.ok) result.event = expected[Object.keys(expected)[0]];
        return result;
      }
      if (!core.canAct(role, selected.creatorRole, action)) {
        return { status: 403, error: 'Vous ne disposez pas des droits requis pour cette action.' };
      }

      if (action === 'update') {
        const parsed = core.validateEvent(body.event);
        if (!parsed.ok) return { status: 400, error: parsed.error };
        if (body.event.concernedRoles === undefined) parsed.event.concernedRoles = current.concernedRoles;
        if (parsed.event.attendees.indexOf(selected.creatorRole) >= 0) {
          return { status: 400, error: 'L’organisateur ne peut pas être invité à sa propre réunion.' };
        }
        if (scope === 'series') {
          const related = entries.map(recordFor).filter(function(record) {
            return record && record.kind === 'exception' && record.seriesId === selected.id;
          });
          const concernedChanged = JSON.stringify(parsed.event.concernedRoles) !== JSON.stringify(selected.concernedRoles);
          const attendanceChanged = JSON.stringify(parsed.event.attendees) !== JSON.stringify(selected.attendees || [])
            || parsed.event.meetUrl !== (selected.meetUrl || '');
          if (!parsed.event.recurrence && related.length) {
            return { status: 400, error: 'Cette série possède des exceptions. Conservez la répétition ou supprimez la série avant de la recréer sans répétition.' };
          }
          const scheduleChanged = parsed.event.date !== selected.date || parsed.event.recurrence !== selected.recurrence;
          if (scheduleChanged && related.length && body.confirmExceptionsStay !== true) {
            return { status: 409, error: 'La répétition change : les exceptions resteront à leurs dates propres.',
              exceptionsCount: related.length, confirmationRequired: 'exceptionsStay' };
          }
          const next = Object.assign({}, selected, parsed.event, {
            kind: parsed.event.recurrence ? 'series' : 'event',
            responses: keepResponses(parsed.event.attendees, selected.responses),
            version: selected.version + 1,
            modifiedAt: timestamp
          });
          updates.push(rowUpdate(target.rowNumber, next));
          expected[selected.id] = next;
          if (attendanceChanged || concernedChanged) {
            entries.forEach(function(entry) {
              const record = recordFor(entry);
              if (!record || record.kind !== 'exception' || record.seriesId !== selected.id || record.deleted) return;
              const nextException = Object.assign({}, record, {
                attendees: attendanceChanged ? parsed.event.attendees : record.attendees,
                concernedRoles: concernedChanged ? parsed.event.concernedRoles : record.concernedRoles,
                responses: attendanceChanged ? keepResponses(parsed.event.attendees, record.responses) : record.responses,
                meetUrl: attendanceChanged ? parsed.event.meetUrl : record.meetUrl,
                version: record.version + 1,
                modifiedAt: timestamp
              });
              updates.push(rowUpdate(entry.rowNumber, nextException));
              expected[nextException.id] = nextException;
            });
          }
        } else if (repeatedOccurrence) {
          const nextException = makeRecord(Object.assign({}, parsed.event, {recurrence: ''}), exceptionEntry ? current.id : makeId(),
            'exception', selected.creatorRole, timestamp, current.version + 1, {
              seriesId: selected.id,
              occurrenceDate: occurrenceDate,
              responses: keepResponses(parsed.event.attendees, current.responses)
            });
          const appendAt = entries.reduce(function(max, entry) { return Math.max(max, entry.rowNumber); }, 1) + 1;
          updates.push(rowUpdate(exceptionEntry ? exceptionEntry.rowNumber : appendAt, nextException));
          expected[nextException.id] = nextException;
        } else {
          const next = Object.assign({}, selected, parsed.event, {
            kind: parsed.event.recurrence ? 'series' : 'event',
            responses: keepResponses(parsed.event.attendees, selected.responses),
            version: selected.version + 1,
            modifiedAt: timestamp
          });
          updates.push(rowUpdate(target.rowNumber, next));
          expected[selected.id] = next;
        }
      } else if (action === 'cancel') {
        if (scope === 'series') {
          const next = Object.assign({}, selected, {
            cancelled: true,
            version: selected.version + 1,
            modifiedAt: timestamp
          });
          updates.push(rowUpdate(target.rowNumber, next));
          expected[selected.id] = next;
        } else if (repeatedOccurrence) {
          const next = Object.assign({}, current, {
            id: exceptionEntry ? current.id : makeId(),
            kind: 'exception',
            seriesId: selected.id,
            occurrenceDate: occurrenceDate,
            title: exceptionEntry ? current.title : selected.title,
            date: exceptionEntry ? current.date : occurrenceDate,
            start: exceptionEntry ? current.start : selected.start,
            end: exceptionEntry ? current.end : selected.end,
            category: exceptionEntry ? current.category : selected.category,
            recurrence: '',
            cancelled: true,
            version: current.version + 1,
            modifiedAt: timestamp
          });
          const appendAt = entries.reduce(function(max, entry) { return Math.max(max, entry.rowNumber); }, 1) + 1;
          updates.push(rowUpdate(exceptionEntry ? exceptionEntry.rowNumber : appendAt, next));
          expected[next.id] = next;
        } else {
          const next = Object.assign({}, selected, {
            cancelled: true,
            version: selected.version + 1,
            modifiedAt: timestamp
          });
          updates.push(rowUpdate(target.rowNumber, next));
          expected[selected.id] = next;
        }
      } else if (scope === 'series') {
        const relatedEntries = entries.filter(function(entry) {
          const record = recordFor(entry);
          return record.kind === 'exception' && record.seriesId === selected.id;
        });
        if (body.confirmDelete !== true) {
          return { status: 409, error: 'Confirmez la suppression de la série et de toutes ses exceptions.',
            exceptionsCount: relatedEntries.length, confirmationRequired: 'deleteSeries' };
        }
        [target].concat(relatedEntries).forEach(function(entry) {
          const record = recordFor(entry);
          updates.push(rowUpdate(entry.rowNumber, null));
          expected[record.id] = null;
        });
      } else if (repeatedOccurrence) {
        const tombstone = Object.assign({}, current, {
          id: exceptionEntry ? current.id : makeId(),
          kind: 'exception',
          seriesId: selected.id,
          occurrenceDate: occurrenceDate,
          title: exceptionEntry ? current.title : selected.title,
          date: exceptionEntry ? current.date : occurrenceDate,
          start: exceptionEntry ? current.start : selected.start,
          end: exceptionEntry ? current.end : selected.end,
          category: exceptionEntry ? current.category : selected.category,
          recurrence: '',
          cancelled: false,
          version: current.version + 1,
          modifiedAt: timestamp,
          deleted: true
        });
        const appendAt = entries.reduce(function(max, entry) { return Math.max(max, entry.rowNumber); }, 1) + 1;
        updates.push(rowUpdate(exceptionEntry ? exceptionEntry.rowNumber : appendAt, tombstone));
        expected[tombstone.id] = tombstone;
      } else {
        updates.push(rowUpdate(target.rowNumber, null));
        expected[selected.id] = null;
      }

      const result = await performWrite(sid, entries, updates, expected);
      if (result.ok && action === 'update') result.event = expected[Object.keys(expected)[0]];
      if (result.ok && action === 'delete' && scope === 'series') {
        result.deletedExceptions = Object.keys(expected).length - 1;
      }
      return result;
    });
  }

  async function readReminderEvents(from, to) {
    if (!core.validateRange(from, to)) throw new Error('Période invalide.');
    const entries = await googleRead(false);
    return core.expandEvents(entries.map(recordFor), from, to).filter(function(event) {
      return !event.cancelled && !event.seriesCancelled && !event.deleted;
    });
  }

  async function readManagerCompletion(now) {
    const day = parcours.questionnaireDay(now);
    if (!day) throw new Error('Journée du questionnaire indisponible.');
    const founder = String(env.SID_FONDATEUR || '');
    const manager = env.CALENDAR_TEST_MODE === '1' ? founder : String(env.SID_GERANT || '');
    if (!founder || !manager) throw new Error('Classeurs du parcours non configurés.');
    if (env.CALENDAR_TEST_MODE === '1') createStore();
    const token = await googleToken();
    const headers = {Authorization:'Bearer ' + token};
    async function readRows(sid, sheet, range, allowMissing) {
      const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sid);
      const response = await request(base + '/values/' + encodeURIComponent(sheet) + '!' + range
        + '?valueRenderOption=UNFORMATTED_VALUE', {headers:headers});
      const data = await response.json();
      if (allowMissing && response.status === 400 && data && data.error
        && typeof data.error.message === 'string'
        && /Unable to parse range:\s*'?Parcours_Gerant'?!/i.test(data.error.message)) {
        const metadataResponse = await request(base + '?fields=sheets.properties(title)', {headers:headers});
        const metadata = await metadataResponse.json();
        if (metadataResponse.ok && metadata && !metadata.error && Array.isArray(metadata.sheets)
          && metadata.sheets.every(function(item) {
            return item && item.properties && typeof item.properties.title === 'string';
          }) && !metadata.sheets.some(function(item) { return item.properties.title === sheet; })) {
          return [];
        }
      }
      if (!response.ok || !data || data.error
        || (data.values !== undefined && !Array.isArray(data.values))) {
        throw new Error('Lecture du parcours ou du cycle impossible.');
      }
      return data.values || [];
    }
    const sids = [founder,manager].filter(function(sid, index, all) { return all.indexOf(sid) === index; });
    const cycleRows = await Promise.all(sids.map(function(sid) {
      return readRows(sid,'Config_Cycle','A1:S1',false);
    }));
    const cycles = cycleRows.map(function(rows) {
      const row = rows[0], start = row && projection.normalizeSheetDay(row[0]);
      const number = row && Number(row[18] || 1);
      if (!Array.isArray(row) || !start || !Number.isInteger(number) || number < 1 || number > 999999
        || start > day) throw new Error('Cycle du parcours invalide.');
      return parcours.cycleKey(start,number);
    });
    if (cycles.some(function(cycle) { return cycle !== cycles[0]; })) {
      throw new Error('Classeurs du cycle incohérents.');
    }
    const journal = parcours.readJournal(await readRows(founder,'Parcours_Gerant','A1:E50000',true));
    const relevant=journal.conflicts.filter(function(conflict) {
      return conflict.reason === 'duplicate_id'
        || (conflict.event && conflict.event.cycle === cycles[0] && conflict.event.day === day);
    });
    if (relevant.length) {
      const choices=[];
      const direct=env.UPSTASH_REDIS_REST_URL||env.UPSTASH_REDIS_REST_TOKEN;
      const decisionStore=env.CALENDAR_TEST_MODE==='1'?createStore():idempotency.createIdempotencyStore({
        url:direct?env.UPSTASH_REDIS_REST_URL:env.KV_REST_API_URL,
        token:direct?env.UPSTASH_REDIS_REST_TOKEN:env.KV_REST_API_TOKEN,fetch:request
      });
      for (let index=0;index<relevant.length;index+=20) {
        const found=await quarantine.findDecisions({sid:founder,fetch:request,headers:headers,store:decisionStore},
          relevant.slice(index,index+20).map(function(conflict){return conflict.row;}));
        if (!found.ok) throw new Error('Décisions du parcours impossibles à vérifier.');
        choices.push.apply(choices,found.decisions);
      }
      const reviewed=parcours.verifiedConflictChoices(journal,journal,choices).filter(parcours.isReleasedConflictChoice);
      if (relevant.some(function(conflict) {
        return !reviewed.some(function(choice){return JSON.stringify(choice.copie)===JSON.stringify(conflict.row);});
      })) throw new Error('Journal du parcours incohérent.');
    }
    const entry = journal.days[cycles[0] + '|' + day];
    return !!(entry && entry.status === 'termine');
  }

  async function handler(req, res) {
    if (req.method !== 'POST') return errorResponse(res, 405, 'Méthode non autorisée.');
    const session = verifySession(req.headers['x-session-token']);
    if (!session) return errorResponse(res, 401, 'Session invalide.');
    const body = req.body || {};
    if (typeof body.actorRole !== 'string' || !body.actorRole) {
      return errorResponse(res, 400, 'Rôle du calendrier manquant. Actualisez l’application.');
    }
    const role = core.normalizeRole(body.actorRole);
    if (core.ROLES.indexOf(role) < 0 || (role === 'gerant' && session.role !== 'gerant')
      || (session.role !== 'fondateur' && role !== session.role)) {
      return errorResponse(res, 403, 'Rôle du calendrier non autorisé pour cette session.');
    }
    if (session.role === 'gerant' && !['list', 'rsvp'].includes(body.action)) {
      return errorResponse(res, 403, 'Le Gérant peut uniquement consulter ses invitations et y répondre.');
    }
    const sid = String(env.SID_FONDATEUR || '');
    if (!sid) return errorResponse(res, 503, 'Classeur calendrier non configuré.');
    if (body.action === 'list' || body.action === 'reminders') {
      if (!core.validateRange(body.from, body.to)) return errorResponse(res, 400, 'Période invalide.');
      try {
        const entries = await googleRead(session.role !== 'gerant');
        const records = entries.map(recordFor);
        const expanded = core.expandEvents(records, body.from, body.to);
        if (body.action === 'reminders') {
          return res.status(200).json({ ok: true, events: expanded.filter(function(event) {
            return !event.cancelled && !event.seriesCancelled && !event.deleted
              && core.isVisibleToRole(event, session.role) && event.concernedRoles.indexOf(session.role) >= 0;
          }), timeZone: 'Africa/Dakar' });
        }
        const events = expanded.filter(function(event) { return core.isVisibleToRole(event, role); });
        let writeBlocked = false;
        let warning = '';
        let uncertain = null;
        try {
          const store = createStore();
          const issue = await store.get(uncertainKey(sid));
          if (issue) {
            const parsed = JSON.parse(issue);
            writeBlocked = true;
            const activeLock = parsed.status === 'pending' && await store.get(lockKeyFor(sid));
            if (activeLock) warning = 'Enregistrement du calendrier en cours; attendez avant de réessayer.';
            else {
              warning = 'Écriture à vérifier : la Direction doit contrôler la feuille Calendrier avant déblocage.';
              uncertain = {
                confirmationId: parsed.eventId,
                status: parsed.status,
                reference: parsed.row || 'Calendrier',
                error: parsed.error || ''
              };
            }
          }
        } catch (error) {
          writeBlocked = true;
          warning = 'Verrou Redis indisponible : les écritures sont désactivées.';
        }
        return res.status(200).json({ ok: true, events: events, writeBlocked: writeBlocked, warning: warning, uncertain: uncertain,
          role: role, timeZone: 'Africa/Dakar' });
      } catch (error) {
        console.error('[calendrier] lecture impossible', error);
        return errorResponse(res, 503, error.message || 'Calendrier indisponible.');
      }
    }
    if (body.action === 'resolveUncertain') {
      const result = await resolveUncertain(body, role, sid);
      return res.status(result.status || (result.ok ? 200 : 500)).json(result);
    }
    if (!['create', 'update', 'cancel', 'delete', 'rsvp'].includes(body.action)) {
      return errorResponse(res, 400, 'Action calendrier inconnue.');
    }
    try {
      const result = await mutate(body, role, sid);
      return res.status(result.status || (result.ok ? 200 : 500)).json(result);
    } catch (error) {
      console.error('[calendrier] requête échouée', error);
      return errorResponse(res, 503, 'Calendrier indisponible; aucune réussite ne peut être confirmée.');
    }
  }
  handler.verifySession = verifySession;
  handler.readReminderEvents = readReminderEvents;
  handler.readManagerCompletion = readManagerCompletion;
  return handler;
}

module.exports = { createHandler: createHandler };
