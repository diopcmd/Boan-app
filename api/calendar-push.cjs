'use strict';

const {createHash, randomUUID} = require('node:crypto');
const calendarModule = require('./calendrier-handler.cjs');
const parcours = require('../services/gerant-parcours.js');

const SUBSCRIPTIONS = 'boanr:calendar:push:subscriptions:v1';
const MAX_SUBSCRIPTIONS = 200;
const ROLES = ['fondateur', 'rga', 'fallou', 'gerant'];
const LEAD_MS = 60 * 60 * 1000;
const DAY_WINDOW_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_MS = 8 * 60 * 60 * 1000;
const DAILY_CHECK_MS = 30 * 60 * 1000;
const JOB_INTERVAL_MS = 15 * 60 * 1000;

function redisConfig(env) {
  if (env.CALENDAR_TEST_MODE === '1') {
    const url = String(env.CALENDAR_TEST_REDIS_URL || '');
    const token = String(env.CALENDAR_TEST_REDIS_TOKEN || '');
    const testSheet = String(env.CALENDAR_TEST_SPREADSHEET_ID || '');
    const productionSheet = String(env.CALENDAR_PRODUCTION_SPREADSHEET_ID || '');
    if (!url || !token || !testSheet || !productionSheet || testSheet === productionSheet
      || testSheet !== String(env.SID_FONDATEUR || '')
      || [env.CALENDAR_REDIS_REST_URL,env.UPSTASH_REDIS_REST_URL,env.KV_REST_API_URL]
        .filter(Boolean).map(function(value) { return String(value).replace(/\/+$/, ''); }).includes(url.replace(/\/+$/, ''))
      || [env.CALENDAR_REDIS_REST_TOKEN,env.UPSTASH_REDIS_REST_TOKEN,env.KV_REST_API_TOKEN].filter(Boolean).map(String).includes(token)) {
      throw new Error('Configuration calendrier de test non isolée.');
    }
    return {url:url.replace(/\/+$/, ''),token:token};
  }
  const direct = env.CALENDAR_REDIS_REST_URL || env.CALENDAR_REDIS_REST_TOKEN
    || env.UPSTASH_REDIS_REST_URL || env.UPSTASH_REDIS_REST_TOKEN;
  const url = direct ? env.CALENDAR_REDIS_REST_URL || env.UPSTASH_REDIS_REST_URL : env.KV_REST_API_URL;
  const token = direct ? env.CALENDAR_REDIS_REST_TOKEN || env.UPSTASH_REDIS_REST_TOKEN : env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error('Stockage des notifications indisponible.');
  return {url:String(url).replace(/\/+$/, ''), token:String(token)};
}

function createRedis(env, request) {
  const config = redisConfig(env);
  return async function(parts) {
    const response = await request(config.url, {
      method:'POST',
      headers:{Authorization:'Bearer ' + config.token, 'Content-Type':'application/json'},
      body:JSON.stringify(parts)
    });
    const data = await response.json();
    if (!response.ok || !data || data.error || !Object.prototype.hasOwnProperty.call(data, 'result')) {
      throw new Error('Stockage des notifications indisponible.');
    }
    return data.result;
  };
}

function endpointId(endpoint) {
  return createHash('sha256').update(endpoint).digest('hex');
}

function validKey(value, size, prefix) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length === size && (!prefix || decoded[0] === prefix)
    && decoded.toString('base64url') === value;
}

function validateSubscription(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || typeof input.endpoint !== 'string' || input.endpoint.length > 2048
    || !input.keys || !validKey(input.keys.p256dh, 65, 4) || !validKey(input.keys.auth, 16)) return null;
  let url;
  try { url = new URL(input.endpoint); } catch (error) { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
    || !(host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com'
      || host.endsWith('.push.apple.com'))) return null;
  return {endpoint:url.href, keys:{p256dh:input.keys.p256dh, auth:input.keys.auth}};
}

