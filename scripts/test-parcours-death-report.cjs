'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const deathReport=require('../api/parcours-death-report.cjs');
const quarantine=require('../api/parcours-quarantine.cjs');
const idempotency=require('../api/parcours-idempotency.cjs');
const projection=require('../api/parcours-projection.cjs');
const sheetWriter=require('../api/parcours-sheet-writer.cjs');
const financialLock=require('../api/financial-lock.cjs');
const commercialHistory=require('../api/commercial-history.cjs');
const treasuryLedger=require('../services/treasury-ledger.js');
const cycleSales=require('../services/cycle-sales.js');

async function checkDeathReport() {
  const report={id:'fixture_death_report_0001',cycle:'2026-11-01#2',day:'2026-11-03',animalId:'SIM01',
    description:'Blessure grave',health:{treatment:'Antibiotique',cost:'1000',result:'En attente',
      bodyCondition:'3',mucosa:'Rose',sopLabel:'Soins',sopId:'SOP-1'}};
  assert.equal(deathReport.validate(report),true);
  assert.equal(deathReport.validate({...report,day:'2026-02-30'}),false);
  assert.equal(deathReport.validate({...report,cycle:'2026-11-01'}),false);
  assert.match(deathReport.rowFor(report)[4],/Antibiotique/);

  const env={SID_FONDATEUR:'F',SID_GERANT:'G',SID_RGA:'R',SESSION_SECRET:'fixture-session-secret-long-enough-for-tests',
    SA_PRIVATE_KEY:'fixture-key',SA_CLIENT_EMAIL:'fixture@example.invalid',
    UPSTASH_REDIS_REST_URL:'https://redis.example.invalid',UPSTASH_REDIS_REST_TOKEN:'fixture-token'};
  const redis=new Map(),rows={F:{Incidents:[],Sante_Mortalite:[],Ventes_Betes:[]},
    G:{Incidents:[],Sante_Mortalite:[],Ventes_Betes:[]}};
  const config={2026:'2026-11-01'};
  let incidentWrites=0,mortalityWrites=0,failManagerWrite=false,loseNextResponse=false;
  function sheetRows(sid,sheet,range) {
    if (range==='Ventes_Betes!L1:L3') return [];
    if (range==='Sante_Mortalite!L1:L200'||range==='Incidents!H1:H200') {
      const column=sheet==='Incidents'?7:11;
      const values=Array.from(rows[sid][sheet],row=>row&&row[column]!==undefined?[row[column]]:[]);
      while(values.length&&!values[values.length-1].length) values.pop();
      return values;
    }
    if (sheet==='Config_Cycle') {
      const values=Array(19).fill('');
      values[0]=config[sid]||'2026-11-01';values[13]=JSON.stringify([{id:'SIM01'},{id:'SIM02'}]);values[18]=2;
      return [values];
    }
    const table=rows[sid][sheet]||[];
    const match=/!A(\d+):[A-Z]+(\d+)?$/.exec(range);
    if (!match) throw new Error('Invalid fixture range: '+range);
    const start=Number(match[1])-1,end=match[2]?Number(match[2]):table.length;
    const values=table.slice(start,end).map(row=>row||[]);
    while(values.length&&values[values.length-1].length===0)values.pop();
    return values;
  }
  const api=fs.readFileSync(path.join(__dirname,'..','api','sheets.js'),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default async function handler','async function handler');
  const server=vm.createContext({
    Buffer,createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual,randomUUID:crypto.randomUUID,
    createSign:()=>({update(){},sign:()=> 'fixture-signature'}),process:{env},isAllowedOrigin:()=>true,
    quarantineModule:quarantine,deathReportModule:deathReport,projectionModule:projection,sheetWriterModule:sheetWriter,
    idempotencyModule:idempotency,financialLockModule:financialLock,commercialHistory:commercialHistory,treasuryLedger:treasuryLedger,cycleSales:cycleSales,
    fetch:async(url,request={})=>{
      if (url.includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'fixture-token',expires_in:3600})};
      if (url.includes('redis.example.invalid')) {
        const command=JSON.parse(request.body),key=command[1];
        let value=null;
        if (command[0]==='SET') {
          if (!redis.has(key)) {redis.set(key,command[2]);value='OK';}
        } else if (command[0]==='GET') value=redis.get(key)||null;
        else if (command[0]==='EVAL') {
          const target=command[3];value=0;
          if (redis.get(target)===command[4]) {
            if (command[1].includes("'DEL'")) redis.delete(target);
            else redis.set(target,command[5]);
            value=1;
          }
        }
        return {ok:true,json:async()=>({result:value})};
      }
      if (url.includes('?fields=sheets(properties(')) {
        return {ok:true,json:async()=>({sheets:[{properties:{sheetId:1,title:'Sante_Mortalite',
          gridProperties:{rowCount:200,columnCount:12}}},{properties:{sheetId:2,title:'Incidents',
          gridProperties:{rowCount:200,columnCount:8}}}]})};
      }
      const sidMatch=/spreadsheets\/([^/]+)\/values\/([^?]+)/.exec(url);
      if (!sidMatch) throw new Error('Unexpected fixture URL: '+url);
      const sid=decodeURIComponent(sidMatch[1]),range=decodeURIComponent(sidMatch[2]),sheet=range.split('!')[0];
      if (request.method==='PUT') {
        if (range==='Sante_Mortalite!L1'||range==='Incidents!H1') {
          rows[sid][sheet][0]=Array(sheet==='Incidents'?7:11).fill('').concat(JSON.parse(request.body).values[0]);
          return {ok:true,json:async()=>({updatedRows:1})};
        }
        if (failManagerWrite&&sid==='G') throw new Error('simulated manager write outage');
        const match=/!A(\d+):([A-Z]+)(\d+)$/.exec(range);
        assert.ok(match,'Only explicit row writes occur');
        const index=Number(match[1])-1;
        rows[sid][sheet][index]=JSON.parse(request.body).values[0];
        if (sheet==='Incidents') incidentWrites++; else mortalityWrites++;
        if (loseNextResponse) {loseNextResponse=false;throw new Error('simulated lost response');}
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      const values=sheetRows(sid,sheet,range);
      return {ok:true,json:async()=>({range:range,majorDimension:'ROWS',values:values})};
    }
  });
  new vm.Script(api+'\nglobalThis.handler=handler;').runInContext(server);
  async function call(role,action,value,range) {
    const payload=JSON.stringify({role,exp:Date.now()+3600000});
    const token=Buffer.from(payload).toString('base64')+'.'+crypto.createHmac('sha256',env.SESSION_SECRET).update(payload).digest('hex');
    let status,body;
    const response={setHeader(){},status(code){status=code;return this;},json(data){body=data;return this;}};
    await server.handler({method:'POST',headers:{'x-session-token':token},
      body:{action,sid:'F',range:range||'Incidents!A:G',values:value}},response);
    return {status,body};
  }

  const unauthorized=await call('rga','saveStandaloneDeathReport',report);
  assert.equal(unauthorized.status,403);
  assert.equal(incidentWrites,0);
  rows.F.Ventes_Betes[3]=['01/11/2026','SIM01','Gobra',300,1000,300000,'','','CASH','DIRECT',''];
  const ambiguous=await call('gerant','saveStandaloneDeathReport',report);
  assert.equal(ambiguous.status,409);
  assert.match(ambiguous.body.error,/sans cycle identifié/);
  assert.equal(incidentWrites,0,'An ambiguous sale cannot lead to a confirmed death report');
  rows.F.Ventes_Betes[3].push('2026-10-01#1');
  const historicalDeath=['03/11/2026','SIM01','Décès confirmé','','','','OUI','','','',''];
  rows.F.Sante_Mortalite[4]=historicalDeath.slice();
  const ambiguousHealth=await call('gerant','saveStandaloneDeathReport',report);
  assert.equal(ambiguousHealth.status,409);
  assert.match(ambiguousHealth.body.error,/santé.*sans cycle identifié/i);
  rows.F.Sante_Mortalite[4].push('2026-10-01#1');
  rows.G.Sante_Mortalite[0]=Array(11).fill('').concat('BOAN_CYCLE_ID');
  rows.G.Sante_Mortalite[4]=rows.F.Sante_Mortalite[4].slice();
  const accepted=await call('gerant','saveStandaloneDeathReport',report);
  assert.equal(accepted.status,200,JSON.stringify(accepted.body));
  rows.F.Ventes_Betes=[];
  assert.equal(accepted.body.confirmed,true);
  assert.equal(incidentWrites,2,'A protected signal is written to both workbooks');
  assert.match(rows.F.Incidents[4][4],/Antibiotique/);
  assert.equal(rows.F.Incidents[4][7],report.cycle,'The incident records its exact cycle');
  const duplicate=await call('gerant','saveStandaloneDeathReport',report);
  assert.equal(duplicate.body.duplicate,true);
  assert.equal(incidentWrites,2,'Retries do not duplicate either incident row');
  const decision={cycle:report.cycle,date:'03/11/2026',animalId:report.animalId,gravity:'3',
    description:rows.F.Incidents[4][4],confirmed:true,decisionDate:'2026-11-04'};
  assert.equal((await call('gerant','decideParcoursDeath',decision)).status,403,
    'Only the RGA can decide');
  const confirmed=await call('rga','decideParcoursDeath',decision);
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.confirmed,true);
  assert.equal(mortalityWrites,2,'RGA confirmation writes mortality in both workbooks');
  assert.equal(rows.F.Sante_Mortalite[5][11],report.cycle,'The confirmed death records its exact cycle');
  assert.equal(rows.F.Sante_Mortalite[4][11],'2026-10-01#1','The prior cycle death is preserved');
  assert.equal(rows.F.Incidents[4][6],'OUI');
  assert.equal(rows.F.Incidents[4][7],report.cycle,'Confirmation preserves the incident cycle');
  assert.match(rows.F.Incidents[4][5],/Décès confirmé/);
  const duplicateDecision=await call('rga','decideParcoursDeath',{...decision,decisionDate:'2026-11-05'});
  assert.equal(duplicateDecision.body.confirmed,true,'A same-choice retry is idempotent');
  assert.equal(mortalityWrites,2);
  const refusal={...decision,confirmed:false};
  assert.equal((await call('rga','decideParcoursDeath',refusal)).status,409,
    'A contradictory decision cannot override a confirmed death');
  const competing={...report,id:'fixture_death_report_0002',description:'Autre signalement'};
  assert.equal((await call('gerant','saveStandaloneDeathReport',competing)).status,409,
    'A second open death report for the same animal is blocked');
  const wrongRange=await call('gerant','saveStandaloneDeathReport',report,'Incidents!A1:G500');
  assert.equal(wrongRange.status,403);
  config.G='2026-12-01';
  const changedCycle={...report,id:'fixture_death_report_0003'};
  assert.equal((await call('gerant','saveStandaloneDeathReport',changedCycle)).status,409);
  config.G='2026-11-01';

  rows.F.Incidents=[];rows.G.Incidents=[];
  const partial={...report,id:'fixture_death_report_0004',animalId:'SIM02'};
  failManagerWrite=true;
  assert.equal((await call('gerant','saveStandaloneDeathReport',partial)).status,409,
    'A partial multi-workbook write is reported as unconfirmed');
  const afterPartial=incidentWrites;
  failManagerWrite=false;
  const resumed=await call('gerant','saveStandaloneDeathReport',partial);
  assert.equal(resumed.body.confirmed,true,'Retry verifies the first copy and completes the second');
  assert.equal(incidentWrites,afterPartial+1,'Recovery does not add a duplicate founder row');

  rows.F.Incidents=[];rows.G.Incidents=[];
  const uncertain={...report,id:'fixture_death_report_0005',animalId:'SIM02'};
  loseNextResponse=true;
  assert.equal((await call('gerant','saveStandaloneDeathReport',uncertain)).status,409);
  const countAfterLost=incidentWrites;
  assert.equal((await call('gerant','saveStandaloneDeathReport',uncertain)).body.confirmed,true);
  assert.equal(incidentWrites,countAfterLost+1,'Only the other workbook is written during uncertain recovery');
}

checkDeathReport().then(()=>console.log('PASS: protected autonomous death reports and recovery'))
  .catch(error=>{console.error(error);process.exitCode=1;});
