'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../api/calendrier-core.cjs');
const calendarHandler = require('../api/calendrier-handler.cjs');

const secret = 'calendar-test-session-secret-with-more-than-thirty-two-characters';
const fixtureKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  .export({ type: 'pkcs8', format: 'pem' });
const rows = [core.HEADERS.slice()];
const redis = new Map();
let redisUnavailable = false;
let delayNextWrite = null;
let partialNextWrite = false;
let sheetExists = true;
let metadataUnavailable = false;
let valuesUnavailable = false;
let loseCreateResponse = false;
let raceCreate = false;
let rejectCreate = false;
let createCount = 0;
let nextWriteFault = '';

function response(data, status) {
  const code = status || 200;
  return { ok: code >= 200 && code < 300, status: code, json: async function() { return data; } };
}

function createStore() {
  function ready() {
    if (redisUnavailable) throw new Error('test Redis unavailable');
  }
  return {
    get: async function(key) { ready(); return redis.get(key) || null; },
    reserve: async function(key, record, ttl) {
      ready();
      if (redis.has(key)) {
        const existing = redis.get(key);
        let parsed;
        try { parsed = JSON.parse(existing); } catch (error) { parsed = {}; }
        return { state: parsed.eventId === record.eventId ? 'pending' : 'conflict', value: existing };
      }
      const value = JSON.stringify(record);
      redis.set(key, value);
      return { state: 'reserved', value: value, ttl: ttl };
    },
    replace: async function(key, oldValue, record) {
      ready();
      if (redis.get(key) !== oldValue) return false;
      redis.set(key, JSON.stringify(record));
      return true;
    },
    release: async function(key, value) {
      ready();
      if (redis.get(key) !== value) return false;
      return redis.delete(key);
    }
  };
}

async function fakeFetch(url, options) {
  if (String(url).indexOf('oauth2.googleapis.com/token') >= 0) {
    return response({ access_token: 'calendar-test-google-token', expires_in: 3600 });
  }
  if (String(url).indexOf('sheets.googleapis.com') < 0) throw new Error('Unexpected test URL');
  if (String(url).indexOf('?fields=sheets.properties(title)') >= 0) {
    if (metadataUnavailable) return response({ error: 'metadata unavailable' }, 503);
    return response({ sheets: sheetExists ? [{ properties: { title: 'Calendrier' } }] : [] });
  }
  if (String(url).indexOf(':batchUpdate') >= 0 && String(url).indexOf('/values:batchUpdate') < 0) {
    createCount++;
    const requests = JSON.parse(options.body).requests;
    assert.equal(requests.length, 2);
    assert.equal(requests[0].addSheet.properties.title, 'Calendrier');
    assert.equal(requests[1].updateCells.start.sheetId, requests[0].addSheet.properties.sheetId);
    assert.deepEqual(requests[1].updateCells.rows[0].values.map(function(cell) {
      return cell.userEnteredValue.stringValue;
    }), core.HEADERS);
    if (rejectCreate) return response({ error: 'creation refused' }, 403);
    if (raceCreate) {
      raceCreate = false;
      sheetExists = true;
      rows.splice(0, rows.length, core.HEADERS.slice());
    }
    if (sheetExists) return response({ error: 'already exists' }, 400);
    sheetExists = true;
    rows.splice(0, rows.length, core.HEADERS.slice());
    if (loseCreateResponse) {
      loseCreateResponse = false;
      throw new Error('simulated lost create response');
    }
    return response({ replies: [{ addSheet: { properties: { title: 'Calendrier' } } }, {}] });
  }
  if (String(url).indexOf('/values:batchUpdate') >= 0) {
    if (delayNextWrite) {
      const gate = delayNextWrite;
      delayNextWrite = null;
      gate.started();
      await gate.promise;
    }
    const fault = nextWriteFault;
    nextWriteFault = '';
    if (fault === 'rejected') return response({ error: 'write rejected' }, 503);
    const updates = JSON.parse(options.body).data;
    const apply = partialNextWrite ? updates.slice(0, 1) : updates;
    partialNextWrite = false;
    apply.forEach(function(update) {
      if (update.range === 'Calendrier!P1:S1') {
        assert.deepEqual(update.values[0], core.HEADERS.slice(15), 'legacy migration only appends the new header fields');
        rows[0] = rows[0].slice(0, 15).concat(update.values[0]);
        return;
      }
      if (update.range === 'Calendrier!S1:S1') {
        assert.deepEqual(update.values[0], core.HEADERS.slice(18));
        rows[0] = rows[0].slice(0, 18).concat(update.values[0]);
        return;
      }
      const match = update.range.match(/Calendrier!A(\d+):S(\d+)/);
      assert.ok(match, 'Calendar writes target only the dedicated sheet');
      const rowNumber = Number(match[1]);
      rows[rowNumber - 1] = update.values[0].slice();
    });
    if (fault === 'lost-response') throw new Error('simulated lost write response');
    if (fault === 'read-unavailable') valuesUnavailable = true;
    return response({ totalUpdatedRows: apply.length });
  }
  if (String(url).indexOf('/values/') >= 0) {
    if (valuesUnavailable) return response({ error: 'read unavailable' }, 503);
    if (!sheetExists) return response({ error: 'sheet missing' }, 400);
    const values = rows.map(function(row) { return row.slice(); });
    while (values.length > 1 && values[values.length - 1].every(function(cell) { return !cell; })) values.pop();
    return response({ range: 'Calendrier!A1:S' + values.length, values: values });
  }
  throw new Error('Unexpected test Sheets endpoint: ' + url);
}

const env = {
  SESSION_SECRET: secret,
  SA_PRIVATE_KEY: fixtureKey,
  SA_CLIENT_EMAIL: 'calendar-fixture@example.invalid',
  SID_FONDATEUR: 'CALENDAR_TEST_SPREADSHEET',
  SID_GERANT: 'PRODUCTION_GERANT_SENTINEL',
  CALENDAR_TEST_MODE: '1',
  CALENDAR_TEST_SPREADSHEET_ID: 'CALENDAR_TEST_SPREADSHEET',
  CALENDAR_PRODUCTION_SPREADSHEET_ID: 'PRODUCTION_FONDATEUR_SENTINEL',
  CALENDAR_TEST_REDIS_URL: 'https://calendar-test-redis.example.invalid',
  CALENDAR_TEST_REDIS_TOKEN: 'calendar-test-redis-token',
  UPSTASH_REDIS_REST_URL: 'https://production-redis.example.invalid',
  UPSTASH_REDIS_REST_TOKEN: 'production-redis-token'
};

const handler = calendarHandler.createHandler({
  env: env,
  fetch: fakeFetch,
  createStore: createStore,
  now: function() { return new Date('2026-03-20T12:00:00.000Z'); },
  randomUUID: crypto.randomUUID
});

function session(role) {
  const payload = JSON.stringify({ role: role, exp: Date.now() + 60000 });
  const encoded = Buffer.from(payload).toString('base64');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return encoded + '.' + signature;
}

async function call(role, body, selectedHandler) {
  let status = 200;
  let data;
  await (selectedHandler || handler)({
    method: 'POST',
    headers: { 'x-session-token': session(role) },
    body: Object.assign({ actorRole: role }, body)
  }, {
    status: function(value) { status = value; return this; },
    json: function(value) { data = value; return this; }
  });
  return { status: status, data: data };
}

function event(title, date, recurrence) {
  return {
    title: title,
    date: date,
    start: '09:00',
    end: '10:00',
    category: 'Réunion',
    recurrence: recurrence || '',
    concernedRoles: ['fondateur', 'rga', 'fallou']
  };
}

async function create(role, title, date, recurrence) {
  const result = await call(role, {
    action: 'create',
    role: 'fondateur',
    event: event(title, date, recurrence)
  });
  assert.equal(result.status, 200, result.data && result.data.error);
  return result.data.event.id;
}

function stored(id) {
  return rows.slice(1).map(core.rowToRecord).find(function(item) { return item && item.id === id; });
}

