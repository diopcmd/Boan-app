'use strict';

const assert = require('node:assert/strict');
const {Readable} = require('node:stream');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {MessageChannel} = require('node:worker_threads');
const webPush = require('web-push');
const push = require('../api/calendar-push.cjs');
const calendarHandler = require('../api/calendrier-handler.cjs');

const vapid = webPush.generateVAPIDKeys();
const env = {
  WEB_PUSH_PUBLIC_KEY:vapid.publicKey, WEB_PUSH_PRIVATE_KEY:vapid.privateKey,
  WEB_PUSH_SUBJECT:'mailto:notifications@example.invalid',
  QSTASH_CURRENT_SIGNING_KEY:'test-current', QSTASH_NEXT_SIGNING_KEY:'test-next',
  QSTASH_PUSH_URL:'https://example.invalid/api/calendar-push-job',
  UPSTASH_REDIS_REST_URL:'https://redis.example.invalid', UPSTASH_REDIS_REST_TOKEN:'test-token'
};
const subscription = {
  endpoint:'https://fcm.googleapis.com/fcm/send/fictional',
  keys:{p256dh:Buffer.concat([Buffer.from([4]),Buffer.alloc(64,1)]).toString('base64url'),
    auth:Buffer.alloc(16,2).toString('base64url')}
};
const subscriptions = new Map(), reservations = new Map();
async function redis(parts) {
  const [command] = parts;
  if (command === 'HGETALL') return Array.from(subscriptions.entries()).flat();
  if (command === 'HGET') return subscriptions.get(parts[2]) || null;
  if (command === 'GET') return reservations.has(parts[1]) ? reservations.get(parts[1]) : null;
  if (command === 'SET') {
    if (reservations.has(parts[1])) return null;
    reservations.set(parts[1],parts[2]); return 'OK';
  }
  if (command !== 'EVAL') throw Error('Unexpected Redis command');
  const script=parts[1], key=parts[3], first=parts[4], second=parts[5];
  if (script.includes("HEXISTS")) {
    if (!subscriptions.has(first) && subscriptions.size>=Number(parts[6])) return 0;
    subscriptions.set(first,second); return 1;
  }
  if (script.includes('cjson.decode')) {
    const stored=subscriptions.get(first);
    if (!stored) return 1;
    if (JSON.parse(stored).role!==second) return 0;
    subscriptions.delete(first); return 1;
  }
  if (script.includes("HGET")) {
    if (subscriptions.get(first)!==second) return 0;
    subscriptions.delete(first); return 1;
  }
  if (reservations.get(key)!==first) return 0;
  if (script.includes("'sent'")) {reservations.set(key,'sent'); return 1;}
  return reservations.delete(key) ? 1 : 0;
}
async function fakeFetch(url, options) {
  assert.equal(url,env.UPSTASH_REDIS_REST_URL);
  return {ok:true,json:async()=>({result:await redis(JSON.parse(options.body))})};
}
function response() {
  return {code:200, body:null, status(value){this.code=value;return this;},
    json(value){this.body=value;return this;}};
}
function event(overrides) {
  return Object.assign({id:'sim-1',seriesId:'',recurring:false,date:'2026-12-24',start:'10:00',
    title:'Réunion fictive',concernedRoles:['rga'],cancelled:false,deleted:false},overrides);
}