function configuration(env) {
  redisConfig(env);
  if (!validKey(env.WEB_PUSH_PUBLIC_KEY, 65, 4) || !validKey(env.WEB_PUSH_PRIVATE_KEY, 32)
    || !env.WEB_PUSH_SUBJECT || !env.QSTASH_CURRENT_SIGNING_KEY || !env.QSTASH_NEXT_SIGNING_KEY
    || !env.QSTASH_PUSH_URL) throw new Error('Notifications push non configurées.');
  let destination;
  try { destination = new URL(env.QSTASH_PUSH_URL); } catch (error) {
    throw new Error('Adresse du planificateur invalide.');
  }
  if (destination.protocol !== 'https:' || destination.username || destination.password
    || destination.hash || destination.search || destination.pathname !== '/api/calendar-push-job') {
    throw new Error('Adresse du planificateur invalide.');
  }
  return {publicKey:env.WEB_PUSH_PUBLIC_KEY, subject:env.WEB_PUSH_SUBJECT, destination:destination.href};
}

function createSubscriptionHandler(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const request = opts.fetch || fetch;
  const calendar = opts.calendar || calendarModule.createHandler({env:env, fetch:request});
  return async function(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ok:false, error:'Méthode non autorisée.'});
    const session = calendar.verifySession(req.headers['x-session-token']);
    if (!session) return res.status(401).json({ok:false, error:'Session invalide.'});
    if (ROLES.indexOf(session.role) < 0) return res.status(403).json({ok:false, error:'Rôle non autorisé.'});
    const body = req.body || {};
    try {
      const config = configuration(env);
      if (body.action === 'config') return res.status(200).json({ok:true, publicKey:config.publicKey});
      if (body.action !== 'subscribe' && body.action !== 'unsubscribe' && body.action !== 'status') {
        return res.status(400).json({ok:false, error:'Action inconnue.'});
      }
      const subscription = validateSubscription(body.subscription);
      if (!subscription) return res.status(400).json({ok:false, error:'Abonnement invalide.'});
      const redis = createRedis(env, request);
      const key = endpointId(subscription.endpoint);
      if (body.action === 'status') {
        const stored = await redis(['HGET',SUBSCRIPTIONS,key]);
        let record = null;
        if (stored) {
          try { record = JSON.parse(stored); } catch (error) {
            throw new Error('Abonnement enregistré illisible.');
          }
        }
        return res.status(200).json({ok:true, enabled:!!(record && record.role === session.role
          && JSON.stringify(record.subscription) === JSON.stringify(subscription))});
      } else if (body.action === 'subscribe') {
        const record = JSON.stringify({role:session.role, subscription:subscription});
        const script = "if redis.call('HEXISTS',KEYS[1],ARGV[1])==0 and redis.call('HLEN',KEYS[1])>=tonumber(ARGV[3]) then return 0 end; redis.call('HSET',KEYS[1],ARGV[1],ARGV[2]); return 1";
        const saved = await redis(['EVAL',script,'1',SUBSCRIPTIONS,key,record,String(MAX_SUBSCRIPTIONS)]);
        if (Number(saved) !== 1) return res.status(409).json({ok:false, error:'Limite d’appareils atteinte.'});
      } else {
        const script = "local v=redis.call('HGET',KEYS[1],ARGV[1]); if not v then return 1 end; local ok,r=pcall(cjson.decode,v); if not ok or r.role~=ARGV[2] then return 0 end; redis.call('HDEL',KEYS[1],ARGV[1]); return 1";
        const removed = await redis(['EVAL',script,'1',SUBSCRIPTIONS,key,session.role]);
        if (Number(removed) !== 1) return res.status(403).json({ok:false, error:'Abonnement associé à un autre rôle.'});
      }
      return res.status(200).json({ok:true});
    } catch (error) {
      console.error('[calendar-push] configuration ou stockage indisponible:', error.message);
      return res.status(503).json({ok:false, error:error.message || 'Notifications indisponibles.'});
    }
  };
}

function reminderKind(event, now) {
  if (!event || event.cancelled || event.seriesCancelled || event.deleted
    || !Array.isArray(event.concernedRoles)
    || !/^\d{4}-\d{2}-\d{2}$/.test(event.date || '')
    || !/^([01]\d|2[0-3]):[0-5]\d$/.test(event.start || '')) return null;
  const remaining = Date.parse(event.date + 'T' + event.start + ':00Z') - now;
  if (remaining > 0 && remaining <= LEAD_MS) return 'soon';
  if (remaining > DAY_MS - DAY_WINDOW_MS && remaining <= DAY_MS) return 'day';
  return null;
}

