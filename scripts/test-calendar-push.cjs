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
    concernedRoles:['rga'],cancelled:false,deleted:false},overrides);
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
  role='gerant'; assert.equal((await call('config')).code,403);
  role='rga'; assert.equal((await call('config')).body.publicKey,vapid.publicKey);
  assert.equal((await call('subscribe',subscription)).code,200);
  assert.equal(subscriptions.size,1);
  assert.equal((await call('status',subscription)).body.enabled,true);
  role='fallou'; assert.equal((await call('unsubscribe',subscription)).code,403);
  assert.equal((await call('status',subscription)).body.enabled,false);
  role='rga';

  const now=Date.parse('2026-12-24T09:45:00Z');
  await assert.rejects(push.deliverDue({env,now,redis:async()=>null,events:[],send:async()=>{}}),/illisible/);
  const invalidRedis=push.createRedis(env,async()=>({ok:true,json:async()=>({})}));
  await assert.rejects(invalidRedis(['HGETALL','subscriptions']),/indisponible/);
  const due=push.dueEvents([event(),event({id:'past',start:'09:45'}),event({id:'later',start:'10:01'}),
    event({id:'cancelled',cancelled:true}),event({id:'deleted',deleted:true})],now);
  assert.deepEqual(due.map(item=>item.id),['sim-1'],'The 15-minute window uses Dakar/UTC time');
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
  assert.deepEqual(Object.keys(sent[0].payload),['tag','role'],'No calendar details are included in push payloads');
  assert.equal(sent[0].options.TTL,900);
  result=await push.deliverDue({env,now,redis,events:[event()],send});
  assert.equal(result.sent,0,'A repeated scheduler run must not resend the same event');
  result=await push.deliverDue({env,now,clock:()=>now+16*60*1000,redis,events:[event({id:'stale'})],send});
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
  result=await push.deliverDue({env,now,redis,events:[event({id:'third'})],send:async()=>{throw {statusCode:410};}});
  assert.equal(result.expired,1);
  assert.equal(subscriptions.size,0,'Expired browser endpoints are removed');

  let reads=0;
  const job=push.createJobHandler({env,fetch:fakeFetch,now:()=>now,send,
    calendar:{readReminderEvents:async(from,to)=>{reads++;assert.equal(from,'2026-12-24');assert.equal(to,'2026-12-24');return [];}},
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
  await checkServiceWorker();
  console.log('PASS: calendar push permissions, window, privacy, retries and scheduler authentication');
}

async function checkClient() {
  const operations=[];
  let browserSubscription=null, enabled=false, failSave=false, workerMessage;
  const rendered={innerHTML:''};
  const localSubscription={toJSON:()=>subscription,unsubscribe:async()=>{
    operations.push('browser-unsubscribe');browserSubscription=null;return true;
  }};
  const registration={pushManager:{
    getSubscription:async()=>browserSubscription,
    subscribe:()=>{operations.push('permission');browserSubscription=localSubscription;return Promise.resolve(localSubscription);}
  }};
  const window={
    S:{page:'app',sessionToken:'fake-session',authRole:'rga',user:'rga'},
    USERS:{rga:{tabs:['calendrier']}},isSecureContext:true,PushManager:function(){},Notification:{},
    atob:value=>Buffer.from(value,'base64').toString('binary'),
    navigator:{serviceWorker:{ready:Promise.resolve(registration),addEventListener:(type,handler)=>{workerMessage=handler;}}},
    document:{querySelector:()=>rendered},console:console,setTimeout,clearTimeout,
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
  window.BoanPush.start(); await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/class="calendar-push-toggle" aria-label="Activer les notifications"/);
  assert.match(rendered.innerHTML,/Rappels disponibles même lorsque BOANR est fermé/);
  let matches;
  workerMessage({data:{type:'calendar-push-check',role:'fallou'},ports:[{postMessage:value=>{matches=value;}}]});
  assert.equal(matches,false,'A different role does not claim the notification');
  workerMessage({data:{type:'calendar-push-check',role:'rga'},ports:[{postMessage:value=>{matches=value;}}]});
  assert.equal(matches,true,'A matching logged-in role claims the notification');
  window.BoanPush.toggle();
  assert.equal(operations.at(-1),'permission','The permission request runs directly in the user gesture');
  assert.match(rendered.innerHTML,/Activation en cours/,'The activation is visibly pending');
  assert.match(rendered.innerHTML,/aria-busy="true"/,'The control announces that the request is still in progress');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/class="calendar-push-control is-enabled"/);
  assert.match(rendered.innerHTML,/Désactiver/);
  assert.match(rendered.innerHTML,/Notifications activées sur cet appareil/,'A successful registration is explicitly confirmed');
  window.BoanPush.toggle(); await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(operations.slice(-2),['unsubscribe','browser-unsubscribe']);
  assert.match(rendered.innerHTML,/Notifications désactivées/);
  failSave=true;window.BoanPush.toggle();await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/Erreur simulée/,'A failed server registration is not shown as enabled');
  failSave=false;
  window.Notification.permission='denied';
  browserSubscription=null;enabled=false;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/Notifications bloquées par le navigateur/);
  assert.match(rendered.innerHTML,/paramètres du site/,'A blocked permission explains how to recover');
  window.Notification.permission='default';
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  window.Notification.permission='denied';
  const operationsBeforeDenied=operations.length;
  window.BoanPush.toggle();
  assert.equal(operations.length,operationsBeforeDenied,'Blocked permission does not initiate a subscription');
  assert.match(rendered.innerHTML,/Notifications bloquées par le navigateur/);
  browserSubscription=localSubscription;enabled=true;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/Notifications bloquées par le navigateur/,'A saved subscription is not shown as receiving notifications when permission is denied');
  assert.match(rendered.innerHTML,/Désactiver/,'An existing subscription can still be removed');
  window.BoanPush.toggle();await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/Notifications désactivées/);
  window.Notification.permission='default';
  window.navigator.serviceWorker.ready=new Promise(()=>{});
  window.setTimeout=callback=>setImmediate(callback);
  window.clearTimeout=clearImmediate;
  window.BoanPush.start();await new Promise(resolve=>setImmediate(resolve));
  assert.match(rendered.innerHTML,/Réessayer/,'An unresponsive service worker offers a retry');
  window.S.authRole='gerant';window.BoanPush.start();
  assert.equal(window.BoanPush.controlHtml(),'');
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
  const wrongClient=client('fallou'), rightClient=client('rga');
  const self={location:{origin:'https://app.example.invalid'},addEventListener:(name,fn)=>{handlers[name]=fn;},
    registration:{showNotification:async(title,options)=>shown.push({title,options})},
    clients:{matchAll:async()=>[wrongClient,rightClient],openWindow:async()=>{throw Error('Existing app should be focused');}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','sw.js'),'utf8'),{self,URL,console,MessageChannel,setTimeout,clearTimeout});
  let promise;
  handlers.push({data:{json:()=>({tag:'a'.repeat(64),role:'rga',title:'secret'})},waitUntil:value=>{promise=value;}});
  await promise;
  assert.doesNotMatch(shown[0].options.body,/secret/);
  handlers.notificationclick({notification:{data:shown[0].options.data,close:()=>{}},waitUntil:value=>{promise=value;}});
  await promise;
  assert.equal(focused,'rga');
  assert.equal(messages[0].role,'rga');
  assert.equal(messages[0].value.type,'calendar-push-open');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