async function main() {
  assert.ok(push.validateSubscription(subscription));
  assert.equal(push.validateSubscription({...subscription,endpoint:'https://localhost/private'}),null);
  assert.equal(push.validateSubscription({...subscription,endpoint:'https://fcm.googleapis.com.evil.invalid/a'}),null);
  assert.equal(push.validateSubscription({...subscription,keys:{...subscription.keys,auth:'invalid'}}),null);
  assert.throws(()=>push.configuration({...env,CALENDAR_TEST_MODE:'1',CALENDAR_TEST_SPREADSHEET_ID:'test-sheet',
    CALENDAR_PRODUCTION_SPREADSHEET_ID:'prod-sheet',SID_FONDATEUR:'test-sheet',
    CALENDAR_TEST_REDIS_URL:'https://test-redis.invalid',CALENDAR_TEST_REDIS_TOKEN:'test-only',
    CALENDAR_REDIS_REST_URL:'https://test-redis.invalid/'}),/non isolée/);
  const browserKeys=webPush.generateVAPIDKeys();
  const generated=webPush.generateRequestDetails({...subscription,keys:{...subscription.keys,p256dh:browserKeys.publicKey}},
    '{"tag":"fictif"}',{vapidDetails:{subject:env.WEB_PUSH_SUBJECT,publicKey:vapid.publicKey,privateKey:vapid.privateKey},TTL:60});
  assert.equal(generated.method,'POST');
  assert.equal(new URL(generated.endpoint).hostname,'fcm.googleapis.com');
  assert.equal(generated.headers.TTL,60);
  let role='rga';
  const handler=push.createSubscriptionHandler({env,fetch:fakeFetch,
    calendar:{verifySession:token=>token==='valid'?{role}:null}});
  async function call(action, input, token='valid') {
    const res=response();
    await handler({method:'POST',headers:{'x-session-token':token},body:{action,subscription:input}},res);
    return res;
  }
  assert.equal((await call('config',null,'invalid')).code,401);
  role='gerant'; assert.equal((await call('config')).code,200);
  role='rga'; assert.equal((await call('config')).body.publicKey,vapid.publicKey);
  assert.equal((await call('subscribe',subscription)).code,200);
  assert.equal(subscriptions.size,1);
  assert.equal((await call('status',subscription)).body.enabled,true);
  role='fallou'; assert.equal((await call('unsubscribe',subscription)).code,403);
  assert.equal((await call('status',subscription)).body.enabled,false);
  role='rga';

  const now=Date.parse('2026-12-24T09:00:00Z');
  await assert.rejects(push.deliverDue({env,now,redis:async()=>null,events:[],send:async()=>{}}),/illisible/);
  const invalidRedis=push.createRedis(env,async()=>({ok:true,json:async()=>({})}));
  await assert.rejects(invalidRedis(['HGETALL','subscriptions']),/indisponible/);
  const due=push.dueEvents([event(),event({id:'past',start:'09:00'}),event({id:'later',start:'10:01'}),
    event({id:'cancelled',cancelled:true}),event({id:'deleted',deleted:true})],now);
  assert.deepEqual(due.map(item=>item.id),['sim-1'],'The one-hour window uses Dakar/UTC time');
  assert.equal(push.dueEvents([event()],now-1).length,0,'The one-hour reminder does not start early');
  const sent=[];
  const send=async (target,payload,options)=>{sent.push({target,payload:JSON.parse(payload),options});};
  const summaries=[], originalInfo=console.info;
  let result;
  try {
    console.info=(label,details)=>summaries.push({label,details});
    await push.deliverDue({env,now,redis,events:[],send});
    assert.equal(summaries.length,0,'No diagnostic log is produced without due events');
    result=await push.deliverDue({env,now,redis,events:[event(),event({id:'other',concernedRoles:['fallou']})],send});
  } finally {
    console.info=originalInfo;
  }
  assert.equal(result.sent,1);
  assert.equal(summaries[0].label,'[calendar-push] bilan:');
  assert.deepEqual(JSON.parse(summaries[0].details),
    {eventsDue:2,subscriptions:1,matched:1,sent:1,failed:0,expired:0},
    'Diagnostics contain aggregate counts only, without event or subscription details');
  assert.deepEqual(Object.keys(sent[0].payload),['tag','role','title']);
  assert.equal(sent[0].payload.title,'Réunion fictive','Only the authorized recipient receives the event title');
  assert.equal(sent[0].options.TTL,3600);
  const otherSubscription={...subscription,endpoint:'https://fcm.googleapis.com/fcm/send/other-role'};
  role='fallou'; assert.equal((await call('subscribe',otherSubscription)).code,200);
  const beforePrivate=sent.length;
  result=await push.deliverDue({env,now,redis,events:[event({id:'private',title:'Sujet réservé'})],send});
  assert.equal(result.sent,1);
  assert.deepEqual(sent.slice(beforePrivate).map(item=>[item.target.endpoint,item.payload.title]),
    [[subscription.endpoint,'Sujet réservé']], 'an unrelated subscription never receives the title');
  assert.equal((await call('unsubscribe',otherSubscription)).code,200);
  role='rga';
  result=await push.deliverDue({env,now,redis,events:[event()],send});
  assert.equal(result.sent,0,'A repeated scheduler run must not resend the same event');
  result=await push.deliverDue({env,now,clock:()=>now+61*60*1000,redis,events:[event({id:'stale'})],send});
  assert.equal(result.sent,0,'An event that started during processing must not be sent late');
  result=await push.deliverDue({env,now,redis,events:[event({id:'second'})],send:async()=>{throw new Error('test failure');}});
  assert.equal(result.failed,1,'Transient failures remain retryable');
  result=await push.deliverDue({env,now,redis,events:[event({id:'second'})],send});
  assert.equal(result.sent,1);
  const concurrent=await Promise.all([
    push.deliverDue({env,now,redis,events:[event({id:'concurrent'})],send}),
    push.deliverDue({env,now,redis,events:[event({id:'concurrent'})],send})
  ]);
  assert.equal(concurrent.reduce((sum,item)=>sum+item.sent,0),1,'Concurrent jobs deliver once');

  const dayNow=Date.parse('2026-12-24T10:00:00Z');
  const tomorrow=event({id:'tomorrow',date:'2026-12-25'});
  assert.equal(push.dueEvents([tomorrow],dayNow-1).length,0,'The day reminder does not start early');
  assert.equal(push.dueEvents([tomorrow],dayNow).length,1,'The day reminder starts exactly 24 hours before');
  assert.equal(push.dueEvents([tomorrow],dayNow+15*60*1000-1).length,1,'The day window permits retries');
  assert.equal(push.dueEvents([tomorrow],dayNow+15*60*1000).length,0,'The day window expires after 15 minutes');
  assert.equal(push.dueEvents([event({id:'cancelled-day',date:'2026-12-25',cancelled:true})],dayNow).length,0);
  for (let minute=0; minute<60; minute++) {
    const appointment=event({date:'2026-12-25',start:'12:'+String(minute).padStart(2,'0')});
    const starts=Date.parse('2026-12-25T'+appointment.start+':00Z');
    for (const lead of [24*60,60]) {
      const first=starts-lead*60*1000;
      const time=Math.ceil(first/(15*60*1000))*15*60*1000;
      assert.ok(push.dueEvents([appointment],time).length,
        'A fifteen-minute schedule covers the '+lead+' minute reminder for '+appointment.start);
      assert.ok(time-first<15*60*1000,'The first scheduled attempt is within fifteen minutes');
    }
  }
  result=await push.deliverDue({env,now:dayNow,redis,
    events:[event({id:'other-role-day',date:'2026-12-25',concernedRoles:['fallou']})],send});
  assert.equal(result.sent,0,'Day reminders only target concerned roles');
  const dayJob=push.createJobHandler({env,fetch:fakeFetch,now:()=>dayNow,send,
    calendar:{readReminderEvents:async(from,to)=>{
      assert.equal(from,'2026-12-24');assert.equal(to,'2026-12-25');return [tomorrow];
    }},
    verify:async()=>true});
  let dayRequest=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'valid'}}), dayRes=response();
  await dayJob(dayRequest,dayRes);
  assert.equal(dayRes.code,200);
  assert.equal(dayRes.body.result.sent,1,'The scheduler delivers the next-day reminder');
  const dayPayload=sent.at(-1).payload;
  assert.deepEqual(Object.keys(dayPayload),['tag','role','title','lead']);
  assert.equal(dayPayload.title,'Réunion fictive');
  assert.equal(dayPayload.lead,'day');
  assert.equal(sent.at(-1).options.TTL,900,'The 24-hour reminder expires at the end of its window');
  result=await push.deliverDue({env,now:dayNow+2*60*1000,redis,events:[tomorrow],send});
  assert.equal(result.sent,0,'Repeated jobs do not resend the day reminder');
  result=await push.deliverDue({env,now:dayNow,clock:()=>dayNow+15*60*1000,redis,
    events:[event({id:'stale-day',date:'2026-12-25'})],send});
  assert.equal(result.sent,0,'A day reminder that left its window is not sent');
  const retryDay=event({id:'retry-day',date:'2026-12-25'});
  result=await push.deliverDue({env,now:dayNow,redis,events:[retryDay],send:async()=>{throw new Error('test failure');}});
  assert.equal(result.failed,1,'A failed day reminder remains retryable');
  result=await push.deliverDue({env,now:dayNow+14*60*1000,redis,events:[retryDay],send});
  assert.equal(result.sent,1);
  assert.equal(sent.at(-1).options.TTL,60,'A late retry expires at the end of the day window');
  result=await push.deliverDue({env,now:dayNow+24*60*60*1000-60*60*1000,redis,events:[tomorrow],send});
  assert.equal(result.sent,1,'The same event also receives its one-hour reminder');
  assert.notEqual(sent.at(-1).payload.tag,dayPayload.tag,'The two reminders have distinct notification tags');
  assert.deepEqual(Object.keys(sent.at(-1).payload),['tag','role','title']);
  const legacy=event({id:'previously-sent'});
  const endpointHash=crypto.createHash('sha256').update(subscription.endpoint).digest('hex');
  const legacyHash=crypto.createHash('sha256').update(JSON.stringify([
    legacy.id,'',legacy.date,legacy.start,endpointHash
  ])).digest('hex');
  reservations.set('boanr:calendar:push:sent:'+legacyHash,'sent');
  result=await push.deliverDue({env,now,redis,events:[legacy],send});
  assert.equal(result.sent,0,'Existing 15-minute reservations remain valid after deployment');

  result=await push.deliverDue({env,now,redis,events:[event({id:'third'})],send:async()=>{throw {statusCode:410};}});
  assert.equal(result.expired,1);
  assert.equal(subscriptions.size,0,'Expired browser endpoints are removed');

  const noManagerJob=push.createJobHandler({env,fetch:fakeFetch,now:()=>Date.parse('2026-12-24T18:00:00Z'),send,
    calendar:{readManagerCompletion:async()=>{throw new Error('No manager check expected');},
      readReminderEvents:async()=>[]},verify:async()=>true});
  const noManagerReq=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'valid'}}), noManagerRes=response();
  await noManagerJob(noManagerReq,noManagerRes);
  assert.equal(noManagerRes.code,200,'No manager check is needed without a subscribed manager');

  const managerSubscription={...subscription,endpoint:'https://fcm.googleapis.com/fcm/send/manager'};
  role='gerant'; assert.equal((await call('subscribe',managerSubscription)).code,200);
  role='rga'; assert.equal((await call('subscribe',subscription)).code,200);
  assert.equal((await call('unsubscribe',managerSubscription)).code,403,'Another role cannot remove the manager subscription');
  const beforeManagerCalendar=sent.length;
  result=await push.deliverDue({env,now,redis,
    events:[event({id:'manager-calendar',concernedRoles:['gerant']})],send});
  assert.equal(result.sent,0,'The manager never receives calendar reminders');
  assert.equal(sent.length,beforeManagerCalendar);
  let dailyNow=Date.parse('2026-12-24T17:59:00Z'), calendarUnavailable=false, managerCompleted=false, managerUnavailable=false, managerReads=0;
  const dailyJob=push.createJobHandler({env,fetch:fakeFetch,now:()=>dailyNow,send,
    calendar:{readManagerCompletion:async()=>{
      managerReads++;
      if (managerUnavailable) throw new Error('test manager unavailable');
      return managerCompleted;
    },readReminderEvents:async()=>{
      if (calendarUnavailable) throw new Error('test calendar unavailable');
      return [];
    }},verify:async()=>true});
  async function runDailyJob() {
    const req=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'valid'}}), res=response();
    await dailyJob(req,res);return res;
  }
  let dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'No manager reminder before 18:00 Dakar');
  dailyNow=Date.parse('2026-12-24T18:00:00Z');
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,1,'The manager receives a daily reminder at 18:00 Dakar');
  assert.equal(sent.at(-1).target.endpoint,managerSubscription.endpoint,'No other role receives the manager reminder');
  assert.equal(sent.at(-1).payload.role,'gerant');
  assert.equal(sent.at(-1).payload.kind,'daily');
  assert.equal(sent.at(-1).options.TTL,8*60*60,'Offline delivery can be retained until 02:00 Dakar');
  dailyNow=Date.parse('2026-12-24T18:02:00Z');
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'Repeated jobs do not resend the daily reminder');
  dailyNow=Date.parse('2026-12-24T18:15:00Z');
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'The daily reminder remains deduplicated after 18:15');
  dailyNow=Date.parse('2026-12-25T00:20:00Z');
  const readsBeforeMidnight=managerReads;
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'The same questionnaire remains deduplicated across midnight');
  assert.equal(managerReads,readsBeforeMidnight,'A sent reminder does not repeatedly read the questionnaire');
  const lateSubscription={...subscription,endpoint:'https://fcm.googleapis.com/fcm/send/manager-late'};
  role='gerant'; assert.equal((await call('subscribe',lateSubscription)).code,200);
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'A new subscription waits for the next half-hour check');
  dailyNow=Date.parse('2026-12-25T00:33:00Z');
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,1,'A delayed half-hour check still sends the unfinished reminder');
  assert.equal(sent.at(-1).target.endpoint,lateSubscription.endpoint);
  assert.equal(sent.at(-1).options.TTL,87*60,'The late reminder expires at 02:00');
  assert.equal((await call('unsubscribe',lateSubscription)).code,200);
  role='rga';
  dailyNow=Date.parse('2026-12-25T02:00:00Z');
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'The previous questionnaire window ends at 02:00');
  dailyNow=Date.parse('2026-12-25T18:00:00Z');
  calendarUnavailable=true;
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.code,503);
  assert.equal(sent.at(-1).payload.kind,'daily','The daily reminder is attempted even when the calendar is unavailable');
  calendarUnavailable=false;
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'A calendar retry does not repeat the daily reminder');
  dailyNow=Date.parse('2026-12-26T18:00:00Z');
  const failingDailyJob=push.createJobHandler({env,fetch:fakeFetch,now:()=>dailyNow,
    send:async()=>{throw new Error('test failure');},
    calendar:{readManagerCompletion:async()=>false,readReminderEvents:async()=>[]},verify:async()=>true});
  const dailyReq=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'valid'}}), failureRes=response();
  await failingDailyJob(dailyReq,failureRes);
  assert.equal(failureRes.code,503,'Daily delivery failure is reported for retry');
  dailyNow=Date.parse('2026-12-26T18:15:00Z');
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'A failed daily reminder is not retried at the next fifteen-minute run');
  dailyNow=Date.parse('2026-12-26T18:30:00Z');
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,1,'A failed daily reminder is retried at the next half-hour');
  dailyNow=Date.parse('2026-12-27T18:00:00Z');
  managerCompleted=true;
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.body.result.sent,0,'A completed questionnaire suppresses the daily reminder');
  managerCompleted=false;managerUnavailable=true;
  const beforeUnavailable=sent.length;
  dailyRes=await runDailyJob();
  assert.equal(dailyRes.code,503,'An unverifiable questionnaire is reported for retry');
  assert.equal(sent.length,beforeUnavailable,'No daily reminder is sent when completion cannot be checked');
  const independentJob=push.createJobHandler({env,fetch:fakeFetch,now:()=>dailyNow,send,
    calendar:{readManagerCompletion:async()=>{throw new Error('test manager unavailable');},
      readReminderEvents:async()=>[event({id:'independent',date:'2026-12-27',start:'18:10'})]},verify:async()=>true});
  const independentReq=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'valid'}}), independentRes=response();
  await independentJob(independentReq,independentRes);
  assert.equal(independentRes.code,503);
  assert.equal(independentRes.body.result.sent,1,'Calendar reminders still run if the manager check fails');
  assert.equal(sent.at(-1).payload.role,'rga');

  let reads=0;
  const job=push.createJobHandler({env,fetch:fakeFetch,now:()=>now,send,
    calendar:{readReminderEvents:async(from,to)=>{reads++;assert.equal(from,'2026-12-24');assert.equal(to,'2026-12-25');return [];}},
    verify:async(signature,body,url)=>signature==='valid'&&body===''&&url===env.QSTASH_PUSH_URL});
  let request=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'wrong'}}), res=response();
  await job(request,res); assert.equal(res.code,401); assert.equal(reads,0);
  request=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'valid'}}); res=response();
  await job(request,res); assert.equal(res.code,200); assert.equal(reads,1);
  const signedJob=push.createJobHandler({env,fetch:fakeFetch,now:()=>now,send,
    calendar:{readReminderEvents:async()=>{reads++;return [];}}});
  const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const header=b64({alg:'HS256',typ:'JWT'});
  function sign(key,url) {
    const payload=b64({iss:'Upstash',sub:url,exp:Math.floor(Date.now()/1000)+60,
      body:crypto.createHash('sha256').update('').digest('base64url')});
    return header+'.'+payload+'.'+crypto.createHmac('sha256',key)
      .update(header+'.'+payload).digest('base64url');
  }
  const signature=sign(env.QSTASH_CURRENT_SIGNING_KEY,env.QSTASH_PUSH_URL);
  request=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':signature}});res=response();
  await signedJob(request,res);assert.equal(res.code,200,'The real QStash verifier accepts a valid signed request');
  request=Object.assign(Readable.from(['changed']),{method:'POST',headers:{'upstash-signature':signature}});res=response();
  await signedJob(request,res);assert.equal(res.code,401,'The real QStash verifier rejects a modified body');
  request=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':sign(env.QSTASH_NEXT_SIGNING_KEY,env.QSTASH_PUSH_URL)}});res=response();
  await signedJob(request,res);assert.equal(res.code,200,'The next signing key works during rotation');
  request=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':sign(env.QSTASH_CURRENT_SIGNING_KEY,'https://example.invalid/other')}});res=response();
  await signedJob(request,res);assert.equal(res.code,401,'A signature for a different URL is rejected');
  request=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':sign('wrong-key',env.QSTASH_PUSH_URL)}});res=response();
  await signedJob(request,res);assert.equal(res.code,401,'A signature from a different key is rejected');
  const midnightJob=push.createJobHandler({env,fetch:fakeFetch,now:()=>Date.parse('2026-12-24T23:55:00Z'),send,
    calendar:{readReminderEvents:async(from,to)=>{assert.equal(from,'2026-12-24');assert.equal(to,'2026-12-25');return [];}},
    verify:async()=>true});
  request=Object.assign(Readable.from([]),{method:'POST',headers:{'upstash-signature':'valid'}});res=response();
  await midnightJob(request,res);assert.equal(res.code,200,'The lookup crosses midnight in Dakar');
  await checkClient();
  checkGateRender();
  await checkServiceWorker();
  await checkManagerCompletion();
  console.log('PASS: calendar push permissions, window, privacy, retries and scheduler authentication');
}