async function run() {
  const range = { action: 'list', from: '2026-03-23', to: '2026-03-23' };
  sheetExists = false;
  assert.equal((await call('gerant', {action:'create',event:event('Interdit','2026-03-23')})).status, 403);
  assert.equal((await call('gerant', {action:'rsvp',scope:'occurrence',id:'missing',
    expectedVersion:1,response:'confirmed'})).status, 500);
  assert.equal(createCount, 0, 'unauthorized roles cannot initialize the sheet');
  metadataUnavailable = true;
  assert.equal((await call('fondateur', range)).status, 503);
  assert.equal(createCount, 0, 'metadata failure never triggers creation');
  metadataUnavailable = false;
  valuesUnavailable = true;
  assert.equal((await call('fondateur', range)).status, 503);
  assert.equal(createCount, 0, 'a read outage is not treated as a missing sheet');
  valuesUnavailable = false;
  const unsafeHandler = calendarHandler.createHandler({
    env: Object.assign({}, env, { CALENDAR_TEST_SPREADSHEET_ID: env.CALENDAR_PRODUCTION_SPREADSHEET_ID }),
    fetch: fakeFetch,
    createStore: createStore
  });
  assert.equal((await call('fondateur', range, unsafeHandler)).status, 503);
  assert.equal(createCount, 0, 'invalid test isolation prevents sheet creation');
  const sharedRedisHandler = calendarHandler.createHandler({
    env: Object.assign({}, env, { CALENDAR_REDIS_REST_URL: env.CALENDAR_TEST_REDIS_URL + '/' }),
    fetch: fakeFetch,
    createStore: createStore
  });
  assert.equal((await call('fondateur', range, sharedRedisHandler)).status, 503);
  assert.equal(createCount, 0, 'the calendar-specific production Redis cannot be reused for tests');
  rejectCreate = true;
  assert.equal((await call('fondateur', range)).status, 503, 'refused creation is not reported as success');
  assert.equal(sheetExists, false);
  rejectCreate = false;
  loseCreateResponse = true;
  const initialized = await call('rga', range);
  assert.equal(initialized.status, 200, 'a lost response is confirmed by rereading the initialized sheet');
  assert.deepEqual(initialized.data.events, []);
  assert.equal(createCount, 2);
  sheetExists = false;
  raceCreate = true;
  assert.equal((await call('fallou', range)).status, 200, 'concurrent initialization is verified by rereading');
  assert.equal(createCount, 3);
  rows[0] = ['en-tête différent'];
  assert.equal((await call('fondateur', range)).status, 503);
  assert.deepEqual(rows[0], ['en-tête différent'], 'existing invalid headers are never overwritten');
  assert.equal(createCount, 3);
  rows[0] = core.HEADERS.slice();
  rows[0] = core.HEADERS.slice(0, 15);
  const migrated = await call('fondateur', range);
  assert.equal(migrated.status, 200, migrated.data && migrated.data.error);
  assert.deepEqual(rows[0], core.HEADERS, 'the legacy calendar header is safely extended in place');
  assert.equal(createCount, 3, 'schema migration does not recreate the sheet');
  rows[0] = core.HEADERS.slice(0, 18);
  rows.push(Array(18).fill('').concat('données non liées'));
  assert.equal((await call('fondateur', range)).status, 503, 'occupied new column is never overwritten');
  assert.equal(rows[1][18], 'données non liées');
  rows.pop();
  assert.equal((await call('fondateur', range)).status, 200);
  assert.deepEqual(rows[0], core.HEADERS);
  const legacyRecord = core.recordToRow({
    id:'legacy',kind:'event',title:'Ancien',date:'2026-03-23',start:'09:00',end:'10:00',
    category:'Réunion',creatorRole:'fondateur'
  }).slice(0, 18);
  assert.deepEqual(core.rowToRecord(legacyRecord).concernedRoles, core.ROLES);

  assert.equal(core.validateEvent(event('OK', '2026-03-29')).ok, true);
  assert.equal(core.validateEvent(Object.assign(event('Avant 6 h', '2026-03-29'), { start: '05:59', end: '06:00' })).ok, true);
  assert.equal(core.validateEvent(Object.assign(event('Après minuit', '2026-03-29'), { start: '23:00', end: '00:01' })).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('À minuit', '2026-03-29'), { start: '00:00', end: '00:01' })).ok, true);
  assert.equal(core.validateEvent(Object.assign(event('Journée entière', '2026-03-29'), { start: '00:00', end: '00:00' })).ok, true);
  assert.equal(core.validateEvent(Object.assign(event('Fin avant début', '2026-03-29'), { start: '00:30', end: '00:01' })).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('Fin avant début', '2026-03-29'), { end: '08:59' })).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('Mauvais jour', '2026-02-30'), {})).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('Limites', '2026-03-29'), { start: '06:00', end: '00:00' })).ok, true);
  assert.equal(core.validateEvent(Object.assign(event('Dernière minute', '2026-03-29'), { start: '23:59', end: '00:00' })).ok, true);
  assert.equal(core.validateEvent(Object.assign(event('', '2026-03-29'), {})).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('Catégorie invalide', '2026-03-29'), { category: 'Autre' })).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('Répétition invalide', '2026-03-29'), { recurrence: 'daily' })).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('Invités invalides', '2026-03-29'), { attendees: ['inconnu'] })).ok, false);
  const extraAttendees = core.validateEvent(Object.assign(event('Invités', '2026-03-29'), {
    attendees: ['gerant', 'cnaas', 'veto', 'autre']
  }));
  assert.equal(extraAttendees.ok, true);
  assert.deepEqual(core.rowToRecord(core.recordToRow(Object.assign({id:'extra'}, extraAttendees.event))).attendees,
    ['gerant', 'cnaas', 'veto', 'autre']);
  assert.equal(core.validateEvent(Object.assign(event('Rôles invalides', '2026-03-29'), { concernedRoles: ['inconnu'] })).ok, false);
  assert.equal(core.validateEvent(Object.assign(event('Meet invalide', '2026-03-29'), { meetUrl: 'https://example.com/meet' })).ok, false);
  const normalizedInvite = core.validateEvent(Object.assign(event('Réunion invitée', '2026-03-29'), {
    attendees: ['commerciale', 'rga'], meetUrl: 'https://meet.google.com/abc-defg-hij'
  }));
  assert.deepEqual(normalizedInvite.event.attendees, ['rga', 'fallou']);
  assert.equal(normalizedInvite.event.meetUrl, 'https://meet.google.com/abc-defg-hij');
  assert.equal((await call('fondateur', { action: 'list', from: '2026-03-30', to: '2026-03-23' })).status, 400);
  assert.equal((await call('fondateur', { action: 'list', from: '2026-03-01', to: '2026-06-01' })).status, 400);
  assert.equal((await call('unknown', range)).status, 401);
  const midnightCreate = await call('rga', {
    action:'create',event:Object.assign(event('Test à minuit', '2026-03-29'), {start:'00:00',end:'00:01'})
  });
  assert.equal(midnightCreate.status, 200, 'the API accepts an event in the first hour');
  const midnightList = await call('rga', {action:'list',from:'2026-03-29',to:'2026-03-29'});
  assert.ok(midnightList.data.events.some(function(item) {
    return item.id === midnightCreate.data.event.id && item.start === '00:00' && item.end === '00:01';
  }), 'the early event is persisted and returned');
  assert.equal((await call('rga', {
    action:'delete',scope:'occurrence',id:midnightCreate.data.event.id,expectedVersion:1
  })).status, 200);

  const allRoles = ['fondateur', 'gerant', 'rga', 'fallou'];
  const creatorRoles = ['fondateur', 'rga', 'fallou'];
  creatorRoles.forEach(function(owner) {
    allRoles.forEach(function(actor) {
      assert.equal(core.canAct(actor, owner, 'update'),
        actor === 'fondateur' || actor === owner,
        'update rights ' + actor + ' -> ' + owner);
      assert.equal(core.canAct(actor, owner, 'cancel'),
        actor === 'fondateur' || actor === owner,
        'cancel rights ' + actor + ' -> ' + owner);
      assert.equal(core.canAct(actor, owner, 'delete'),
        actor === 'fondateur' || actor === owner,
        'delete rights ' + actor + ' -> ' + owner);
    });
  });
  assert.equal(core.canAct('commerciale', 'fallou', 'delete'), true);

  const ownerIds = {};
  for (const role of creatorRoles) {
    ownerIds[role] = await create(role, 'Événement ' + role, '2026-03-23');
    assert.equal(stored(ownerIds[role]).creatorRole, role, 'role comes from the signed session');
  }
  assert.equal((await call('fondateur', Object.assign({}, range, { actorRole: undefined }))).status, 400,
    'outdated clients must refresh rather than silently use founder authority');
  assert.equal((await call('rga', Object.assign({}, range, { actorRole: 'fondateur' }))).status, 403,
    'an RGA session cannot request founder authority');
  assert.equal((await call('fallou', Object.assign({}, range, { actorRole: 'rga' }))).status, 403,
    'a commercial session cannot impersonate another role');
  const viewedAsRga = await call('fondateur', Object.assign({}, range, { actorRole: 'rga' }));
  assert.equal(viewedAsRga.status, 200);
  assert.equal(viewedAsRga.data.role, 'rga');
  for (const actorRole of ['rga', 'commerciale']) {
    for (const action of ['update', 'cancel', 'delete']) {
      const restricted = await call('fondateur', {
        actorRole: actorRole, action: action, scope: 'occurrence', id: ownerIds.fondateur,
        expectedVersion: 1, event: event('Modification refusée', '2026-03-23')
      });
      assert.equal(restricted.status, 403, 'founder session in ' + actorRole + ' view cannot ' + action + ' a founder event');
    }
  }
  assert.ok(stored(ownerIds.fondateur));
  const delegatedCreate = await call('fondateur', {
    actorRole: 'rga', action: 'create', event: event('Créé en vue RGA', '2026-03-24')
  });
  assert.equal(delegatedCreate.status, 200);
  assert.equal(delegatedCreate.data.event.creatorRole, 'rga');
  assert.equal((await call('fondateur', {
    actorRole: 'rga', action: 'delete', scope: 'occurrence', id: delegatedCreate.data.event.id, expectedVersion: 1
  })).status, 200, 'the selected role can remove its own event');
  assert.equal((await call('fondateur', Object.assign({}, range, { actorRole: 'commerciale' }))).data.role, 'fallou');
  assert.equal((await call('fondateur', Object.assign({}, range, { actorRole: 'gerant' }))).status, 403);
  const targeted = await call('fondateur', {
    action:'create',event:Object.assign(event('Rappel réservé', '2026-03-23'), {concernedRoles:['rga']})
  });
  assert.equal(targeted.status, 200);
  const rgaReminders = await call('rga', Object.assign({}, range, {action:'reminders'}));
  assert.ok(rgaReminders.data.events.some(function(item) { return item.id === targeted.data.event.id; }));
  const founderReminders = await call('fondateur', Object.assign({}, range, {action:'reminders',actorRole:'rga'}));
  assert.ok(!founderReminders.data.events.some(function(item) { return item.id === targeted.data.event.id; }),
    'reminders use the authenticated role rather than the selected view');
  assert.equal((await call('gerant', Object.assign({}, range, {action:'reminders'}))).status, 403);
  assert.equal((await call('fondateur', {
    action:'delete',scope:'occurrence',id:targeted.data.event.id,expectedVersion:1
  })).status, 200);
  const targetedSeries = await call('fondateur', {
    action:'create',event:Object.assign(event('Série ciblée', '2026-03-23', 'weekly'), {concernedRoles:['fondateur']})
  });
  const targetedSeriesId = targetedSeries.data.event.id;
  const movedTarget = await call('fondateur', {
    action:'update',scope:'occurrence',id:targetedSeriesId,occurrenceDate:'2026-03-30',expectedVersion:1,
    event:Object.assign(event('Occurrence ciblée', '2026-03-31'), {concernedRoles:['rga'],attendees:['rga']})
  });
  assert.equal(movedTarget.status, 200);
  const movedReminders = await call('rga', {action:'reminders',from:'2026-03-31',to:'2026-03-31'});
  assert.ok(movedReminders.data.events.some(function(item) {
    return item.seriesId === targetedSeriesId && item.occurrenceDate === '2026-03-30';
  }), 'moved exceptions retain their own target roles');
  const movedList = await call('rga', {action:'list',from:'2026-03-31',to:'2026-03-31'});
  assert.ok(movedList.data.events.some(item => item.seriesId === targetedSeriesId),
    'a moved occurrence is visible to its invitee even when the series is private');
  const originalList = await call('rga', {action:'list',from:'2026-03-23',to:'2026-03-23'});
  assert.ok(!originalList.data.events.some(item => item.seriesId === targetedSeriesId),
    'the same actor cannot see other occurrences of the private series');
  const oldClientEvent = Object.assign(event('Ancien client', '2026-03-31'), {attendees:['rga']});
  delete oldClientEvent.concernedRoles;
  const oldClientEdit = await call('fondateur', {
    action:'update',scope:'occurrence',id:targetedSeriesId,occurrenceDate:'2026-03-30',expectedVersion:2,
    event:oldClientEvent
  });
  assert.equal(oldClientEdit.status, 200);
  assert.deepEqual(oldClientEdit.data.event.concernedRoles, ['rga'], 'older clients do not reset target roles');
  const changedTargets = await call('fondateur', {
    action:'update',scope:'series',id:targetedSeriesId,expectedVersion:1,
    event:Object.assign(event('Série ciblée', '2026-03-23', 'weekly'), {concernedRoles:['fallou']})
  });
  assert.equal(changedTargets.status, 200);
  const revised = await call('fallou', {action:'reminders',from:'2026-03-31',to:'2026-03-31'});
  assert.ok(revised.data.events.some(function(item) { return item.seriesId === targetedSeriesId; }),
    'a series-wide target change reaches existing exceptions');
  assert.deepEqual(revised.data.events.find(function(item) { return item.seriesId === targetedSeriesId; }).attendees, ['rga'],
    'changing reminder roles does not overwrite exception invitations');
  assert.equal((await call('fondateur', {
    action:'cancel',scope:'series',id:targetedSeriesId,expectedVersion:2
  })).status, 200);
  const cancelledReminder = await call('fallou', {action:'reminders',from:'2026-03-31',to:'2026-03-31'});
  assert.ok(!cancelledReminder.data.events.some(function(item) { return item.seriesId === targetedSeriesId; }),
    'cancelled series do not produce reminders for their exceptions');
  assert.equal((await call('fondateur', {
    action:'delete',scope:'series',id:targetedSeriesId,expectedVersion:3,confirmDelete:true
  })).status, 200);
  for (const viewer of creatorRoles) {
    const listing = await call(viewer, { action: 'list', from: '2026-03-23', to: '2026-03-23' });
    assert.equal(listing.status, 200);
    assert.equal(listing.data.events.length, 3, 'events explicitly targeting every role remain visible');
    assert.equal(listing.data.role, viewer);
  }
  const privateInput = event('Réunion privée', '2026-03-23');
  delete privateInput.concernedRoles;
  const privateEvent = await call('rga', {action:'create',event:privateInput});
  assert.equal(privateEvent.status, 200);
  assert.deepEqual(privateEvent.data.event.concernedRoles, [], 'older clients do not make new events public');
  for (const viewer of ['fondateur', 'fallou', 'gerant']) {
    const listing = await call(viewer, range);
    assert.ok(!listing.data.events.some(item => item.id === privateEvent.data.event.id),
      viewer + ' cannot see an unrelated event');
  }
  assert.ok((await call('rga', range)).data.events.some(item => item.id === privateEvent.data.event.id),
    'the organizer sees their event');
  assert.equal((await call('fondateur', {
    action:'delete',scope:'occurrence',id:privateEvent.data.event.id,expectedVersion:1
  })).status, 403, 'a guessed event ID does not bypass visibility');
  const shared = await call('fondateur', {action:'create',event:Object.assign(event('Réunion ciblée', '2026-03-23'), {
    attendees:['rga'],concernedRoles:['fallou']
  })});
  assert.equal(shared.status, 200);
  for (const viewer of ['fondateur', 'rga', 'fallou']) {
    assert.ok((await call(viewer, range)).data.events.some(item => item.id === shared.data.event.id),
      viewer + ' sees an event as organizer, invitee or reminder recipient');
  }
  assert.ok(!(await call('rga', Object.assign({}, range, {action:'reminders'}))).data.events
    .some(item => item.id === shared.data.event.id), 'an invitation alone does not enable reminders');
  assert.ok((await call('fallou', Object.assign({}, range, {action:'reminders'}))).data.events
    .some(item => item.id === shared.data.event.id), 'an explicitly selected role receives reminders');
  assert.ok(!(await call('gerant', range)).data.events.some(item => item.id === shared.data.event.id));
  assert.ok((await call('fondateur', Object.assign({}, range, {actorRole:'rga'}))).data.events
    .some(item => item.id === privateEvent.data.event.id), 'the founder sees only the selected role’s events');
  assert.equal((await call('rga', {action:'delete',scope:'occurrence',id:privateEvent.data.event.id,expectedVersion:1})).status, 200);
  assert.equal((await call('fondateur', {action:'delete',scope:'occurrence',id:shared.data.event.id,expectedVersion:1})).status, 200);
  const meeting = await call('fondateur', {
    action: 'create',
    event: Object.assign(event('Réunion de coordination', '2026-03-23'), {
      attendees: ['rga', 'fallou'], meetUrl: 'https://meet.google.com/abc-defg-hij'
    })
  });
  assert.equal(meeting.status, 200, meeting.data && meeting.data.error);
  const meetingId = meeting.data.event.id;
  assert.deepEqual(stored(meetingId).attendees, ['rga', 'fallou']);
  assert.equal(stored(meetingId).meetUrl, 'https://meet.google.com/abc-defg-hij');
  assert.deepEqual(stored(meetingId).responses, {});
  const selfInvite = await call('fondateur', {
    action: 'create',
    event: Object.assign(event('Invitation à soi-même', '2026-03-23'), { attendees: ['fondateur'] })
  });
  assert.equal(selfInvite.status, 400, 'organizers cannot invite themselves');
  assert.equal((await call('rga', {
    action: 'rsvp', scope: 'occurrence', id: meetingId, expectedVersion: 1, response: 'maybe'
  })).status, 400, 'RSVP rejects unknown response values');
  const confirmed = await call('rga', {
    action: 'rsvp', scope: 'occurrence', id: meetingId, expectedVersion: 1, response: 'confirmed'
  });
  assert.equal(confirmed.status, 200, confirmed.data && confirmed.data.error);
  assert.equal(stored(meetingId).responses.rga, 'confirmed');
  const unavailable = await call('rga', {
    action: 'rsvp', scope: 'occurrence', id: meetingId, expectedVersion: 2, response: 'unavailable'
  });
  assert.equal(unavailable.status, 200);
  assert.equal(stored(meetingId).responses.rga, 'unavailable', 'participants can change their RSVP');
  assert.equal(stored(meetingId).title, 'Réunion de coordination', 'RSVP cannot edit event content');
  const tentative = await call('rga', {
    action: 'rsvp', scope: 'occurrence', id: meetingId, expectedVersion: 3, response: 'tentative'
  });
  assert.equal(tentative.status, 200);
  assert.equal(stored(meetingId).responses.rga, 'tentative', 'tentative responses survive the Sheets round trip');
  const tentativeList = await call('fondateur', { action:'list', from:'2026-03-23', to:'2026-03-23' });
  assert.equal(tentativeList.data.events.find(item => item.id === meetingId).responses.rga, 'tentative');

  const filteredMeeting = await call('fondateur', {
    action: 'create',
    event: Object.assign(event('Réunion ciblée', '2026-03-23'), { attendees: ['fallou'] })
  });
  assert.equal(filteredMeeting.status, 200);
  assert.equal((await call('rga', {
    action: 'rsvp', scope: 'occurrence', id: filteredMeeting.data.event.id,
    expectedVersion: 1, response: 'confirmed'
  })).status, 403, 'a role that was not invited cannot RSVP');
  const rsvpSeries = await call('fondateur', {
    action: 'create',
    event: Object.assign(event('Réunion hebdomadaire', '2026-03-23', 'weekly'), { attendees: ['rga'] })
  });
  assert.equal(rsvpSeries.status, 200);
  const seriesWideResponse = await call('rga', {
    action: 'rsvp', scope: 'series', id: rsvpSeries.data.event.id,
    expectedVersion: 1, response: 'tentative'
  });
  assert.equal(seriesWideResponse.status, 400, 'a response cannot apply to the entire series');
  assert.deepEqual(stored(rsvpSeries.data.event.id).responses, {});
  const seriesResponse = await call('rga', {
    action: 'rsvp', scope: 'occurrence', id: rsvpSeries.data.event.id,
    occurrenceDate: '2026-03-30', expectedVersion: 1, response: 'tentative'
  });
  assert.equal(seriesResponse.status, 200, seriesResponse.data && seriesResponse.data.error);
  assert.equal(stored(rsvpSeries.data.event.id).responses.rga, undefined,
    'an occurrence RSVP does not confirm the entire recurring series');
  const rsvpOccurrence = await call('rga', { action: 'list', from: '2026-03-30', to: '2026-03-30' });
  const respondedOccurrence = rsvpOccurrence.data.events.find(function(item) {
    return item.seriesId === rsvpSeries.data.event.id;
  });
  assert.equal(respondedOccurrence.responses.rga, 'tentative');
  const updateMeetingSeries = await call('fondateur', {
    action: 'update', scope: 'series', id: rsvpSeries.data.event.id, expectedVersion: 1,
    event: Object.assign(event('Réunion hebdomadaire', '2026-03-23', 'weekly'), {
      attendees: ['rga', 'fallou'], meetUrl: 'https://meet.google.com/xyz-abcd-efg'
    })
  });
  assert.equal(updateMeetingSeries.status, 200, updateMeetingSeries.data && updateMeetingSeries.data.error);
  const updatedOccurrence = (await call('rga', {
    action: 'list', from: '2026-03-30', to: '2026-03-30'
  })).data.events.find(function(item) { return item.seriesId === rsvpSeries.data.event.id; });
  assert.deepEqual(updatedOccurrence.attendees, ['rga', 'fallou']);
  assert.equal(updatedOccurrence.responses.rga, 'tentative', 'series invitation edits preserve retained responses');
  assert.equal(updatedOccurrence.responses.fallou, undefined, 'new series invitees start pending on exceptions');
  assert.equal(updatedOccurrence.meetUrl, 'https://meet.google.com/xyz-abcd-efg');

  for (const organizer of creatorRoles) {
    const invitees = creatorRoles.filter(role => role !== organizer);
    const created = await call(organizer, {
      action:'create', event:Object.assign(event('Simulation ' + organizer, '2026-04-18'), {attendees:invitees})
    });
    assert.equal(created.status, 200);
    const id = created.data.event.id;
    for (const invitee of invitees) {
      for (const answer of ['confirmed','tentative','unavailable']) {
        const version = stored(id).version;
        const result = await call(invitee, {action:'rsvp', scope:'occurrence', id,
          expectedVersion:version, response:answer});
        assert.equal(result.status, 200, organizer + ' -> ' + invitee + ' -> ' + answer);
        assert.equal(stored(id).responses[invitee], answer);
        const retry = await call(invitee, {action:'rsvp', scope:'occurrence', id,
          expectedVersion:version + 1, response:answer});
        assert.equal(retry.status, 200, 'a repeated answer is idempotent');
        assert.equal(stored(id).version, version + 1, 'a repeated answer does not create another version');
      }
    }
    const lastVersion = stored(id).version;
    const stale = await call(invitees[0], {action:'rsvp', scope:'occurrence', id,
      expectedVersion:lastVersion - 1, response:'confirmed'});
    assert.equal(stale.status, 409, 'an outdated answer cannot overwrite another participant');
    assert.equal(stored(id).responses[invitees[1]], 'unavailable');
    const cancelled = await call(organizer, {action:'cancel', scope:'occurrence', id, expectedVersion:lastVersion});
    assert.equal(cancelled.status, 200);
    const afterCancellation = await call(invitees[0], {action:'rsvp', scope:'occurrence', id,
      expectedVersion:stored(id).version, response:'confirmed'});
    assert.equal(afterCancellation.status, 409, 'cancelled events reject responses');
  }
  const legacy = await call('fondateur', {action:'create', event:event('Ancien événement', '2026-04-18')});
  assert.equal(legacy.status, 200);
  assert.equal((await call('rga', {action:'rsvp', scope:'occurrence', id:legacy.data.event.id,
    expectedVersion:1, response:'tentative'})).status, 403, 'legacy events without invitees do not silently add participants');
  const failureMeeting = await call('fondateur', {
    action:'create', event:Object.assign(event('Simulation panne', '2026-04-18'), {attendees:['rga']})
  });
  const failureId = failureMeeting.data.event.id;
  nextWriteFault = 'rejected';
  const rejectedAnswer = await call('rga', {action:'rsvp', scope:'occurrence', id:failureId,
    expectedVersion:1, response:'tentative'});
  assert.equal(rejectedAnswer.status, 502);
  assert.deepEqual(stored(failureId).responses, {}, 'a rejected write cannot look confirmed');
  nextWriteFault = 'lost-response';
  const recoveredAnswer = await call('rga', {action:'rsvp', scope:'occurrence', id:failureId,
    expectedVersion:1, response:'tentative'});
  assert.equal(recoveredAnswer.status, 200, 'a lost write response is verified by rereading the sheet');
  assert.equal(stored(failureId).responses.rga, 'tentative');
  const managerInvitation = await call('fondateur', {action:'create',
    event:Object.assign(event('Invitation Gérant', '2026-03-23'), {attendees:['gerant', 'cnaas', 'veto', 'autre']})});
  assert.equal(managerInvitation.status, 200);
  const managerId = managerInvitation.data.event.id;
  const managerList = await call('gerant', { action: 'list', from: '2026-03-23', to: '2026-03-23' });
  assert.equal(managerList.status, 200);
  assert.deepEqual(managerList.data.events.map(item => item.id), [managerId], 'Manager sees only invited events');
  assert.equal((await call('gerant', {action:'rsvp',scope:'occurrence',id:managerId,
    expectedVersion:1,response:'confirmed'})).status, 200, 'Manager can answer their own invitation');
  assert.equal(stored(managerId).responses.gerant, 'confirmed');
  assert.equal((await call('gerant', {action:'rsvp',scope:'occurrence',id:ownerIds.rga,
    expectedVersion:1,response:'confirmed'})).status, 403, 'Manager cannot answer another event');
  const managerSeries = await call('fondateur', {action:'create',
    event:Object.assign(event('Série Gérant', '2026-03-23', 'weekly-2'), {attendees:['gerant']})});
  const managerSeriesId = managerSeries.data.event.id;
  assert.equal((await call('gerant', {action:'rsvp',scope:'occurrence',id:managerSeriesId,
    occurrenceDate:'2026-04-06',expectedVersion:1,response:'tentative'})).status, 200);
  const managerSeriesList = await call('gerant', {action:'list',from:'2026-04-06',to:'2026-04-06'});
  assert.equal(managerSeriesList.data.events.find(item => item.seriesId === managerSeriesId).responses.gerant, 'tentative');
  const revisedManagerSeries = Object.assign(event('Série Gérant', '2026-03-23', 'weekly-2'), {attendees:[]});
  assert.equal((await call('fondateur', {action:'update',scope:'series',id:managerSeriesId,
    expectedVersion:1,event:revisedManagerSeries})).status, 200);
  assert.equal((await call('gerant', {action:'list',from:'2026-04-06',to:'2026-04-06'})).data.events.length, 0,
    'Removing the invitation also revokes access to an answered occurrence');
  const rowsBeforeManagerCreate = rows.length;
  const managerCreate = await call('gerant', {
    action: 'create', event: event('Interdit', '2026-03-23')
  });
  assert.equal(managerCreate.status, 403, 'Gérant cannot create calendar events');
  assert.equal(rows.length, rowsBeforeManagerCreate, 'denied manager create does not write to Sheets');

  const rgaId = ownerIds.rga;
  const spoofedUpdate = await call('fallou', {
    action: 'update', role: 'rga', scope: 'occurrence', id: rgaId, expectedVersion: 1,
    event: event('Intrusion refusée', '2026-03-23')
  });
  assert.equal(spoofedUpdate.status, 403, 'body role cannot grant permissions');
  for (const actor of ['rga', 'fallou']) {
    const otherId = actor === 'rga' ? ownerIds.fallou : ownerIds.rga;
    for (const action of ['update', 'cancel', 'delete']) {
      const forbidden = await call(actor, {
        action: action, scope: 'occurrence', id: otherId, expectedVersion: 1,
        event: event('Modification refusée', '2026-03-23')
      });
      assert.equal(forbidden.status, 403, actor + ' cannot ' + action + ' another role’s event');
    }
  }
  const managerUpdate = await call('gerant', {
    action: 'update', scope: 'occurrence', id: rgaId, expectedVersion: 1,
    event: event('Modification interdite', '2026-03-23')
  });
  assert.equal(managerUpdate.status, 403, 'Gérant cannot update calendar events');
  assert.equal(stored(rgaId).version, 1, 'denied manager update leaves the event unchanged');
  const managerDelete = await call('gerant', {
    action: 'delete', scope: 'occurrence', id: rgaId, expectedVersion: 1
  });
  assert.equal(managerDelete.status, 403, 'Gérant cannot delete calendar events');
  const managerCancel = await call('gerant', {
    action: 'cancel', scope: 'occurrence', id: rgaId, expectedVersion: 1
  });
  assert.equal(managerCancel.status, 403, 'Gérant cannot cancel calendar events');
  const directionDelete = await call('fondateur', {
    action: 'delete', scope: 'occurrence', id: rgaId, expectedVersion: 1
  });
  assert.equal(directionDelete.status, 200, 'Direction may delete any role’s event');

  const seriesId = await create('rga', 'Série déplacée', '2026-03-23', 'weekly');
  const moved = await call('rga', {
    action: 'update', scope: 'occurrence', id: seriesId, occurrenceDate: '2026-03-23', expectedVersion: 1,
    event: Object.assign(event('Occurrence déplacée', '2026-03-25'), { start: '13:00', end: '14:00' })
  });
  assert.equal(moved.status, 200, moved.data && moved.data.error);
  let listed = await call('rga', { action: 'list', from: '2026-03-23', to: '2026-03-30' });
  assert.equal(listed.data.events.some(function(item) { return item.title === 'Occurrence déplacée' && item.date === '2026-03-25'; }), true);
  assert.equal(listed.data.events.some(function(item) { return item.title === 'Série déplacée' && item.date === '2026-03-23'; }), false,
    JSON.stringify(listed.data.events.filter(function(item) { return item.id === seriesId || item.seriesId === seriesId; })));
  const movedDay = await call('rga', { action: 'list', from: '2026-03-25', to: '2026-03-25' });
  const movedOccurrence = movedDay.data.events.find(function(item) { return item.title === 'Occurrence déplacée'; });
  assert.equal(movedOccurrence.parentVersion, 1, 'a moved occurrence retains its series version outside the original date range');
  const wrongDay = await call('rga', {
    action: 'cancel', scope: 'occurrence', id: seriesId, occurrenceDate: '2026-03-24', expectedVersion: 1
  });
  assert.equal(wrongDay.status, 404, 'a day that is not part of the series cannot create a phantom occurrence');
  const seriesDeleteCheck = await call('rga', {
    action: 'delete', scope: 'series', id: seriesId, expectedVersion: movedOccurrence.parentVersion
  });
  assert.equal(seriesDeleteCheck.status, 409);
  assert.equal(seriesDeleteCheck.data.exceptionsCount, 1);
  const seriesDelete = await call('rga', {
    action: 'delete', scope: 'series', id: seriesId, expectedVersion: 1, confirmDelete: true
  });
  assert.equal(seriesDelete.status, 200);
  assert.equal(stored(seriesId), undefined, 'series parent is removed');
  assert.equal(rows.slice(1).map(core.rowToRecord).some(function(item) {
    return item && item.kind === 'exception' && item.seriesId === seriesId;
  }), false, 'moved exception is deleted together with its series');

  const changingSeries = await create('rga', 'Série à ajuster', '2026-03-23', 'weekly');
  const cancelOne = await call('rga', {
    action: 'cancel', scope: 'occurrence', id: changingSeries, occurrenceDate: '2026-03-30', expectedVersion: 1
  });
  assert.equal(cancelOne.status, 200);
  const cancelledList = await call('rga', { action: 'list', from: '2026-03-23', to: '2026-03-30' });
  const seriesInstances = cancelledList.data.events.filter(function(item) { return item.seriesId === changingSeries || item.id === changingSeries; });
  assert.equal(seriesInstances.find(function(item) { return item.occurrenceDate === '2026-03-30'; }).cancelled, true);
  assert.equal(seriesInstances.find(function(item) { return item.occurrenceDate === '2026-03-23'; }).cancelled, false);
  const changeSeries = {
    action: 'update', scope: 'series', id: changingSeries, expectedVersion: 1,
    event: event('Série décalée', '2026-03-24', 'weekly')
  };
  const confirmChange = await call('rga', changeSeries);
  assert.equal(confirmChange.status, 409);
  assert.equal(confirmChange.data.confirmationRequired, 'exceptionsStay');
  assert.equal(stored(changingSeries).date, '2026-03-23');
  assert.equal((await call('rga', Object.assign({}, changeSeries, { confirmExceptionsStay: true }))).status, 200);
  assert.equal(stored(changingSeries).version, 2);
  const removeRecurrence = await call('rga', {
    action: 'update', scope: 'series', id: changingSeries, expectedVersion: 2,
    event: event('Sans répétition', '2026-03-24')
  });
  assert.equal(removeRecurrence.status, 400, 'exceptions prevent removing recurrence');
  const removeOldException = await call('rga', {
    action: 'delete', scope: 'occurrence', id: changingSeries, occurrenceDate: '2026-03-30', expectedVersion: 2
  });
  assert.equal(removeOldException.status, 200, 'existing exceptions remain editable after the series weekday changes');
  const cancelSeries = await call('rga', {
    action: 'cancel', scope: 'series', id: changingSeries, expectedVersion: 2
  });
  assert.equal(cancelSeries.status, 200);
  const afterCancel = await call('rga', { action: 'list', from: '2026-03-24', to: '2026-03-31' });
  const cancelledInstances = afterCancel.data.events.filter(function(item) { return item.id === changingSeries; });
  assert.equal(cancelledInstances.length, 2);
  assert.ok(cancelledInstances.every(function(item) { return item.seriesCancelled; }),
    'whole-series cancellation applies to future occurrences');

  const cancelledSeries = await create('rga', 'Série récurrente', '2026-03-22', 'weekly');
  const deleteOccurrence = await call('rga', {
    action: 'delete', scope: 'occurrence', id: cancelledSeries,
    occurrenceDate: '2026-03-29', expectedVersion: 1
  });
  assert.equal(deleteOccurrence.status, 200);
  listed = await call('commerciale', { action: 'list', from: '2026-03-22', to: '2026-04-05' });
  assert.equal(listed.data.events.filter(function(item) { return item.seriesId === cancelledSeries || item.id === cancelledSeries; })
    .some(function(item) { return item.occurrenceDate === '2026-03-29'; }), false, 'deleted occurrence stays hidden');

  const dstSeries = core.rowToRecord(core.recordToRow({
    id: 'dst-series', kind: 'series', seriesId: '', occurrenceDate: '', title: 'DST',
    date: '2026-03-22', start: '09:00', end: '10:00', category: 'Réunion',
    recurrence: 'weekly', cancelled: false, creatorRole: 'fondateur', modifiedAt: '', version: 1, deleted: false
  }));
  const acrossDst = core.expandEvents([dstSeries], '2026-03-22', '2026-04-05');
  assert.deepEqual(acrossDst.map(function(item) { return item.date; }), ['2026-03-22', '2026-03-29', '2026-04-05']);
  assert.ok(acrossDst.every(function(item) { return item.start === '09:00'; }), 'weekly wall-clock time is stable across DST');

  for (const [frequency, expected] of [
    ['weekly-2', ['2026-03-22','2026-04-05','2026-04-19']],
    ['weekly-3', ['2026-03-22','2026-04-12']]
  ]) {
    const series = Object.assign({}, dstSeries, {recurrence:frequency});
    assert.deepEqual(core.expandEvents([series], '2026-03-22', '2026-04-19').map(item => item.date), expected);
    const id = await create('rga', 'Fréquence ' + frequency, '2026-03-22', frequency);
    assert.equal((await call('rga', {action:'cancel',scope:'occurrence',id,
      occurrenceDate:'2026-03-29',expectedVersion:1})).status, 404, 'Off-cycle days are rejected');
    assert.equal((await call('rga', {action:'cancel',scope:'occurrence',id,
      occurrenceDate:expected[1],expectedVersion:1})).status, 200, 'Scheduled occurrences can be changed');
    const changed = await call('rga', {action:'update',scope:'series',id,expectedVersion:1,
      event:event('Fréquence changée','2026-03-22','weekly')});
    assert.equal(changed.status, 409, 'Changing frequency requires confirmation when exceptions exist');
  }
  const monthly = Object.assign({}, dstSeries, {date:'2028-01-31',recurrence:'monthly'});
  assert.deepEqual(core.expandEvents([monthly], '2028-02-01', '2028-03-31').map(item => item.date),
    ['2028-02-29','2028-03-31'], 'Monthly dates clamp without drifting');
  assert.equal(core.isScheduledOccurrence(monthly, '2028-03-29'), false);
  assert.equal(core.isScheduledOccurrence(monthly, '2028-02-29'), true);
  const monthlyId = await create('rga', 'Mensuel', '2028-01-31', 'monthly');
  assert.equal((await call('rga', {action:'cancel',scope:'occurrence',id:monthlyId,
    occurrenceDate:'2028-02-29',expectedVersion:1})).status, 200);
  assert.equal((await call('rga', {action:'cancel',scope:'occurrence',id:monthlyId,
    occurrenceDate:'2028-03-29',expectedVersion:1})).status, 404);

  const staleId = await create('fallou', 'Conflit de version', '2026-03-23');
  const updatedForStale = await call('fallou', {
    action: 'update', scope: 'occurrence', id: staleId, expectedVersion: 1,
    event: event('Première version', '2026-03-23')
  });
  assert.equal(updatedForStale.status, 200);
  const stale = await call('fondateur', {
    action: 'update', scope: 'occurrence', id: staleId, expectedVersion: 1,
    event: event('Version périmée', '2026-03-23')
  });
  assert.equal(stale.status, 409, 'stale writes require a reload');

  const beforeWrites = rows.length;
  redisUnavailable = true;
  const redisFail = await call('fondateur', {
    action: 'create', event: event('Redis en panne', '2026-03-26')
  });
  redisUnavailable = false;
  assert.equal(redisFail.status, 503);
  assert.equal(rows.length, beforeWrites, 'Redis outage prevents Sheet writes');

  nextWriteFault = 'rejected';
  const rejectedWrite = await call('fondateur', {
    action: 'create', event: event('Écriture refusée', '2026-03-26')
  });
  assert.equal(rejectedWrite.status, 502);
  assert.equal(rows.some(function(row) { return row[4] === 'Écriture refusée'; }), false);
  nextWriteFault = 'lost-response';
  const lostWrite = await call('fondateur', {
    action: 'create', event: event('Accusé perdu', '2026-03-26')
  });
  assert.equal(lostWrite.status, 200, 'a successful write with a lost response is confirmed by rereading');
  assert.equal(rows.filter(function(row) { return row[4] === 'Accusé perdu'; }).length, 1);
  nextWriteFault = 'read-unavailable';
  const uncertainWrite = await call('fondateur', {
    action: 'create', event: event('Relecture indisponible', '2026-03-26')
  });
  assert.equal(uncertainWrite.status, 503);
  valuesUnavailable = false;
  const uncertainList = await call('fondateur', range);
  assert.equal(uncertainList.data.writeBlocked, true);
  assert.equal(rows.filter(function(row) { return row[4] === 'Relecture indisponible'; }).length, 1);
  assert.equal((await call('rga', {
    action: 'create', event: event('Bloqué pendant la vérification', '2026-03-26')
  })).status, 503);
  assert.equal((await call('fondateur', {
    action: 'resolveUncertain', confirmationId: uncertainList.data.uncertain.confirmationId, confirmedSheetReview: true
  })).status, 200);

  const concurrentId = await create('rga', 'Écriture concurrente', '2026-03-24');
  let startWrite;
  let finishWrite;
  const started = new Promise(function(resolve) { startWrite = resolve; });
  const gate = new Promise(function(resolve) { finishWrite = resolve; });
  delayNextWrite = { started: startWrite, promise: gate };
  const firstWrite = call('rga', {
    action: 'update', scope: 'occurrence', id: concurrentId, expectedVersion: 1,
    event: event('Premier écrivain', '2026-03-23')
  });
  await started;
  const overlappingWrite = await call('rga', {
    action: 'update', scope: 'occurrence', id: concurrentId, expectedVersion: 1,
    event: event('Deuxième écrivain', '2026-03-23')
  });
  assert.equal(overlappingWrite.status, 409, 'Redis serializes simultaneous mutations');
  finishWrite();
  assert.equal((await firstWrite).status, 200);

  const failingSeries = await create('rga', 'Suppression partielle', '2026-03-23', 'weekly');
  await call('rga', {
    action: 'update', scope: 'occurrence', id: failingSeries, occurrenceDate: '2026-03-23', expectedVersion: 1,
    event: Object.assign(event('Exception orpheline', '2026-03-24'), { start: '11:00', end: '12:00' })
  });
  partialNextWrite = true;
  const partialDelete = await call('fondateur', {
    action: 'delete', scope: 'series', id: failingSeries, expectedVersion: 1, confirmDelete: true
  });
  assert.equal(partialDelete.status, 503, 'unverified partial delete is quarantined');
  const orphanList = await call('fallou', { action: 'list', from: '2026-03-23', to: '2026-03-30' });
  assert.equal(orphanList.data.events.some(function(item) { return item.title === 'Exception orpheline'; }), false,
    'exceptions without a series parent are never rendered');
  assert.equal(orphanList.data.writeBlocked, true);
  const cannotUnlock = await call('rga', {
    action: 'resolveUncertain', confirmationId: orphanList.data.uncertain.confirmationId, confirmedSheetReview: true
  });
  assert.equal(cannotUnlock.status, 403);
  assert.equal((await call('fondateur', {
    actorRole: 'rga', action: 'resolveUncertain',
    confirmationId: orphanList.data.uncertain.confirmationId, confirmedSheetReview: true
  })).status, 403, 'RGA view cannot use founder-only recovery');
  const unlocked = await call('fondateur', {
    action: 'resolveUncertain', confirmationId: orphanList.data.uncertain.confirmationId, confirmedSheetReview: true
  });
  assert.equal(unlocked.status, 200);

  const priorTz = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  let fixedInstant = '2027-01-01T00:30:00.000Z';
  class FixedDate extends Date {
    constructor() {
      if (arguments.length) super(...arguments);
      else super(fixedInstant);
    }
    static now() { return new Date(fixedInstant).getTime(); }
  }
  const requests = [];
  const mount = { innerHTML: '' };
  let agendaTimer;
  let refreshedAgenda = '';
  const agendaSection = { set outerHTML(value) { refreshedAgenda = value; } };
  let fixtureResponses = {};
  let fixtureVersion = 1;
  let failRsvp = false;
  let delayRsvp = false;
  let releaseRsvp;
  let fixtureExtraEvents = [
    { id:'past-day', title:'Terminé hier', date:'2026-12-31', start:'23:00', end:'00:00', category:'Client' },
    { id:'past-now', title:'Terminé maintenant', date:'2027-01-01', start:'00:00', end:'00:30', category:'Client' },
    { id:'ongoing', title:'En cours', date:'2027-01-01', start:'00:00', end:'01:00', category:'Client' },
    { id:'midnight', title:'Jusqu’à minuit', date:'2027-01-01', start:'23:00', end:'00:00', category:'Client' },
    { id:'adjacent', title:'Mois suivant', date:'2027-02-01', start:'09:00', end:'10:00', category:'Client' }
  ];
  class FixtureFormData {
    constructor(form) { this.values = form; }
    get(name) { return this.values[name] || null; }
  }
  const fakeWindow = { S: { sessionToken: 'signed-session', authRole: 'fondateur', user: 'rga' } };
  let fixtureOwner = 'fondateur';
  const serviceSource = fs.readFileSync(path.join(__dirname, '..', 'services', 'calendrier.js'), 'utf8');
  const browser = vm.createContext({
    window: fakeWindow,
    document: {
      getElementById: function(id) { return id === 'calendar-content' ? mount : null; },
      querySelector: function(selector) {
        return selector === '#calendar-content .calendar-mobile-agenda' ? agendaSection : null;
      }
    },
    Intl: Intl,
    Date: FixedDate,
    Promise: Promise,
    FormData: FixtureFormData,
    fetch: async function(url, options) {
      const payload = JSON.parse(options.body);
      requests.push(payload);
      if (payload.action === 'rsvp') {
        if (delayRsvp) await new Promise(function(resolve) { releaseRsvp = resolve; });
        if (failRsvp) return { ok: false, status: 409, json: async function() {
          return { ok: false, error: 'Événement modifié ailleurs.' };
        } };
        fixtureResponses[payload.actorRole] = payload.response;
        fixtureVersion++;
        return { ok: true, json: async function() {
          return { ok: true, event: { responses: Object.assign({}, fixtureResponses), version: fixtureVersion } };
        } };
      }
      return { ok: true, json: async function() {
        return {
          ok: true, role: fakeWindow.S.user === 'commerciale' ? 'fallou' : fakeWindow.S.user, events: [{
            id: 'ui-event', title: 'UI', date: '2027-01-01', occurrenceDate: '2027-01-01',
            start: '09:00', end: '10:00', category: 'Réunion', creatorRole: fixtureOwner,
            version: fixtureVersion, recurring: false, cancelled: false,
            attendees: fixtureOwner === 'fondateur' ? [fakeWindow.S.user === 'gerant' ? 'gerant' : 'rga'] : ['fondateur'],
            responses: fixtureResponses, meetUrl: fixtureOwner === 'fondateur' ? 'https://meet.google.com/abc-defg-hij' : ''
          }].concat(fixtureExtraEvents)
        };
      } };
    },
    console: console,
    setTimeout: function(callback, delay) {
      if (delay < 1000) return setTimeout(callback, delay);
      agendaTimer = { callback: callback, delay: delay };
      return agendaTimer;
    },
    clearTimeout: function(timer) {
      if (timer === agendaTimer) agendaTimer = null;
      else clearTimeout(timer);
    },
    windowConfirm: function() { return true; }
  });
  browser.window.confirm = function() { return true; };
  vm.runInContext(serviceSource, browser);
  browser.window.BoanCalendar.enter();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.equal(requests[0].actorRole, 'rga', 'UI requests the selected role as a restriction');
  const expectedParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Dakar', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(fixedInstant)).reduce(function(values, part) {
    values[part.type] = part.value;
    return values;
  }, {});
  const expectedDakarToday = expectedParts.year + '-' + expectedParts.month + '-' + expectedParts.day;
  assert.ok(requests[0].from <= expectedDakarToday && requests[0].to >= expectedDakarToday,
    'calendar date is determined in Dakar while host device uses another time zone');
  assert.match(mount.innerHTML, /janvier 2027/, 'today uses Dakar’s month across a device-local year boundary');
  assert.doesNotMatch(mount.innerHTML, /Vue RGA/,
    'the calendar does not show a yellow notice that repeats its role restrictions');
  assert.match(mount.innerHTML, /calendar-rsvp-dot/,
    'an invitee gets a subtle in-calendar mark while their presence is pending');
  assert.match(mount.innerHTML, /class="calendar-day-indicators"/, 'days with events show compact markers');
  assert.match(mount.innerHTML, /class="calendar-mobile-agenda"[\s\S]*class="calendar-agenda-event"[\s\S]*UI/,
    'the mobile agenda includes upcoming events');
  assert.match(mount.innerHTML, /Présence à confirmer/, 'the mobile agenda identifies pending invitations');
  const initialAgenda = mount.innerHTML.split('<section class="calendar-mobile-agenda"')[1].split('</section>')[0];
  assert.doesNotMatch(initialAgenda, /Terminé hier|Terminé maintenant/, 'finished events are excluded at their end time');
  assert.match(mount.innerHTML.split('<section class="calendar-mobile-agenda"')[0], /Terminé hier|Terminé maintenant/,
    'finished events remain visible in the calendar grid');
  assert.match(initialAgenda, /En cours/);
  assert.match(initialAgenda, /Jusqu’à minuit/);
  assert.match(initialAgenda, /Mois suivant/, 'upcoming events on visible adjacent-month days remain in the agenda');
  assert.equal(agendaTimer.delay, 30 * 60 * 1000, 'refresh is scheduled for the next event end');
  fixedInstant = '2027-01-01T01:00:00.000Z';
  agendaTimer.callback();
  assert.doesNotMatch(refreshedAgenda, /En cours/, 'the agenda refreshes when an event ends without a page reload');
  assert.match(refreshedAgenda, /Jusqu’à minuit/);
  fixedInstant = '2027-01-02T00:00:00.000Z';
  agendaTimer.callback();
  assert.doesNotMatch(refreshedAgenda, /Jusqu’à minuit/, 'midnight ends on the following day');
  assert.match(refreshedAgenda, /Mois suivant/);
  fixedInstant = '2027-01-01T00:30:00.000Z';
  browser.window.BoanCalendar.filter('Formation');
  assert.doesNotMatch(mount.innerHTML, /class="calendar-agenda-event"/, 'the mobile agenda respects the category filter');
  assert.match(mount.innerHTML, /Aucun événement à venir pour cette période/);
  browser.window.BoanCalendar.filter('');
  fixtureExtraEvents = [{
    id: 'weekend', title: 'Rendez-vous dimanche', date: '2027-01-03', start: '14:00', end: '15:00',
    category: 'Client', creatorRole: 'fondateur', version: 1
  }];
  browser.window.BoanCalendar.setView('Semaine de travail');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /class="calendar-mobile-agenda"[\s\S]*class="calendar-agenda-event"[\s\S]*UI/,
    'the workweek includes its events in the mobile agenda');
  assert.doesNotMatch(mount.innerHTML, /Rendez-vous dimanche/, 'the workweek excludes weekend events');
  browser.window.BoanCalendar.setView('Semaine');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /class="calendar-mobile-agenda"[\s\S]*Rendez-vous dimanche/,
    'the full-week mobile agenda includes Sunday');
  fixtureExtraEvents = [];
  browser.window.BoanCalendar.setView('Mois');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  const eventDay = '2027-01-01';
  assert.ok(mount.innerHTML.includes('BoanCalendar.openDay(\'' + eventDay + '\')'),
    'occupied dates open their events rather than the creation form');
  browser.window.BoanCalendar.openDay(eventDay);
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), true);
  assert.match(mount.innerHTML, /Organisé par Direction/);
  assert.match(mount.innerHTML, /role="dialog" aria-modal="true"/,
    'event details open in an accessible foreground dialog');
  assert.match(mount.innerHTML, /calendar-editor calendar-compact/);
  assert.match(mount.innerHTML, /Rejoindre la réunion/);
  assert.match(mount.innerHTML, /Serez-vous disponible \?[\s\S]*>Disponible<\/button>[\s\S]*>Peut-être<\/button>[\s\S]*>Indisponible<\/button>/);
  assert.doesNotMatch(mount.innerHTML, /<form|<fieldset|name="title"|>Supprimer<\/button>/,
    'another actor sees no editing form or destructive controls');
  delayRsvp = true;
  browser.window.BoanCalendar.respond('confirmed');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  const rsvpRequest = requests.find(function(item) { return item.action === 'rsvp'; });
  assert.equal(rsvpRequest.actorRole, 'rga');
  assert.equal(rsvpRequest.response, 'confirmed');
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), true, 'the dialog remains open until the server confirms');
  assert.doesNotMatch(mount.innerHTML, /calendar-compact-backdrop is-closing/);
  assert.match(mount.innerHTML, /Enregistrement…/, 'the pending write is visible before confirmation');
  delayRsvp = false;
  releaseRsvp();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /calendar-compact-backdrop is-closing/, 'a confirmed response starts the exit animation');
  assert.match(mount.innerHTML, /Disponibilité confirmée/);
  await new Promise(function(resolve) { setTimeout(resolve, 450); });
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), false, 'a successful response closes automatically');
  assert.doesNotMatch(mount.innerHTML, /calendar-rsvp-dot/,
    'the pending mark disappears after the invitee responds');
  browser.window.BoanCalendar.open(0);
  assert.match(mount.innerHTML, /Disponibilité confirmée/, 'the saved response remains available when reopening');
  failRsvp = true;
  browser.window.BoanCalendar.respond('unavailable');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /calendar-editor-error" role="alert">Événement modifié ailleurs/);
  assert.match(mount.innerHTML, /Disponibilité confirmée/, 'a failed response does not appear saved');
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), true, 'a failed response keeps the dialog open');
  failRsvp = false;
  browser.window.BoanCalendar.respond('tentative');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.equal(requests.filter(function(item) { return item.action === 'rsvp'; }).pop().expectedVersion, 2,
    'changing a response uses the version returned by the first write');
  assert.match(mount.innerHTML, /Réponse provisoire enregistrée/);
  await new Promise(function(resolve) { setTimeout(resolve, 450); });
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), false);
  browser.window.BoanCalendar.open(0);
  assert.match(mount.innerHTML, /Réponse provisoire enregistrée/);
  browser.window.BoanCalendar.respond('unavailable');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /Indisponibilité enregistrée/);
  browser.window.BoanCalendar.close();
  browser.window.BoanCalendar.open(0);
  await new Promise(function(resolve) { setTimeout(resolve, 450); });
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), true, 'an earlier closing timer does not close a newly opened dialog');
  assert.match(mount.innerHTML, /Indisponibilité enregistrée/, 'reopening before refresh retains the saved answer');
  assert.doesNotMatch(mount.innerHTML, />Supprimer<\/button>/, 'other roles cannot see the delete action');
  const beforeDeniedAction = requests.length;
  browser.window.BoanCalendar.chooseAction('delete');
  assert.equal(requests.length, beforeDeniedAction);
  fixtureExtraEvents = [
    { id:'uninvited', title:'Invitation ciblée', date:'2027-01-01', start:'09:00', end:'10:00',
      category:'Réunion', creatorRole:'fondateur', version:1, attendees:['fallou'], responses:{} },
    { id:'cancelled', title:'Réunion annulée', date:'2027-01-01', start:'09:00', end:'10:00',
      category:'Réunion', creatorRole:'fondateur', version:1, attendees:['rga'], responses:{}, cancelled:true }
  ];
  browser.window.BoanCalendar.load();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  browser.window.BoanCalendar.openDay('2027-01-01');
  assert.match(mount.innerHTML, /calendar-day-choice[\s\S]*Invitation ciblée[\s\S]*Réunion annulée/,
    'a date with multiple events opens a choice rather than a creation form');
  assert.doesNotMatch(mount.innerHTML, /<form/);
  for (const index of [1,2]) {
    browser.window.BoanCalendar.open(index);
    assert.doesNotMatch(mount.innerHTML, /class="calendar-rsvp"/,
      'uninvited actors and cancelled events cannot display response actions');
  }
  fixtureExtraEvents = [];
  fixtureOwner = 'rga';
  browser.window.BoanCalendar.enter();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  browser.window.BoanCalendar.open(0);
  assert.match(mount.innerHTML, />Supprimer<\/button>/, 'RGA view may delete its own role’s events');
  assert.match(mount.innerHTML, /rappels sont indépendants des invitations/, 'Existing event details retain explanatory text');
  fixtureExtraEvents = [{
    id:'series-ui',title:'Série UI',date:'2027-01-15',occurrenceDate:'2027-01-15',
    parentDate:'2027-01-01',parentRecurrence:'weekly-2',recurrence:'weekly-2',recurring:true,
    start:'09:00',end:'10:00',category:'Réunion',creatorRole:'rga',version:1,attendees:[],responses:{}
  }];
  browser.window.BoanCalendar.load();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  browser.window.BoanCalendar.open(1);
  const seriesDraft = {title:'Série UI',date:'2027-01-15',startHour:'09',startMinute:'00',
    endHour:'10',endMinute:'00',category:'Réunion',recurrence:'monthly'};
  browser.window.BoanCalendar.save({preventDefault:function(){},currentTarget:seriesDraft});
  const updatesBeforeScope = requests.filter(item => item.action === 'update').length;
  browser.window.BoanCalendar.applyScope('occurrence');
  assert.equal(requests.filter(item => item.action === 'update').length, updatesBeforeScope);
  assert.match(mount.innerHTML, /Pour modifier la fréquence, choisis « Toute la série »/);
  browser.window.BoanCalendar.applyScope('series');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.equal(requests.filter(item => item.action === 'update').pop().event.date, '2027-01-01',
    'Editing a later occurrence as a series preserves its original anchor');
  assert.equal(requests.filter(item => item.action === 'update').pop().event.recurrence, 'monthly');
  fixtureExtraEvents = [];
  browser.window.BoanCalendar.newAt('2026-12-23', 9);
  const creationDialog = mount.innerHTML.slice(mount.innerHTML.indexOf('class="calendar-editor-backdrop"'));
  assert.match(creationDialog, /participants avec un compte et les rôles choisis pour les rappels voient l’événement/);
  assert.match(creationDialog, /rappels sont indépendants des invitations/);
  assert.match(creationDialog, /Participants[\s\S]*Rôles concernés par les rappels[\s\S]*Lien Google Meet/,
    'The creation form retains clear field labels');
  assert.doesNotMatch(mount.innerHTML, /type="time"/, 'Time controls never depend on browser AM/PM locale');
  assert.match(mount.innerHTML, /Heure de début/);
  assert.match(mount.innerHTML, /name="recurrence"[\s\S]*Toutes les 2 semaines[\s\S]*Toutes les 3 semaines[\s\S]*Chaque mois/);
  for (const participant of ['gerant','cnaas','veto','autre']) {
    assert.ok(mount.innerHTML.includes('aria-pressed="false" onclick="BoanCalendar.toggleAttendee(\''+participant+'\',this)"'));
    browser.window.BoanCalendar.toggleAttendee(participant);
    assert.ok(mount.innerHTML.includes('aria-pressed="true" onclick="BoanCalendar.toggleAttendee(\''+participant+'\',this)"'));
  }
  assert.match(mount.innerHTML, /aria-pressed="false" onclick="BoanCalendar.toggleAttendee\('fondateur',this\)"/,
    'other actors are not invited by default');
  assert.match(mount.innerHTML, /aria-pressed="false" onclick="BoanCalendar.toggleAttendee\('fallou',this\)"/);
  browser.window.BoanCalendar.toggleAttendee('fallou');
  const draft = { title: 'Réunion test', date: '2026-12-23', startHour: '14', startMinute: '05',
    endHour: '15', endMinute: '30', category: 'Réunion', recurrence:'weekly-2', meetUrl: 'https://meet.google.com/abc-defg-hij' };
  browser.window.BoanCalendar.updateDraft(draft);
  browser.window.BoanCalendar.filter('Réunion');
  assert.match(mount.innerHTML, /value="weekly-2" selected/, 'The selected frequency remains visibly selected after redraw');
  assert.match(mount.innerHTML, /value="14" selected/, 'A calendar redraw preserves the chosen hour');
  assert.match(mount.innerHTML, /value="Réunion test"/, 'A calendar redraw preserves the unfinished title');
  browser.window.BoanCalendar.save({ preventDefault: function() {}, currentTarget: draft });
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  const createdRequest = requests.find(function(item) { return item.action === 'create'; });
  assert.equal(createdRequest.actorRole, 'rga');
  assert.equal(createdRequest.event.start, '14:05');
  assert.equal(createdRequest.event.end, '15:30');
  assert.equal(createdRequest.event.recurrence, 'weekly-2');
  assert.deepEqual(createdRequest.event.attendees, ['gerant','cnaas','veto','autre','fallou']);
  assert.deepEqual(createdRequest.event.concernedRoles, ['rga'], 'only the organizer receives reminders by default');
  assert.equal(createdRequest.event.meetUrl, 'https://meet.google.com/abc-defg-hij');
  browser.window.BoanCalendar.slot({clientY:100,currentTarget:{getBoundingClientRect:()=>({top:100})}}, '2026-12-23');
  assert.match(mount.innerHTML, /name="startHour"[^>]*><option value="00" selected/,
    'clicking the first grid slot creates an event at midnight');
  assert.match(mount.innerHTML, /name="endHour"[^>]*>[\s\S]*?<option value="01" selected/,
    'the midnight slot ends at 01:00');
  assert.match(mount.innerHTML, /name="endMinute"[^>]*>[\s\S]*?<option value="01">01<\/option>/,
    'end minutes remain available for events in the first hour');
  const earlyDraft = { title:'Début de journée', date:'2026-12-23', startHour:'00', startMinute:'00',
    endHour:'00', endMinute:'01', category:'Réunion' };
  browser.window.BoanCalendar.save({ preventDefault:function() {}, currentTarget:earlyDraft });
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  const earlyRequest = requests.filter(function(item) { return item.action === 'create'; }).pop();
  assert.equal(earlyRequest.event.start, '00:00');
  assert.equal(earlyRequest.event.end, '00:01');
  browser.window.BoanCalendar.newAt('2026-12-23', 23);
  assert.match(mount.innerHTML, /value="23" selected/, 'a late slot starts at 23:00');
  assert.match(mount.innerHTML, /name="endHour"[^>]*><option value="00" selected/,
    'the late slot ends at midnight');
  const lateDraft = { title: 'Fin de journée', date: '2026-12-23', startHour: '23', startMinute: '30',
    endHour: '00', endMinute: '00', category: 'Réunion' };
  browser.window.BoanCalendar.save({ preventDefault: function() {}, currentTarget: lateDraft });
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  const lateRequest = requests.filter(function(item) { return item.action === 'create'; }).pop();
  assert.equal(lateRequest.event.end, '00:00', 'midnight is submitted as the end of the selected day');
  fixtureExtraEvents = [
    { id:'early', title:'Avant l’aube', date:'2027-01-01', start:'00:00', end:'01:00',
      category:'Réunion', creatorRole:'rga', version:1 },
    { id:'dawn', title:'Aube', date:'2027-01-01', start:'05:30', end:'06:00',
      category:'Réunion', creatorRole:'rga', version:1 },
    { id:'late', title:'Soir', date:'2027-01-01', start:'23:00', end:'00:00',
      category:'Réunion', creatorRole:'rga', version:1 },
    { id:'last', title:'Dernière minute', date:'2027-01-01', start:'23:59', end:'00:00',
      category:'Réunion', creatorRole:'rga', version:1 }
  ];
  browser.window.BoanCalendar.setView('Jour');
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /calendar-hours"><div class="calendar-hour-label">00:00<\/div>/,
    'the day grid begins at midnight');
  assert.match(mount.innerHTML, /calendar-hour-label">05:00<\/div>/, 'the day grid includes 05:00');
  assert.match(mount.innerHTML, /calendar-hour-end">00:00/, 'the day grid ends at midnight');
  assert.match(mount.innerHTML, /top:0px;height:48px[^"]*"[^>]*>00:00–01:00/,
    'a midnight event occupies the first hour');
  assert.match(mount.innerHTML, /top:264px;height:24px[^"]*"[^>]*>05:30–06:00/,
    'an early event is positioned at its actual time');
  assert.match(mount.innerHTML, /top:1104px;height:48px[^"]*"[^>]*>23:00–00:00/,
    'a midnight-ending event occupies its full duration in the grid');
  assert.match(mount.innerHTML, /top:1130px;height:22px[^"]*"[^>]*>23:59–00:00/,
    'short late events remain clickable without extending beyond midnight');
  fixtureExtraEvents = [];
  browser.window.BoanCalendar.newAt('2026-12-23', 9);
  var escapedDialog = false;
  browser.window.BoanCalendar.dialogKey({
    key: 'Escape',
    preventDefault: function() { escapedDialog = true; }
  });
  assert.equal(escapedDialog, true, 'Escape closes the foreground event dialog');
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), false);
  assert.doesNotMatch(mount.innerHTML, /calendar-editor-backdrop/);
  for (const [role,others] of [
    ['fondateur',['rga','fallou']], ['rga',['fondateur','fallou']], ['commerciale',['fondateur','rga']]
  ]) {
    fakeWindow.S.user = role;
    browser.window.BoanCalendar.enter();
    await new Promise(function(resolve) { setTimeout(resolve, 0); });
    browser.window.BoanCalendar.newAt('2026-12-23', 9);
    for (const other of others) {
      assert.ok(mount.innerHTML.includes('aria-pressed="false" onclick="BoanCalendar.toggleAttendee(\''+other+'\',this)"'),
        role + ' does not invite ' + other + ' by default');
    }
    const self = role === 'commerciale' ? 'fallou' : role;
    assert.ok(!mount.innerHTML.includes('BoanCalendar.toggleAttendee(\''+self+'\',this)'),
      'the organizer cannot invite themselves');
  }
  fakeWindow.S.user = 'fondateur';
  fixtureOwner = 'rga';
  browser.window.BoanCalendar.enter();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  browser.window.BoanCalendar.open(0);
  assert.match(mount.innerHTML, /calendar-editor calendar-compact/);
  assert.doesNotMatch(mount.innerHTML, /<form|>Supprimer<\/button>/,
    'the founder also gets the compact view for another actor’s event');
  assert.match(mount.innerHTML, /Serez-vous disponible \?/,
    'the founder can respond to an invitation without opening the editing form');
  browser.window.BoanCalendar.close();
  fakeWindow.S.authRole = 'gerant';
  fakeWindow.S.user = 'gerant';
  fixtureOwner = 'fondateur';
  browser.window.BoanCalendar.enter();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /Mes invitations/);
  assert.doesNotMatch(mount.innerHTML, /aria-label="Nouvel événement"/, 'The manager cannot create events');
  browser.window.BoanCalendar.newAt('2026-12-23', 9);
  assert.equal(browser.window.BoanCalendar.isEditorOpen(), false);
  browser.window.BoanCalendar.open(0);
  assert.match(mount.innerHTML, /Serez-vous disponible \?/);
  assert.doesNotMatch(mount.innerHTML, /<form|>Supprimer<\/button>/);
  browser.window.BoanCalendar.close();
  fakeWindow.S.authRole = 'rga';
  fakeWindow.S.user = 'rga';
  browser.window.BoanCalendar.enter();
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.doesNotMatch(mount.innerHTML, /Vue RGA/,
    'the restricted-view notice is not shown to an actor using their own RGA session');
  fakeWindow.S.authRole = 'fondateur';
  fakeWindow.S.user = 'fondateur';
  const pendingLists = [];
  browser.fetch = function() {
    return new Promise(function(resolve) { pendingLists.push(resolve); });
  };
  browser.window.BoanCalendar.setView('Jour');
  browser.window.BoanCalendar.setView('Semaine');
  function listResponse(title, role) {
    return { ok: true, json: async function() {
      return { ok: true, role: role || 'fondateur', events: [{
        id: title, title: title, date: '2027-01-01', start: '09:00', end: '10:00',
        category: 'Réunion', creatorRole: 'fondateur', version: 1
      }] };
    } };
  }
  pendingLists[1](listResponse('Période actuelle'));
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  pendingLists[0](listResponse('Ancienne période'));
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /Période actuelle/, 'a late response cannot replace the selected period');
  assert.doesNotMatch(mount.innerHTML, /Ancienne période/);
  browser.window.BoanCalendar.setView('Jour');
  fakeWindow.S.user = 'rga';
  browser.window.BoanCalendar.load();
  assert.doesNotMatch(mount.innerHTML, /Période actuelle/, 'switching roles clears the previous role’s events immediately');
  pendingLists[3](listResponse('Vue RGA actuelle', 'rga'));
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  pendingLists[2](listResponse('Vue Direction périmée'));
  await new Promise(function(resolve) { setTimeout(resolve, 0); });
  assert.match(mount.innerHTML, /Vue RGA actuelle/);
  assert.doesNotMatch(mount.innerHTML, /Vue Direction périmée/, 'a late response cannot reveal the previous role’s events');
  if (priorTz === undefined) delete process.env.TZ;
  else process.env.TZ = priorTz;
  console.log('Calendrier: validations, droits, récurrences, exceptions, concurrence, Redis et fuseau testés.');
}

run().catch(function(error) {
  console.error(error);
  process.exitCode = 1;
});
