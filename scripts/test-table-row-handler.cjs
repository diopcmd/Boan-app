'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const projection=require('../api/parcours-projection.cjs');
const commercialHistory=require('../api/commercial-history.cjs');
const idempotency=require('../api/parcours-idempotency.cjs');
const financialLock=require('../api/financial-lock.cjs');
const quarantine=require('../api/parcours-quarantine.cjs');
const deathReport=require('../api/parcours-death-report.cjs');
const tableRowWrite=require('../api/table-row-write.cjs');
const sheetWriter=require('../api/parcours-sheet-writer.cjs');
const treasuryLedger=require('../services/treasury-ledger.js');

async function main() {
  const secret='fixture-handler-session-secret-longer-than-thirty-two-characters';
  const env={SESSION_SECRET:secret,SA_PRIVATE_KEY:'fixture-key',SA_CLIENT_EMAIL:'fixture@example.invalid',
    SID_FONDATEUR:'F',SID_GERANT:'G',SID_RGA:'R',SID_FALLOU:'C',
    UPSTASH_REDIS_REST_URL:'https://redis.example.invalid',UPSTASH_REDIS_REST_TOKEN:'fixture-token'};
  const redis=new Map(),sheets={F:{Incidents:[],Contacts_Refs:[]},G:{Incidents:[],Contacts_Refs:[]}};
  const cycles={F:Array(19).fill(''),G:Array(19).fill('')};
  cycles.F[0]=cycles.G[0]='2026-10-01';cycles.F[18]=cycles.G[18]='1';
  let writes=0,loseNextResponse=false,loseNextConfigResponse=false,tamperNextConfigWrite=false,lastConfigRanges=[],
    holdNextClear=false,clearStartedResolve=null,clearGatePromise=null;
  const source=fs.readFileSync(path.join(__dirname,'..','api','sheets.js'),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default async function handler','async function handler');
  const context=vm.createContext({
    Buffer,createSign:()=>({update(){},sign(){return 'fixture-signature';}}),
    createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual,randomUUID:crypto.randomUUID,
    isAllowedOrigin:()=>true,process:{env},projectionModule:projection,commercialHistory:commercialHistory,
    idempotencyModule:idempotency,financialLockModule:financialLock,quarantineModule:quarantine,
    deathReportModule:deathReport,tableRowWriteModule:tableRowWrite,sheetWriterModule:sheetWriter,
    treasuryLedger:treasuryLedger,
    fetch:async(url,request={})=>{
      if (String(url).includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'fixture-token',expires_in:3600})};
      if (String(url).includes('redis.example.invalid')) {
        const command=JSON.parse(request.body),name=command[0],key=command[1];
        let result=null;
        if (name==='SET') {if (command.indexOf('NX')<0||!redis.has(key)) {redis.set(key,command[2]);result='OK';}}
        else if (name==='GET') result=redis.get(key)||null;
        else if (name==='EVAL') {
          const target=command[3];
          if (redis.get(target)===command[4]) {
            if (command[1].indexOf("'DEL'")>=0) redis.delete(target);
            else redis.set(target,command[5]);
            result=1;
          } else result=0;
        }
        return {ok:true,json:async()=>({result:result})};
      }
      const match=String(url).match(/spreadsheets\/([^/]+)\/values\/([^?]+)/);
      if (String(url).includes('/values:batchUpdate')) {
        const updates=JSON.parse(request.body).data||[];
        if (updates.some(update=>String(update.range).startsWith('Config_App!'))) {
          lastConfigRanges=updates.map(update=>update.range);
        }
        updates.forEach(update=>{
          const target=String(update.range||'').split('!')[0];
          if (target==='Config_Cycle') cycles[decodeURIComponent(String(url).match(/spreadsheets\/([^/]+)/)[1])]=update.values[0];
          if (target==='Config_App') {
            const workbook=sheets[decodeURIComponent(String(url).match(/spreadsheets\/([^/]+)/)[1])];
            const matchRow=/^Config_App!A(\d+):B\1$/.exec(update.range);
            if (matchRow) {
              const rows=workbook.Config_App||(workbook.Config_App=[]),index=Number(matchRow[1])-1;
              while (rows.length<=index) rows.push([]);
              rows[index]=update.values[0];
            } else workbook.Config_App=update.values;
          }
        });
        if (tamperNextConfigWrite&&updates.some(update=>String(update.range).startsWith('Config_App!'))) {
          tamperNextConfigWrite=false;
          sheets.F.Config_App.find(row=>row[0]==='cycleDebut')[1]='"2026-10-04"';
        }
        if (loseNextConfigResponse&&updates.some(update=>update.range.startsWith('Config_App!'))) {
          loseNextConfigResponse=false;
          throw new Error('simulated lost configuration response');
        }
        return {ok:true,json:async()=>({totalUpdatedRows:updates.length})};
      }
      if (String(url).endsWith(':clear')) {
        if (holdNextClear) {
          holdNextClear=false;
          clearStartedResolve();
          await clearGatePromise;
        }
        return {ok:true,json:async()=>({})};
      }
      assert.ok(match,'Only simulated Sheets calls are accepted: '+url);
      const sid=decodeURIComponent(match[1]),range=decodeURIComponent(match[2]),sheet=range.split('!')[0];
      if (sheet==='Config_Cycle'&&request.method==='PUT') {
        cycles[sid]=JSON.parse(request.body).values[0];
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      if (sheet==='Config_Cycle') return {ok:true,json:async()=>({range:range,values:[cycles[sid]]})};
      const table=sheets[sid][sheet]||(sheets[sid][sheet]=[]);
      if (range==='Config_App!A:B') return {ok:true,json:async()=>({range:range,values:table})};
      const matchRange=range.match(/!A(\d+):[A-Z]+(\d+)?$/);
      assert.ok(matchRange,'Unexpected simulated range: '+range);
      const start=Number(matchRange[1]),end=Number(matchRange[2]||start);
      if (request.method==='PUT') {
        table[start-1]=JSON.parse(request.body).values[0];
        writes++;
        if (loseNextResponse) {loseNextResponse=false;throw new Error('simulated lost response');}
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      const values=table.slice(start-1,end).map(row=>row||[]);
      return {ok:true,json:async()=>({range:range,majorDimension:'ROWS',values:values})};
    }
  });
  new vm.Script(source+'\nglobalThis.handler=handler;').runInContext(context);

  function token(role) {
    const payload=JSON.stringify({login:role,role:role,exp:Date.now()+3600000});
    return Buffer.from(payload).toString('base64')+'.'+crypto.createHmac('sha256',secret).update(payload).digest('hex');
  }
  async function call(role,range,values,operationId,cycle,sid) {
    let status,body;
    const response={setHeader(){},status(code){status=code;return this;},json(data){body=data;return this;}};
    await context.handler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':token(role)},
      body:{action:'appendTableRow',sid:sid||'F',range:range,values:values,operationId:operationId,cycle:cycle}},response);
    return {status:status,body:body};
  }

  const incident=['01/10/2026','SIM01','Autre','2','Fixture','','NON'];
  const accepted=await call('gerant','Incidents!A:G',incident,'fixture-incident-write-01','2026-10-01#1');
  assert.equal(accepted.status,200,JSON.stringify(accepted.body));
  assert.equal(sheets.F.Incidents[4][1],'SIM01');
  const duplicate=await call('gerant','Incidents!A:G',incident,'fixture-incident-write-01','2026-10-01#1');
  assert.equal(duplicate.body.duplicate,true);
  assert.equal(writes,1,'A repeated operation ID does not write again');
  const mismatch=await call('gerant','Incidents!A:G',incident,'fixture-incident-write-02','2026-11-01#1');
  assert.equal(mismatch.status,409,'An old-cycle entry is rejected at the server boundary');
  assert.equal(writes,1);
  const denied=await call('fallou','Incidents!A:G',incident,'fixture-incident-write-03','2026-10-01#1');
  assert.equal(denied.status,403);

  const lose=['02/10/2026','SIM02','Autre','1','Response lost','','NON'];
  loseNextResponse=true;
  assert.equal((await call('gerant','Incidents!A:G',lose,'fixture-incident-write-04','2026-10-01#1')).status,502);
  const writesAfterLoss=writes;
  assert.equal((await call('gerant','Incidents!A:G',lose,'fixture-incident-write-04','2026-10-01#1')).body.duplicate,true);
  assert.equal(writes,writesAfterLoss,'A lost acknowledgement is recovered without a second write');

  const contacts=(id)=>[id,'Direction','','Fixture','','+221770000000','','','','','','','',''];
  const parallel=await Promise.all([
    call('fondateur','Contacts_Refs!A:N',contacts('SIM-A'),'fixture-contact-write-01'),
    call('fondateur','Contacts_Refs!A:N',contacts('SIM-B'),'fixture-contact-write-02')
  ]);
  assert.equal(parallel.filter(result=>result.status===200).length,1);
  const blocked=parallel.find(result=>result.status!==200);
  assert.equal(blocked.status,409,'A simultaneous allocator receives a retryable lock conflict');
  assert.equal(sheets.F.Contacts_Refs.filter(Boolean).length,1);
  const secondId=parallel[0].status===200?'fixture-contact-write-02':'fixture-contact-write-01';
  const secondValues=parallel[0].status===200?contacts('SIM-B'):contacts('SIM-A');
  assert.equal((await call('fondateur','Contacts_Refs!A:N',secondValues,secondId)).status,200,
    'Retry after the lock is released allocates a different row');
  assert.equal(sheets.F.Contacts_Refs.filter(Boolean).length,2);
  assert.equal(writes,4);

  async function callAction(role,body) {
    let status,bodyResult;
    const response={setHeader(){},status(code){status=code;return this;},json(data){bodyResult=data;return this;}};
    await context.handler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':token(role)},
      body:Object.assign({sid:'F'},body)},response);
    return {status:status,body:bodyResult};
  }
  const configBefore=[['known','"old"'],['custom','"preserved"']];
  sheets.F.Config_App=configBefore.map(row=>row.slice());
  const syncBody={action:'syncConfigApp',range:'Config_App!A:B',values:[['known','"new"']],
    expectedConfigApp:configBefore,baselineConfigApp:configBefore,baselineLocalConfigApp:[['known','"old"']]};
  assert.equal((await callAction('gerant',syncBody)).status,403);
  assert.equal((await callAction('fondateur',syncBody)).status,200,'A matching snapshot can update the configuration');
  assert.equal(sheets.F.Config_App[0][1],'"new"');
  assert.equal(sheets.F.Config_App[1][1],'"preserved"','Unknown configuration keys are preserved');
  assert.deepEqual(lastConfigRanges,['Config_App!A1:B1'],'Unrelated rows are not rewritten');
  assert.equal((await callAction('fondateur',syncBody)).status,409,'A stale snapshot cannot overwrite a concurrent change');
  const configAfter=sheets.F.Config_App.map(row=>row.slice());
  loseNextConfigResponse=true;
  const interrupted={...syncBody,values:[['known','"later"']],expectedConfigApp:configAfter,
    baselineConfigApp:configAfter,baselineLocalConfigApp:[['known','"new"']]};
  assert.equal((await callAction('fondateur',interrupted)).status,503,'A lost response is not reported as success');
  assert.equal((await callAction('fondateur',interrupted)).status,409,'A lost response does not permit a stale retry');
  assert.equal((await callAction('fondateur',{...interrupted,
    expectedConfigApp:sheets.F.Config_App.map(row=>row.slice())})).status,200,'A fresh read allows safe confirmation');
  const baseline=[['objectif','100'],['ration','"ancienne"']];
  const localBaseline=baseline.map(row=>row.slice());
  sheets.F.Config_App=[['objectif',120],['ration','"ancienne"']];
  const merged=await callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['objectif','100'],['ration','"nouvelle"']],expectedConfigApp:sheets.F.Config_App.map(row=>row.slice()),
    baselineConfigApp:baseline,baselineLocalConfigApp:localBaseline});
  assert.equal(merged.status,200,'Independent changes merge even when the local objective is stale');
  assert.equal(sheets.F.Config_App[0][1],120,'The other device’s objective remains unchanged');
  assert.equal(sheets.F.Config_App[1][1],'"nouvelle"');
  assert.deepEqual(JSON.parse(JSON.stringify(merged.body.baselineRows)),
    [['objectif','100'],['ration','"nouvelle"']],'A skipped stale value must not advance its baseline');
  const afterMerge=sheets.F.Config_App.map(row=>row.slice());
  assert.equal((await callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['objectif','130'],['ration','"nouvelle"']],expectedConfigApp:afterMerge,
    baselineConfigApp:merged.body.baselineRows,baselineLocalConfigApp:[['objectif','100'],['ration','"nouvelle"']]})).status,409,
    'Editing the previously skipped stale value still detects the conflict');
  assert.deepEqual(sheets.F.Config_App,afterMerge,'A conflicting setting causes no partial update');
  const sameValue=await callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['objectif','120'],['ration','"nouvelle"']],expectedConfigApp:afterMerge,
    baselineConfigApp:merged.body.baselineRows,baselineLocalConfigApp:[['objectif','100'],['ration','"nouvelle"']]});
  assert.equal(sameValue.status,200,'An independently selected identical value can be confirmed');
  const shared=[['gmqCible','1'],['poidsCible','400']];
  sheets.F.Config_App=shared.map(row=>row.slice());
  const rgaSync={action:'syncConfigApp',range:'Config_App!A:B',values:[['gmqCible','2'],['poidsCible','400']],
    expectedConfigApp:shared,baselineConfigApp:shared,baselineLocalConfigApp:shared};
  assert.equal((await callAction('rga',rgaSync)).status,200,'The RGA can merge permitted objective updates');
  assert.equal((await callAction('rga',{...rgaSync,values:[['cycleDebut','"2026-10-01"']]})).status,403,
    'The RGA cannot use objective sync to update other settings');
  const founderMerge=await callAction('fondateur',{...rgaSync,values:[['gmqCible','1'],['poidsCible','450']],
    expectedConfigApp:sheets.F.Config_App.map(row=>row.slice())});
  assert.equal(founderMerge.status,200,'The Founder’s independent change merges after an RGA update');
  assert.equal(sheets.F.Config_App[0][1],'2');
  assert.equal(sheets.F.Config_App[1][1],'450');
  sheets.F.Config_App=[['known','a'],['known','b']];
  assert.equal((await callAction('fondateur',{...syncBody,expectedConfigApp:sheets.F.Config_App})).status,400,
    'Duplicate configuration keys require explicit review');
  sheets.F.Config_App=[];
  assert.equal((await callAction('fondateur',{action:'write',range:'Contacts_Refs!A4:N4',
    values:contacts('SIM-A')})).status,200,'Existing contact rows remain editable');
  const writesBeforeEmptyUpdate=writes;
  assert.equal((await callAction('fondateur',{action:'write',range:'Contacts_Refs!A6:N6',
    values:contacts('SIM-NEW')})).status,409,'Generic writes cannot claim an empty table row');
  const appendBypass=await callAction('fondateur',{action:'append',range:'Contacts_Refs!A4:N4',
    values:contacts('SIM-APPEND-BYPASS')});
  assert.equal(appendBypass.status,403,'Generic append cannot bypass table-row allocation with a row-specific range');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',
    data:[{range:'Contacts_Refs!B6',values:[['Direction']]}]})).status,409,
    'Partial-column batch writes cannot bypass empty-row allocation');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',
    data:[{range:'Contacts_Refs!A5:N6',values:[contacts('SIM-MULTI-1'),contacts('SIM-MULTI-2')]}]})).status,400,
    'Generic multi-row writes cannot bypass row allocation');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',
    data:[{range:'Contacts_Refs!A5:N5',values:[contacts('SIM-OVERFLOW'),contacts('SIM-OVERFLOW-2')]}]})).status,400,
    'A single-row range cannot carry values for multiple table rows');
  assert.equal(writes,writesBeforeEmptyUpdate,'Rejected empty-row writes do not reach Sheets');
  const nextCycle=Array(19).fill('');
  nextCycle[0]='2026-10-05';nextCycle[13]=JSON.stringify([{id:'SIM01'}]);nextCycle[18]=1;
  const transitionId='p_0123456789abcdef0123456789abcdef';
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',data:[{range:'Config_Cycle!A1',values:[nextCycle]}],
    cycleTransitionId:transitionId})).status,409,'A cycle identity cannot change before its transition marker exists');
  const reusedCycle=nextCycle.slice();
  reusedCycle[0]='2026-10-01';
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:reusedCycle,cycleTransitionId:'p_1123456789abcdef0123456789abcdef'})).status,409,
    'A new transition cannot reuse an already-active date and cycle number');
  let markClearStarted;
  const clearStarted=new Promise(resolve=>{markClearStarted=resolve;});
  let releaseClear;
  const clearGate=new Promise(resolve=>{releaseClear=resolve;});
  holdNextClear=true;clearStartedResolve=markClearStarted;clearGatePromise=clearGate;
  const clearRequest=callAction('fondateur',{action:'clear',range:'Fiche_Quotidienne!A5:Z9999'});
  await clearStarted;
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,409,
    'A cycle transition cannot start while a preceding operational clear holds the shared lease');
  releaseClear();
  assert.equal((await clearRequest).status,200);
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,200,'The persistent transition starts before archiving');
  assert.equal((await callAction('fondateur',{action:'updateObjectives',updates:{gmqCible:100}})).status,409,
    'Objective updates cannot race a cycle transition');
  assert.equal((await call('fondateur','Incidents!A:G',incident,'fixture-transition-before-config','2026-10-01#1')).status,409,
    'Old-cycle writes are blocked during the archive window');
  const archiveRow=Array(29).fill('');
  archiveRow[0]=JSON.stringify({id:'2026-10-01|1',dateDebut:'2026-10-01'});
  const archived=await callAction('fondateur',{action:'appendTableRow',range:'Historique_Cycles!A:AC',
    values:archiveRow,operationId:'archive_2026_10_01_1',cycleTransitionId:transitionId});
  assert.equal(archived.status,200,JSON.stringify(archived.body));
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',data:[{range:'Config_Cycle!A1',values:[nextCycle]}],
    cycleTransitionId:transitionId})).status,200,'The active transition updates the first workbook');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',data:[{range:'Config_Cycle!A1',values:[nextCycle]}],
    cycleTransitionId:transitionId})).status,200,'A lost acknowledgement can safely resume the same transition');
  const configAppValues=[['cycleDebut','"2026-10-05"'],['numCycle','1']];
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',cycleTransitionId:transitionId,
    data:[{range:'Config_App!A1',values:configAppValues}]})).status,409,
    'Config_App cannot release the transition before both Config_Cycle sheets match');
  assert.equal((await call('fondateur','Incidents!A:G',incident,'fixture-transition-config-mismatch','2026-10-05#1')).status,409,
    'A premature Config_App write leaves cycle submissions locked');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',sid:'G',data:[{range:'Config_Cycle!A1',values:[nextCycle]}],
    cycleTransitionId:transitionId})).status,200,'The same transition can synchronize the second workbook');
  const initialStockRows=[
    ['05/10/2026','Ripas',15,'','','',''],
    ['05/10/2026','Maïs pilé',8,'','','','']
  ];
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',cycleTransitionId:transitionId,
    data:[{range:'Stock_Nourriture!A5',values:initialStockRows}]})).status,200,
    'The matching transition may initialize multiple stock rows after clearing');
  assert.equal((await callAction('fondateur',{action:'write',range:'Stock_Nourriture!A5',
    values:initialStockRows,cycleTransitionId:transitionId})).status,403,
    'Generic write cannot reach the stock reset exception');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',cycleTransitionId:transitionId,
    data:[{range:'Config_App!A1',values:[['cycleDebut','"2026-10-04"'],['numCycle','1']]}]})).status,409,
    'The transition remains active if the saved Config_App identifies another cycle');
  assert.equal((await call('fondateur','Incidents!A:G',incident,'fixture-transition-stale-app-config','2026-10-05#1')).status,409,
    'A stale Config_App value cannot unlock new-cycle submissions');
  assert.equal((await callAction('fondateur',{action:'clear',range:'Fiche_Quotidienne!A5:Z9999'})).status,409,
    'Generic writes cannot run through a pending cycle transition');
  assert.equal((await call('fondateur','Incidents!A:G',incident,'fixture-transition-blocked','2026-10-05#1')).status,409,
    'New-cycle records remain blocked until the reset has completed');
  assert.equal((await callAction('fondateur',{action:'clear',range:'Fiche_Quotidienne!A5:Z9999',
    cycleTransitionId:transitionId})).status,200,'Only the matching transition may clear reset ranges');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',
    data:[{range:'Config_App!A1',values:[['cycleDebut','2026-10-05']]}]})).status,409,
    'Config_App cannot be written outside the active transition');
  tamperNextConfigWrite=true;
  const transitionBaseline=sheets.F.Config_App.map(row=>row.slice());
  assert.equal((await callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    cycleTransitionId:transitionId,values:configAppValues,baselineConfigApp:transitionBaseline,
    baselineLocalConfigApp:[],expectedConfigApp:sheets.F.Config_App.map(row=>row.slice())})).status,409,
    'A mismatched readback does not confirm the configuration');
  assert.equal((await call('fondateur','Incidents!A:G',incident,'fixture-transition-bad-readback','2026-10-05#1')).status,409,
    'A mismatched readback keeps the cycle transition locked');
  const configWrite=await callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    cycleTransitionId:transitionId,values:configAppValues,baselineConfigApp:transitionBaseline,
    baselineLocalConfigApp:[],expectedConfigApp:sheets.F.Config_App.map(row=>row.slice())});
  assert.equal(configWrite.status,200,JSON.stringify(configWrite.body));
  assert.equal((await call('fondateur','Incidents!A:G',incident,'fixture-transition-released','2026-10-05#1')).status,200,
    'The final Config_App write releases the transition lock');
}

main().then(()=>console.log('PASS: protected Sheets handler row allocation, cycle transition gating and recovery'))
  .catch(error=>{console.error(error);process.exitCode=1;});