async function checkManagerCompletion() {
  const key=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'});
  const cycle=Array(19).fill('');cycle[0]='01/12/2026';cycle[18]='2';
  let managerCycle=cycle.slice(), journal=[], quarantineRows=[], quarantineLocked=false, missing=false, unavailable=false, metadataHasJournal=false, metadataMalformed=false;
  const managerEnv={...env,SA_PRIVATE_KEY:key,SA_CLIENT_EMAIL:'fixture@example.invalid',
    SID_FONDATEUR:'founder-fixture',SID_GERANT:'manager-fixture'};
  const handler=calendarHandler.createHandler({env:managerEnv,fetch:async(url)=>{
    if (url.includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'test',expires_in:3600})};
    if (url.includes('redis.example.invalid')) return {ok:true,json:async()=>({result:quarantineLocked?'pending':null})};
    if (url.includes('?fields=sheets.properties(sheetId,title)')) return {ok:true,json:async()=>({
      sheets:[{properties:{title:'Quarantaine_Parcours'}}]
    })};
    if (url.includes('/values/Quarantaine_Parcours!A1:D1000')) return {ok:true,json:async()=>({
      range:'Quarantaine_Parcours!A1:D1000',values:quarantineRows
    })};
    if (url.includes('?fields=sheets.properties(title)')) return {ok:true,json:async()=>({
      sheets:metadataMalformed?[{}]:metadataHasJournal?[{properties:{title:'Parcours_Gerant'}}]:[]
    })};
    if (url.includes('/values/Config_Cycle!')) return {ok:true,json:async()=>({
      values:[url.includes('/manager-fixture/')?managerCycle:cycle]
    })};
    if (url.includes('/values/Parcours_Gerant!')) {
      if (unavailable) return {ok:false,status:503,json:async()=>({error:{message:'unavailable'}})};
      if (missing) return {ok:false,status:400,json:async()=>({error:{message:'Unable to parse range: Parcours_Gerant!A1:E50000'}})};
      return {ok:true,json:async()=>({values:journal})};
    }
    throw new Error('Unexpected Sheets test request');
  }});
  const now=Date.parse('2026-12-24T18:02:00Z');
  assert.equal(await handler.readManagerCompletion(now),false,'No journal entry means the questionnaire is unfinished');
  journal=[['event_id_12345678','2026-12-01#2','2026-12-24','termine','{}']];
  assert.equal(await handler.readManagerCompletion(now),true,'A completed current-cycle questionnaire suppresses the reminder');
  assert.equal(await handler.readManagerCompletion(Date.parse('2026-12-25T00:20:00Z')),true,
    'After midnight the active questionnaire remains the previous Dakar day');
  journal=[['event_id_12345678','2026-12-01#1','2026-12-24','termine','{}']];
  assert.equal(await handler.readManagerCompletion(now),false,'A completed earlier-cycle entry does not suppress the reminder');
  journal=[['event_id_12345678','2026-12-01#2','2026-12-24','brouillon','{}']];
  assert.equal(await handler.readManagerCompletion(now),false,'A draft is not considered completed');
  const completed=['event_id_published_123','2026-12-01#2','2026-12-24','termine','{}'];
  const conflict=['event_id_conflict_1234','2026-12-01#2','2026-12-24','brouillon','{"answers":{"water":"NON"}}'];
  journal=[completed,conflict];
  await assert.rejects(handler.readManagerCompletion(now),/incohérent/);
  const choice={id:'decision_calendar_fixture',cycle:completed[1],day:completed[2],choix:'publiee',publiee:completed,copie:conflict};
  quarantineRows=[['decision:'+choice.id,'decision',choice.cycle,JSON.stringify(choice)]];
  assert.equal(await handler.readManagerCompletion(now),true,'A verified published-version decision resolves this exact conflict');
  quarantineLocked=true;
  await assert.rejects(handler.readManagerCompletion(now),/impossibles à vérifier/,'An uncertain quarantine write cannot unblock reminders');
  quarantineLocked=false;
  quarantineRows=[['decision:'+choice.id,'decision',choice.cycle,JSON.stringify({...choice,choix:'copie'})]];
  await assert.rejects(handler.readManagerCompletion(now),/incohérent/,'A manual correction cannot confirm the report');
  const confirmationId='correction_'+choice.id;
  const confirmation={id:confirmationId,cycle:choice.cycle,day:choice.day,decisionId:choice.id,publiee:completed,copie:conflict};
  quarantineRows.push(['correction:'+confirmationId,'correction',choice.cycle,JSON.stringify(confirmation)]);
  assert.equal(await handler.readManagerCompletion(now),true,'A founder-confirmed manual correction releases this exact conflict');
  quarantineRows=[['decision:'+choice.id,'decision',choice.cycle,JSON.stringify(choice)]];
  journal=[completed,conflict,['event_id_new_conflict_01',completed[1],completed[2],'brouillon','{}']];
  await assert.rejects(handler.readManagerCompletion(now),/incohérent/,'A later conflict remains unconfirmed');
  journal=[completed];
  managerCycle=cycle.slice();managerCycle[18]='3';
  await assert.rejects(handler.readManagerCompletion(now),/incohérents/);
  managerCycle=cycle.slice();unavailable=true;
  await assert.rejects(handler.readManagerCompletion(now),/impossible/);
  unavailable=false;missing=true;
  assert.equal(await handler.readManagerCompletion(now),false,'A confirmed absent journal is unfinished');
  metadataHasJournal=true;
  await assert.rejects(handler.readManagerCompletion(now),/impossible/,'A range error is not ignored when the journal exists');
  metadataHasJournal=false;metadataMalformed=true;
  await assert.rejects(handler.readManagerCompletion(now),/impossible/,'Malformed metadata does not prove that the journal is absent');
}