function dueEvents(events, now) {
  return events.filter(function(event) { return reminderKind(event, now) !== null; });
}

function dailyDeadline(now) {
  const day = parcours.questionnaireDay(now);
  return day ? Date.parse(day + 'T18:00:00Z') + DAILY_MS : null;
}

async function deliverDue(options) {
  const env = options.env;
  const now = options.now;
  const redis = options.redis;
  const events = dueEvents(options.events, now);
  const values = await redis(['HGETALL',SUBSCRIPTIONS]);
  if (!Array.isArray(values) || values.length % 2 !== 0 || values.length > MAX_SUBSCRIPTIONS * 2) {
    throw new Error('Liste des abonnements illisible.');
  }
  const pending = [];
  for (let i=0; i<values.length; i+=2) {
    let record;
    try { record = JSON.parse(values[i+1]); } catch (error) {
      throw new Error('Abonnement enregistré illisible.');
    }
    const subscription = validateSubscription(record && record.subscription);
    if (!subscription || ROLES.indexOf(record.role) < 0 || endpointId(subscription.endpoint) !== values[i]) {
      throw new Error('Abonnement enregistré invalide.');
    }
    events.forEach(function(event) {
      if (record.role !== 'gerant' && event.concernedRoles.indexOf(record.role) >= 0) {
        pending.push({id:values[i], raw:values[i+1], subscription:subscription, event:event,
          role:record.role, kind:reminderKind(event, now)});
      }
    });
    const deadline = options.daily && dailyDeadline(now);
    if (deadline && record.role === 'gerant') {
      const day = new Date(deadline - DAILY_MS).toISOString().slice(0,10);
      const fingerprint = createHash('sha256').update(JSON.stringify(['daily-gerant',day,values[i]])).digest('hex');
      const existing = await redis(['GET','boanr:calendar:push:sent:' + fingerprint]);
      if (existing !== null && typeof existing !== 'string') throw new Error('État du rappel quotidien invalide.');
      if (existing !== null) continue;
      pending.push({id:values[i], raw:values[i+1], subscription:subscription,
        role:record.role, kind:'daily', deadline:deadline, fingerprint:fingerprint});
    }
  }
  if (options.daily && pending.length) {
    const completed = await options.readDailyCompletion();
    if (typeof completed !== 'boolean') throw new Error('État de la fiche invalide.');
    if (completed) pending.length = 0;
  }
  let sent=0, failed=0, expired=0, next=0;
  async function worker() {
    while (next < pending.length) {
      const item = pending[next++];
      const event = item.event;
      const currentTime = options.clock ? options.clock() : now;
      let start, fingerprint;
      if (item.kind === 'daily') {
        if (dailyDeadline(currentTime) !== item.deadline) continue;
        start = item.deadline;
        fingerprint = item.fingerprint;
      } else {
        start = Date.parse(event.date + 'T' + event.start + ':00Z');
        if (reminderKind(event, currentTime) !== item.kind) continue;
        const identity = [event.seriesId || event.id, event.recurring ? event.occurrenceDate : '',
          event.date, event.start, item.id];
        if (item.kind === 'day') identity.push('24h');
        fingerprint = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
      }
      const key = 'boanr:calendar:push:sent:' + fingerprint;
      const reservation = randomUUID();
      if (await redis(['SET',key,reservation,'NX','EX','60']) !== 'OK') continue;
      try {
        const remaining = Math.max(1, Math.floor((start - currentTime
          - (item.kind === 'day' ? DAY_MS - DAY_WINDOW_MS : 0)) / 1000));
        const payload = {tag:fingerprint,role:item.role};
        if (item.kind !== 'daily') {
          payload.title = typeof event.title === 'string'
            ? event.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0,120) : '';
        }
        if (item.kind === 'day') payload.lead = 'day';
        if (item.kind === 'daily') payload.kind = 'daily';
        await options.send(item.subscription, JSON.stringify(payload), {
          vapidDetails:{subject:env.WEB_PUSH_SUBJECT, publicKey:env.WEB_PUSH_PUBLIC_KEY, privateKey:env.WEB_PUSH_PRIVATE_KEY},
          TTL:remaining, timeout:8000, topic:fingerprint.slice(0,32)
        });
        const confirmed = await redis(['EVAL',"if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; redis.call('SET',KEYS[1],'sent','EX',172800); return 1",'1',key,reservation]);
        if (Number(confirmed) !== 1) throw new Error('Confirmation du rappel impossible.');
        sent++;
      } catch (error) {
        const status = Number(error && error.statusCode);
        if (status === 404 || status === 410) {
          await redis(['EVAL',"if redis.call('HGET',KEYS[1],ARGV[1])==ARGV[2] then return redis.call('HDEL',KEYS[1],ARGV[1]) end; return 0",'1',SUBSCRIPTIONS,item.id,item.raw]);
          expired++;
        } else {
          console.error('[calendar-push] envoi non confirmé:', status || 'erreur réseau ou fournisseur');
          failed++;
        }
        await redis(['EVAL',"if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",'1',key,reservation]);
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(5,pending.length)}, worker));
  if (events.length || pending.length) {
    console.info('[calendar-push] bilan:', JSON.stringify({
      eventsDue:events.length, subscriptions:values.length / 2, matched:pending.length,
      sent:sent, failed:failed, expired:expired
    }));
  }
  return {sent:sent, failed:failed, expired:expired};
}

