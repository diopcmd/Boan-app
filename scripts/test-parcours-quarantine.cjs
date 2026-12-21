'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const quarantine=require('../api/parcours-quarantine.cjs');

async function checkQuarantine() {
  const locks=new Map(),rows=[];
  let sheet=false,putCount=0,mode='';
  const store={
    reserve:async(key,record,ttl)=>{
      assert.equal(ttl,0);
      if (locks.has(key)) {
        const value=locks.get(key),existing=JSON.parse(value);
        return {state:existing.eventId===record.eventId&&existing.row===record.row?'pending':'conflict',value};
      }
      const value=JSON.stringify(record);locks.set(key,value);return {state:'reserved',value};
    },
    replace:async(key,value,record)=>{
      if (locks.get(key)!==value) return null;
      const next=JSON.stringify(record);locks.set(key,next);
      if (mode==='lost-checkpoint') throw new Error('simulated lost lock response');
      return next;
    },
    release:async(key,value)=>{
      if (locks.get(key)!==value) return false;
      locks.delete(key);return true;
    }
  };
  const options={sid:'F',headers:{},store,fingerprintKey:'fixture-fingerprint-key-at-least-32-characters',fetch:async(url,request)=>{
    if (url.includes('?fields=')) {
      if (mode==='metadata-failure') throw new Error('simulated metadata failure');
      return {ok:true,json:async()=>({sheets:sheet?[{properties:{title:'Quarantaine_Parcours'}}]:[{properties:{title:'Config_Cycle'}}]})};
    }
    if (url.endsWith(':batchUpdate')) {
      sheet=true;
      return {ok:true,json:async()=>({replies:[{addSheet:{properties:{title:'Quarantaine_Parcours'}}}]})};
    }
    const match=/\/values\/Quarantaine_Parcours!(A\d+):([AD])(\d+)/.exec(url);
    assert.ok(match,'Only quarantine ranges are accessed');
    const start=Number(match[1].slice(1))-1,end=Number(match[3]),columns=match[2]==='A'?1:4;
    if (request.method==='PUT') {
      putCount++;
      if (mode==='lost-before') throw new Error('simulated unknown delivery');
      rows[start]=JSON.parse(request.body).values[0];
      if (mode==='lost-response') throw new Error('simulated lost response');
      return {ok:true,json:async()=>({updatedRows:1})};
    }
    if (mode==='invalid-read') return {ok:true,json:async()=>({values:{}})};
    const values=rows.slice(start,end).map(row=>row?row.slice(0,columns):[]);
    while (values.length && !values[values.length-1].length) values.pop();
    return {ok:true,json:async()=>({range:'Quarantaine_Parcours!'+match[1]+':'+match[2]+match[3],values})};
  }};
  const entry=['fixture_old_event_001','2026-10-01#1','2026-10-03','brouillon','{"answers":{"water":"OUI"}}'];
  const record={kind:'parcours',id:entry[0],cycle:entry[1],payload:entry};
  assert.equal(quarantine.validate(record,['F','G']),true);
  assert.equal(quarantine.validate({...record,id:'other'},['F','G']),false);
  assert.equal(quarantine.validate({kind:'ecriture',id:'legacy',cycle:'',payload:{id:'legacy',sid:'C',range:'Incidents!A:G',vals:[]}},['F','G']),false);
  assert.equal((await quarantine.save({...options,store:null},record)).status,503);
  assert.equal(sheet,false,'No sheet is created without the protection service');
  assert.equal((await quarantine.list(options,0)).records.length,0);
  assert.equal((await quarantine.save(options,record)).confirmed,true);
  assert.equal(putCount,1);
  assert.equal(locks.size,0);
  assert.equal((await quarantine.save(options,record)).duplicate,true);
  assert.equal(putCount,1,'A confirmed retry never adds a second row');
  const altered={...record,payload:[...entry.slice(0,4),'{"answers":{"water":"NON"}}']};
  assert.equal((await quarantine.save(options,altered)).status,409);
  assert.equal(putCount,1,'A reused ID with different contents is rejected');
  const listed=await quarantine.list(options,0);
  assert.equal(listed.records.length,1);
  assert.deepEqual(listed.records[0].payload,entry);
  for (let i=1;i<22;i++) {
    const id='fixture_page_'+i,payload=[id,...entry.slice(1)];
    rows[i]=['parcours:'+id,'parcours',entry[1],JSON.stringify(payload)];
  }
  const firstPage=await quarantine.list(options,0),secondPage=await quarantine.list(options,20);
  assert.equal(firstPage.records.length,20);
  assert.equal(firstPage.nextOffset,20);
  assert.equal(secondPage.records.length,2);
  assert.equal(secondPage.nextOffset,null);
  rows.length=1;
  for (let i=1;i<1000;i++) rows[i]=['occupied-'+i];
  assert.equal((await quarantine.save(options,{...record,id:'fixture_full_001',
    payload:['fixture_full_001',...entry.slice(1)]})).status,409);
  assert.equal(putCount,1,'A full quarantine never overwrites existing data');
  rows.length=1;
  mode='metadata-failure';
  assert.equal((await quarantine.save(options,record)).status,502);
  assert.equal(locks.size,0,'A failure before mutation releases the protection');
  mode='invalid-read';
  assert.equal((await quarantine.save(options,record)).status,502);
  assert.equal(locks.size,0);
  mode='';
  rows[1]=['','donnée existante'];
  const second={...record,id:'fixture_old_event_002',payload:['fixture_old_event_002',...entry.slice(1)]};
  assert.equal((await quarantine.save(options,second)).status,409,'A nonempty row without an ID is not overwritten');
  assert.equal(putCount,1);
  rows.pop();
  mode='lost-response';
  assert.equal((await quarantine.save(options,second)).status,409);
  assert.equal(locks.size,1,'An uncertain Google write keeps the lock without expiry');
  mode='';
  assert.equal((await quarantine.save(options,second)).confirmed,true,'A matching target permits safe automatic recovery');
  assert.equal(locks.size,0);
  assert.equal(putCount,2);
  const checkpointEntry={...record,id:'fixture_old_event_lock_01',payload:['fixture_old_event_lock_01',...entry.slice(1)]};
  mode='lost-checkpoint';
  assert.equal((await quarantine.save(options,checkpointEntry)).status,409);
  mode='';
  assert.equal((await quarantine.save(options,checkpointEntry)).status,409);
  assert.equal(putCount,2,'A lost protection response never starts a Google write');
  locks.clear();
  const third={...record,id:'fixture_old_event_003',payload:['fixture_old_event_003',...entry.slice(1)]};
  mode='lost-before';
  assert.equal((await quarantine.save(options,third)).status,409);
  mode='';
  assert.ok(!Array.from(locks.values()).some(value=>value.includes('water')),'Protection records never contain report contents');
  assert.equal((await quarantine.save(options,third)).status,409,'An absent target is not proof that the original request failed');
  assert.equal(putCount,3,'An uncertain write is never repeated automatically');
  assert.equal(locks.size,1);
  assert.equal((await quarantine.save(options,record)).status,409,'Another event cannot bypass the retained lock');
  assert.equal((await quarantine.list(options,0)).records.length,2,'The founder can inspect even with the lock held');
  assert.equal((await quarantine.list(options,1)).status,400);

  const secret='fixture-session-secret-long-enough-for-tests',redis=new Map();
  const env={SID_FONDATEUR:'F',SID_GERANT:'G',SID_RGA:'R',SESSION_SECRET:secret,
    SA_PRIVATE_KEY:'fixture-key',SA_CLIENT_EMAIL:'fixture@example.invalid',
    UPSTASH_REDIS_REST_URL:'https://redis.example.invalid',UPSTASH_REDIS_REST_TOKEN:'fixture-token'};
  const api=fs.readFileSync(path.join(__dirname,'..','api','sheets.js'),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default async function handler','async function handler');
  const server=vm.createContext({
    Buffer,createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual,randomUUID:crypto.randomUUID,
    createSign:()=>({update(){},sign:()=> 'fixture-signature'}),process:{env},isAllowedOrigin:()=>true,
    quarantineModule:quarantine,projectionModule:require('../api/parcours-projection.cjs'),
    sheetWriterModule:require('../api/parcours-sheet-writer.cjs'),idempotencyModule:require('../api/parcours-idempotency.cjs'),
    financialLockModule:require('../api/financial-lock.cjs'),commercialHistory:require('../api/commercial-history.cjs'),
    treasuryLedger:require('../services/treasury-ledger.js'),
    fetch:async(url,request={})=>{
      if (url.includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'fixture-token',expires_in:3600})};
      if (url.includes('redis.example.invalid')) {
        const command=JSON.parse(request.body),key=command[1];
        let value=null;
        if (command[0]==='SET') {
          if (!redis.has(key)) {redis.set(key,command[2]);value='OK';}
        } else if (command[0]==='GET') value=redis.get(key)||null;
        else if (command[0]==='EVAL') {
          const target=command[3];
          value=0;
          if (redis.get(target)===command[4]) {
            if (command[1].includes("'DEL'")) redis.delete(target);
            else redis.set(target,command[5]);
            value=1;
          }
        }
        return {ok:true,json:async()=>({result:value})};
      }
      if (url.includes('/values/Config_Cycle!A1:S1')) return {ok:true,json:async()=>({values:[['2026-11-01']]})};
      return options.fetch(url,request);
    }
  });
  new vm.Script(api+'\nglobalThis.handler=handler;').runInContext(server);
  async function call(role,action,value) {
    const payload=JSON.stringify({role,exp:Date.now()+3600000});
    const token=Buffer.from(payload).toString('base64')+'.'+crypto.createHmac('sha256',secret).update(payload).digest('hex');
    let status,body;
    const response={setHeader(){},status(code){status=code;return this;},json(data){body=data;return this;}};
    await server.handler({method:'POST',headers:{'x-session-token':token},
      body:{action,sid:'F',range:'Quarantaine_Parcours!A:D',values:value}},response);
    return {status,body};
  }
  const next={...record,id:'fixture_handler_event_01',payload:['fixture_handler_event_01',...entry.slice(1)]};
  const before=putCount;
  assert.equal((await call('gerant','saveParcoursQuarantine',next)).body.confirmed,true);
  assert.equal(putCount,before+1);
  assert.equal((await call('gerant','saveParcoursQuarantine',next)).body.duplicate,true);
  assert.equal((await call('gerant','readParcoursQuarantine',0)).status,403);
  assert.equal((await call('fondateur','readParcoursQuarantine',0)).body.records.length,3);
  const live={...record,id:'fixture_current_event_01',cycle:'2026-11-01#1',
    payload:['fixture_current_event_01','2026-11-01#1','2026-11-02','brouillon','{}']};
  assert.equal((await call('gerant','saveParcoursQuarantine',live)).status,409);
  const uncertain={...record,id:'fixture_handler_lost_01',payload:['fixture_handler_lost_01',...entry.slice(1)]};
  mode='lost-response';
  assert.equal((await call('gerant','saveParcoursQuarantine',uncertain)).status,409);
  mode='';
  assert.equal((await call('gerant','saveParcoursQuarantine',uncertain)).body.confirmed,true,
    'The real Redis compare-and-set path recovers a confirmed Google write');
  assert.equal(redis.size,0);
  const afterRecovery=putCount;
  env.UPSTASH_REDIS_REST_TOKEN='';
  assert.equal((await call('gerant','saveParcoursQuarantine',{...record,id:'fixture_missing_lock_01',
    payload:['fixture_missing_lock_01',...entry.slice(1)]})).status,503);
  assert.equal(putCount,afterRecovery,'No Google write occurs when the lock is not configured');
}

if (require.main===module) checkQuarantine().then(()=>console.log('PASS: protected quarantine and uncertain writes'))
  .catch(error=>{console.error(error);process.exitCode=1;});

module.exports=checkQuarantine;