async function checkClient() {
  const operations=[];
  let browserSubscription=null, enabled=false, failSave=false, workerMessage, legacyRenders=0, reminderStarts=0;
  const rendered={innerHTML:''}, prompt={innerHTML:''};
  const localSubscription={toJSON:()=>subscription,unsubscribe:async()=>{
    operations.push('browser-unsubscribe');browserSubscription=null;return true;
  }};
  const registration={pushManager:{
    getSubscription:async()=>browserSubscription,
    subscribe:()=>{operations.push('permission');window.Notification.permission='granted';browserSubscription=localSubscription;return Promise.resolve(localSubscription);}
  }};
  const window={
    S:{page:'app',tab:'calendrier',sessionToken:'fake-session',authRole:'rga',user:'rga',_pushRequired:true},
    USERS:{rga:{tabs:['calendrier']},gerant:{tabs:['dashboard']},commerciale:{tabs:['calendrier']},fondateur:{tabs:['calendrier']}},
    isSecureContext:true,PushManager:function(){},Notification:{permission:'default'},
    atob:value=>Buffer.from(value,'base64').toString('binary'),
    navigator:{serviceWorker:{ready:Promise.resolve(registration),addEventListener:(type,handler)=>{workerMessage=handler;}}},
    document:{querySelector:selector=>selector==='[data-calendar-push]'?rendered:prompt},
    r:()=>{legacyRenders++;},BoanReminders:{start:()=>{reminderStarts++;}},
    console:console,setTimeout,clearTimeout,
    fetch:async(url,options)=>{
      assert.equal(url,'/api/calendar-push-subscription');
      const request=JSON.parse(options.body);operations.push(request.action);
      if (request.action==='config') return {ok:true,json:async()=>({ok:true,publicKey:vapid.publicKey})};
      if (request.action==='status') return {ok:true,json:async()=>({ok:true,enabled})};
      if (request.action==='subscribe' && failSave) return {ok:false,json:async()=>({ok:false,error:'Erreur simulée'})};
      enabled=request.action==='subscribe';
      return {ok:true,json:async()=>({ok:true})};
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','services','calendar-push.js'),'utf8'),{window,Uint8Array});
  assert.match(window.BoanPush.gateHtml(),/Ouverture de BOANR/,'Cached pages can render the compatibility screen');
  window.BoanPush.start();
  assert.equal(window.S._pushRequired,false,'A cached older page is unblocked before notification checks');
  assert.equal(legacyRenders,1);
  assert.equal(reminderStarts,1,'An older page starts its reminders after leaving the old gate');
  assert.match(prompt.innerHTML,/Continuer sans notifications/,'The app remains accessible while verification is pending');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/rappels du calendrier/);
  window.BoanPush.defer();
  assert.doesNotMatch(prompt.innerHTML,/Continuer sans notifications/);
  assert.match(prompt.innerHTML,/Notifications non activées/,'A visible reminder remains after continuing');
  let matches;
  workerMessage({data:{type:'calendar-push-check',role:'fallou'},ports:[{postMessage:value=>{matches=value;}}]});
  assert.equal(matches,false,'A different role does not claim the notification');
  workerMessage({data:{type:'calendar-push-check',role:'rga'},ports:[{postMessage:value=>{matches=value;}}]});
  assert.equal(matches,true,'Continuing without notifications does not block the session');
  failSave=true;
  window.BoanPush.toggle();
  assert.equal(operations.at(-1),'permission','The permission request runs directly in the user gesture');
  assert.match(prompt.innerHTML,/Activation en cours/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Erreur simulée/,'A registration failure is visible without blocking the app');
  failSave=false;
  window.BoanPush.retry();await new Promise(resolve=>setImmediate(resolve));
  assert.doesNotMatch(prompt.innerHTML,/Continuer sans notifications/,'Retry preserves the choice for the current session');
  window.BoanPush.toggle();await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/class="calendar-push-control is-enabled"/);
  assert.match(rendered.innerHTML,/Désactiver/,'RGA can disable notifications');
  assert.match(rendered.innerHTML,/Notifications activées sur cet appareil/,'A successful registration is explicitly confirmed');
  assert.match(prompt.innerHTML,/Notifications activées/);
  window.BoanPush.dismiss();
  assert.equal(prompt.innerHTML,'','The confirmation can be dismissed');
  window.BoanPush.toggle(); await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(operations.slice(-2),['unsubscribe','browser-unsubscribe']);
  assert.match(prompt.innerHTML,/Notifications non activées/);
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Continuer sans notifications/,'The invitation returns at the next login');
  window.Notification.permission='denied';
  browserSubscription=null;enabled=false;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Notifications bloquées par le navigateur/);
  assert.match(prompt.innerHTML,/paramètres du site/,'A blocked permission explains how to recover');
  assert.match(prompt.innerHTML,/Continuer sans notifications/);
  browserSubscription=localSubscription;enabled=true;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Notifications bloquées/,'A saved subscription does not mask a denied permission');
  window.Notification.permission='default';
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Notifications non activées/,'A saved subscription alone does not count as permission');
  window.BoanPush.toggle();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Notifications activées/,'An existing subscription can be reactivated');
  window.Notification.permission='default';
  window.navigator.serviceWorker.ready=new Promise(()=>{});
  window.setTimeout=callback=>setImmediate(callback);
  window.clearTimeout=clearImmediate;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Réessayer/,'An unresponsive service worker offers a retry');
  window.navigator.serviceWorker.ready=Promise.resolve(registration);
  window.setTimeout=setTimeout;window.clearTimeout=clearTimeout;
  window.S.authRole='gerant';window.S.user='gerant';browserSubscription=null;enabled=false;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/fiche du jour n’est pas terminée/,'The manager sees the daily reminder explanation');
  window.BoanPush.toggle();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Notifications activées/,'The manager receives activation confirmation');
  assert.doesNotMatch(rendered.innerHTML,/Désactiver/,'The manager has no disable button');
  window.BoanPush.dismiss();
  window.S.authRole='fallou';window.S.user='commerciale';browserSubscription=null;enabled=false;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/rappels du calendrier/,'The commercial role sees the invitation');
  window.Notification.permission='denied';
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt.innerHTML,/Notifications bloquées/);
  window.isSecureContext=false;
  window.BoanPush.start();
  assert.match(prompt.innerHTML,/ajoutez BOANR à l’écran d’accueil/,'Unsupported devices explain how to recover');
  assert.match(prompt.innerHTML,/Continuer sans notifications/);
  window.S.page='login';window.BoanPush.sync();
  assert.equal(prompt.innerHTML,'','The confirmation is cleared on logout');
}

