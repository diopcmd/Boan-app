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
const sopProtocolDefault=require('../services/sop-protocol.js');

async function main() {
  function waitWithTimeout(promise,message) {
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error(message)),3000);
      promise.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
    });
  }

  const secret='fixture-handler-session-secret-longer-than-thirty-two-characters';
  const env={SESSION_SECRET:secret,SA_PRIVATE_KEY:'fixture-key',SA_CLIENT_EMAIL:'fixture@example.invalid',
    SID_FONDATEUR:'F',SID_GERANT:'G',SID_RGA:'R',SID_FALLOU:'C',
    UPSTASH_REDIS_REST_URL:'https://redis.example.invalid',UPSTASH_REDIS_REST_TOKEN:'fixture-token'};
  const redis=new Map(),queues=new Map(),queueTickets=new Set(),
    sheets={F:{Incidents:[],Contacts_Refs:[]},G:{Incidents:[],Contacts_Refs:[]}};
  const cycles={F:Array(19).fill(''),G:Array(19).fill('')};
  cycles.F[0]=cycles.G[0]='2026-10-01';cycles.F[18]=cycles.G[18]='1';
  let writes=0,configWrites=0,sopWrites=0,clears=0,lastSopUpdates=null,failNextSopWrite=false,loseNextResponse=false,loseNextConfigResponse=false,tamperNextConfigWrite=false,lastConfigRanges=[],
    holdNextClear=false,failNextClear=false,clearStartedResolve=null,clearGatePromise=null,holdNextConfigWrite=false,
    configWriteStartedResolve=null,configWriteGatePromise=null,waitForConfigQueueWait=false,configQueueWaitResolve=null,
    redisUnavailable=false,cnaasRowCount=500,cnaasGrowths=0,failCnaasGrowth=false,loseCnaasGrowth=false,marketRowCount=200,marketGrowths=0,
    changeCnaasGridOnRead=false,truncateCnaasRead=false,failArchiveRead=false,archiveSheetMissing=false,
    wrongArchiveRange=false,wrongArchiveSourceRange=false,failFicheRow4=false,wrongFicheRow4=false,
    loseOpeningResponse=false,loseCycleEventResponse=false;
  const source=fs.readFileSync(path.join(__dirname,'..','api','sheets.js'),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default async function handler','async function handler');
  const context=vm.createContext({
    Buffer,createSign:()=>({update(){},sign(){return 'fixture-signature';}}),
    createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual,randomUUID:crypto.randomUUID,
    setTimeout:setTimeout,
    isAllowedOrigin:()=>true,process:{env},projectionModule:projection,commercialHistory:commercialHistory,
    cycleSales:require('../services/cycle-sales.js'),
    idempotencyModule:idempotency,financialLockModule:financialLock,quarantineModule:quarantine,
    deathReportModule:deathReport,tableRowWriteModule:tableRowWrite,sheetWriterModule:sheetWriter,
    treasuryLedger:treasuryLedger,sopProtocolDefault:sopProtocolDefault,
    fetch:async(url,request={})=>{
      if (String(url).includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'fixture-token',expires_in:3600})};
      if (String(url).includes('redis.example.invalid')) {
        if (redisUnavailable) throw new Error('simulated Redis outage');
        const command=JSON.parse(request.body),name=command[0],key=command[1];
        let result=null;
        if (name==='SET') {
          if (command.indexOf('NX')<0||!redis.has(key)) {redis.set(key,command[2]);result='OK';}
        }
        else if (name==='GET') result=redis.get(key)||null;
        else if (name==='EVAL') {
          const script=command[1],queueKey=command[3];
          if (script.indexOf('BOAN_CONFIG_QUEUE_ENQUEUE')>=0) {
            const queue=queues.get(queueKey)||[];
            queue.push(command[5]);queues.set(queueKey,queue);queueTickets.add(command[4]);result=queue.length;
          } else if (script.indexOf('BOAN_CONFIG_QUEUE_ACQUIRE')>=0) {
            const leaseKey=command[4],ticketKey=command[5],ticket=command[6];
            const queue=queues.get(queueKey)||[],head=queue[0]||'';
            const owner=redis.get(leaseKey);
            if (head===ticket&&queueTickets.has(ticketKey)) {
              if (owner===ticket) result=1;
              else if (!owner) {redis.set(leaseKey,ticket);result=1;}
              else result=0;
            } else if (!owner&&head&&!queueTickets.has(queueKey+':ticket:'+head)) {
              queue.shift();
              result=0;
            } else result=0;
            if (waitForConfigQueueWait&&result===0&&head!==ticket) {
              waitForConfigQueueWait=false;
              configQueueWaitResolve();
            }
          } else if (script.indexOf('BOAN_CONFIG_QUEUE_RELEASE')>=0) {
            const leaseKey=command[4],ticketKey=command[5],ticket=command[6];
            const queue=queues.get(queueKey)||[];
            if (redis.get(leaseKey)===ticket&&queue[0]===ticket) {
              queue.shift();redis.delete(leaseKey);queueTickets.delete(ticketKey);result=1;
            } else result=0;
          } else if (script.indexOf('BOAN_CONFIG_QUEUE_CANCEL')>=0) {
            const leaseKey=command[4],ticketKey=command[5],ticket=command[6];
            const queue=queues.get(queueKey)||[];
            if (redis.get(leaseKey)===ticket) result=0;
            else {
              const index=queue.indexOf(ticket);
              if (index>=0) queue.splice(index,1);
              queueTickets.delete(ticketKey);
              result=1;
            }
          } else {
            const target=command[3];
            if (redis.get(target)===command[4]) {
              if (command[1].indexOf("'DEL'")>=0) redis.delete(target);
              else redis.set(target,command[5]);
              result=1;
            } else result=0;
          }
        }
        return {ok:true,json:async()=>({result:result})};
      }
      if (String(url).includes('?fields=sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))')) {
        return {ok:true,json:async()=>({sheets:[{properties:{sheetId:45,title:'Pesees',
          gridProperties:{rowCount:1000,columnCount:26}}},{properties:{sheetId:44,title:'Pesees_Suivi',
          gridProperties:{rowCount:1000,columnCount:26}}},{properties:{sheetId:47,title:'Incidents',
          gridProperties:{rowCount:1000,columnCount:26}}},{properties:{sheetId:46,title:'Sante_Mortalite',
          gridProperties:{rowCount:1000,columnCount:26}}},{properties:{sheetId:42,title:'Ventes_CNAAS',
          gridProperties:{rowCount:cnaasRowCount,columnCount:9}}},{properties:{sheetId:43,title:'Suivi_Marche',
          gridProperties:{rowCount:marketRowCount,columnCount:5}}}]})};
      }
      if (String(url).includes('?fields=sheets(properties(title))')) {
        return {ok:true,json:async()=>({sheets:[{properties:{title:'Config_Cycle'}}].concat(
          archiveSheetMissing?[]:[{properties:{title:'Historique_Cycles'}}])})};
      }
      if (String(url).includes('?fields=sheets(properties(title,gridProperties(rowCount,columnCount)))')) {
        return {ok:true,json:async()=>({sheets:[{properties:{title:'Config_Cycle',gridProperties:{rowCount:1000,columnCount:26}}}]
          .concat(['Tresorerie_Ouvertures','Tresorerie_Operations'].filter(title=>sheets.F[title])
            .map(title=>({properties:{title,gridProperties:{rowCount:10000,columnCount:12}}})))})};
      }
      if (String(url).endsWith(':batchUpdate')) {
        const requestBody=JSON.parse(request.body);
        if (requestBody.requests[0].addSheet) {
          const title=requestBody.requests[0].addSheet.properties.title;
          assert.ok(['Tresorerie_Ouvertures','Tresorerie_Operations'].includes(title));
          sheets.F[title]=[];
          return {ok:true,json:async()=>({replies:[{}]})};
        }
        if (requestBody.requests[0].appendDimension.sheetId===43) {
          assert.deepEqual(requestBody.requests,[{appendDimension:{sheetId:43,dimension:'ROWS',length:100}}]);
          marketRowCount+=100;marketGrowths++;
          return {ok:true,json:async()=>({replies:[{}]})};
        }
        assert.deepEqual(requestBody.requests,[{appendDimension:{sheetId:42,dimension:'ROWS',length:100}}]);
        if (failCnaasGrowth) {failCnaasGrowth=false;return {ok:false,json:async()=>({error:{message:'failure'}})};}
        cnaasRowCount+=100;cnaasGrowths++;
        if (loseCnaasGrowth) {loseCnaasGrowth=false;throw new Error('simulated lost extension response');}
        return {ok:true,json:async()=>({replies:[{}]})};
      }
      const match=String(url).match(/spreadsheets\/([^/]+)\/values\/([^?]+)/);
      if (String(url).includes('/values:batchUpdate')) {
        const updates=JSON.parse(request.body).data||[];
        if (updates.some(update=>String(update.range).startsWith('SOP_Protocol!'))) {
          sopWrites++;
          lastSopUpdates=updates;
          if (failNextSopWrite) {
            failNextSopWrite=false;
            return {ok:false,json:async()=>({error:{message:'simulated SOP failure'}})};
          }
        }
        if (updates.some(update=>String(update.range).startsWith('Config_App!'))) {
          configWrites++;
          lastConfigRanges=updates.map(update=>update.range);
          if (holdNextConfigWrite) {
            holdNextConfigWrite=false;
            configWriteStartedResolve();
            await configWriteGatePromise;
          }
        }
        updates.forEach(update=>{
          const target=String(update.range||'').split('!')[0];
          if (target==='Config_Cycle') {
            const workbook=decodeURIComponent(String(url).match(/spreadsheets\/([^/]+)/)[1]);
            const column=/^Config_Cycle!([A-Z]+)1$/.exec(update.range);
            assert.ok(column,'Unexpected simulated cycle range: '+update.range);
            const start=column[1].split('').reduce((value,letter)=>value*26+letter.charCodeAt(0)-64,0)-1;
            update.values[0].forEach((value,index)=>{cycles[workbook][start+index]=value;});
          }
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
        clears++;
        if (failNextClear) {
          failNextClear=false;
          return {ok:false,json:async()=>({})};
        }
        if (holdNextClear) {
          holdNextClear=false;
          clearStartedResolve();
          await clearGatePromise;
        }
        return {ok:true,json:async()=>({})};
      }
      assert.ok(match,'Only simulated Sheets calls are accepted: '+url);
      const sid=decodeURIComponent(match[1]),range=decodeURIComponent(match[2]),sheet=range.split('!')[0];
      if (range==='Fiche_Quotidienne!A4:Z4'&&failFicheRow4) {
        return {ok:false,json:async()=>({error:{message:'simulated fiche read failure'}})};
      }
      if (range==='Fiche_Quotidienne!A4:Z4'&&wrongFicheRow4) {
        return {ok:true,json:async()=>({range:'Fiche_Quotidienne!A5:Z5',values:[]})};
      }
      if (['Tresorerie_Ouvertures!A:L:append','Tresorerie_Operations!A:L:append'].includes(range)&&request.method==='POST') {
        sheets[sid][sheet].push(...JSON.parse(request.body).values);
        if (sheet==='Tresorerie_Ouvertures'&&loseOpeningResponse) {loseOpeningResponse=false;throw new Error('simulated lost opening response');}
        if (sheet==='Tresorerie_Operations'&&loseCycleEventResponse) {loseCycleEventResponse=false;throw new Error('simulated lost event response');}
        return {ok:true,json:async()=>({updates:{updatedRows:1}})};
      }
      if (range==='Historique_Cycles!A2:AB'&&failArchiveRead) {
        return {ok:false,json:async()=>({error:{message:'simulated archive failure'}})};
      }
      if (range==='Historique_Cycles!A2:AB'&&wrongArchiveRange) {
        return {ok:true,json:async()=>({range:'Other!A2:AB200',values:[]})};
      }
      if (range==='Fiche_Quotidienne!A5:Z9999'&&wrongArchiveSourceRange) {
        return {ok:true,json:async()=>({range:'Fiche_Quotidienne!A5:Z50',values:[]})};
      }
      if (sheet==='Config_Cycle'&&request.method==='PUT') {
        cycles[sid]=JSON.parse(request.body).values[0];
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      if (sheet==='Config_Cycle') return {ok:true,json:async()=>({range:range,values:[cycles[sid]]})};
      const table=sheets[sid][sheet]||(sheets[sid][sheet]=[]);
      if (range==='Config_App!A:B') return {ok:true,json:async()=>({range:range,values:table})};
      if (range==='Incidents!H1'&&request.method==='PUT') {
        table[0]=table[0]||[];table[0][7]=JSON.parse(request.body).values[0][0];
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      if (range==='Incidents!H1:H1000'||range==='Incidents!H1:H4') {
        const limit=range.endsWith('H4')?4:1000;
        const values=Array.from(table.slice(0,limit),row=>row&&row[7]!==undefined?[row[7]]:[]);
        while (values.length&&!values[values.length-1].length) values.pop();
        return {ok:true,json:async()=>({range:range,majorDimension:'ROWS',values:values})};
      }
      if (range==='Sante_Mortalite!L1'&&request.method==='PUT') {
        table[0]=table[0]||[];table[0][11]=JSON.parse(request.body).values[0][0];
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      if (range==='Sante_Mortalite!L1:L1000'||range==='Sante_Mortalite!L1:L4') {
        const limit=range.endsWith('L4')?4:1000;
        const values=Array.from(table.slice(0,limit),row=>row&&row[11]!==undefined?[row[11]]:[]);
        while (values.length&&!values[values.length-1].length) values.pop();
        return {ok:true,json:async()=>({range:range,majorDimension:'ROWS',values:values})};
      }
      if (/^Pesees(?:_Suivi)?!J1$/.test(range)&&request.method==='PUT') {
        table[0]=table[0]||[];
        table[0][9]=JSON.parse(request.body).values[0][0];
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      if (/^Pesees(?:_Suivi)?!J1:J1000$/.test(range)) {
        const values=table.map(row=>row&&row[9]!==undefined?[row[9]]:[]);
        while (values.length&&!values[values.length-1].length) values.pop();
        return {ok:true,json:async()=>({range:range,majorDimension:'ROWS',values:values})};
      }
      const matchRange=range.match(/!A(\d+)(?::[A-Z]+(\d+)?)?$/);
      assert.ok(matchRange,'Unexpected simulated range: '+range);
      const start=Number(matchRange[1]),end=Number(matchRange[2]||(/:[A-Z]+$/.test(range)?table.length:start));
      if (request.method==='PUT') {
        table[start-1]=JSON.parse(request.body).values[0];
        writes++;
        if (loseNextResponse) {loseNextResponse=false;throw new Error('simulated lost response');}
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      const lastColumn=/!A\d+:([A-Z]+)/.exec(range);
      const width=lastColumn?lastColumn[1].split('').reduce((sum,letter)=>sum*26+letter.charCodeAt(0)-64,0):null;
      const values=table.slice(start-1,end).map(row=>row?(width?row.slice(0,width):row):[]);
      if (sheet==='Ventes_CNAAS'&&start===4&&end>500) {
        if (changeCnaasGridOnRead) {changeCnaasGridOnRead=false;cnaasRowCount++;}
        if (truncateCnaasRead) {truncateCnaasRead=false;return {ok:true,json:async()=>({range:'Ventes_CNAAS!A4:I500',values:[]})};}
      }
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
  cycles.F[18]=cycles.G[18]='2';
  const reused=await call('gerant','Incidents!A:G',incident,'fixture-incident-write-01','2026-10-01#2');
  assert.equal(reused.status,409,'An operation from a previous same-day cycle is not confirmed as a new-cycle write');
  assert.equal(reused.body.requiresReview,true);
  cycles.F[18]=cycles.G[18]='1';
  assert.equal((await call('gerant','Incidents!A:G',incident,'fixture-incident-write-01','2026-10-01#1')).body.duplicate,true,
    'The original reservation survives the rejected attempt');
  assert.equal(writes,1);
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

  const typed=['01/10/2026','10:00','SIM01','RÉELLE',300,'','','','2026-10-01'];
  sheets.F.Pesees_Suivi=Array.from({length:600},()=>[]);
  sheets.F.Pesees_Suivi[599][9]='Autre usage';
  const typedRejected=await call('gerant','Pesees_Suivi!A:I',typed,'fixture-typed-weighing-01','2026-10-01#1');
  assert.equal(typedRejected.status,409,'A conflicting cell anywhere in column J prevents reserving it');
  assert.equal(sheets.F.Pesees_Suivi[0][9],undefined,'An incompatible column is not overwritten');
  for (const occupied of [0,false,'=""']) {
    sheets.F.Pesees_Suivi[599][9]=occupied;
    assert.equal((await call('gerant','Pesees_Suivi!A:I',typed,'fixture-typed-weighing-01','2026-10-01#1')).status,409,
      'Even a zero, false or blank-result formula makes the column unavailable');
  }
  sheets.F.Pesees_Suivi[599]=[];
  const typedAccepted=await call('gerant','Pesees_Suivi!A:I',typed,'fixture-typed-weighing-01','2026-10-01#1');
  assert.equal(typedAccepted.status,200,JSON.stringify(typedAccepted.body));
  assert.equal(sheets.F.Pesees_Suivi[0][9],'BOAN_CYCLE_ID');
  assert.equal(sheets.F.Pesees_Suivi[3][9],'2026-10-01#1');
  assert.equal((await call('gerant','Pesees_Suivi!A:I',typed,'fixture-typed-weighing-01','2026-10-01#1')).body.duplicate,true);

  const legacyWeighing=['01/10/2026','SIM01','Gobra',300,'','','','',''];
  for (const sid of ['F','G']) {
    sheets[sid].Pesees=Array.from({length:600},()=>[]);
    sheets[sid].Pesees[599][9]='=""';
    assert.equal((await call('gerant','Pesees!A:I',legacyWeighing,'fixture-legacy-'+sid,'2026-10-01#1',sid)).status,409);
    sheets[sid].Pesees[599]=[];
    if (sid==='F') {
      loseNextResponse=true;
      assert.equal((await call('gerant','Pesees!A:I',legacyWeighing,'fixture-legacy-'+sid,'2026-10-01#1',sid)).status,502);
      assert.equal((await call('gerant','Pesees!A:I',legacyWeighing,'fixture-legacy-'+sid,'2026-10-01#1',sid)).body.duplicate,true,
        'A lost response is recovered without writing the same weighing twice');
    } else {
      assert.equal((await call('gerant','Pesees!A:I',legacyWeighing,'fixture-legacy-'+sid,'2026-10-01#1',sid)).status,200);
    }
    assert.equal(sheets[sid].Pesees[0][9],'BOAN_CYCLE_ID');
    assert.equal(sheets[sid].Pesees[3][9],'2026-10-01#1');
    assert.equal((await call('gerant','Pesees!A:I',legacyWeighing,'fixture-legacy-'+sid,'2026-10-01#1',sid)).body.duplicate,true);
  }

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
  assert.equal(writes,writesAfterLoss+5);

  async function callAction(role,body) {
    let status,bodyResult;
    const response={setHeader(){},status(code){status=code;return this;},json(data){bodyResult=data;return this;}};
    await context.handler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':token(role)},
      body:Object.assign({sid:'F',cycleLedgerVersion:1},body)},response);
    return {status:status,body:bodyResult};
  }
  wrongArchiveSourceRange=true;
  assert.equal((await callAction('fondateur',{action:'read',range:'Fiche_Quotidienne!A5:Z9999'})).status,502,
    'A truncated source range cannot be accepted as a complete operational archive');
  wrongArchiveSourceRange=false;
  assert.equal((await callAction('fondateur',{action:'read',range:'Fiche_Quotidienne!A5:Z9999'})).status,200);
  const care=['01/10/2026','SIM01','Soin','','','','','','','',''];
  for (const sid of ['F','G']) {
    sheets[sid].Sante_Mortalite=Array.from({length:600},()=>[]);
    sheets[sid].Sante_Mortalite[599][11]='=""';
    assert.equal((await call('gerant','Sante_Mortalite!A:K',care,'fixture-care-'+sid,'2026-10-01#1',sid)).status,409);
    sheets[sid].Sante_Mortalite[599]=[];
    const saved=await call('gerant','Sante_Mortalite!A:K',care,'fixture-care-'+sid,'2026-10-01#1',sid);
    assert.equal(saved.status,200,JSON.stringify(saved.body));
    assert.equal(sheets[sid].Sante_Mortalite[0][11],'BOAN_CYCLE_ID');
    assert.equal(sheets[sid].Sante_Mortalite[4][11],'2026-10-01#1');
    assert.equal((await call('gerant','Sante_Mortalite!A:K',care,'fixture-care-'+sid,'2026-10-01#1',sid)).body.duplicate,true);
  }
  assert.equal((await callAction('fondateur',{action:'write',range:'Sante_Mortalite!A5:K5',values:care})).status,403);
  assert.equal((await callAction('fondateur',{action:'read',range:'Sante_Mortalite!A5:K200'})).status,403);
  const savedIncidents=sheets.F.Incidents;
  sheets.F.Incidents=Array.from({length:600},()=>[]);
  sheets.F.Incidents[599][7]='=""';
  const incidentCycleRow=['01/10/2026','SIM01','Blessure','2','','','NON'];
  assert.equal((await call('gerant','Incidents!A:G',incidentCycleRow,'fixture-incident-cycle','2026-10-01#1')).status,409);
  sheets.F.Incidents[599]=[];
  assert.equal((await call('gerant','Incidents!A:G',incidentCycleRow,'fixture-incident-cycle','2026-10-01#1')).status,200);
  assert.equal(sheets.F.Incidents[0][7],'BOAN_CYCLE_ID');
  assert.equal(sheets.F.Incidents[4][7],'2026-10-01#1');
  assert.equal((await call('gerant','Incidents!A:G',incidentCycleRow,'fixture-incident-cycle','2026-10-01#1')).body.duplicate,true);
  sheets.F.Incidents=savedIncidents;
  assert.equal((await callAction('fondateur',{action:'write',range:'Pesees!A1',values:[legacyWeighing]})).status,403,
    'Direct writes cannot bypass the cycle-aware weighing allocator');
  assert.equal((await callAction('fondateur',{action:'read',range:'Pesees!A4:I200'})).status,403,
    'Old clients cannot read the weighing table without its cycle identity');
  sheets.F.Suivi_Marche=Array.from({length:200},(_,index)=>index<3?[]:['01/01/2026','Thiès',1000+index,1200+index,'']);
  const marketEntry=['01/12/2026','Thiès',1800,2000,2200];
  const marketWrite=await call('fallou','Suivi_Marche!A:E',marketEntry,'fixture-market-201');
  assert.equal(marketWrite.status,200,JSON.stringify(marketWrite.body));
  assert.equal(marketWrite.body.row,201);
  assert.equal(marketRowCount,300);
  assert.equal(marketGrowths,1);
  assert.equal(sheets.F.Suivi_Marche[199][2],1199,'Previous-cycle prices are not overwritten');
  assert.equal((await call('fallou','Suivi_Marche!A:E',marketEntry,'fixture-market-201')).body.duplicate,true);
  const marketRead=await callAction('fallou',{action:'read',range:'Suivi_Marche!A4:E'});
  assert.equal(marketRead.status,200,JSON.stringify(marketRead.body));
  assert.equal(marketRead.body.values.length,198,'The open-ended range includes rows past 200');
  assert.equal((await callAction('gerant',{action:'read',range:'Suivi_Marche!A4:E'})).status,403);
  sheets.F.Ventes_CNAAS=Array.from({length:500},(_,index)=>index<3?[]:['existing-'+index]);
  const cnaasSale=['14/12/2026','SIM-501','','',0,'PENDING','','','2026-12-01'];
  failCnaasGrowth=true;
  assert.equal((await call('fondateur','Ventes_CNAAS!A:I',cnaasSale,'fixture-cnaas-501')).status,502);
  assert.equal(cnaasRowCount,500);
  const extended=await call('fondateur','Ventes_CNAAS!A:I',cnaasSale,'fixture-cnaas-501');
  assert.equal(extended.status,200,JSON.stringify(extended.body));
  assert.equal(extended.body.row,501);
  assert.equal(sheets.F.Ventes_CNAAS[499][0],'existing-499');
  assert.equal(cnaasRowCount,600);
  const fullRead=await callAction('rga',{action:'read',range:'Ventes_CNAAS!A4:I'});
  assert.equal(fullRead.status,200,JSON.stringify(fullRead.body));
  assert.equal(fullRead.body.values[497][1],'SIM-501');
  assert.equal((await callAction('fallou',{action:'read',range:'Ventes_CNAAS!A4:I'})).status,403,
    'Commerciale cannot read the additional CNAAS columns');
  assert.equal((await callAction('fallou',{action:'read',range:'Ventes_CNAAS!A4:A500'})).status,200);
  assert.equal((await callAction('fondateur',{action:'write',range:'Ventes_CNAAS!A502',values:cnaasSale})).status,409,
    'Generic writes cannot bypass allocation after row 500');
  const completed=cnaasSale.slice();completed[5]='DONE';
  assert.equal((await callAction('rga',{action:'write',range:'Ventes_CNAAS!A501',values:completed})).status,200);
  assert.equal(sheets.F.Ventes_CNAAS[500][5],'DONE');
  const secondSale=['14/12/2026','SIM-502','','',0,'PENDING','','','2026-12-01'];
  loseNextResponse=true;
  assert.equal((await call('fondateur','Ventes_CNAAS!A:I',secondSale,'fixture-cnaas-502')).status,502);
  const writesAfterCnaasLoss=writes;
  const confirmedCnaas=await call('fondateur','Ventes_CNAAS!A:I',secondSale,'fixture-cnaas-502');
  assert.equal(confirmedCnaas.body.duplicate,true);
  assert.equal(confirmedCnaas.body.row,502);
  assert.equal(writes,writesAfterCnaasLoss);
  for (let index=502;index<600;index++) sheets.F.Ventes_CNAAS[index]=['existing-'+index];
  const nextSale=['15/12/2026','SIM-601','','',0,'PENDING','','','2026-12-01'];
  loseCnaasGrowth=true;
  assert.equal((await call('fondateur','Ventes_CNAAS!A:I',nextSale,'fixture-cnaas-601')).status,502);
  assert.equal(cnaasRowCount,700);
  const recoveredCnaas=await call('fondateur','Ventes_CNAAS!A:I',nextSale,'fixture-cnaas-601');
  assert.equal(recoveredCnaas.status,200,JSON.stringify(recoveredCnaas.body));
  assert.equal(recoveredCnaas.body.row,601);
  assert.equal(cnaasGrowths,2,'Retry after a lost extension response does not extend a second time');
  truncateCnaasRead=true;
  assert.equal((await callAction('rga',{action:'read',range:'Ventes_CNAAS!A4:I'})).status,502,
    'A truncated full-table response is not a successful partial read');
  changeCnaasGridOnRead=true;
  assert.equal((await callAction('rga',{action:'read',range:'Ventes_CNAAS!A4:I'})).status,502,
    'A changed grid during the read requires a retry');

  const configBefore=[['known','"old"'],['custom','"preserved"']];
  sheets.F.Config_App=configBefore.map(row=>row.slice());
  const syncBody={action:'syncConfigApp',range:'Config_App!A:B',values:[['known','"new"']],
    expectedConfigApp:configBefore,baselineConfigApp:configBefore,baselineLocalConfigApp:[['known','"old"']]};
  redisUnavailable=true;
  assert.equal((await callAction('fondateur',{action:'read',range:'Config_App!A:B'})).status,200,
    'Reading Config_App must remain available when Redis is down');
  assert.equal((await callAction('fondateur',syncBody)).status,503,
    'Configuration mutations still fail closed when Redis is down');
  redisUnavailable=false;
  assert.equal((await callAction('gerant',syncBody)).status,403);
  const firstConfigResult=await callAction('fondateur',syncBody);
  assert.equal(firstConfigResult.status,200,JSON.stringify(firstConfigResult.body));
  assert.equal(sheets.F.Config_App[0][1],'"new"');
  assert.equal(sheets.F.Config_App[1][1],'"preserved"','Unknown configuration keys are preserved');
  assert.deepEqual(lastConfigRanges,['Config_App!A1:B1'],'Unrelated rows are not rewritten');
  assert.equal((await callAction('fondateur',syncBody)).status,200,
    'A stale snapshot can confirm an already applied change without rewriting');
  const configAfter=sheets.F.Config_App.map(row=>row.slice());
  loseNextConfigResponse=true;
  const interrupted={...syncBody,values:[['known','"later"']],expectedConfigApp:configAfter,
    baselineConfigApp:configAfter,baselineLocalConfigApp:[['known','"new"']]};
  assert.equal((await callAction('fondateur',interrupted)).status,503,'A lost response is not reported as success');
  const writesAfterConfigLoss=configWrites;
  sheets.F.Config_App[1][1]='"other-device"';
  const recovered=await callAction('fondateur',interrupted);
  assert.equal(recovered.status,200,
    'A lost response can be confirmed without rewriting its already applied value');
  assert.equal(configWrites,writesAfterConfigLoss,'Confirming a lost response does not write again');
  assert.equal(sheets.F.Config_App[1][1],'"other-device"','A separate change is preserved during confirmation');
  assert.deepEqual(JSON.parse(JSON.stringify(recovered.body.configRows)),
    [['known','"later"'],['custom','"other-device"']],'Confirmation returns the current server values');
  assert.deepEqual(JSON.parse(JSON.stringify(recovered.body.baselineRows)),
    [['known','"later"'],['custom','"other-device"']],'Confirmation returns the latest server baseline');
  assert.equal(sheets.F.Config_App[0][1],'"later"');
  sheets.F.Config_App[0][1]='"newer"';
  assert.equal((await callAction('fondateur',interrupted)).status,200,
    'A later received retry wins even if its local snapshot is stale');
  assert.equal(sheets.F.Config_App[0][1],'"later"');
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
    [['objectif',120],['ration','"nouvelle"']],'A merged response refreshes the remote baseline');
  const afterMerge=sheets.F.Config_App.map(row=>row.slice());
  assert.equal((await callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['objectif','130'],['ration','"nouvelle"']],expectedConfigApp:afterMerge,
    baselineConfigApp:merged.body.baselineRows,baselineLocalConfigApp:[['objectif','100'],['ration','"nouvelle"']]})).status,200,
    'A later save overwrites a same-key change from another device');
  assert.equal(sheets.F.Config_App[0][1],'130');
  assert.equal(sheets.F.Config_App[1][1],'"nouvelle"');
  const sameValue=await callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['objectif','130'],['ration','"nouvelle"']],expectedConfigApp:afterMerge,
    baselineConfigApp:merged.body.baselineRows,baselineLocalConfigApp:[['objectif','100'],['ration','"nouvelle"']]});
  assert.equal(sameValue.status,200,'An independently selected identical value can be confirmed');
  assert.equal(sheets.F.Config_App[0][1],'130');

  const concurrentBase=[['concurrent','"base"']];
  sheets.F.Config_App=concurrentBase.map(row=>row.slice());
  let releaseConfigWrite;
  const configWriteStarted=new Promise(resolve=>{configWriteStartedResolve=resolve;});
  configWriteGatePromise=new Promise(resolve=>{releaseConfigWrite=resolve;});
  holdNextConfigWrite=true;
  const firstConfigWrite=callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['concurrent','"first"']],expectedConfigApp:concurrentBase,baselineConfigApp:concurrentBase,
    baselineLocalConfigApp:concurrentBase});
  await configWriteStarted;
  const secondQueued=new Promise(resolve=>{configQueueWaitResolve=resolve;});
  waitForConfigQueueWait=true;
  const secondConfigWrite=callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['concurrent','"second"']],expectedConfigApp:concurrentBase,baselineConfigApp:concurrentBase,
    baselineLocalConfigApp:concurrentBase});
  await waitWithTimeout(secondQueued,'The second Config_App write did not enter the queue');
  const thirdQueued=new Promise(resolve=>{configQueueWaitResolve=resolve;});
  waitForConfigQueueWait=true;
  const lastConfigWrite=callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['concurrent','"last"']],expectedConfigApp:concurrentBase,baselineConfigApp:concurrentBase,
    baselineLocalConfigApp:concurrentBase});
  await waitWithTimeout(thirdQueued,'The third Config_App write did not enter the queue');
  releaseConfigWrite();
  const concurrentResults=await Promise.all([firstConfigWrite,secondConfigWrite,lastConfigWrite]);
  assert.deepEqual(concurrentResults.map(result=>result.status),[200,200,200],
    'Concurrent Config_App saves wait in order instead of being dropped');
  assert.equal(sheets.F.Config_App[0][1],'"last"',
    'The last received same-key save is applied after the earlier writer releases the lock');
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
  sheets.F.Config_App=[['objectifPrix','2400'],['prixAlim','200'],['dureeMois','9']];
  cycles.F[6]=2100;cycles.F[12]=30;cycles.F[15]=8;cycles.F[17]=100;
  const projectPrice={action:'batchUpdateValues',expectedCycle:'2026-10-01#1',
    expectedCycleConfig:{objectifPrix:'2400'},data:[{range:'Config_Cycle!G1',values:[[2400]]}]};
  assert.equal((await callAction('rga',projectPrice)).status,200,'RGA projects an objective to its permitted workbook');
  assert.equal(cycles.F[6],2400);
  assert.equal(cycles.F[12],30);
  assert.equal(cycles.F[15],8);
  assert.equal(cycles.F[17],100,'A targeted projection preserves independent settings');
  sheets.F.Config_App[0][1]='2500';
  assert.equal((await callAction('fondateur',projectPrice)).status,409,'A stale projection cannot overwrite a newer objective');
  assert.equal(cycles.F[6],2400);
  assert.equal((await callAction('fondateur',{...projectPrice,expectedCycle:'2026-10-02#1'})).status,409,
    'A projection cannot affect another cycle');
  assert.equal((await callAction('fondateur',{...projectPrice,
    expectedCycleConfig:{objectifPrix:'2500'}})).status,400,'The reference must describe the actual projected value');
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',expectedCycle:'2026-10-01#1',
    expectedCycleConfig:{},data:[{range:'Config_Cycle!M1',values:[[14]]}]})).status,200);
  assert.equal(cycles.F[12],14);
  assert.equal(cycles.F[6],2400,'Updating weighing frequency does not republish a stale objective');
  const protocol=[{id:'step1',j:1,ico:'fixture',label:'Contrôle',type:'sante',note:'Note'}];
  sheets.F.Config_App=[['sopProtocol',JSON.stringify(protocol)],['sopResetAt','"2026-10-01"']];
  const sopBody={action:'syncSopProjection',range:'SOP_Protocol!A5:G55',
    expectedCycle:'2026-10-01#1',
    expectedSopConfig:{sopProtocol:JSON.stringify(protocol),sopResetAt:'"2026-10-01"'},
    data:[[1,'Contrôle','Santé','fixture','Note','À faire','']]};
  assert.equal((await callAction('rga',sopBody)).status,200,'RGA projects the confirmed SOP to the Founder workbook');
  assert.equal(sopWrites,1);
  assert.equal(lastSopUpdates.length,3,'Headers and rows use one Sheets batch');
  assert.equal(lastSopUpdates[2].range,'SOP_Protocol!A5:G55');
  assert.equal(lastSopUpdates[2].values.length,51,'The batch clears old trailing rows without a separate clear');
  assert.deepEqual(lastSopUpdates[2].values[50],['','','','','','','']);
  assert.equal((await callAction('rga',{...sopBody,sid:'G'})).status,403);
  assert.equal((await callAction('gerant',sopBody)).status,403);
  assert.equal((await callAction('fondateur',{...sopBody,data:[[1,'Ancien','Santé','fixture','Note','À faire','']]})).status,400,
    'A projection cannot claim an unrelated confirmed protocol');
  assert.equal((await callAction('fondateur',{...sopBody,expectedCycle:'2026-09-01#1'})).status,409);
  sheets.F.Config_App[0][1]=JSON.stringify([{...protocol[0],label:'Nouveau'}]);
  assert.equal((await callAction('fondateur',sopBody)).status,409,'Stale SOP configuration cannot be projected');
  assert.equal(sopWrites,1,'Rejected projections do not write to Sheets');
  assert.equal((await callAction('fondateur',{action:'clear',range:'SOP_Protocol!A5:G55'})).status,403,
    'Legacy clears cannot bypass SOP projection checks');
  assert.equal((await callAction('rga',{action:'batchUpdateValues',
    data:[{range:'SOP_Protocol!A5',values:[['Ancien']]}]})).status,403,
    'Legacy SOP batches cannot bypass projection checks');
  const legacy=[{j:'1',label:'Contrôle',type:'sante',note:'Note'}];
  sheets.F.Config_App=[['sopProtocol',JSON.stringify(legacy)],['sopResetAt','null']];
  const normalized=JSON.parse(JSON.stringify(context.normalizeSopReference(legacy)));
  const legacyBody={...sopBody,expectedSopConfig:{sopProtocol:JSON.stringify(normalized),sopResetAt:'""'},
    data:[[1,'Contrôle','Santé',normalized[0].ico,'Note','À faire','']]};
  assert.equal((await callAction('fondateur',legacyBody)).status,200,'Legacy protocol entries normalize like the client');
  sheets.F.Config_App=[['sopProtocol','null'],['sopResetAt','""']];
  const standardRows=sopProtocolDefault.map(item=>[item.j,item.label,item.type==='pesee'?'Pesée':'Santé',item.ico,item.note,'À faire','']);
  const standardBody={...sopBody,expectedSopConfig:{sopProtocol:'null',sopResetAt:'""'},data:standardRows};
  assert.equal((await callAction('fondateur',standardBody)).status,200,'The canonical default protocol can be projected');
  assert.equal((await callAction('fondateur',{...standardBody,data:standardRows.slice(1)})).status,400,
    'A null protocol cannot be used to publish unrelated default steps');
  failNextSopWrite=true;
  const clearsBeforeFailure=clears;
  const failedProjection=await callAction('fondateur',standardBody);
  assert.equal(failedProjection.body.ok,false,'A Sheets batch failure is reported');
  assert.equal(failedProjection.body.error,'simulated SOP failure');
  assert.equal(clears,clearsBeforeFailure,'A failed batch never follows a separate clear');
  const concurrentSopBase=sheets.F.Config_App.map(row=>row.slice());
  let releaseSopConfig;
  const sopConfigStarted=new Promise(resolve=>{configWriteStartedResolve=resolve;});
  configWriteGatePromise=new Promise(resolve=>{releaseSopConfig=resolve;});
  holdNextConfigWrite=true;
  const sopConfigUpdate=callAction('fondateur',{action:'syncConfigApp',range:'Config_App!A:B',
    values:[['sopProtocol',JSON.stringify(protocol)],['sopResetAt','""']],
    expectedConfigApp:concurrentSopBase,baselineConfigApp:concurrentSopBase,baselineLocalConfigApp:concurrentSopBase});
  await waitWithTimeout(sopConfigStarted,'The SOP configuration write did not start');
  assert.equal((await callAction('fondateur',standardBody)).status,409,'A concurrent config writer holds the shared cycle lock');
  releaseSopConfig();
  assert.equal((await sopConfigUpdate).status,200);
  assert.equal((await callAction('fondateur',standardBody)).status,409,'The old projection is rejected after the config update');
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
  const opening={id:transitionId,date:'2026-10-05',number:1,available:100,
    envelopes:{salaries:10,security:10,food:20,veterinary:10,wifi:0,utilities:0,transport:0}};
  const openingWrite={action:'recordCycleOpening',range:'Tresorerie_Ouvertures!A:L',values:opening,cycleTransitionId:transitionId};
  const openingRead={action:'readCycleOpening',range:'Tresorerie_Ouvertures!A1:L10000'};
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId,cycleLedgerVersion:0})).status,409,
    'An older client cannot begin a transition without the financial opening protocol');
  assert.equal((await callAction('fondateur',openingRead)).status,200,'An absent opening sheet is readable without creating it');
  assert.equal(sheets.F.Tresorerie_Ouvertures,undefined);
  assert.equal((await callAction('gerant',openingRead)).status,403);
  assert.equal((await callAction('gerant',openingWrite)).status,403);
  assert.equal((await callAction('rga',openingWrite)).status,403);
  assert.notEqual((await callAction('fondateur',openingWrite)).status,200,'An opening requires an active transition');
  cycles.G[18]='2';
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,409,
    'Different active cycle identities across workbooks must block a transition');
  cycles.G[18]=cycles.F[18];
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',data:[{range:'Config_Cycle!A1',values:[nextCycle]}],
    cycleTransitionId:transitionId})).status,409,'A cycle identity cannot change before its transition marker exists');
  const reusedCycle=nextCycle.slice();
  reusedCycle[0]='2026-10-01';
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:reusedCycle,cycleTransitionId:'p_1123456789abcdef0123456789abcdef'})).status,409,
    'A new transition cannot reuse an already-active date and cycle number');
  const archivedCycle=Array(28).fill('');
  archivedCycle[0]='05/10/2026';archivedCycle[27]=1;
  sheets.F.Historique_Cycles=[[],archivedCycle];
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,409,
    'A new transition cannot reuse an archived date and cycle number');
  const legacyCycle=Array(15).fill('');
  legacyCycle[0]='2026-10-05';legacyCycle[14]=1;
  sheets.F.Historique_Cycles=[[],legacyCycle];
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,409,
    'Legacy archives also prevent identity reuse');
  legacyCycle[14]=2;
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,409,
    'A short modern row must not be mistaken for an old archive whose last value is the cycle number');
  archivedCycle[27]='';
  sheets.F.Historique_Cycles=[[],archivedCycle];
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,409,
    'An ambiguous archived identity must be reviewed rather than ignored');
  failArchiveRead=true;
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,502,
    'An unreadable archive prevents a new transition');
  failArchiveRead=false;wrongArchiveRange=true;
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,502,
    'A response for a different range cannot confirm the archive');
  wrongArchiveRange=false;failArchiveRead=true;
  archiveSheetMissing=true;
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,200,
    'A confirmed absent archive sheet does not prevent the first cycle');
  redis.delete('boanr:cycle-transition:F');
  archiveSheetMissing=false;
  failArchiveRead=false;
  sheets.F.Historique_Cycles=[];
  const beginChecked={action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId,cycleLedgerVersion:1};
  const writesBeforeFicheChecks=writes,configBeforeFicheChecks=configWrites,clearsBeforeFicheChecks=clears;
  for (const [sid,value] of [['F','18/12/2026'],['G',0],['G',false]]) {
    sheets[sid].Fiche_Quotidienne=[[],[],[],[value]];
    const result=await callAction('fondateur',beginChecked);
    assert.equal(result.status,409,'An occupied row 4 in either workbook prevents a transition');
    assert.match(result.body.error,new RegExp(sid==='F'?'Fondateur':'Gérant'));
    assert.equal(redis.has('boanr:cycle-transition:F'),false,'A rejected transition must not persist a transition marker');
    sheets[sid].Fiche_Quotidienne=[];
  }
  failFicheRow4=true;
  assert.equal((await callAction('fondateur',beginChecked)).status,502,'An unreadable row 4 cannot be treated as empty');
  failFicheRow4=false;wrongFicheRow4=true;
  assert.equal((await callAction('fondateur',beginChecked)).status,502,'A response for another row cannot confirm row 4');
  wrongFicheRow4=false;
  assert.equal(writes,writesBeforeFicheChecks,'The blocked checks do not write table rows');
  assert.equal(configWrites,configBeforeFicheChecks,'The blocked checks do not change configuration');
  assert.equal(clears,clearsBeforeFicheChecks,'The blocked checks do not clear operational data');
  assert.equal(redis.has('boanr:cycle-transition:F'),false);
  for (const update of [
    {range:'Config_Cycle!A1:S2',values:[nextCycle]},
    {range:'Config_Cycle!A1',values:[nextCycle,nextCycle]}
  ]) {
    assert.equal((await callAction('fondateur',{action:'batchUpdateValues',data:[update]})).status,403,
      'A multi-row cycle update cannot bypass the transition check');
  }
  assert.equal(configWrites,configBeforeFicheChecks,'Rejected cycle ranges do not write configuration');
  assert.equal((await callAction('fondateur',{action:'clear',range:'Config_Cycle!A1:S1'})).status,403,
    'The active cycle identity cannot be cleared directly');
  failNextClear=true;
  const failedClear=await callAction('fondateur',{action:'clear',range:'Fiche_Quotidienne!A5:Z9999'});
  assert.equal(failedClear.body.ok,false,'An unsuccessful HTTP response cannot confirm a clear');
  assert.match(failedClear.body.error,/non confirmé/i);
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
  failArchiveRead=true;
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:nextCycle,cycleTransitionId:transitionId})).status,200,
    'A previously registered transition can resume without repeating the archive collision check');
  failArchiveRead=false;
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
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',cycleTransitionId:transitionId,
    data:[{range:'Config_App!A1',values:configAppValues}]})).status,409,
    'A new transition stays locked until its financial opening is recorded');
  assert.equal((await callAction('fondateur',{...openingWrite,values:{...opening,available:0}})).status,400,
    'Declared envelopes cannot exceed the declared total');
  assert.equal((await callAction('fondateur',{...openingWrite,values:{...opening,date:'2026-10-06'}})).status,409,
    'An opening must identify the target cycle');
  loseOpeningResponse=true;
  assert.equal((await callAction('fondateur',openingWrite)).status,502,'An uncertain write is reported as an error');
  assert.equal((await callAction('fondateur',openingWrite)).body.duplicate,true,
    'Retrying the same transition after a lost response must not append twice');
  assert.equal(sheets.F.Tresorerie_Ouvertures.length,2,'Only the header and one opening are stored');
  assert.equal((await callAction('fondateur',{...openingWrite,values:{...opening,available:101}})).status,409,
    'A different opening cannot reuse a cycle identity');
  const readOpening=await callAction('rga',openingRead);
  assert.equal(readOpening.status,200,JSON.stringify(readOpening.body));
  assert.equal(readOpening.body.openings[0].envelopes.wifi,0,'Explicit zero survives the sheet round trip');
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
  assert.equal((await call('fondateur','Incidents!A:G',['05/10/2026',...incident.slice(1)],'fixture-transition-released','2026-10-05#1')).status,200,
    'The final Config_App write releases the transition lock');
  const today=context.dakarToday(),month=today.slice(0,7);
  sheets.F.Tresorerie=[[],['legacy-allocation-00001','allocation',today,today+'T12:00:00.000Z',
    'fondateur',month,'food',9999,'Ancien budget','','']];
  const cycleRead={action:'readCycleTreasury',range:'Tresorerie_Operations!A1:L10000'};
  const cycleEvent={id:'cycle-expense-fixture-01',kind:'expense',date:today,month,category:'food',amount:90,
    label:'Aliment réel',cycle:'2026-10-05#1'};
  const cycleWrite={action:'appendCycleTreasuryEvents',range:'Tresorerie_Operations!A:L',events:[cycleEvent]};
  assert.equal((await callAction('rga',{action:'readTreasury',range:'Tresorerie!A1:K10000',cycleLedgerVersion:0})).status,409,
    'An older client must not display legacy budget figures for an initialized cycle');
  assert.equal((await callAction('rga',{action:'readTreasury',range:'Tresorerie!A1:K10000',cycleLedgerVersion:1})).status,200);
  assert.equal((await callAction('gerant',cycleRead)).status,403);
  assert.equal((await callAction('gerant',cycleWrite)).status,403);
  assert.equal((await callAction('fondateur',{action:'appendTreasuryEvents',range:'Tresorerie!A:K',events:[cycleEvent]})).status,409,
    'An older client cannot silently write new-cycle expenses into the legacy journal');
  assert.equal((await callAction('rga',{...cycleWrite,events:[{...cycleEvent,cycle:'2026-10-05#2'}]})).status,409,
    'Cycle identifiers cannot be borrowed from another cycle');
  assert.equal((await callAction('rga',{...cycleWrite,events:[{...cycleEvent,amount:101}]})).status,409,
    'The old journal cannot fund a new cycle');
  loseCycleEventResponse=true;
  assert.equal((await callAction('rga',cycleWrite)).status,502);
  assert.equal((await callAction('rga',cycleWrite)).body.duplicate,true,
    'An uncertain cycle expense is retried without duplication');
  assert.equal(sheets.F.Tresorerie_Operations.length,2);
  const result=await callAction('rga',cycleRead);
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.events[0].cycle,'2026-10-05#1');
  assert.equal(sheets.F.Tresorerie.length,2,'Cycle operations do not change the legacy journal');
  const secondTransition='p_2123456789abcdef0123456789abcdef',secondCycle=nextCycle.slice();
  secondCycle[18]=2;
  const archivedFirst=Array(28).fill('');archivedFirst[0]='2026-10-05';archivedFirst[27]=1;
  sheets.F.Historique_Cycles=[[],archivedFirst];
  assert.equal((await callAction('fondateur',{action:'beginCycleTransition',range:'Config_Cycle!A1:S1',
    values:secondCycle,cycleTransitionId:secondTransition})).status,200,'A distinct cycle may start on the same day');
  for(const sid of ['F','G']) {
    assert.equal((await callAction('fondateur',{action:'batchUpdateValues',sid,cycleTransitionId:secondTransition,
      data:[{range:'Config_Cycle!A1',values:[secondCycle]}]})).status,200);
  }
  const secondOpening={...opening,id:secondTransition,number:2,available:70,
    envelopes:{salaries:0,security:0,food:70,veterinary:0,wifi:0,utilities:0,transport:0}};
  assert.equal((await callAction('fondateur',{...openingWrite,values:secondOpening,cycleTransitionId:secondTransition})).status,200);
  assert.equal((await callAction('fondateur',{action:'batchUpdateValues',cycleTransitionId:secondTransition,
    data:[{range:'Config_App!A1',values:[['cycleDebut','"2026-10-05"'],['numCycle','2']]}]})).status,200);
  const secondEvent={...cycleEvent,id:'cycle-expense-fixture-02',cycle:'2026-10-05#2',amount:71};
  assert.equal((await callAction('rga',{...cycleWrite,events:[secondEvent]})).status,409,
    'The second cycle cannot spend funds from the first');
  secondEvent.amount=50;
  assert.equal((await callAction('rga',{...cycleWrite,events:[secondEvent]})).status,200);
  const both=await callAction('rga',cycleRead);
  assert.deepEqual(Array.from(both.body.events,event=>event.cycle),['2026-10-05#1','2026-10-05#2'],
    'The old cycle remains readable and separate from the new cycle');
}

main().then(()=>console.log('PASS: ordered Config_App writes, protected table allocation, cycle transition gating and recovery'))
  .catch(error=>{console.error(error);process.exitCode=1;});
