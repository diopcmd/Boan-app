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
  assert.equal(quarantine.validate({...record,kind:'conflit'},['F','G']),true);
  assert.equal(quarantine.validate({...record,kind:'conflit',payload:[...entry.slice(0,4),'pas du JSON']},['F','G']),false);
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
  const completed=['fixture_done_conflict_001',entry[1],entry[2],'termine','{"answers":{"water":"OUI"}}'];
  const disputed=['fixture_late_conflict_001',entry[1],entry[2],'brouillon','{"answers":{"water":"NON"}}'];
  const decisionId='decision_'+disputed[0];
  const decision={kind:'decision',id:decisionId,cycle:entry[1],payload:{
    id:decisionId,cycle:entry[1],day:entry[2],choix:'copie',publiee:completed,copie:disputed
  }};
  assert.equal(quarantine.validate(decision,['F','G']),true);
  await quarantine.verifyDecision(options,decision,[completed,disputed]);
  rows[1]=['conflit:'+disputed[0],'conflit',entry[1],JSON.stringify(disputed)];
  await quarantine.verifyDecision(options,decision,[completed]);
  await assert.rejects(()=>quarantine.verifyDecision(options,decision,[
    [...completed.slice(0,4),'{"answers":{"water":"NON"}}']
  ]),/fiche publiée a changé/i);
  rows.length=1;
  await assert.rejects(()=>quarantine.verifyDecision(options,decision,[completed]),/introuvable/i);
  assert.equal(quarantine.validate({...decision,payload:{...decision.payload,choix:'inventé'}},['F','G']),false);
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
  let journalFixture=[];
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
      if (url.includes('/values/Parcours_Gerant!A1:E50000')) return {ok:true,json:async()=>({values:journalFixture})};
      if (url.includes('/values/Parcours_Gerant!A:E:append')) {
        journalFixture.push(JSON.parse(request.body).values[0]);
        return {ok:true,json:async()=>({updates:{updatedRows:1}})};
      }
      return options.fetch(url,request);
    }
  });
  new vm.Script(api+'\nglobalThis.handler=handler;').runInContext(server);
  async function call(role,action,value,extra) {
    const payload=JSON.stringify({role,exp:Date.now()+3600000});
    const token=Buffer.from(payload).toString('base64')+'.'+crypto.createHmac('sha256',secret).update(payload).digest('hex');
    let status,body;
    const response={setHeader(){},status(code){status=code;return this;},json(data){body=data;return this;}};
    await server.handler({method:'POST',headers:{'x-session-token':token},
      body:Object.assign({action,sid:'F',range:'Quarantaine_Parcours!A:D',values:value},extra||{})},response);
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
  assert.equal((await call('gerant','saveParcoursQuarantine',{...live,kind:'conflit'})).body.confirmed,true,
    'A current-cycle conflict can be copied without modifying the journal');
  assert.equal((await call('gerant','saveParcoursQuarantine',{...next,kind:'conflit'})).status,409,
    'A conflict copy must belong to the currently verified cycle');
  const published=['fixture_published_live_01',live.cycle,'2026-11-02','termine','{"answers":{"water":"OUI"}}'];
  const liveDecisionId='decision_'+live.id;
  const liveDecision={kind:'decision',id:liveDecisionId,cycle:live.cycle,payload:{
    id:liveDecisionId,cycle:live.cycle,day:'2026-11-02',choix:'copie',publiee:published,copie:live.payload,correctionManuelle:true
  }};
  journalFixture=[published];
  assert.equal((await call('gerant','saveParcoursQuarantine',liveDecision)).status,403,'Only the founder may decide');
  redis.set('boanr:parcours-death:cycle:F','occupied');
  assert.equal((await call('fondateur','saveParcoursQuarantine',liveDecision)).status,409,'An occupied cycle lock prevents a decision');
  redis.delete('boanr:parcours-death:cycle:F');
  redis.set('boanr:cycle-transition:F',JSON.stringify({status:'pending',eventId:'cycle-transition:fixture_transition_001',row:'cycle'}));
  assert.equal((await call('fondateur','saveParcoursQuarantine',liveDecision)).status,409,'An active transition prevents a decision');
  redis.delete('boanr:cycle-transition:F');
  journalFixture=[[...published.slice(0,4),'{"answers":{"water":"NON"}}']];
  assert.equal((await call('fondateur','saveParcoursQuarantine',liveDecision)).status,409,'A changed published version prevents a decision');
  journalFixture=[published];
  const savedDecision=await call('fondateur','saveParcoursQuarantine',liveDecision);
  assert.equal(savedDecision.body.confirmed,true,JSON.stringify(savedDecision));
  const readDecision=await call('gerant','readParcoursDecisions',[live.payload]);
  assert.equal(readDecision.status,200);
  assert.equal(readDecision.body.decisions.length,1);
  assert.equal(readDecision.body.decisions[0].choix,'copie');
  assert.equal(readDecision.body.decisions[0].correctionManuelle,undefined,
    'A flag in a decision cannot substitute for a founder correction confirmation');
  redis.set('boanr:quarantine:F','pending');
  assert.equal((await call('gerant','readParcoursDecisions',[live.payload])).status,502,
    'An uncertain quarantine write cannot authorize a decision');
  redis.delete('boanr:quarantine:F');
  assert.equal((await call('rga','readParcoursDecisions',[live.payload])).status,403);
  assert.equal((await call('gerant','readParcoursDecisions',[])).status,403);
  assert.equal((await call('gerant','readParcoursDecisions',[[...live.payload.slice(0,4),'{"different":true}']])).body.decisions.length,0,
    'A manager can only retrieve a decision for the exact copy provided');
  assert.equal((await call('fondateur','saveParcoursQuarantine',liveDecision)).body.duplicate,true,
    'A retried decision does not create another copy');
  assert.equal((await call('fondateur','saveParcoursQuarantine',{...liveDecision,payload:{...liveDecision.payload,choix:'publiee'}})).status,409,
    'A contradictory decision for the same copy requires review');
  const confirmationId='correction_'+liveDecisionId;
  const confirmation={kind:'correction',id:confirmationId,cycle:live.cycle,payload:{
    id:confirmationId,cycle:live.cycle,day:live.payload[2],decisionId:liveDecisionId,publiee:published,copie:live.payload
  }};
  assert.equal(quarantine.validate(confirmation,['F','G']),true);
  assert.equal((await call('gerant','saveParcoursQuarantine',confirmation)).status,403,
    'A manager cannot attest to the manual correction');
  journalFixture=[[...published.slice(0,4),'{"answers":{"water":"NON"}}']];
  assert.equal((await call('fondateur','saveParcoursQuarantine',confirmation)).status,409,
    'A changed published version prevents a correction confirmation');
  journalFixture=[published];
  const beforeConfirmation=putCount;
  mode='lost-response';
  assert.equal((await call('fondateur','saveParcoursQuarantine',confirmation)).status,409,
    'A lost confirmation response remains uncertain');
  assert.equal((await call('gerant','readParcoursDecisions',[live.payload])).status,502,
    'An uncertain confirmation cannot release a conflict');
  mode='';
  assert.equal((await call('fondateur','saveParcoursQuarantine',confirmation)).body.confirmed,true,
    'An exact stored confirmation can be recovered without writing again');
  assert.equal(putCount,beforeConfirmation+1);
  assert.deepEqual(journalFixture,[published],'Confirmation does not alter the published journal');
  assert.equal((await call('gerant','readParcoursDecisions',[live.payload])).body.decisions[0].correctionManuelle,true);
  const attestedLocal=new Map(),attestedStorage={getItem:key=>attestedLocal.has(key)?attestedLocal.get(key):null,
    setItem:(key,value)=>attestedLocal.set(key,value)};
  const attestedQueue=require('../services/gerant-parcours.js').createQueue(attestedStorage,async()=>({ok:true}),'ATTESTED');
  attestedQueue.enqueue(live.payload);
  const attestedController=require('../services/gerant-parcours.js').createController({
    storage:attestedStorage,namespace:'ATTESTED',createId:()=> 'fixture_unused_event_0002',
    append:async()=>{throw new Error('The retained local copy must not be sent');},
    readRemote:async()=>({ok:true,values:journalFixture}),
    readDecisions:async copies=>(await call('gerant','readParcoursDecisions',copies)).body
  });
  const attested=await attestedController.load();
  assert.equal(attested.journal.conflicts.length,0,'The exact manually confirmed copy no longer blocks');
  assert.equal(attested.journal.days[live.cycle+'|'+live.payload[2]].id,published[0],
    'The published version remains authoritative for scoring');
  assert.equal((await attestedController.flush(live.cycle)).sent,0);
  assert.deepEqual(attestedQueue.read(),[live.payload],'The selected copy remains on the phone');
  journalFixture=[[...published.slice(0,4),'{"answers":{"water":"NON"}}']];
  assert.equal((await attestedController.load()).journal.conflicts.length,1,
    'A confirmation for an obsolete published version cannot release a conflict');
  journalFixture=[published];
  redis.set('boanr:quarantine:F','pending');
  assert.equal((await attestedController.load()).journal.conflicts.length,1,
    'A network or uncertain-write failure leaves the conflict blocked');
  redis.delete('boanr:quarantine:F');
  const anotherCopy=['fixture_additional_copy_01',live.cycle,live.payload[2],'brouillon','{"answers":{"water":"NON"}}'];
  attestedQueue.enqueue(anotherCopy);
  assert.equal((await attestedController.load()).journal.conflicts.length,1,'A different copy still blocks');
  const secondId='decision_fixture_second_random_001';
  const secondCopy=[...live.payload.slice(0,4),'{"answers":{"water":"NON"}}'];
  const secondDecision={kind:'decision',id:secondId,cycle:live.cycle,payload:{
    id:secondId,cycle:live.cycle,day:liveDecision.payload.day,choix:'publiee',publiee:published,copie:secondCopy
  }};
  journalFixture=[published,live.payload,secondCopy];
  assert.equal((await call('fondateur','saveParcoursQuarantine',secondDecision)).body.confirmed,true,
    'Different copies with the same event id can each receive a decision');
  const independent=await call('gerant','readParcoursDecisions',[live.payload,secondCopy]);
  assert.equal(independent.body.decisions.length,2,'Each exact copy gets its own choice');
  const alteredId='decision_fixture_third_random_0001';
  const contradictory={...liveDecision,id:alteredId,payload:{...liveDecision.payload,id:alteredId,choix:'publiee'}};
  assert.equal((await call('fondateur','saveParcoursQuarantine',contradictory)).status,409,
    'Changing the decision identifier cannot override an earlier choice for the same copy');
  const local=new Map(),storage={getItem:key=>local.has(key)?local.get(key):null,setItem:(key,value)=>local.set(key,value)};
  const queue=require('../services/gerant-parcours.js').createQueue(storage,async()=>({ok:true}),'F');
  queue.enqueue(secondCopy);
  journalFixture=[published];
  const manager=require('../services/gerant-parcours.js').createController({
    storage,namespace:'F',createId:()=> 'fixture_unused_event_0001',
    append:async()=>{throw new Error('The reviewed copy must not be sent');},
    readRemote:async()=>({ok:true,values:journalFixture}),
    readDecisions:async copies=>(await call('gerant','readParcoursDecisions',copies)).body
  });
  const reviewed=await manager.load();
  assert.equal(reviewed.journal.conflicts.length,0,'The recorded founder decision unblocks only its exact copy');
  assert.equal(reviewed.safetyJournal.conflicts.length,1);
  assert.equal((await manager.flush(live.cycle)).sent,0);
  assert.deepEqual(queue.read(),[secondCopy],'The original answer remains on the device');
  let lockReads=0;
  const raced=await quarantine.findDecisions({...options,store:{get:async()=>++lockReads===1?null:'pending'}},[secondCopy]);
  assert.equal(raced.ok,false,'An uncertain write started during the read cannot authorize a decision');
  const protectedOptions={...options,store:{get:async()=>null}};
  const marked=['fixture_verified_event_01',live.cycle,live.payload[2],'brouillon',
    JSON.stringify({answers:{},_review:{parent:published[0],decisions:[secondId]}})];
  await quarantine.verifyReviewedAppend(protectedOptions,[published],marked,[secondCopy]);
  await assert.rejects(()=>quarantine.verifyReviewedAppend(protectedOptions,[
    [...published.slice(0,4),'{"answers":{"water":"NON"}}']
  ],marked,[secondCopy]),/changé/,'A stale published version cannot authorize a later write');
  await assert.rejects(()=>quarantine.verifyReviewedAppend(protectedOptions,[
    published,['fixture_new_unresolved_01',live.cycle,live.payload[2],'brouillon','{}']
  ],marked,[secondCopy]),/changé/,'A new shared conflict blocks a later write');
  const draft=['fixture_recheck_draft_001',live.cycle,'2026-11-03','brouillon','{"answers":{"water":"OUI"}}'];
  const duplicate=[...draft.slice(0,4),'{"answers":{"water":"NON"}}'];
  const draftId='decision_fixture_recheck_001';
  const draftChoice={kind:'decision',id:draftId,cycle:live.cycle,payload:{
    id:draftId,cycle:live.cycle,day:draft[2],choix:'publiee',publiee:draft,copie:duplicate
  }};
  journalFixture=[draft,duplicate];
  assert.equal((await call('fondateur','saveParcoursQuarantine',draftChoice)).body.confirmed,true);
  journalFixture=[[...draft.slice(0,4),'{"answers":{"water":"NON_VERIFIE"}}']];
  const followup=['fixture_followup_draft_01',live.cycle,draft[2],'brouillon',
    JSON.stringify({answers:{water:'OUI'},_review:{parent:draft[0],decisions:[draftId]}})];
  const staleWrite=await call('gerant','appendParcoursJournal',followup,{
    range:'Parcours_Gerant!A:E',reviewedCopies:[duplicate]
  });
  assert.equal(staleWrite.status,409,'The real write handler rechecks the published version under the cycle lock');
  assert.match(staleWrite.body.error,/changé/);
  journalFixture=[draft];
  assert.equal((await call('gerant','appendParcoursJournal',followup,{range:'Parcours_Gerant!A:E'})).status,409,
    'A continuation marker cannot be appended without its reviewed copy');
  const changedDraft=['fixture_other_device_0001',live.cycle,draft[2],'brouillon','{"answers":{"water":"NON_VERIFIE"}}'];
  journalFixture=[draft,duplicate,changedDraft];
  const renewedId='decision_fixture_renewed_001';
  const renewed={kind:'decision',id:renewedId,cycle:live.cycle,payload:{
    id:renewedId,cycle:live.cycle,day:draft[2],choix:'publiee',publiee:changedDraft,copie:duplicate
  }};
  assert.equal((await call('fondateur','saveParcoursQuarantine',renewed)).body.confirmed,true,
    'A genuinely changed published version can be reviewed again');
  const renewedLookup=await call('gerant','readParcoursDecisions',[duplicate]);
  const journal=require('../services/gerant-parcours.js').readJournal(journalFixture);
  assert.deepEqual(require('../services/gerant-parcours.js').verifiedConflictChoices(journal,journal,renewedLookup.body.decisions)
    .map(item=>item.id),[renewedId],'The obsolete decision cannot resolve the new version');
  const terminalCopy=[draft[0],draft[1],draft[2],'termine','{"answers":{"water":"NON"}}'];
  const terminalId='decision_fixture_terminal_001';
  const terminalChoice={kind:'decision',id:terminalId,cycle:live.cycle,payload:{
    id:terminalId,cycle:live.cycle,day:draft[2],choix:'publiee',publiee:draft,copie:terminalCopy
  }};
  journalFixture=[draft,terminalCopy];
  assert.equal((await call('fondateur','saveParcoursQuarantine',terminalChoice)).body.confirmed,true);
  const continuedDraft=[...followup.slice(0,4),
    JSON.stringify({answers:{water:'OUI'},_review:{parent:draft[0],decisions:[terminalId]}})];
  const continued=await call('gerant','appendParcoursJournal',continuedDraft,{
    range:'Parcours_Gerant!A:E',reviewedCopies:[terminalCopy]
  });
  assert.equal(continued.status,200,'A rejected terminal copy must not close the selected published draft');
  assert.deepEqual(journalFixture,[draft,terminalCopy,continuedDraft],'The shared versions remain unchanged');
  const nextDraft=['fixture_followup_draft_02',live.cycle,draft[2],'brouillon',
    JSON.stringify({answers:{water:'NON'},_review:{parent:continuedDraft[0],decisions:[terminalId]}})];
  const nextResult=await call('gerant','appendParcoursJournal',nextDraft,{
    range:'Parcours_Gerant!A:E',reviewedCopies:[terminalCopy]
  });
  assert.equal(nextResult.status,200,'A verified continuation remains editable after synchronization');
  const unlinked=['fixture_unlinked_draft_01',live.cycle,draft[2],'brouillon','{"answers":{"water":"NON"}}'];
  assert.equal((await call('gerant','appendParcoursJournal',unlinked,{range:'Parcours_Gerant!A:E'})).status,409,
    'An unrelated device cannot silently continue a reviewed conflict without linking the decision');
  const copyDraft=['fixture_selected_draft_001',live.cycle,'2026-11-04','brouillon','{"answers":{"water":"OUI"}}'];
  const selectedCopy=[...copyDraft.slice(0,4),'{"answers":{"water":"NON"}}'];
  const selectedId='decision_selected_draft_001';
  const selectedDecision={kind:'decision',id:selectedId,cycle:live.cycle,payload:{
    id:selectedId,cycle:live.cycle,day:copyDraft[2],choix:'copie',publiee:copyDraft,copie:selectedCopy
  }};
  const selectedConfirmationId='correction_'+selectedId;
  const selectedConfirmation={kind:'correction',id:selectedConfirmationId,cycle:live.cycle,payload:{
    id:selectedConfirmationId,cycle:live.cycle,day:copyDraft[2],decisionId:selectedId,publiee:copyDraft,copie:selectedCopy
  }};
  journalFixture=[copyDraft,selectedCopy];
  assert.equal((await call('fondateur','saveParcoursQuarantine',selectedDecision)).body.confirmed,true);
  assert.equal((await call('fondateur','saveParcoursQuarantine',selectedConfirmation)).body.confirmed,true,
    'The founder can confirm a selected draft for explicit manager review');
  const noMarker=['fixture_selected_unmarked_01',live.cycle,copyDraft[2],'brouillon','{"answers":{"water":"NON"}}'];
  assert.equal((await call('gerant','appendParcoursJournal',noMarker,{range:'Parcours_Gerant!A:E'})).status,409,
    'A continuation cannot bypass the selected copy and its decision');
  const selectedFollowup=['fixture_selected_followup_1',live.cycle,copyDraft[2],'brouillon',
    JSON.stringify({answers:{water:'NON'},_review:{parent:copyDraft[0],decisions:[selectedId]}})];
  assert.equal((await call('gerant','appendParcoursJournal',selectedFollowup,{
    range:'Parcours_Gerant!A:E',reviewedCopies:[selectedCopy]
  })).status,200,'A verified continuation can resume the selected copy');
  assert.deepEqual(journalFixture,[copyDraft,selectedCopy,selectedFollowup],'Both original versions are preserved');
  const conflictingCopy=[...copyDraft.slice(0,4),'{"answers":{"water":"NON_VERIFIE"}}'];
  const conflictingId='decision_second_draft_001';
  const conflictingDecision={kind:'decision',id:conflictingId,cycle:live.cycle,payload:{
    id:conflictingId,cycle:live.cycle,day:copyDraft[2],choix:'copie',publiee:selectedFollowup,copie:conflictingCopy
  }};
  journalFixture=[copyDraft,selectedCopy,selectedFollowup,conflictingCopy];
  assert.equal((await call('fondateur','saveParcoursQuarantine',conflictingDecision)).status,409,
    'A second competing copy is rejected before recording an irreversible decision');
  const conflictingConfirmationId='correction_'+conflictingId;
  const conflictingConfirmation={kind:'correction',id:conflictingConfirmationId,cycle:live.cycle,payload:{
    id:conflictingConfirmationId,cycle:live.cycle,day:copyDraft[2],decisionId:conflictingId,
    publiee:selectedFollowup,copie:conflictingCopy
  }};
  assert.equal((await call('fondateur','saveParcoursQuarantine',conflictingConfirmation)).status,409,
    'A second competing selected draft cannot be confirmed');
  assert.equal((await call('fondateur','saveParcoursQuarantine',{
    ...conflictingDecision,payload:{...conflictingDecision.payload,choix:'publiee'}
  })).body.confirmed,true,'The founder can still resolve the copy by keeping the published draft');

  const branchPublished=['fixture_branch_published_01',live.cycle,'2026-11-05','brouillon','{"answers":{"water":"OUI"}}'];
  const branchFirst=[...branchPublished.slice(0,4),'{"answers":{"water":"NON"}}'];
  const branchOther=['fixture_branch_other_local_01',live.cycle,branchPublished[2],'brouillon','{"answers":{"water":"NON_VERIFIE"}}'];
  const firstBranchId='decision_fixture_branch_first_01';
  const firstBranch={kind:'decision',id:firstBranchId,cycle:live.cycle,payload:{
    id:firstBranchId,cycle:live.cycle,day:branchPublished[2],choix:'publiee',publiee:branchPublished,copie:branchFirst
  }};
  const otherBranchId='decision_fixture_branch_other_01';
  const otherBranch={kind:'decision',id:otherBranchId,cycle:live.cycle,payload:{
    id:otherBranchId,cycle:live.cycle,day:branchPublished[2],choix:'publiee',publiee:branchPublished,copie:branchOther
  }};
  journalFixture=[branchPublished];
  for (const copy of [branchFirst,branchOther]) {
    assert.equal((await call('gerant','saveParcoursQuarantine',{kind:'conflit',id:copy[0],cycle:live.cycle,payload:copy})).body.confirmed,true);
  }
  assert.equal((await call('gerant','saveParcoursQuarantine',otherBranch)).status,403,
    'Only the founder can decide on an unlinked copy');
  assert.equal((await call('fondateur','saveParcoursQuarantine',otherBranch)).status,409,
    'An unrelated draft cannot be discarded without an applicable original conflict decision');
  assert.equal((await call('fondateur','saveParcoursQuarantine',firstBranch)).body.confirmed,true);
  const invalidBranch=['fixture_branch_invalid_copy',live.cycle,branchPublished[2],'brouillon','{}'];
  assert.equal((await call('gerant','saveParcoursQuarantine',{
    kind:'conflit',id:invalidBranch[0],cycle:live.cycle,payload:invalidBranch
  })).body.confirmed,true);
  const invalidBranchId='decision_fixture_invalid_branch1';
  const invalidBranchDecision={kind:'decision',id:invalidBranchId,cycle:live.cycle,payload:{
    id:invalidBranchId,cycle:live.cycle,day:branchPublished[2],choix:'copie',publiee:branchPublished,copie:invalidBranch
  }};
  assert.equal((await call('fondateur','saveParcoursQuarantine',invalidBranchDecision)).status,409,
    'A copy without usable answers cannot be selected irreversibly');
  assert.equal((await call('fondateur','saveParcoursQuarantine',{
    ...invalidBranchDecision,payload:{...invalidBranchDecision.payload,choix:'publiee'}
  })).body.confirmed,true,'An unusable copy can still be resolved without selecting it');
  mode='lost-response';
  const beforeBranchRetry=putCount;
  assert.equal((await call('fondateur','saveParcoursQuarantine',otherBranch)).status,409);
  assert.equal((await call('gerant','readParcoursDecisions',[branchFirst,branchOther])).status,502,
    'An uncertain second decision cannot unblock either local copy');
  mode='';
  assert.equal((await call('fondateur','saveParcoursQuarantine',otherBranch)).body.confirmed,true,
    'A matching recorded second decision can recover from a lost response');
  assert.equal(putCount,beforeBranchRetry+1,'Recovery does not duplicate the decision');
  const differentBranchCopy=[...branchOther.slice(0,4),'{"answers":{"water":"OUI"}}'];
  assert.equal((await call('gerant','readParcoursDecisions',[differentBranchCopy])).body.decisions.length,0,
    'The decision applies only to the exact local copy');
  const branchLocal=new Map(),branchStorage={getItem:key=>branchLocal.has(key)?branchLocal.get(key):null,
    setItem:(key,value)=>branchLocal.set(key,value)};
  const branchQueue=require('../services/gerant-parcours.js').createQueue(branchStorage,async()=>({ok:true}),'BRANCH');
  branchQueue.enqueue(branchFirst);branchQueue.enqueue(branchOther);
  let branchSequence=0;
  const branchManager=require('../services/gerant-parcours.js').createController({
    storage:branchStorage,namespace:'BRANCH',createId:()=>('fixture_branch_continue_'+(++branchSequence)).padEnd(28,'0'),
    readRemote:async()=>({ok:true,values:journalFixture.slice()}),
    readDecisions:async copies=>(await call('gerant','readParcoursDecisions',copies)).body,
    append:async(row,copies)=>(await call('gerant','appendParcoursJournal',row,{
      range:'Parcours_Gerant!A:E',reviewedCopies:copies
    })).body
  });
  assert.equal((await branchManager.load()).journal.conflicts.length,0,'Both exact decisions unblock the draft');
  assert.deepEqual(branchQueue.read(),[branchFirst,branchOther],'Both local versions remain on the device');
  const branchFollowup=branchManager.saveDraft(live.cycle,branchPublished[2],{water:'OUI'});
  const branchMarker=JSON.parse(branchFollowup[4])._review;
  assert.deepEqual(branchMarker.decisions,[firstBranchId,otherBranchId].sort());
  const incompleteMarker=[...branchFollowup.slice(0,4),JSON.stringify({answers:{water:'OUI'},
    _review:{parent:branchPublished[0],decisions:[firstBranchId]}})];
  assert.equal((await call('gerant','appendParcoursJournal',incompleteMarker,{
    range:'Parcours_Gerant!A:E',reviewedCopies:[branchFirst,branchOther]
  })).status,409,'A continuation must link every reviewed copy');
  assert.equal((await branchManager.flush(live.cycle)).sent,1,'The manager resumes without deleting either answer');
  assert.deepEqual(journalFixture,[branchPublished,branchFollowup]);
  assert.equal((await branchManager.load()).journal.conflicts.length,0);
  const branchNew=['fixture_branch_new_local_01',live.cycle,branchPublished[2],'brouillon','{"answers":{"water":"NON"}}'];
  branchQueue.enqueue(branchNew);
  assert.equal((await branchManager.load()).journal.conflicts.length,1,'Another unlinked draft still blocks');
  assert.deepEqual(branchManager.conflictCopies(live.cycle,branchPublished[2]),[branchNew]);
  journalFixture=[...journalFixture,['fixture_branch_stale_00001',live.cycle,branchPublished[2],'brouillon','{"answers":{}}']];
  assert.notEqual((await branchManager.load()).journal.conflicts.length,0,'A changed published history invalidates old decisions');
  const staleBranchId='decision_fixture_stale_branch_01';
  const staleBranch={kind:'decision',id:staleBranchId,cycle:live.cycle,payload:{
    id:staleBranchId,cycle:live.cycle,day:branchPublished[2],choix:'publiee',publiee:branchPublished,copie:branchNew
  }};
  assert.equal((await call('fondateur','saveParcoursQuarantine',staleBranch)).status,409,
    'A founder decision cannot target an obsolete published draft');

  const choicePublished=['fixture_branch_choice_base01',live.cycle,'2026-11-06','brouillon','{"answers":{"water":"OUI"}}'];
  const choiceFirst=[...choicePublished.slice(0,4),'{"answers":{"water":"NON"}}'];
  const choiceOther=['fixture_branch_choice_other1',live.cycle,choicePublished[2],'brouillon','{"answers":{"water":"NON_VERIFIE"}}'];
  const choiceFirstId='decision_branch_choice_first_01',choiceOtherId='decision_branch_choice_other_01';
  const choiceFirstDecision={kind:'decision',id:choiceFirstId,cycle:live.cycle,payload:{
    id:choiceFirstId,cycle:live.cycle,day:choicePublished[2],choix:'publiee',publiee:choicePublished,copie:choiceFirst
  }};
  const choiceOtherDecision={kind:'decision',id:choiceOtherId,cycle:live.cycle,payload:{
    id:choiceOtherId,cycle:live.cycle,day:choicePublished[2],choix:'copie',publiee:choicePublished,copie:choiceOther
  }};
  journalFixture=[choicePublished];
  for (const copy of [choiceFirst,choiceOther]) {
    assert.equal((await call('gerant','saveParcoursQuarantine',{kind:'conflit',id:copy[0],cycle:live.cycle,payload:copy})).body.confirmed,true);
  }
  assert.equal((await call('fondateur','saveParcoursQuarantine',choiceFirstDecision)).body.confirmed,true);
  assert.equal((await call('fondateur','saveParcoursQuarantine',choiceOtherDecision)).body.confirmed,true);
  const pendingOther=['fixture_branch_pending_other',live.cycle,choicePublished[2],'brouillon','{"answers":{"water":"OUI"}}'];
  assert.equal((await call('gerant','saveParcoursQuarantine',{
    kind:'conflit',id:pendingOther[0],cycle:live.cycle,payload:pendingOther
  })).body.confirmed,true);
  const pendingOtherId='decision_branch_pending_other1';
  const pendingOtherDecision={kind:'decision',id:pendingOtherId,cycle:live.cycle,payload:{
    id:pendingOtherId,cycle:live.cycle,day:choicePublished[2],choix:'copie',publiee:choicePublished,copie:pendingOther
  }};
  assert.equal((await call('fondateur','saveParcoursQuarantine',pendingOtherDecision)).status,409,
    'Another copy cannot be chosen while a first choice is awaiting confirmation');
  assert.equal((await call('fondateur','saveParcoursQuarantine',{
    ...pendingOtherDecision,payload:{...pendingOtherDecision.payload,choix:'publiee'}
  })).body.confirmed,true,'A rejected competing choice does not prevent retaining the published draft');
  const choiceCorrectionId='correction_'+choiceOtherId;
  const choiceCorrection={kind:'correction',id:choiceCorrectionId,cycle:live.cycle,payload:{
    id:choiceCorrectionId,cycle:live.cycle,day:choicePublished[2],decisionId:choiceOtherId,publiee:choicePublished,copie:choiceOther
  }};
  const choiceStore=new Map(),choiceStorage={getItem:key=>choiceStore.has(key)?choiceStore.get(key):null,
    setItem:(key,value)=>choiceStore.set(key,value)};
  const choiceQueue=require('../services/gerant-parcours.js').createQueue(choiceStorage,async()=>({ok:true}),'CHOICE');
  choiceQueue.enqueue(choiceFirst);choiceQueue.enqueue(choiceOther);
  const choiceManager=require('../services/gerant-parcours.js').createController({
    storage:choiceStorage,namespace:'CHOICE',createId:()=> 'fixture_selected_choice_next_01',
    append:async(row,copies)=>(await call('gerant','appendParcoursJournal',row,{
      range:'Parcours_Gerant!A:E',reviewedCopies:copies
    })).body,readRemote:async()=>({ok:true,values:journalFixture.slice()}),
    readDecisions:async copies=>(await call('gerant','readParcoursDecisions',copies)).body
  });
  assert.equal((await choiceManager.load()).journal.conflicts.length,1,'Choosing an alternative remains blocked until confirmation');
  assert.equal((await call('fondateur','saveParcoursQuarantine',choiceCorrection)).body.confirmed,true);
  const choiceLoaded=await choiceManager.load();
  assert.equal(choiceLoaded.journal.conflicts.length,0,'The selected unrelated copy is released only after confirmation');
  assert.equal(choiceLoaded.reviewedChoices.find(item=>item.id===choiceOtherId).copie[4],choiceOther[4]);
  assert.deepEqual(choiceQueue.read(),[choiceFirst,choiceOther],'The selected copy remains available on the phone');
  const chosenContinuation=choiceManager.saveDraft(live.cycle,choicePublished[2],{water:'NON_VERIFIE'});
  assert.equal((await choiceManager.flush(live.cycle)).sent,1,'The manager can continue the confirmed selected copy');
  assert.deepEqual(journalFixture,[choicePublished,chosenContinuation],'The selected answers are appended without replacing the original');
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