function checkGateRender() {
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const render=html.slice(html.indexOf('function _renderNow() {'),html.indexOf('\nfunction r(force) {'));
  const app={innerHTML:''};
  const context={
    S:{page:'app',tab:'dashboard',_pushRequired:true},SB:{open:false},MODAL:{open:false},CONFIRM:{open:false},
    document:{activeElement:null,getElementById:id=>id==='app'?app:null},
    window:{BoanPush:{gateHtml:()=>'<h1>Activation obligatoire</h1>',sync:()=>{}}},
    _setBodyScrollLock:()=>{},_stockPageRestore:()=>{},_offlineWrites:()=>[],
    OFFLINE_WRITES_ERROR:'error',pageApp:()=>'<h1>Application</h1>',
    _renderInProgress:false,_renderQueued:false
  };
  vm.runInNewContext(render+'\n_renderNow();',context);
  assert.match(app.innerHTML,/Application/,'The app renders even if a stale gate flag remains');
  assert.doesNotMatch(app.innerHTML,/Activation obligatoire/);
}

async function checkServiceWorker() {
  const handlers={},shown=[],messages=[];
  let focused='';
  function client(role) {
    return {url:'https://app.example.invalid/',postMessage:(value,ports)=>{
      if (value.type==='calendar-push-check') ports[0].postMessage(value.role===role);
      else messages.push({role,value});
    },focus:async()=>{focused=role;}};
  }
  const wrongClient=client('fallou'), rightClient=client('rga'), managerClient=client('gerant');
  const self={location:{origin:'https://app.example.invalid'},addEventListener:(name,fn)=>{handlers[name]=fn;},
    registration:{showNotification:async(title,options)=>shown.push({title,options})},
    clients:{matchAll:async()=>[wrongClient,rightClient,managerClient],openWindow:async()=>{throw Error('Existing app should be focused');}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8'),{self,URL,console,MessageChannel,setTimeout,clearTimeout});
  let promise;
  handlers.push({data:{json:()=>({tag:'a'.repeat(64),role:'rga',title:'secret'})},waitUntil:value=>{promise=value;}});
  await promise;
  assert.equal(shown[0].title,'Calendrier');
  assert.match(shown[0].options.body,/secret/);
  handlers.push({data:{json:()=>({tag:'b'.repeat(64),role:'rga',lead:'day',title:'secret'})},waitUntil:value=>{promise=value;}});
  await promise;
  assert.match(shown[1].options.body,/24 h/);
  assert.match(shown[1].options.body,/secret/);
  handlers.notificationclick({notification:{data:shown[0].options.data,close:()=>{}},waitUntil:value=>{promise=value;}});
  await promise;
  assert.equal(focused,'rga');
  assert.equal(messages[0].role,'rga');
  assert.equal(messages[0].value.type,'calendar-push-open');
  handlers.push({data:{json:()=>({tag:'c'.repeat(64),role:'gerant',kind:'daily'})},waitUntil:value=>{promise=value;}});
  await promise;
  assert.match(shown[2].options.body,/questions du jour/);
  assert.equal(shown[2].title,'Rappel quotidien');
  handlers.notificationclick({notification:{data:shown[2].options.data,close:()=>{}},waitUntil:value=>{promise=value;}});
  await promise;
  assert.equal(focused,'gerant','The daily notification focuses the manager session');
  handlers.push({data:{json:()=>({tag:'d'.repeat(64),role:'rga'})},waitUntil:value=>{promise=value;}});
  await promise;
  assert.match(shown[3].options.body,/Événement/, 'older payloads remain readable');
  assert.ok(!shown.some(item=>/BOANR/.test(item.title)), 'the app name is not repeated in notification titles');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
