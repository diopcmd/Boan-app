const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const history=require('../api/commercial-history.cjs');
const projection=require('../api/parcours-projection.cjs');

function installFunction(context,html,name) {
  let source='';
  for (const line of html.slice(html.indexOf('function '+name+'(')).split('\n')) {
    source+=line+'\n';
    let script;
    try {script=new vm.Script(source);} catch (error) {continue;}
    script.runInContext(context);
    return;
  }
  throw new Error('Fonction introuvable : '+name);
}

async function checkCommercialRouting() {
  const env={SID_FONDATEUR:'F',SID_FALLOU:'C',SID_GERANT:'G',SID_RGA:'R',
    SESSION_SECRET:'fictional-session-secret-at-least-32-characters',
    UPSTASH_REDIS_REST_URL:'https://redis.example.invalid',UPSTASH_REDIS_REST_TOKEN:'fictional-redis-token',
    SA_PRIVATE_KEY:'fictional-key',SA_CLIENT_EMAIL:'fixture@example.invalid'};
  const old=['14/12/2026','SIM-A','Gobra',300,2000,600000,'Acheteur fictif','','CASH','DIRECT',''];
  const recent=['15/12/2026','SIM-B','Gobra',310,2000,620000,'Acheteur fictif','','CASH','DIRECT',''];
  const rows={F:{Ventes_Betes:[old,recent],Suivi_Aliments:[['30/11/2026','Ripas',100],['01/12/2026','Ripas',120]]},
    C:{Ventes_Betes:[],Suivi_Aliments:[]}};
  let missing='',missingSheet='',calls=[];
  const redisValues=new Map();
  const readRows=async(sid,range)=>{
    calls.push({sid,range});
    if (sid===missing) throw new Error('Panne simulée');
    return rows[sid][range.split('!')[0]];
  };
  const merged=await history.readHistory('Ventes_Betes',env,readRows);
  assert.equal(merged.length,2);
  assert.ok(calls.every(call=>call.sid==='F'),'The Commercial workbook is never read');
  assert.equal(merged.reduce((sum,row)=>sum+Number(row[5]),0),1220000);
  const feeds=await history.readHistory('Suivi_Aliments',env,readRows);
  assert.deepEqual(feeds.map(row=>row[2]),[100,120],'Feed history is sorted across month boundaries');
  assert.throws(()=>history.mergeHistory('Ventes_Betes',[[old],[[...old.slice(0,5),999,...old.slice(6)]]]),/contradictoires/);
  assert.throws(()=>history.mergeHistory('Suivi_Aliments',[[['01/12/2026','Ripas',120]],[['01/12/2026','Ripas',130]]]),/contradictoires/);
  assert.throws(()=>history.mergeHistory('Suivi_Aliments',[[['01/12/2026','Ripas','120 FCFA']]]),/montant historique invalide/);
  missing='F';
  await assert.rejects(history.readHistory('Ventes_Betes',env,readRows),/Fondateur.*indisponible/);
  missing='C';
  assert.equal((await history.readHistory('Ventes_Betes',env,readRows)).length,2);
  missing='';
  await assert.rejects(history.readHistory('Ventes_Betes',{},readRows),/Fondateur non configuré/);
  const cycleRow=Array(19).fill('');
  cycleRow[0]='2026-12-13';cycleRow[1]=2;cycleRow[13]=JSON.stringify([{id:'SIM-A'},{id:'SIM-B'}]);cycleRow[18]=1;
  const exemptions=projection.noHerdExemptRanges({cycleStart:'2026-12-13',endDay:'2026-12-16',
    cycleRow,incidentRows:[],healthRows:[],saleRows:merged});
  assert.deepEqual(exemptions,[{start:'2026-12-15',end:'2026-12-16'}],
    'Server no-herd calculations see both historical and Commercial sold animals');
  const nextCycle=Array(19).fill('');
  nextCycle[0]='2027-01-01';nextCycle[1]=1;nextCycle[13]=JSON.stringify([{id:'SIM-C'}]);nextCycle[18]=2;
  assert.deepEqual(projection.noHerdExemptRanges({cycleStart:'2027-01-01',endDay:'2027-01-03',
    cycleRow:nextCycle,incidentRows:[],healthRows:[],
    saleRows:merged.concat([['02/01/2027','SIM-C']])}),[{start:'2027-01-02',end:'2027-01-03'}],
    'Preserved sales from a previous cycle must not introduce phantom animals');
  rows.F.Config_Cycle=[cycleRow];
  rows.G={Config_Cycle:[cycleRow.slice()]};

  const api=fs.readFileSync(path.join(__dirname,'..','api','sheets.js'),'utf8');
  const source=api.replace(/^import .*;\r?\n/gm,'').replace('export default async function handler','async function handler');
  const context=vm.createContext({
    Buffer,createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual,
    createSign:()=>({update(){},sign:()=> 'fictional-signature'}),
    process:{env},isAllowedOrigin:()=>true,
    projectionModule:projection,sheetWriterModule:require('../api/parcours-sheet-writer.cjs'),
    tableRowWriteModule:require('../api/table-row-write.cjs'),
    idempotencyModule:require('../api/parcours-idempotency.cjs'),
    financialLockModule:require('../api/financial-lock.cjs'),
    treasuryLedger:require('../services/treasury-ledger.js'),randomUUID:crypto.randomUUID,
    commercialHistory:history,
    fetch:async(url,options={})=>{
      if (url.includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'fictional-token',expires_in:3600})};
      if (url.includes('redis.example.invalid')) {
        const command=JSON.parse(options.body),name=command[0],key=command[1];
        let result=null;
        if (name==='SET') {if (command.indexOf('NX')<0||!redisValues.has(key)) {redisValues.set(key,command[2]);result='OK';}}
        else if (name==='GET') result=redisValues.get(key)||null;
        else if (name==='EVAL') {
          const target=command[3];
          if (redisValues.get(target)===command[4]) {
            if (command[1].indexOf("'DEL'")>=0) redisValues.delete(target);
            else redisValues.set(target,command[5]);
            result=1;
          } else result=0;
        }
        return {ok:true,json:async()=>({result:result})};
      }
      const match=/\/spreadsheets\/([^/]+)\/values\/([^?]+)/.exec(url);
      assert.ok(match,'Only simulated Sheets calls are accepted');
      const sid=match[1],range=decodeURIComponent(match[2]),sheet=range.split('!')[0];
      calls.push({sid,range,method:options.method||'GET'});
      if (sid===missing&&(!missingSheet||sheet===missingSheet)) return {ok:false,json:async()=>({error:{message:'Panne simulée'}})};
      if (options.method) {
        assert.equal(sid,'F','Commercial entries are appended only to Founder');
        assert.equal(options.method,'POST','History is append-only');
        assert.ok(url.includes(':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS'));
        rows[sid][sheet].push(JSON.parse(options.body).values[0]);
        return {ok:true,json:async()=>({updates:{updatedRows:1}})};
      }
      const values=rows[sid][sheet]||[];
      const returned=history.ranges[sheet]&&!url.includes('dateTimeRenderOption=FORMATTED_STRING')
        ? values.map(row=>[46370,...row.slice(1)]) : values;
      return {ok:true,json:async()=>({values:returned})};
    }
  });
  new vm.Script(source).runInContext(context);
  async function call(role,action,sid,range,extra={}) {
    const payload=JSON.stringify({role,exp:Date.now()+3600000});
    const token=Buffer.from(payload).toString('base64')+'.'+crypto.createHmac('sha256',env.SESSION_SECRET).update(payload).digest('hex');
    let status,body;
    const res={setHeader(){},status(value){status=value;return this;},json(value){body=value;return this;}};
    await context.handler({method:'POST',headers:{'x-session-token':token},body:{action,sid,range,...extra}},res);
    return {status,body};
  }
  for (const role of ['fondateur','gerant','rga','fallou','commerciale']) {
    const result=await call(role,'readCommercialHistory','F','Ventes_Betes!A4:K');
    assert.equal(result.status,200);
    assert.equal(result.body.values.length,2);
    if (role==='gerant') assert.deepEqual(JSON.parse(JSON.stringify(result.body.values)),[['14/12/2026','SIM-A'],['15/12/2026','SIM-B']]);
  }
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const notice=vm.createContext({
    S:{user:'fondateur',sub:'test',fm:{}},LIVE:{},_initMarketFormDates(){},_priceHistoryPanel:()=> '',
    _nowDakar:()=>({year:2026,month:4,day:1}),msgHtml:()=> ''
  });
  for (const name of ['_escHtml','_commercialHistoryNotice','viewLiv','viewMarche'])
    installFunction(notice,html,name);
  const sharedError='Classeur Fondateur non configuré';
  notice.LIVE._salesError=sharedError;
  notice.LIVE._alimError=sharedError;
  for (const [tab,render] of [['test',notice.viewLiv],['prix',notice.viewMarche]]) {
    notice.S.sub=tab;
    const output=render();
    assert.equal((output.match(/commercial-history-notice/g)||[]).length,1,'One notice per view');
    assert.match(output,/Ventes et prix des aliments non confirmés/);
    assert.equal(output.split(sharedError).length-1,1,'A shared cause is shown only once');
    assert.match(output,/<details class="commercial-history-notice"><summary>/,'Details start collapsed');
  }
  const different=notice._commercialHistoryNotice('Panne <ventes>','Panne aliments');
  assert.match(different,/Ventes : Panne &lt;ventes&gt;/);
  assert.match(different,/Prix des aliments : Panne aliments/);
  assert.match(notice._commercialHistoryNotice('Panne ventes',''),/Ventes non confirmées/);
  assert.match(notice._commercialHistoryNotice('','Panne aliments'),/Prix des aliments non confirmés/);
  assert.equal(notice._commercialHistoryNotice('',''),'','The notice clears after recovery');
  {
    let response={ok:true,values:[]},calls=0;
    const cache={};
    const prices=vm.createContext({
      S:{user:'fondateur'},SID:{fondateur:'F'},CYCLE:{dateDebut:'2026-07-01'},
      LIVE:{prix:[],prixHistory:[],alimPrix:[{date:'01/01/2026',type:'Ripas',prix:100}]},
      _lastPrixLoad:0,_nowDakar:()=>({year:2026,month:12,day:23}),fmt:value=>String(Math.round(value)),
      lsSet:(key,value)=>{cache[key]=value;},setStatusMsg(){},r(){},ONLINE:true,
      TABLE_RANGES:{Suivi_Marche:{start:4,end:200}},_sessionReady:async()=>true,
      _enqueueOfflineWrite:(sid,range,vals)=>({id:'market-entry',sid,range,vals}),
      _sendOfflineTableWrite:async()=>({ok:true,row:201}),
      sheetsProxy:async(action,sid,range)=>{
        assert.equal(action,'read');assert.equal(sid,'F');assert.equal(range,'Suivi_Marche!A4:E');
        calls++;return response;
      }
    });
    for (const name of ['normalizeCycleDate','_validCalendarDay','parseISO','isoToFr','_escHtml','_marketCyclePrices','loadPrix','_priceDisplay','_priceHistoryPanel','_resetCycleForms','appendRow'])
      installFunction(prices,html,name);
    response.values=[
      ['20/12/2026','Thiès',2100,2300,2500],['05/01/2026','Thiès',1000,1200,1400],
      ['15/03/2026','Thiès',1400,1600,1800],['25/03/2026','Thiès',1500,1700,1900],
      ['01/07/2026','Diourbel',2000,2100,2200],['31/12/2025','Thiès',900,1100,1300]
    ];
    for(let i=0;i<510;i++) response.values.push(['01/08/2026','Autre',1000,1200,1400]);
    response.values.push(['date invalide','Thiès',1000,1200,1400]);
    assert.equal((await prices.loadPrix(true)).ok,true);
    assert.equal(calls,1);
    assert.equal(prices.LIVE.prixHistory.length,516,'All historic rows remain available beyond row 500');
    assert.equal(prices.LIVE.prixHistory[0].date,'31/12/2025','History is ordered by date, not entry order');
    assert.equal(prices.LIVE.prix.length,512,'Cycle consumers only see prices from the current cycle');
    assert.equal(prices.LIVE._prixInvalid,1,'Malformed history is explicitly flagged');
    prices.S._priceFilters={prix:{year:'2026',category:'Thiès'}};
    let panel=prices._priceHistoryPanel('prix',prices.LIVE.prixHistory).replace(/[\u00a0\u202f]/g,'');
    assert.equal((panel.match(/class="price-month"/g)||[]).length,12);
    assert.match(panel,/Janvier<\/span><strong class="price-month-value">1200<\/strong>/);
    assert.match(panel,/Février<\/span><strong class="price-month-value">—<\/strong>/);
    assert.match(panel,/Mars<\/span><strong class="price-month-value">1700<\/strong>/);
    assert.match(panel,/Décembre<\/span><strong class="price-month-value">2300<\/strong>/);
    assert.match(panel,/15\/03\/2026<\/span><strong>1600 FCFA\/kg/,
      'Earlier intra-month observations remain accessible');
    assert.doesNotMatch(panel,/class="price-chart-line"/,'Missing months are not joined by invented values');
    assert.match(panel,/kg vif, sans conversion en viande/);
    assert.match(panel,/1 relevé\(s\) illisible/);
    prices.S._priceFilters.prix.year='2025';
    assert.match(prices._priceHistoryPanel('prix',prices.LIVE.prixHistory).replace(/[\u00a0\u202f]/g,''),/Décembre<\/span><strong class="price-month-value">1100<\/strong>/);
    prices.LIVE._alimConfirmed=true;
    const feeds=[
      {date:'20/12/2026',type:'Ripas',prix:180},{date:'05/01/2026',type:'Ripas',prix:100.5},
      {date:'02/03/2026',type:'Maïs',prix:200},{date:'25/03/2026',type:'Ripas',prix:140}
    ];
    prices.S._priceFilters.alim={year:'2026',category:'Ripas'};
    panel=prices._priceHistoryPanel('alim',feeds);
    assert.match(panel,/Janvier<\/span><strong class="price-month-value">100,5<\/strong>/,'Fractional prices remain exact');
    assert.match(panel,/Mars<\/span><strong class="price-month-value">140<\/strong>/);
    assert.match(panel,/Décembre<\/span><strong class="price-month-value">180<\/strong>/);
    assert.match(panel,/ce n’est pas le coût total de la ration/);
    prices.S._priceFilters.alim.category='Maïs';
    assert.match(prices._priceHistoryPanel('alim',feeds),/Mars<\/span><strong class="price-month-value">200<\/strong>/);
    prices.CYCLE.dateDebut='2027-01-01';
    prices._resetCycleForms();
    assert.equal(prices.LIVE.prix.length,0);
    assert.equal(prices.LIVE.prixHistory.length,516,'A cycle change preserves market history');
    assert.equal(prices.LIVE.alimPrix.length,1,'A cycle change preserves feed prices');
    assert.equal(cache.prixHistory.length,516);
    const callsBeforeWrite=calls;
    const newMarket=await prices.appendRow('F','Suivi_Marche!A:E',['23/12/2026','Thiès',1800,2000,2200]);
    assert.equal(newMarket.row,201);
    assert.equal(calls,callsBeforeWrite,'Market writes let the server allocate beyond the legacy fixed range');
    response={ok:false,error:'Panne fictive'};
    assert.equal((await prices.loadPrix(true)).ok,false);
    assert.equal(prices.LIVE.prixHistory.length,516,'A failed refresh does not erase the cached history');
    assert.match(prices._priceHistoryPanel('prix',prices.LIVE.prixHistory),/Panne fictive.*historique non confirmé/);
  }
  const loadingErrors=[];
  const loading=vm.createContext({
    SID:{fondateur:'F',commerciale:'C',gerant:'G',rga:'R'},S:{user:'fondateur'},
    CYCLE:{dateDebut:'2026-12-13',numCycle:1,nbBetes:2,betes:[{id:'SIM-A'},{id:'SIM-B'}]},
    LIVE:{deceased:[],sold:[],ventes:[],pesees:[],beteIds:[],incidents:[]},MOCK:{betes:2,treso:0},SPARK:{},
    _LIVE_LOADING:false,_parcoursMethodRevision:0,FEED_PLAN_VERSION:'fictional',STOCK_MVTS:[],
    _offlineWrites:()=>[],_cycleSetupPending:()=>false,_configAppHasLocalChanges:()=>false,
    lsGet:()=>null,lsSet(){},r(){},saveMvts(){},_maybeNotifyRgaVenteMessage(){},
    _saveVenteCnaasTasks(){},_saveContactsLocal(){},CONTACT_TYPES:[],_findContactByType:()=>null,
    _feedActiveHeads:()=>0,_feedStockSource:()=>[],calcStockLocal:()=>0,_feedStockStatus:()=>({weeks:0}),
    _feedCanonicalType:value=>value,_feedIso:date=>date.toISOString().slice(0,10),todayISO:()=> '2026-12-16',
    _calcDepSim:()=>({dep:0}),_mergeGmqPesees:()=>[],_applyGmqToPesees(){},_refreshGmqFromPesees(){},
    buildHistoryFromSheets(){},_handleError:(scope,error)=>loadingErrors.push(error),
    _parcoursMethodConfig:()=>({method:''}),_parcoursMethodKey:()=> 'fictional-cycle',
    readSheet:async(sid,range)=>{
      assert.equal(sid,'F','Unrelated data retains its central source');
      return range==='Config_Cycle!A1:S1'?[cycleRow]:[];
    },
    sheetsProxy:async(action,sid,range)=>(await call(loading.S.user,action,sid,range)).body
  });
  for (const name of ['normalizeCycleDate','parseISO','_mergeMirroredRows','_readSharedRows','_readCommercialHistory','loadLiveData'])
    installFunction(loading,html,name);
  for (const role of ['fondateur','gerant','rga','commerciale']) {
    loading.S.user=role;
    await loading.loadLiveData();
    assert.equal(loading.LIVE.source,'live',loadingErrors.map(error=>error.stack).join('\n'));
    assert.deepEqual(Array.from(loading.LIVE.sold),['SIM-A','SIM-B']);
    assert.equal(loading.LIVE.ventes.length,2);
    assert.equal(loading.MOCK.betes,0);
    assert.deepEqual(Array.from(loading.LIVE.beteIds),[],'Neither old nor new sold animals return to the active list');
    if (role!=='gerant') assert.equal(loading.LIVE.ventes.reduce((sum,sale)=>sum+sale.total,0),1220000);
  }
  missing='F';
  await loading.loadLiveData();
  assert.equal(loading.LIVE.source,'partial');
  assert.deepEqual(Array.from(loading.LIVE.sold),['SIM-A','SIM-B'],'A required source failure does not erase sold status');
  assert.match(loading.LIVE._salesError,/Fondateur.*indisponible/);
  missing='';
  await loading.loadLiveData();
  assert.equal(loading.LIVE.source,'live','A restored source confirms the next complete read');
  assert.equal(loading.LIVE._salesError,'','The sales warning clears only after a successful read');
  assert.deepEqual(Array.from(loading.LIVE.sold),['SIM-A','SIM-B'],'Recovery preserves the confirmed sales');
  for (const role of ['gerant','rga']) {
    assert.equal((await call(role,'read','C','Config_App!A:B')).status,403,'No broad Commercial workbook access');
    assert.equal((await call(role,'append','C','Ventes_Betes!A4:K',{values:recent})).status,403);
  }
  for (const role of ['fondateur','rga','fallou']) {
    assert.equal((await call(role,'read','C','Config_Cycle!A1:S1')).status,403,'Commercial workbook is not an allowed source');
    assert.equal((await call(role,'read','R','Config_Cycle!A1:S1')).status,403,'RGA workbook is not an allowed source');
  }
  assert.equal((await call('gerant','readCommercialHistory','F','Suivi_Aliments!A4:C')).status,403,'No manager feed prices');
  for (const sid of ['F','C']) {
    assert.equal((await call('fondateur','clear',sid,'Ventes_Betes!A4:Z500')).status,403);
    assert.equal((await call('fondateur','write',sid,'Suivi_Aliments!A4',{values:['01/12/2026','Ripas',500]})).status,403);
    assert.equal((await call('fondateur','batchUpdateValues',sid,'',{data:[{range:'Ventes_Betes!A4',values:[recent]}]})).status,403);
  }
  assert.equal((await call('fallou','append','C','Ventes_Betes!A4:K',{values:recent})).status,403);
  calls=[];
  const newSale=[...recent];newSale[1]='SIM-C';
  assert.equal((await call('fallou','append','F','Ventes_Betes!A4:K',{values:newSale})).status,200);
  assert.equal((await call('fallou','append','F','Ventes_Betes!A4:K',{values:newSale})).body.duplicate,true);
  assert.equal(calls.filter(call=>call.method==='POST').length,1,'A visible retry does not append twice');
  calls=[];
  const concurrentSale=[...recent];concurrentSale[1]='SIM-D';
  const concurrent=await Promise.all([
    call('fallou','append','F','Ventes_Betes!A4:K',{values:concurrentSale}),
    call('fallou','append','F','Ventes_Betes!A4:K',{values:concurrentSale})
  ]);
  assert.equal(concurrent.filter(result=>result.status===200).length,1,
    'Only one concurrent append enters the commercial read/merge/write section');
  assert.equal(concurrent.filter(result=>result.status===409).length,1,
    'The competing commercial append receives a retryable lock conflict');
  const concurrentRetry=await call('fallou','append','F','Ventes_Betes!A4:K',{values:concurrentSale});
  assert.equal(concurrentRetry.status,200);
  assert.equal(concurrentRetry.body.duplicate,true,'Retry after the winning append sees the saved duplicate');
  assert.equal(calls.filter(call=>call.method==='POST').length,1,'Concurrent retries append only once');
  assert.deepEqual(rows.C.Ventes_Betes,[],'Commercial workbook stays untouched');
  assert.equal((await call('fondateur','append','F','Suivi_Aliments!A4:C',{values:['02/12/2026','Ripas',130]})).status,200);
  assert.deepEqual(rows.F.Suivi_Aliments.at(-1),['02/12/2026','Ripas',130]);
  missing='F';
  assert.equal((await call('gerant','readCommercialHistory','F','Ventes_Betes!A4:K')).status,502);
  assert.equal((await call('fondateur','append','F','Suivi_Aliments!A4:C',{values:['02/12/2026','Ripas',130]})).status,502);
  missing='';
  const journalEvent=['fictional_sale_score_001','2026-12-13#1','2026-12-16','termine',JSON.stringify({
    answers:{headcount:'2',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'},
    reward:{status:'complete',points:4,cycleTotal:0,scoreExemptRanges:[]}
  })];
  assert.equal((await call('gerant','appendParcoursJournal','F','Parcours_Gerant!A:E',{values:journalEvent})).status,409,
    'An omitted no-herd exemption is detected from sales even without a death declaration');
  missing='F';missingSheet='Ventes_Betes';
  const scoreFailure=await call('gerant','appendParcoursJournal','F','Parcours_Gerant!A:E',{values:journalEvent});
  assert.equal(scoreFailure.status,502);
  assert.match(scoreFailure.body.error,/Fondateur.*Ventes_Betes.*indisponible/);
  missing='';missingSheet='';

  const clientCalls=[],live={sold:['SIM-A'],ventes:[],alimPrix:[]};
  const client=vm.createContext({
    SID:{fondateur:'F',commerciale:'C'},S:{user:'fondateur'},LIVE:live,ONLINE:true,
    _lastAlimLoad:0,_sessionReady:async()=>true,_clearSheetReadCache(){},lsSet(){},r(){},setStatusMsg(){},
    sheetsProxy:async(action,sid,range,values)=>{clientCalls.push({action,sid,range,values});return {ok:true,values:feeds};}
  });
  for (const name of ['appendRow','_readCommercialHistory','loadAlimPrix']) installFunction(client,html,name);
  assert.equal((await client.appendRow('F','Ventes_Betes!A:K',newSale)).ok,true);
  assert.deepEqual(clientCalls[0],{action:'append',sid:'F',range:'Ventes_Betes!A4:K',values:newSale});
  await client.loadAlimPrix(true);
  assert.deepEqual(Array.from(live.alimPrix,item=>item.prix),[100,120],'Pre-cycle feed prices remain readable');
  client.ONLINE=false;
  assert.equal((await client.appendRow('C','Ventes_Betes!A:K',newSale)).ok,false,'Offline commercial writes are explicit, not unconfirmed successes');
  assert.equal((await client.appendRow('F','Ventes_Betes!A:K',newSale)).ok,false);
  assert.doesNotMatch(html,/sheetsProxyClear\(sid,\s*'Ventes_Betes!/,'Cycle cleanup preserves the entire sales history');
  console.log('PASS: Founder commercial routing, permissions, manager privacy, append-only protection, source failures and server herd calculations');
}

module.exports=checkCommercialRouting;
if (require.main===module) checkCommercialRouting().catch(error=>{console.error(error);process.exitCode=1;});