function createJobHandler(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const request = opts.fetch || fetch;
  const calendar = opts.calendar || calendarModule.createHandler({env:env, fetch:request});
  const verify = opts.verify || async function(signature, body, destination) {
    const Receiver = require('@upstash/qstash').Receiver;
    return new Receiver({currentSigningKey:env.QSTASH_CURRENT_SIGNING_KEY, nextSigningKey:env.QSTASH_NEXT_SIGNING_KEY, devMode:false})
      .verify({signature:signature, body:body, url:destination});
  };
  const send = opts.send || require('web-push').sendNotification;
  const clock = opts.now || Date.now;
  return async function(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ok:false, error:'Méthode non autorisée.'});
    let config;
    try { config = configuration(env); } catch (error) {
      return res.status(503).json({ok:false, error:'Notifications push non configurées.'});
    }
    const chunks = [];
    let length = 0;
    try {
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk);
        length += bytes.length;
        if (length > 1024) return res.status(413).json({ok:false, error:'Requête trop volumineuse.'});
        chunks.push(bytes);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      if (!await verify(String(req.headers['upstash-signature'] || ''), body, config.destination)) {
        return res.status(401).json({ok:false, error:'Signature invalide.'});
      }
    } catch (error) {
      console.error('[calendar-push] signature ou requête invalide');
      return res.status(401).json({ok:false, error:'Signature invalide.'});
    }
    try {
      const now = clock();
      const redis = createRedis(env,request);
      let daily = {sent:0, failed:0, expired:0};
      if (dailyDeadline(now) && now % DAILY_CHECK_MS < JOB_INTERVAL_MS) {
        try {
          daily = await deliverDue({env:env, now:now, clock:clock, redis:redis, events:[], daily:true, send:send,
            readDailyCompletion:function() { return calendar.readManagerCompletion(now); }});
        } catch (error) {
          console.error('[calendar-push] vérification du rappel quotidien indisponible');
          daily.failed++;
        }
      }
      const from = new Date(now).toISOString().slice(0,10);
      const to = new Date(now + DAY_MS).toISOString().slice(0,10);
      const events = await calendar.readReminderEvents(from, to);
      const result = await deliverDue({env:env, now:now, clock:clock, redis:redis, events:events, send:send});
      result.sent += daily.sent;
      result.failed += daily.failed;
      result.expired += daily.expired;
      if (result.failed) return res.status(503).json({ok:false, error:'Certains rappels restent à envoyer.', result:result});
      return res.status(200).json({ok:true, result:result});
    } catch (error) {
      console.error('[calendar-push] traitement indisponible:', error.message);
      return res.status(503).json({ok:false, error:'Traitement des rappels indisponible.'});
    }
  };
}

module.exports = {createSubscriptionHandler, createJobHandler, createRedis, configuration, deliverDue, dueEvents, validateSubscription};
