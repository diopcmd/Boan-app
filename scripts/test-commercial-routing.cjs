const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const history=require('../api/commercial-history.cjs');
const projection=require('../api/parcours-projection.cjs');
const cycleSales=require('../services/cycle-sales.js');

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
  const old=['14/12/2026','SIM-A','Gobra',300,2000,600000,'Acheteur fictif','','CASH','DIRECT','','2026-12-13#1'];
  const recent=['15/12/2026','SIM-B','Gobra',310,2000,620000,'Acheteur fictif','','CASH','DIRECT','','2026-12-13#1'];
  const rows={F:{Ventes_Betes:[old,recent],Suivi_Aliments:[['30/11/2026','Ripas',100],['01/12/2026','Ripas',120]]},
    C:{Ventes_Betes:[],Suivi_Aliments:[]}};
  let missing='',missingSheet='',calls=[];
  let salesColumnHeader=[];
  let malformedSalesColumnResponse=false;
  const redisValues=new Map();
  const readRows=async(sid,range)=>{
    calls.push({sid,range});
    if (sid===missing) throw new Error('Panne simulée');
    if (range==='Ventes_Betes!L1:L3') return salesColumnHeader;
    return rows[sid][range.split('!')[0]];
  };
  const merged=await history.readHistory('Ventes_Betes',env,readRows);
  assert.equal(merged.length,2);
  salesColumnHeader=[[],[],['Autre usage']];
  await assert.rejects(history.readHistory('Ventes_Betes',env,readRows),/colonne L.*incompatible/i,
    'An existing unrelated column header must not be interpreted as cycle metadata');
  salesColumnHeader=[[],[],['BOAN_CYCLE_ID']];
  assert.equal((await history.readHistory('Ventes_Betes',env,readRows)).length,2);
  salesColumnHeader=[];
  assert.ok(calls.every(call=>call.sid==='F'),'The Commercial workbook is never read');
  assert.equal(merged.reduce((sum,row)=>sum+Number(row[5]),0),1220000);
  assert.deepEqual(cycleSales.scope(merged,'2026-12-15',2),[],
    'A tagged sale on the transition day stays in its original cycle');
  assert.throws(()=>cycleSales.scope([recent.slice(0,11)],'2026-12-15',2),/sans cycle identifié/,
    'An untagged boundary sale is never guessed');
  const priorHealth=['15/12/2026','SIM-A','','','','','OUI','','','','','2026-12-13#1'];
  const currentHealth=['15/12/2026','SIM-B','','','','','OUI','','','','','2026-12-15#2'];
  assert.deepEqual(cycleSales.scopeHealth([priorHealth,currentHealth],'2026-12-15',2),[currentHealth]);
  assert.throws(()=>cycleSales.scopeHealth([currentHealth.slice(0,11)],'2026-12-15',2),/santé.*sans cycle identifié/);
  assert.throws(()=>cycleSales.scopeHealth([[...currentHealth.slice(0,11),'invalid']],'2026-12-15',2),/identité|Identité/);
  const priorIncident=['15/12/2026','SIM-A','Incident','2','','','OUI','2026-12-13#1'];
  const currentIncident=['15/12/2026','SIM-B','Incident','2','','','OUI','2026-12-15#2'];
  assert.deepEqual(cycleSales.scopeIncidents([priorIncident,currentIncident],'2026-12-15',2),[currentIncident]);
  assert.throws(()=>cycleSales.scopeIncidents([priorIncident.slice(0,7)],'2026-12-15',2),/incident.*sans cycle identifié/i);
  const pendingPrevious=priorIncident.slice();pendingPrevious[6]='NON';
  assert.deepEqual(cycleSales.scopeIncidents([pendingPrevious],'2026-12-15',2),[pendingPrevious],
    'An unresolved incident remains visible even when it belongs to a previous cycle');
  const futureIncident=['17/12/2026','SIM-FUTURE','Incident','2','','','NON','2026-12-17#3'];
  assert.deepEqual(cycleSales.scopeIncidents([futureIncident],'2026-12-15',2,'2026-12-18'),[],
    'An open incident from a later cycle must not be treated as an earlier unresolved incident');
  assert.throws(()=>history.mergeHistory('Ventes_Betes',[[recent],[recent.slice(0,11)]]),/vérification requise/,
    'A legacy row and a tagged row with the same date and identifier cannot be silently merged');
  assert.throws(()=>history.mergeHistory('Ventes_Betes',[[recent],[[...recent.slice(0,11),'2026-12-15#2']]]),/plusieurs cycles/,
    'An identifier reused on the same day is explicitly rejected');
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
    saleRows:merged.concat([['02/01/2027','SIM-C','','','','','','','','','','2027-01-01#2']])}),[{start:'2027-01-02',end:'2027-01-03'}],
    'Preserved sales from a previous cycle must not introduce phantom animals');
  assert.deepEqual(projection.noHerdExemptRanges({cycleStart:'2027-01-01',endDay:'2027-01-03',
    cycleRow:nextCycle,incidentRows:[],
    healthRows:[['31/12/2026','SIM-OLD','','','','','OUI'],['04/01/2027','SIM-FUTURE','','','','','OUI']],
    saleRows:merged.concat([['02/01/2027','SIM-C','','','','','','','','','','2027-01-01#2']])}),[{start:'2027-01-02',end:'2027-01-03'}],
    'Deaths outside the calculated period must not create phantom active animals');
  assert.deepEqual(projection.noHerdExemptRanges({cycleStart:'2027-01-01',endDay:'2027-01-03',
    cycleRow:nextCycle,
    incidentRows:[['31/12/2026','SIM-OLD','Décès à confirmer','','','Décès confirmé le 31/12/2026','OUI'],
      ['04/01/2027','SIM-FUTURE','Décès à confirmer','','','','NON']],healthRows:[],
    saleRows:merged.concat([['02/01/2027','SIM-C','','','','','','','','','','2027-01-01#2']])}),[{start:'2027-01-02',end:'2027-01-03'}],
    'Resolved historical incidents and future incidents must not create phantom animals');
  assert.deepEqual(projection.noHerdExemptRanges({cycleStart:'2027-01-01',endDay:'2027-01-03',
    cycleRow:nextCycle,
    incidentRows:[['31/12/2026','SIM-C','Décès à confirmer','','','Décès non confirmé le 03/01/2027','OUI']],
    healthRows:[],saleRows:[]}),[{start:'2027-01-01',end:'2027-01-02'}],
    'An unresolved historical report still suspends the animal until the decision');
  const sameDay=Array(19).fill('');
  sameDay[0]='2026-12-15';sameDay[1]=1;sameDay[13]=JSON.stringify([{id:'SIM-C'}]);sameDay[18]=2;
  assert.deepEqual(projection.noHerdExemptRanges({cycleStart:'2026-12-15',endDay:'2026-12-16',
    cycleRow:sameDay,incidentRows:[],healthRows:[],saleRows:merged}),[],
    'Previous-cycle sales on the boundary do not create score exemptions');
  assert.throws(()=>projection.noHerdExemptRanges({cycleStart:'2026-12-15',endDay:'2026-12-16',
    cycleRow:sameDay,incidentRows:[],healthRows:[],saleRows:[recent.slice(0,11)]}),/sans cycle identifié/);
  rows.F.Config_Cycle=[cycleRow];
  rows.G={Config_Cycle:[cycleRow.slice()]};

  const api=fs.readFileSync(path.join(__dirname,'..','api','sheets.js'),'utf8');
  const source=api.replace(/^import .*;\r?\n/gm,'').replace('export default async function handler','async function handler');
  const context=vm.createContext({
    Buffer,createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual,
    createSign:()=>({update(){},sign:()=> 'fictional-signature'}),
    process:{env},isAllowedOrigin:()=>true,
    projectionModule:projection,sheetWriterModule:require('../api/parcours-sheet-writer.cjs'),
    quarantineModule:require('../api/parcours-quarantine.cjs'),
    tableRowWriteModule:require('../api/table-row-write.cjs'),
    idempotencyModule:require('../api/parcours-idempotency.cjs'),
    financialLockModule:require('../api/financial-lock.cjs'),
    treasuryLedger:require('../services/treasury-ledger.js'),randomUUID:crypto.randomUUID,
    commercialHistory:history,cycleSales,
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
      if (url.includes('?fields=sheets.properties(sheetId,title)')) {
        return {ok:true,json:async()=>({sheets:[{properties:{title:'Config_Cycle'}}]})};
      }
      const match=/\/spreadsheets\/([^/]+)\/values\/([^?]+)/.exec(url);
      assert.ok(match,'Only simulated Sheets calls are accepted');
      const sid=match[1],range=decodeURIComponent(match[2]),sheet=range.split('!')[0];
      calls.push({sid,range,method:options.method||'GET'});
      if (sid===missing&&(!missingSheet||sheet===missingSheet)) return {ok:false,json:async()=>({error:{message:'Panne simulée'}})};
      if (range==='Ventes_Betes!L1:L3') return {ok:true,json:async()=>malformedSalesColumnResponse==='missing'
        ? {} : {range:malformedSalesColumnResponse==='wrong-range'?'Ventes_Betes!K1:K3':range,
          values:malformedSalesColumnResponse===true?{}:salesColumnHeader}};
      if (range==='Sante_Mortalite!L1:L4') return {ok:true,json:async()=>({range:range,values:[['BOAN_CYCLE_ID']]})};
      if (range==='Incidents!H1:H4') return {ok:true,json:async()=>({range:range,values:[['BOAN_CYCLE_ID']]})};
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
    const result=await call(role,'readCommercialHistory','F','Ventes_Betes!A4:L');
    assert.equal(result.status,200);
    assert.equal(result.body.values.length,2);
    if (role==='gerant') assert.deepEqual(JSON.parse(JSON.stringify(result.body.values)),[
      ['14/12/2026','SIM-A','','','','','','','','','','2026-12-13#1'],
      ['15/12/2026','SIM-B','','','','','','','','','','2026-12-13#1']]);
  }
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  {
    const saved={sold:['OLD']};
    const cache=vm.createContext({
      CYCLE:{dateDebut:'2026-12-15',numCycle:1},BoanCycleSales:cycleSales,console,
      lsGet:key=>saved[key]||null,lsSet:(key,value)=>{saved[key]=JSON.parse(JSON.stringify(value));return true;},
      localStorage:{removeItem:key=>{delete saved[key.replace(/^boanr_/,'')];}}
    });
    for (const name of ['_herdCacheWarning','_readHerdCache','_storeHerdCache','_readSoldCache','_storeSoldCache','_readDeathCache','_storeDeathCache'])
      installFunction(cache,html,name);
    assert.match(cache._readSoldCache().error,/non attribuées/,'Legacy cache is never assigned by date alone');
    cache._storeSoldCache(['OLD']);
    assert.deepEqual(Array.from(cache._readSoldCache().ids),['OLD']);
    cache.CYCLE.numCycle=2;
    assert.deepEqual(Array.from(cache._readSoldCache().ids),[]);
    assert.match(cache._readSoldCache().error,/non attribuées/,'A same-day cycle cannot reuse the prior cache');
    cache._storeSoldCache([],false);
    assert.match(cache._readSoldCache().error,/non attribuées/,'Resetting the cache is not a confirmed empty sales history');
    cache._storeSoldCache(['NEW']);
    assert.deepEqual(Array.from(cache._readSoldCache().ids),['NEW']);
    assert.equal(cache._readSoldCache().error,'');
    saved.sold=['DIFFERENT'];
    assert.match(cache._readSoldCache().error,/non attribuées/,'Inconsistent cache writes are never trusted');
    cache.lsSet=()=>false;
    cache._storeSoldCache(['OTHER']);
    assert.equal(saved.sold_scoped,undefined,'An unsuccessful update invalidates an older confirmed cache');
    cache.lsSet=(key,value)=>{saved[key]=JSON.parse(JSON.stringify(value));return true;};
    saved.deceased=['D1'];
    assert.match(cache._readDeathCache().error,/Mortalités/);
    cache._storeDeathCache(['D1']);
    assert.deepEqual(Array.from(cache._readDeathCache().ids),['D1']);
    cache.CYCLE.numCycle=3;
    assert.deepEqual(Array.from(cache._readDeathCache().ids),[]);
    assert.match(cache._readDeathCache().error,/Mortalités/,'Death cache cannot cross same-day cycles');
    cache._storeDeathCache([],false);
    assert.match(cache._readDeathCache().error,/Mortalités/,'A reset is not a confirmed empty health history');
  }
  const notice=vm.createContext({
    S:{user:'fondateur',sub:'test',fm:{}},LIVE:{},_initMarketFormDates(){},_priceHistoryPanel:()=> '',
    _nowDakar:()=>({year:2026,month:4,day:1}),msgHtml:()=> ''
  });
  for (const name of ['_escHtml','_commercialHistoryNotice','_subtabIcon','viewLiv','viewMarche'])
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
    assert.match(output,/<svg[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>Ventes?/,
      'Sales navigation keeps a readable label and a decorative icon');
    assert.doesNotMatch(output,/💰 Ventes|💚 Vente/);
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
  {
    let response={ok:false,error:'Colonne de cycle incompatible'},reason='';
    const reader=vm.createContext({
      _sheetReadCache:{},_sheetReadInFlight:{},_sheetCacheKey:(sid,range)=>sid+'|'+range,
      sheetsProxy:async()=>response
    });
    installFunction(reader,html,'readSheet');
    assert.equal(await reader.readSheet('F','Sante_Mortalite!A5:L200',{force:true,onError:value=>{reason=value;}}),null);
    assert.equal(reason,'Colonne de cycle incompatible');
    response={ok:true,values:[['fixture']]};
    assert.equal((await reader.readSheet('F','Sante_Mortalite!A5:L200',{force:true}))[0][0],'fixture',
      'A retry is not poisoned by a failed cached read');
  }
  {
    let readError=false, writes=0;
    const calls=[];
    const tables=vm.createContext({
      ONLINE:true,S:{user:'gerant',sessionToken:'SIM'},TABLE_RANGES:{Sante_Mortalite:{start:5,end:200},Incidents:{start:5,end:200}},
      _sessionReady:async()=>true,
      sheetsProxy:async(action,sid,range)=>{
        calls.push({action,sid,range});
        return readError?{ok:false,error:'Lecture refusée'}:{ok:true,values:[]};
      },
      _enqueueOfflineWrite:(sid,range,vals)=>({id:'fixture',sid,range,vals}),
      _sendOfflineTableWrite:async()=>{writes++;return {ok:true};}
    });
    installFunction(tables,html,'appendRow');
    assert.equal((await tables.appendRow('G','Sante_Mortalite!A:K',['care'])).ok,true);
    assert.equal((await tables.appendRow('G','Incidents!A:G',['incident'])).ok,true);
    assert.deepEqual(calls.map(call=>call.range),['Sante_Mortalite!A5:L200','Incidents!A5:H200']);
    readError=true;
    const refused=await tables.appendRow('G','Sante_Mortalite!A:K',['care']);
    assert.equal(refused.ok,false);
    assert.match(refused.err,/Lecture refusée/);
    assert.equal(writes,2,'A failed preflight must not submit a table write');
  }
  const loadingErrors=[];
  let healthUnavailable=false,healthAmbiguous=false,incidentUnavailable=false,incidentAmbiguous=false,
    typedUnavailable=false,weighingAmbiguous=false,legacyAmbiguous=false;
  let cycleUnavailable=false,noCycle=false,fallbackRows=[],healthRows=null,storedDeaths=null;
  const loadingStorage={};
  const loading=vm.createContext({
    SID:{fondateur:'F',commerciale:'C',gerant:'G',rga:'R'},S:{user:'fondateur'},
    CYCLE:{dateDebut:'2026-12-13',numCycle:1,nbBetes:2,betes:[{id:'SIM-A'},{id:'SIM-B'}]},BoanCycleSales:cycleSales,
    LIVE:{deceased:[],sold:[],ventes:[],pesees:[],beteIds:[],incidents:[]},MOCK:{betes:2,treso:0},SPARK:{},
    _LIVE_LOADING:false,_parcoursMethodRevision:0,FEED_PLAN_VERSION:'fictional',STOCK_MVTS:[],
    _offlineWrites:()=>[],_cycleSetupPending:()=>false,_configAppHasLocalChanges:()=>false,
    _configAppBaselineSave:()=>true,_configAppRows:()=>[],
    lsGet:key=>loadingStorage[key]||null,lsSet:(key,value)=>{loadingStorage[key]=value;return true;},
    _storeSoldCache(){},_storeDeathCache:ids=>{storedDeaths=Array.from(ids);},_readDeathCache:()=>({error:'Mortalités non confirmées'}),
    _herdCacheWarning:()=> 'Mortalités non confirmées',
    r(){},saveMvts(){},addHistory(){},_resetCycleForms(){},_maybeNotifyRgaVenteMessage(){},
    _saveVenteCnaasTasks(){},_saveContactsLocal(){},CONTACT_TYPES:[],_findContactByType:()=>null,
    _feedActiveHeads:()=>0,_feedStockSource:()=>[],calcStockLocal:()=>0,_feedStockStatus:()=>({weeks:0}),
    _feedCanonicalType:value=>value,_feedIso:date=>date.toISOString().slice(0,10),todayISO:()=> '2026-12-16',
    _calcDepSim:()=>({dep:0}),_mergeGmqPesees:()=>{
      if (weighingAmbiguous) {const error=new Error('Pesée sans cycle confirmé');error.code='TYPED_WEIGHING_CYCLE_UNCONFIRMED';throw error;}
      return [];
    },_applyGmqToPesees(){},_refreshGmqFromPesees(){},setStatusMsg:message=>{loading.S.msg=message;},
    buildHistoryFromSheets(){},_handleError:(scope,error)=>loadingErrors.push(error),
    _parcoursMethodConfig:()=>({method:''}),_parcoursMethodKey:()=> 'fictional-cycle',
    readSheet:async(sid,range,opts)=>{
      assert.equal(sid,'F','Unrelated data retains its central source');
      if (range==='Config_Cycle!A1:S1' && cycleUnavailable) return null;
      if (range==='Config_Cycle!A1:S1' && noCycle) return [];
      if (range==='Config_App!A:B' && cycleUnavailable) return fallbackRows;
      if (healthUnavailable && range==='Sante_Mortalite!A5:L200') {
        if (opts&&opts.onError) opts.onError('Colonne de cycle incompatible');
        return null;
      }
      if (healthAmbiguous && range==='Sante_Mortalite!A5:L200') return [['13/12/2026','SIM-A','','','','','OUI']];
      if (healthRows && range==='Sante_Mortalite!A5:L200') return healthRows;
      if (incidentUnavailable && range==='Incidents!A5:H200') return null;
      if (incidentAmbiguous && range==='Incidents!A5:H200') return [['13/12/2026','SIM-A','Autre','2','Incident','','NON']];
      if (typedUnavailable && range==='Pesees_Suivi!A4:J500') return null;
      if (legacyAmbiguous && range==='Pesees!A4:J200') return [['13/12/2026','SIM-A','Gobra',300]];
      return range==='Config_Cycle!A1:S1'?[cycleRow]:[];
    },
    sheetsProxy:async(action,sid,range)=>(await call(loading.S.user,action,sid,range)).body
  });
  for (const name of ['normalizeCycleDate','parseISO','pickLatestCycleDate','_mergeMirroredRows','_fallbackCycleConflict','_readSharedRows','_readCommercialHistory','_scopeLegacyWeighings','_scopeHealthRows','_setHealthCycleError','_scopeIncidentRows','_setIncidentCycleError','_setWeighingError','loadLiveData'])
    installFunction(loading,html,name);
  const savedCycle=loading.CYCLE,savedSales=rows.F.Ventes_Betes;
  noCycle=true;loading.CYCLE={initialized:false,dateDebut:'',numCycle:1,betes:[],nbBetes:0};rows.F.Ventes_Betes=[];
  await loading.loadLiveData();
  assert.equal(loading.LIVE._salesAmbiguous,false,'An empty, confirmed first installation must not be blocked by a nonexistent cycle');
  cycleUnavailable=true;
  await loading.loadLiveData();
  assert.equal(loading.LIVE._salesAmbiguous,true,'An unavailable cycle source must not be treated as a confirmed first installation');
  cycleUnavailable=false;rows.F.Ventes_Betes=[old];
  await loading.loadLiveData();
  assert.equal(loading.LIVE._salesAmbiguous,true,'Existing sales must not be attributed when the cycle is missing');
  noCycle=false;loading.CYCLE=savedCycle;rows.F.Ventes_Betes=savedSales;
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
  loading.S.user='fondateur';
  for (const problem of ['weighing','incident']) {
    loading.LIVE._deathCacheError='Mortalités en cache non attribuées';
    healthRows=[['13/12/2026','SIM-A','','','','','OUI','','','','','2026-12-13#1']];
    storedDeaths=null;
    legacyAmbiguous=problem==='weighing';
    incidentAmbiguous=problem==='incident';
    await loading.loadLiveData();
    assert.equal(loading.LIVE._deathCacheError,'',
      'A confirmed mortality read must not be hidden by an unrelated '+problem+' error');
    assert.deepEqual(storedDeaths,['SIM-A'],'The confirmed deaths are cached before an unrelated error');
    assert.match(problem==='weighing'?loading.LIVE._weighingError:loading.LIVE._incidentCycleError,
      /cycle/i,'The actual blocking problem remains visible');
    legacyAmbiguous=false;incidentAmbiguous=false;healthRows=null;
    await loading.loadLiveData();
  }
  loading.LIVE._deathCacheError='Mortalités en cache non attribuées';
  cycleUnavailable=true;
  await loading.loadLiveData();
  assert.match(loading.LIVE._deathCacheError,/Mortalités/,
    'A health read cannot confirm the cache without a confirmed cycle');
  cycleUnavailable=false;
  await loading.loadLiveData();
  assert.equal(loading.LIVE._deathCacheError,'');
  healthAmbiguous=true;
  for (const role of ['fondateur','gerant','rga','commerciale']) {
    loading.S.user=role;
    await loading.loadLiveData();
    assert.match(loading.LIVE._healthCycleError,/santé.*sans cycle identifié/i);
    assert.equal(loadingStorage.health_cycle_error,loading.LIVE._healthCycleError);
  }
  healthAmbiguous=false;healthUnavailable=true;
  await loading.loadLiveData();
  assert.match(loading.LIVE._healthCycleError,/non confirmée/i,'An unavailable source cannot clear the health warning');
  assert.match(loading.LIVE._healthCycleError,/Colonne de cycle incompatible/,
    'The canonical source error explains why retry cannot confirm mortality');
  healthUnavailable=false;
  await loading.loadLiveData();
  assert.equal(loading.LIVE._healthCycleError,'','A confirmed cycle and health read clears the warning');
  incidentAmbiguous=true;
  for (const role of ['fondateur','gerant','rga']) {
    loading.S.user=role;
    await loading.loadLiveData();
    assert.match(loading.LIVE._incidentCycleError,/incident.*sans cycle identifié/i);
    assert.equal(loadingStorage.incident_cycle_error,loading.LIVE._incidentCycleError);
  }
  incidentAmbiguous=false;incidentUnavailable=true;
  await loading.loadLiveData();
  assert.match(loading.LIVE._incidentCycleError,/non confirmés/i,'An unavailable source cannot clear the incident warning');
  incidentUnavailable=false;
  await loading.loadLiveData();
  assert.equal(loading.LIVE._incidentCycleError,'','A confirmed cycle and incident read clears the warning');
  loading.S.user='commerciale';
  weighingAmbiguous=true;
  await loading.loadLiveData();
  assert.match(loading.LIVE._weighingError,/pesée.*cycle/i);
  assert.equal(loadingStorage.weighing_cycle_error,loading.LIVE._weighingError);
  assert.match(loading.S.msg,/pesée.*cycle/i);
  weighingAmbiguous=false;typedUnavailable=true;
  await loading.loadLiveData();
  assert.match(loading.LIVE._weighingError,/pesée.*cycle/i,'A failed typed-source read cannot clear the warning');
  typedUnavailable=false;
  await loading.loadLiveData();
  assert.equal(loading.LIVE._weighingError,'','A complete confirmed refresh clears the warning');
  assert.equal(loadingStorage.weighing_cycle_error,'');
  legacyAmbiguous=true;
  await loading.loadLiveData();
  assert.match(loading.LIVE._weighingError,/pesée.*cycle/i,'Legacy rows without cycle identity remain visibly unconfirmed');
  assert.equal(loadingStorage.weighing_cycle_error,loading.LIVE._weighingError);
  legacyAmbiguous=false;
  await loading.loadLiveData();
  assert.equal(loading.LIVE._weighingError,'');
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
  {
    const previous=cycleRow.slice();
    loading.S.user='commerciale';
    cycleUnavailable=true;
    fallbackRows=[['cycleDebut',JSON.stringify('2026-12-13')],['numCycle',JSON.stringify(1)]];
    await loading.loadLiveData();
    assert.equal(loading.LIVE._cycleIdentityError||'','', 'Matching fallback preserves the existing offline behavior');
    assert.equal(loading.LIVE.source,'partial');
    const oldCycle=JSON.stringify(loading.CYCLE),oldSold=Array.from(loading.LIVE.sold);
    assert.equal(loading._fallbackCycleConflict({cycleDebut:JSON.stringify('2026-12-14')}),true);
    assert.equal(loading._fallbackCycleConflict({numCycle:JSON.stringify('invalide')}),true);
    fallbackRows=[['cycleDebut',JSON.stringify('2026-12-13')],['numCycle',JSON.stringify(2)]];
    const blocked=await loading.loadLiveData();
    assert.equal(blocked.ok,false);
    assert.match(loading.LIVE._cycleIdentityError,/non confirmé/);
    assert.equal(loadingStorage.cycle_identity_error,loading.LIVE._cycleIdentityError);
    assert.equal(JSON.stringify(loading.CYCLE),oldCycle,'Unconfirmed fallback cannot mutate the current cycle');
    assert.deepEqual(Array.from(loading.LIVE.sold),oldSold,'Unconfirmed fallback preserves existing cached data');
    fallbackRows=[['cycleDebut',JSON.stringify('2026-12-13')],['numCycle',JSON.stringify(1)]];
    assert.equal((await loading.loadLiveData()).ok,false,'Only the canonical cycle can clear a prior conflict');
    cycleUnavailable=false;
    cycleRow[0]='2026-02-31';
    assert.equal((await loading.loadLiveData()).ok,false,'An invalid canonical date cannot clear the conflict');
    assert.equal(JSON.stringify(loading.CYCLE),oldCycle);
    cycleRow[0]='2026-12-13';
    cycleRow[13]=JSON.stringify([{id:'SIM-C'},{id:'SIM-D'}]);cycleRow[18]=2;
    await loading.loadLiveData();
    assert.equal(loading.LIVE._cycleIdentityError,'');
    assert.equal(loadingStorage.cycle_identity_error,'');
    assert.equal(loading.CYCLE.numCycle,2);
    assert.deepEqual(Array.from(loading.LIVE.sold),[]);
    previous.forEach((value,index)=>{cycleRow[index]=value;});
    loading.CYCLE={dateDebut:'2026-12-13',numCycle:1,nbBetes:2,betes:[{id:'SIM-A'},{id:'SIM-B'}]};
  }
  {
    const previous=cycleRow.slice();
    cycleRow[13]=JSON.stringify([{id:'SIM-C'},{id:'SIM-D'}]);cycleRow[18]=2;
    healthUnavailable=true;
    await loading.loadLiveData();
    assert.equal(loading.CYCLE.numCycle,2);
    assert.deepEqual(Array.from(loading.LIVE.sold),[]);
    assert.equal(loading.MOCK.betes,2,'A new cycle does not inherit the previous cached herd count when health is unavailable');
    assert.match(loading.LIVE._deathCacheError,/Mortalités/,'An unconfirmed new-cycle health read stays visibly blocked');
    healthUnavailable=false;
    await loading.loadLiveData();
    assert.equal(loading.LIVE._deathCacheError,'','A confirmed health read clears the cache warning');
    previous.forEach((value,index)=>{cycleRow[index]=value;});
    loading.CYCLE={dateDebut:'2026-12-13',numCycle:1,nbBetes:2,betes:[{id:'SIM-A'},{id:'SIM-B'}]};
  }
  {
    const previous=cycleRow.slice();
    cycleRow[0]='2026-12-15';cycleRow[1]=2;cycleRow[13]=JSON.stringify([{id:'SIM-C'},{id:'SIM-D'}]);cycleRow[18]=2;
    loading.CYCLE={dateDebut:'2026-12-15',numCycle:2,nbBetes:2,betes:[{id:'SIM-C'},{id:'SIM-D'}]};
    for (const role of ['fondateur','gerant','rga','commerciale']) {
      loading.S.user=role;
      await loading.loadLiveData();
      assert.equal(loading.LIVE.source,'live');
      assert.deepEqual(Array.from(loading.LIVE.sold),[],'A same-day sale from the previous cycle is not reused');
      assert.deepEqual(Array.from(loading.LIVE.beteIds),['SIM-C','SIM-D']);
      assert.equal(loading.MOCK.betes,2);
    }
    assert.equal((await call('fallou','append','F','Ventes_Betes!A4:L',{values:recent})).status,409,
      'A stale client cannot submit a sale under the preceding cycle');
    const oldWrite=await call('fallou','append','F','Ventes_Betes!A4:K',{values:recent.slice(0,11)});
    assert.equal(oldWrite.status,403,'An old client cannot create an unscoped sale');
    assert.match(oldWrite.body.error,/Actualise l’application/);
    const oldRead=await call('gerant','readCommercialHistory','F','Ventes_Betes!A4:K');
    assert.equal(oldRead.status,403);
    assert.match(oldRead.body.error,/Actualise l’application/);
    const legacy=['15/12/2026','LEGACY','Gobra',300,2000,600000,'','','CASH','DIRECT',''];
    rows.F.Ventes_Betes.push(legacy);
    await loading.loadLiveData();
    assert.equal(loading.LIVE.source,'partial');
    assert.equal(loading.LIVE._salesAmbiguous,true);
    assert.match(loading.LIVE._salesError,/sans cycle identifié/);
    missing='F';
    await loading.loadLiveData();
    assert.equal(loading.LIVE._salesAmbiguous,true,'An unavailable refresh cannot clear a known ambiguity');
    missing='';
    rows.F.Ventes_Betes.pop();
    await loading.loadLiveData();
    assert.equal(loading.LIVE._salesAmbiguous,false);
    assert.equal(loading.LIVE.source,'live');
    previous.forEach((value,index)=>{cycleRow[index]=value;});
    loading.CYCLE={dateDebut:'2026-12-13',numCycle:1,nbBetes:2,betes:[{id:'SIM-A'},{id:'SIM-B'}]};
  }
  for (const role of ['gerant','rga']) {
    assert.equal((await call(role,'read','C','Config_App!A:B')).status,403,'No broad Commercial workbook access');
    assert.equal((await call(role,'append','C','Ventes_Betes!A4:L',{values:recent})).status,403);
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
  assert.equal((await call('fallou','append','C','Ventes_Betes!A4:L',{values:recent})).status,403);
  calls=[];
  const newSale=[...recent];newSale[1]='SIM-C';
  salesColumnHeader=[[],[],['Autre usage']];
  const incompatible=await call('fallou','append','F','Ventes_Betes!A4:L',{values:newSale});
  assert.equal(incompatible.status,502);
  assert.match(incompatible.body.error,/colonne L.*incompatible/i);
  assert.equal(calls.filter(call=>call.method==='POST').length,0,'An incompatible column is never written');
  salesColumnHeader=[];
  malformedSalesColumnResponse=true;
  assert.equal((await call('fallou','append','F','Ventes_Betes!A4:L',{values:newSale})).status,502,
    'A malformed column response must not be interpreted as an empty header');
  assert.equal(calls.filter(call=>call.method==='POST').length,0);
  malformedSalesColumnResponse='missing';
  assert.equal((await call('fallou','append','F','Ventes_Betes!A4:L',{values:newSale})).status,502,
    'A response without a range or values is not proof of an empty header');
  malformedSalesColumnResponse='wrong-range';
  assert.equal((await call('fallou','append','F','Ventes_Betes!A4:L',{values:newSale})).status,502,
    'A response for another column is not proof that column L is available');
  malformedSalesColumnResponse=false;
  assert.equal((await call('fallou','append','F','Ventes_Betes!A4:L',{values:newSale})).status,200);
  assert.equal((await call('fallou','append','F','Ventes_Betes!A4:L',{values:newSale})).body.duplicate,true);
  assert.equal(calls.filter(call=>call.method==='POST').length,1,'A visible retry does not append twice');
  calls=[];
  const concurrentSale=[...recent];concurrentSale[1]='SIM-D';
  const concurrent=await Promise.all([
    call('fallou','append','F','Ventes_Betes!A4:L',{values:concurrentSale}),
    call('fallou','append','F','Ventes_Betes!A4:L',{values:concurrentSale})
  ]);
  assert.equal(concurrent.filter(result=>result.status===200).length,1,
    'Only one concurrent append enters the commercial read/merge/write section');
  assert.equal(concurrent.filter(result=>result.status===409).length,1,
    'The competing commercial append receives a retryable lock conflict');
  const concurrentRetry=await call('fallou','append','F','Ventes_Betes!A4:L',{values:concurrentSale});
  assert.equal(concurrentRetry.status,200);
  assert.equal(concurrentRetry.body.duplicate,true,'Retry after the winning append sees the saved duplicate');
  assert.equal(calls.filter(call=>call.method==='POST').length,1,'Concurrent retries append only once');
  assert.deepEqual(rows.C.Ventes_Betes,[],'Commercial workbook stays untouched');
  assert.equal((await call('fondateur','append','F','Suivi_Aliments!A4:C',{values:['02/12/2026','Ripas',130]})).status,200);
  assert.deepEqual(rows.F.Suivi_Aliments.at(-1),['02/12/2026','Ripas',130]);
  missing='F';
  assert.equal((await call('gerant','readCommercialHistory','F','Ventes_Betes!A4:L')).status,502);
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
    _lastAlimLoad:0,_sessionReady:async()=>true,_clearSheetReadCache(){},lsSet(){},_storeSoldCache(){},r(){},setStatusMsg(){},
    sheetsProxy:async(action,sid,range,values)=>{clientCalls.push({action,sid,range,values});return {ok:true,values:feeds};}
  });
  for (const name of ['appendRow','_readCommercialHistory','loadAlimPrix']) installFunction(client,html,name);
  assert.equal((await client.appendRow('F','Ventes_Betes!A:L',newSale)).ok,true);
  assert.deepEqual(clientCalls[0],{action:'append',sid:'F',range:'Ventes_Betes!A4:L',values:newSale});
  await client.loadAlimPrix(true);
  assert.deepEqual(Array.from(live.alimPrix,item=>item.prix),[100,120],'Pre-cycle feed prices remain readable');
  client.ONLINE=false;
  assert.equal((await client.appendRow('C','Ventes_Betes!A:L',newSale)).ok,false,'Offline commercial writes are explicit, not unconfirmed successes');
  assert.equal((await client.appendRow('F','Ventes_Betes!A:L',newSale)).ok,false);
  {
    let finish,submitted,task;
    const late=vm.createContext({
      S:{user:'fondateur',fv:{date:'2026-12-15',id:'SIM-B',race:'Gobra',poids:310,prixKg:2000,acheteur:'Fictif'}},
      ONLINE:true,
      SID:{fondateur:'F'},CYCLE:{dateDebut:'2026-12-13',numCycle:1,betes:[]},
      LIVE:{ventes:[],sold:[]},MOCK:{betes:2,treso:0},BoanCycleSales:cycleSales,
      _cycleSetupPending:()=>false,_saleValidationError:()=>'',isoToFr:()=> '15/12/2026',
      r(){},_queueVenteCnaasTask:value=>{task=value;},
      appendRow:(sid,range,values)=>{submitted=values;return new Promise(resolve=>{finish=resolve;});}
    });
    installFunction(late,html,'_submitActual');
    const pending=late._submitActual('vente');
    assert.equal(submitted[11],'2026-12-13#1');
    late.CYCLE={dateDebut:'2026-12-15',numCycle:2,betes:[{id:'SIM-C'}]};
    finish({ok:true});
    const result=await pending;
    assert.equal(result.stale,true);
    assert.equal(late.MOCK.betes,2,'A late sale response cannot reduce the new herd');
    assert.equal(late.LIVE.ventes.length,0);
    assert.equal(task.cycleDebut,'2026-12-13','The CNAAS task keeps the original cycle');
    assert.match(late.S.msg,/notification CNAAS à vérifier/);
  }
  assert.doesNotMatch(html,/sheetsProxyClear\(sid,\s*'Ventes_Betes!/,'Cycle cleanup preserves the entire sales history');
  console.log('PASS: Founder commercial routing, permissions, manager privacy, append-only protection, source failures and server herd calculations');
}

module.exports=checkCommercialRouting;
if (require.main===module) checkCommercialRouting().catch(error=>{console.error(error);process.exitCode=1;});
