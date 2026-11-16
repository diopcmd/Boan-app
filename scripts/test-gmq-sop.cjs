const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const passwordHash = require('../api/password-hash.cjs');
const weightEstimation = require('../services/weight-estimation.js');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const sheetsApi = fs.readFileSync(path.join(__dirname, '..', 'api', 'sheets.js'), 'utf8');
const tokenApi = fs.readFileSync(path.join(__dirname, '..', 'api', 'token.js'), 'utf8');
const aiApi = fs.readFileSync(path.join(__dirname, '..', 'api', 'ai.js'), 'utf8');
const notifyApi = fs.readFileSync(path.join(__dirname, '..', 'api', 'notify-immediate.js'), 'utf8');
const cronApi = fs.readFileSync(path.join(__dirname, '..', 'api', 'cron.js'), 'utf8');
const securityApi = fs.readFileSync(path.join(__dirname, '..', 'api', '_security.js'), 'utf8');
const vercelConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
const securitySource = securityApi.replace(/^import .*;\r?\n/gm, '').replace(/export function /g, 'function ');
function installSecurityHelpers(context) {
  new vm.Script(securitySource).runInContext(context);
}
for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
  new vm.Script(match[1]);
}
const context = vm.createContext({
  CYCLE: {dateDebut: '2026-10-01', poidsDepart: 270, betes: [], peseeFreq: 30},
  BoanWeightEstimation: weightEstimation
});
for (const name of [
  'normalizeCycleDate', 'parseISO', '_peseeDateValue', '_sopEntryAfterReset', '_hasStockData',
  '_sopEntryMatchesEvent', '_gmqLabel', '_mergeGmqPesees', '_peseeReference', '_applyGmqToPesees', '_gmqSummary',
  '_historyEntryKey', '_sopActiveBeteIds', '_sopDoneBeteIds',
  '_sopInlineSave', 'buildHistoryFromSheets', '_mergeMirroredRows', '_readSharedRows',
  'loadLiveData', 'loadPesees', 'pickLatestCycleDate', '_refreshGmqFromPesees', '_refreshOnForeground',
  'refreshActorData', '_cycleClosureData', '_cycleClosureValidationError',
  '_ouvrirModalInit', 'saveCycle', '_hasConfirmedCycleRevenue',
  '_openCycleInitModal', 'addModalStock', 'removeModalStock', '_ficheValidationError',
  '_peseeValidationError', 'addStockLigne', '_santeValidationError',
  '_typedWeighingDateError', '_balanceWeighingValidationError', '_tapeEstimateValidationError', '_typedWeighingGain',
  '_appendTypedWeighingRow', 'saveBalanceWeighing', 'saveTapeEstimate', 'loadTypedWeighingHistory',
  'ensureTypedWeighingSheet',
  '_replayOfflineWrite',
  '_sopValidationError', '_bilanValidationError', 'bilanDejaFaitCetteSemaine', '_sopWithinInterval', '_dashboardLatestDate', '_dashboardDaysSince', '_sidebarPeseeStatus', '_stockCoverageStatus', '_stockCoverageAlert', '_sidebarStockStatus',
  '_submitActual', 'doSubmit', 'isoToFr', 'yn', '_projectionConfidenceLabel', '_marketPriceValidationError',
  '_feedPriceValidationError', '_saleValidationError', '_feedStockStatus', '_feedCanonicalType', '_feedIso', '_dashboardStockSummary', '_treasuryExpenseMetrics', '_treasuryFloor', 'gc',
  '_resetCycleForms', '_clearCycleActivityMarkers', '_simDefaultInputs',
  '_cnaasPremium', '_mortalityRisk', '_breakEvenPrice', '_isLocalRace', '_herdExoticShare', '_expectedIndemnityPerDeath',
  '_feedPlanTypes', '_feedMovementSummary', '_feedPlanDefaults', '_feedPlanVersionForDate', '_feedCycleMonth', '_feedPlanForDate', 'viewLiv', 'exportKpiPDF', 'getSaisieSubtabs', 'initSwipe',
  '_feedPlanEditorBase', '_nextFeedPlanDate', '_feedPlanEditorValidationError', 'openFeedPlanEditor', 'saveFeedPlanVersion'
]) {
  const start = html.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' must exist');
  const lines = html.slice(start).split('\n');
  let source = '';
  let script;
  for (const line of lines) {
    source += line + '\n';
    try { script = new vm.Script(source); break; } catch {}
  }
  assert.ok(script, name + ' must parse');
  script.runInContext(context);
}

for (const configured of [undefined,0,100000,150000]) {
  context.CYCLE.alerteSeuilTreso=configured;
  assert.equal(context._treasuryFloor(),150000);
  assert.equal(context.gc('tr',149999),'#f44336');
  assert.equal(context.gc('tr',150000),'#4caf50');
}
context.CYCLE.alerteSeuilTreso=250000;
assert.equal(context._treasuryFloor(),250000);
assert.equal(context.gc('tr',249999),'#f44336');
assert.equal(context.gc('tr',250000),'#4caf50');
delete context.CYCLE.alerteSeuilTreso;
assert.equal(context._gmqLabel(), 'GMQ moyen');
assert.equal(context._gmqLabel(), 'GMQ moyen');
context.CYCLE.dateDebut='2026-10-01';
context.CYCLE.betes=[{id:'B01',poidsEntree:240,dateIntro:'2026-10-01'}];
const mergedReadings=context._mergeGmqPesees([
  ['11/10/2026','B01','Gobra',265],
  ['15/10/2026','B01','Gobra',280]
],[
  ['13/10/2026','','B01','ESTIMÉE',275,150,120,'','2026-10-01'],
  ['15/10/2026','','B01','ESTIMÉE',290,151,121,'','2026-10-01'],
  ['15/10/2026','10:00','B01','RÉELLE',285,'','','','2026-10-01'],
  ['18/10/2026','','B01','ESTIMÉE',300,152,122,'','2026-09-01']
]);
context._applyGmqToPesees(mergedReadings);
assert.deepEqual(JSON.parse(JSON.stringify(mergedReadings.map(function(p){return p.method;}))),['INCONNUE','ESTIMÉE','RÉELLE']);
assert.equal(mergedReadings[2].poids,285,'real weigh-in wins over a tape estimate on the same day');
assert.equal(context._gmqSummary(mergedReadings).value,3.21,'the cycle GMQ includes valid tape estimates');
context.CYCLE.betes=[];
assert.equal(context._stockCoverageStatus(0,false),'unknown');
assert.equal(context._stockCoverageStatus(0,true),'crit');
assert.equal(context._stockCoverageStatus(1.9,true),'crit');
assert.equal(context._stockCoverageStatus(2,true),'warn');
assert.equal(context._stockCoverageStatus(3.9,true),'warn');
assert.equal(context._stockCoverageStatus(4,true),'ok');
assert.equal(context._stockCoverageStatus(null,true),'unknown');
assert.equal(context._stockCoverageAlert(1.9,true,'NON','Direction'),'APPELER DIRECTION');
assert.equal(context._stockCoverageAlert(2,true,'NON','Direction'),'PRÉPARER LE RÉAPPROVISIONNEMENT');
assert.equal(context._stockCoverageAlert(3.9,true,'OUI','Direction'),'APPELER DIRECTION');
assert.equal(context._stockCoverageAlert(4,true,'NON','Direction'),'SEMAINE OK');
assert.equal(weightEstimation.estimateWeightFromTape(150, 120), 150 * 150 * 120 / 10840);
assert.equal(weightEstimation.estimateWeightFromTape('150,5', '120'), 150.5 * 150.5 * 120 / 10840);
for (const value of ['', '0', '-1', 'NaN', 'Infinity']) {
  assert.throws(() => weightEstimation.estimateWeightFromTape(value, 120), RangeError);
  assert.throws(() => weightEstimation.estimateWeightFromTape(150, value), RangeError);
}
const readings = [
  {id: 'B01', date: '11/10/2026', poids: 280},
  {id: 'B01', date: '21/10/2026', poids: 295}
];
context._applyGmqToPesees(readings);
assert.equal(readings[0].gain, 10);
assert.equal(readings[0].gmq, 1);
assert.equal(readings[1].gain, 15);
assert.equal(readings[1].gmq, 1.5);
assert.equal(context._gmqSummary(readings).value, 1.25);

context.CYCLE.betes = [{id:'B01', poidsEntree:270, dateIntro:'2026-09-01'}];
const previousCycle = [{id:'B01', date:'30/09/2026', poids:500}];
const reference = context._peseeReference('B01', '11/10/2026', previousCycle);
assert.equal(reference.poids, 270);
assert.equal(reference.date.getDate(), 1);
const losses = previousCycle.concat([
  {id:'B01', date:'11/10/2026', poids:280},
  {id:'B01', date:'21/10/2026', poids:275}
]);
context._applyGmqToPesees(losses);
assert.equal(losses[0].gmq, null);
assert.equal(losses[1].gmq, 1);
assert.equal(losses[2].gain, -5);
assert.equal(losses[2].gmq, -0.5);
context.CYCLE.betes = [{id:'B02', poidsEntree:300, dateIntro:'2026-10-10'}];
const arrival = [{id:'B02', date:'20/10/2026', poids:310}];
context._applyGmqToPesees(arrival);
assert.equal(arrival[0].gain, 10);
assert.equal(arrival[0].gmqDays, 10);
assert.equal(arrival[0].gmq, 1);
const sameDay = [{id:'B02', date:'10/10/2026', poids:300}];
context._applyGmqToPesees(sameDay);
assert.equal(sameDay[0].gmq, null);

const event = {id: 'stepA', label: 'Acte A', type: 'sante'};
const target = new Date(2026, 9, 2);
assert.equal(context._sopEntryMatchesEvent(
  {type: 'sante', date: '02/10/2026', sopId: 'stepB'}, event, target, 3
), false);
assert.equal(context._sopEntryMatchesEvent(
  {type: 'sante', date: '02/10/2026', sopId: 'stepA'}, event, target, 3
), true);
assert.equal(context._sopEntryMatchesEvent(
  {type: 'sante', date: '02/09/2026', sopId: 'stepA'}, event, target, 3
), false);
assert.equal(context._sopEntryMatchesEvent(
  {type: 'pesee', date: '02/10/2026', sopId: 'stepA'}, event, target, 3
), false);
context.CYCLE._sopResetAt = '2026-10-05';
assert.equal(context._sopEntryMatchesEvent(
  {type: 'sante', date: '02/10/2026', sopId: 'stepA'}, event, target, 3
), false);
assert.notEqual(
  context._historyEntryKey({type:'sante', date:'02/10/2026', id:'B01', sopId:'stepA'}),
  context._historyEntryKey({type:'sante', date:'02/10/2026', id:'B01', sopId:'stepB'})
);
context.CYCLE._sopResetAt = null;
context.CYCLE.betes = [{id:'B01'},{id:'B02'},{id:'B03'}];
context.LIVE = {deceased:[],sold:['B03'],beteIds:[]};
context.HISTORY = [{type:'sante',date:'02/10/2026',id:'B01',sopId:'stepA'}];
assert.equal(context._sopActiveBeteIds().length,2);
assert.equal(context._sopDoneBeteIds(event,target,context._sopActiveBeteIds(),7).length,1);
context.HISTORY.push({type:'sante',date:'02/10/2026',id:'foreign',sopId:'stepA'});
assert.equal(context._sopDoneBeteIds(event,target,context._sopActiveBeteIds(),7).length,1);
context.HISTORY.push({type:'sante',date:'02/10/2026',id:'__tous__',sopId:'stepA'});
assert.equal(context._sopDoneBeteIds(event,target,context._sopActiveBeteIds(),7).length,2);
async function checkPersistence() {
  context.CYCLE = {
    dateDebut:'2026-10-01', poidsDepart:270, nbBetes:2,
    betes:[{id:'B01'},{id:'B02'}]
  };
  context.today = () => '02/10/2026';
  context._nowDakar = () => ({year:2026,month:10,day:2});
  context._getSopProtocol = () => [{...event,j:1,note:'Test'}];
  context._cycleSetupPending = () => false;
  context.r = () => {};
  context.lsSet = () => {};
  context._syncSopProtocol = () => Promise.resolve({ok:true});
  context.MOCK = {betes:2};
  context.SID = {fondateur:'founder',gerant:'field'};
  context.S = {sending:false,_sopInlineIdx:0,_sopInlineData:{id:'B01',res:'Test'}};
  context.HISTORY = [];
  let written = [];
  context.appendRow = async (sid, range, row) => {
    written.push({sid,range,row});
    return {ok:false,err:'Simulated failure'};
  };
  await context._sopInlineSave(0,false);
  assert.equal(context.HISTORY.length,0,'Failed write must not validate the step');
  assert.equal(context.S._sopInlineIdx,0,'Failed write must keep the form open');
  assert.equal(context.S.sending,false);

  context.appendRow = async () => ({ok:true,pending:true});
  await context._sopInlineSave(0,false);
  assert.equal(context.HISTORY.length,0,'Queued write is not a completed treatment');
  assert.ok(context.S.msg.startsWith('sync:'));

  written = [];
  context.appendRow = async (sid, range, row) => {
    written.push({sid,range,row});
    return {ok:true};
  };
  await context._sopInlineSave(0,true);
  assert.equal(context.HISTORY.length,1);
  assert.equal(context.HISTORY[0].sopId,event.id);
  assert.equal(context.HISTORY[0].id,'__tous__');
  assert.equal(context.S._sopInlineIdx,null);
  assert.equal(written[0].range,'Sante_Mortalite!A:K');
  assert.equal(written[0].row[9],event.label);
  assert.equal(written[0].row[10],event.id);

  const secondEvent = {id:'stepB',label:'Acte B',type:'sante',j:1};
  context._getSopProtocol = () => [{...event,label:'Renamed A',j:1},secondEvent];
  context.HISTORY = [];
  const healthRows = [written[0].row,
    ['02/10/2026','B01','Acte B','','','Test','','','','Acte B','stepB']];
  const restored = context.buildHistoryFromSheets([],[],healthRows,[],[],[],[]);
  assert.equal(restored.filter(entry => entry.type==='sante').length,2);
  assert.equal(context._sopDoneBeteIds({...event,label:'Renamed A'},target,['B01','B02'],7).length,2,
    'SOP must survive reload and label changes');
  assert.equal(context._sopDoneBeteIds(secondEvent,target,['B01','B02'],7).length,1);

  const weighingRows = [['11/10/2026','B01','Test',280,270,10,'OK','Pesée A','weighA']];
  context.buildHistoryFromSheets([],[],healthRows,[],weighingRows,[],[]);
  assert.equal(context.HISTORY.find(entry => entry.type==='pesee').sopId,'weighA');

  const busyHistory = Array.from({length:110},(_,index) =>
    ['20/10/2026','B'+index,'Incident','1','Test','','NON']);
  context.buildHistoryFromSheets([],busyHistory,healthRows,[],[],[],[]);
  assert.equal(context.HISTORY.filter(entry => entry.sopId).length,2,
    'Old SOP treatments must survive the recent-history limit');
}

async function checkDeviceSync() {
  const reads = [];
  const writes = [];
  const errors = [];
  let centralAvailable = true;
  let saved = {};
  const centralRow = ['2026-10-01',2,270,'Gobra',6,0,2000,0,'','Thies',0,'Direction',30,'[]','[]',8,'{}',0,2];
  const centralApp = [
    ['cycleDebut','"2026-10-01"'], ['numCycle','99'], ['alimentTypes','[]'],
    ['gonogo','{}'], ['sopProtocol','null'], ['prixAlim','0'],
    ['alerteSeuilTreso','0'], ['sopResetAt','""'], ['lastFicheDate','""']
  ];
  context.SID = {fondateur:'canonical',gerant:'mirror'};
  context.S = {user:'fondateur',page:'login'};
  context.FEED_PLAN_VERSION = 'test';
  context._LIVE_LOADING = false;
  context._offlineWrites = () => [];
  context.lsGet = key => saved[key] || null;
  context.lsSet = (key,value) => { saved[key] = value; };
  context.saveMvts = () => {};
  context.addHistory = () => {};
  context._syncCycle = async () => { writes.push('cycle'); return {ok:true}; };
  context._syncConfigApp = async () => { writes.push('app'); return {ok:true}; };
  context._maybeNotifyRgaVenteMessage = () => {};
  context._saveVenteCnaasTasks = () => {};
  context._taskBelongsToCurrentCycle = () => true;
  context._saveContactsLocal = () => {};
  context._rowToContactRef = () => ({});
  context.CONTACT_TYPES = [];
  context._findContactByType = () => null;
  context._feedActiveHeads = () => context.CYCLE.nbBetes;
  context._feedStockSource = () => [];
  context._feedStockStatus = () => ({weeks:0});
  context._feedIso = date => date.toISOString().slice(0,10);
  context.todayISO = () => '2026-10-02';
  context._calcDepSim = () => ({veauConfigured:false});
  context.calcStockLocal = () => 0;
  context._handleError = (scope,error) => { errors.push(error.stack||String(error)); };
  context._getSopProtocol = () => [];
  context.readSheet = async (sid,range,options) => {
    reads.push({sid,range,force:!!(options&&options.force)});
    if (sid !== 'canonical') return [['obsolete']];
    if (!centralAvailable) return null;
    if (range==='Config_Cycle!A1:S1') return [centralRow];
    if (range==='Config_App!A:B') return centralApp;
    return [];
  };
  async function phone(date,num,price,role) {
    reads.length = 0;
    saved = {};
    context.S.user = role || 'fondateur';
    context.CYCLE = {
      dateDebut:date,numCycle:num,nbBetes:5,poidsDepart:300,prixAlim:price,
      commission:5,budgetSante:500,veterinaire:'obsolete',capital:5000,
      alimentTypes:['obsolete'],gonogo:{cash:true},sopProtocol:null
    };
    saved.cycle = {...context.CYCLE};
    context.HISTORY = [
      {type:'cycle',date:'25/10/2026',numCycle:99},
      {type:'sante',date:'02/10/2026',id:'obsolete',sopId:'obsolete'}
    ];
    context.STOCK_MVTS = [];
    context.LIVE = {deceased:[],sold:[],ventes:[],pesees:[],beteIds:[],contactsRefs:[],incidents:[]};
    context.MOCK = {betes:5,treso:price,gmq:0};
    context.SPARK = {};
    context._LIVE_LOADING = false;
    await context.loadLiveData();
    assert.equal(context.LIVE.source,'live',errors.join('\n'));
    assert.equal(context._LIVE_LOADING,false);
    assert.ok(reads.every(read=>read.sid==='canonical'),'Readable central data must not be merged with stale mirrors');
    assert.ok(reads.filter(read=>read.range.startsWith('Config_')).every(read=>read.force));
    assert.equal(context.HISTORY.some(entry=>entry.type==='sante'),false,'Confirmed empty remote table must clear stale local activity');
    return {
      cycle:JSON.stringify(context.CYCLE),
      heads:context.MOCK.betes,
      cash:context.MOCK.treso,
      price:context.CYCLE.prixAlim,
      reads:reads.map(function(read){return read.range;})
    };
  }
  const first = await phone('2026-10-25',99,999);
  const second = await phone('2026-09-01',1,12);
  assert.deepEqual(first,second,'Two different phone caches must converge');
  const rga = await phone('2026-10-25',77,300,'rga');
  const gerant = await phone('2026-10-26',88,400,'gerant');
  const commercial = await phone('2026-09-15',3,20,'commerciale');
  assert.deepEqual(rga,first,'RGA must read the same central cycle and KPI balance');
  assert.equal(first.cash,0,'Founder reads the canonical empty treasury KPI as zero');
  assert.equal(rga.cash,0,'RGA reads the canonical empty treasury KPI as zero');
  assert.equal(gerant.cycle,first.cycle,'Gerant must read the same central cycle');
  assert.equal(gerant.heads,first.heads);
  assert.ok(!gerant.reads.some(function(range){return range.indexOf('KPI_Mensuels!')===0;}),'Gerant must not read founder treasury KPIs');
  assert.ok(!gerant.reads.some(function(range){return range.indexOf('KPI_Hebdo!')===0;}),'Gerant must not scan weekly KPI data during normal load');
  assert.ok(!gerant.reads.some(function(range){return range.indexOf('Contacts_Refs!')===0||range.indexOf('Ventes_CNAAS!')===0;}),'Gerant must not read Contacts or CNAAS task details');
  assert.equal(commercial.cycle,first.cycle,'Commerciale must read the same central cycle');
  assert.equal(commercial.heads,first.heads);
  assert.equal(commercial.price,first.price);
  assert.equal(commercial.cash,20,'Commerciale does not overwrite local treasury state from a private KPI');
  assert.ok(!commercial.reads.some(function(range){return range.indexOf('KPI_Mensuels!')===0;}),'Commerciale must not read founder treasury KPIs');
  assert.equal(context.CYCLE.numCycle,2);
  assert.equal(context.CYCLE.dateDebut,'2026-10-01');
  assert.equal(context.CYCLE.prixAlim,0);
  assert.equal(context.CYCLE.commission,0);
  assert.equal(context.CYCLE.veterinaire,'');
  assert.equal(writes.length,0,'Reading must never republish old local configuration');
  const empty = await context._readSharedRows('Pesees!A4:I200',['mirror']);
  assert.equal(empty.rows.length,0);
  assert.equal(empty.confirmed,true);
  centralAvailable = false;
  const backup = await context._readSharedRows('Pesees!A4:I200',['mirror']);
  assert.equal(backup.confirmed,false);
  assert.equal(backup.rows[0][0],'obsolete');

  const sequence = [];
  context._LIVE_LOADING = false;
  context.S = {user:'fondateur',page:'app'};
  context._clearSheetReadCache = () => {};
  context.loadLiveData = async () => { sequence.push('cycle'); };
  context.loadPrix = () => { sequence.push('prices'); };
  context.loadAlimPrix = () => { sequence.push('feed'); };
  await context.refreshActorData(true);
  assert.deepEqual(sequence,['cycle','prices','feed'],'Refresh must load the cycle before filtering prices');

  let refreshed = 0;
  context.document = {hidden:false,activeElement:null};
  context.ONLINE = true;
  context.S = {user:'fondateur',page:'app',sending:false};
  context.MODAL = {open:false};
  context.LAST_ACTIVITY = Date.now();
  context._lastAutoRefresh = 0;
  context._flushOfflineWrites = async () => ({sent:0});
  context.refreshActorData = () => { refreshed++; };
  await context._refreshOnForeground();
  await context._refreshOnForeground();
  assert.equal(refreshed,1,'Focus and visibility events must not trigger duplicate refreshes');
  context._lastAutoRefresh = 0;
  context.document.activeElement = {tagName:'INPUT'};
  await context._refreshOnForeground();
  assert.equal(refreshed,1,'Do not redraw while the user is editing');
}

function checkResetEntry() {
  const saved = {};
  const openDraft = context._openCycleInitModal;
  context.lsGet = key => saved[key] || null;
  context.S = {user:'fondateur',_clotureData:{},_cycleSaveInProgress:false,_clotureOpen:true};
  context.CYCLE = {initialized:true,dateDebut:'2026-09-01',numCycle:2};
  context.MODAL = {open:false,data:{}};
  context._openCycleInitModal = () => { context.MODAL.open=true; context.S._clotureOpen=false; };
  context.r = () => {};
  const initialCycle = JSON.stringify(context.CYCLE);
  context._ouvrirModalInit();
  assert.equal(context.MODAL.open,false,'Empty receipt must block the next form');
  assert.ok(context.S._clotureError);
  context.saveCycle();
  assert.equal(JSON.stringify(context.CYCLE),initialCycle,'Empty closure must not reset the cycle');
  for (const invalid of ['', ' ', '-1', 'NaN', 'Infinity']) {
    assert.ok(context._cycleClosureValidationError({recetteVente:invalid}));
  }
  for (const valid of ['0',0,'1400000']) {
    assert.equal(context._cycleClosureValidationError({recetteVente:valid}),'');
  }
  assert.equal(context._hasConfirmedCycleRevenue({recetteVente:0,recetteVenteConfirmee:true}),true);
  assert.equal(context._hasConfirmedCycleRevenue({recetteVente:0}),false,'Keep legacy unconfirmed zero distinct from a new explicit zero');
  assert.equal(context._hasConfirmedCycleRevenue({recetteVente:1400000}),true);
  context.S._clotureData = {recetteVente:'0'};
  context._ouvrirModalInit();
  assert.equal(context.MODAL.open,true,'Explicit zero must allow preparation of the next cycle');
  assert.equal(JSON.stringify(context.CYCLE),initialCycle);
  context.S._clotureData = null;
  saved._cycleClosureDraft = {dateDebut:'2026-08-01',numCycle:1,data:{recetteVente:'100'}};
  assert.equal(context._cycleClosureData().recetteVente,undefined,'An older cycle draft must not supply the receipt');
  saved._cycleClosureDraft = {dateDebut:'2026-09-01',numCycle:2,data:{recetteVente:'0'}};
  assert.equal(context._cycleClosureData().recetteVente,'0');
  context.MODAL.open = false;
  context.S.user = 'gerant';
  context._ouvrirModalInit();
  assert.equal(context.MODAL.open,false,'The field manager cannot initialize a cycle');

  context.S.user = 'fondateur';
  context.CYCLE.stockLines = [{type:'Ripas',kg:200}];
  context.CYCLE.alimentTypes = ['Ripas'];
  context.CYCLE.betes = [{id:'C2-001'}];
  context.closeSB = () => {};
  context.rebuildAlimList = () => {};
  context.setTimeout = () => {};
  context.document = {getElementById:() => ({value:'100'})};
  let syncs = 0;
  context._syncConfigApp = async () => { syncs++; return {ok:true}; };
  const oldCycle = JSON.stringify(context.CYCLE);
  openDraft();
  assert.equal(context.MODAL.data.stockLines.length,0,'The new cycle starts with a fresh inventory');
  context.MODAL.data.stockLines.push({type:'Ripas',kg:20});
  context.MODAL.data._msi = 'Maïs pilé';
  context.addModalStock();
  context.removeModalStock(0);
  assert.equal(JSON.stringify(context.CYCLE),oldCycle,'Draft stock changes must not mutate the active cycle');
  assert.equal(context.MODAL.data.stockLines[0].type,'Maïs pilé');
  assert.equal(syncs,0,'Draft stock changes must not synchronize before confirmation');
}

function checkFiche() {
  const complete = {nb:'2',nourris:'OUI',eau:'OUI',enclos:'OUI',incident:'NON'};
  assert.equal(context._ficheValidationError(complete),'');
  for (const field of ['nb','nourris','eau','enclos','incident']) {
    assert.ok(context._ficheValidationError({...complete,[field]:''}),field+' must be answered');
  }
  assert.equal(context._ficheValidationError({...complete,nourris:'NON',incident:'OUI'}),'');
}

async function checkFieldBounds() {
  context.CYCLE = {dateDebut:'2026-10-01',nbBetes:2,poidsDepart:270,alimentTypes:['Ripas'],betes:[
    {id:'B01',dateIntro:'2026-10-01',poidsEntree:270},
    {id:'B02',dateIntro:'2026-10-10',poidsEntree:280}
  ]};
  context.LIVE = {beteIds:['B01','B02'],deceased:[],sold:[]};
  context.todayISO = () => '2026-10-27';
  const valid = {id:'B01',poids:'280',date:'2026-10-11'};
  assert.equal(context._peseeValidationError(valid),'');
  for (const weight of ['', '0', '-10', 'NaN', 'Infinity']) {
    assert.ok(context._peseeValidationError({...valid,poids:weight}));
  }
  assert.ok(context._peseeValidationError({...valid,date:'2027-01-01'}));
  assert.ok(context._peseeValidationError({...valid,date:'2026-09-30'}));
  assert.ok(context._peseeValidationError({...valid,id:'B02',date:'2026-10-05'}));
  context.LIVE.sold=['B01'];
  assert.ok(context._peseeValidationError(valid));
  context.LIVE.sold=[];
  const health={id:'B01',date:'2026-10-11',sym:'Observation',cout:'0',dec:'NON'};
  assert.equal(context._santeValidationError(health),'');
  for (const invalid of [{dec:''},{cout:'-1'},{date:'2027-01-01'},{date:'2026-09-01'},{sym:' '},{id:'missing'}]) {
    assert.ok(context._santeValidationError({...health,...invalid}));
  }
  assert.equal(context._santeValidationError({...health,dec:'OUI'}),'');
  context.S = {user:'fondateur',fst:{stockInput:'Ripas',mvts:[]}};
  context._feedCanonicalType = value => value;
  const input = {value:''};
  context.document = {getElementById:id=>id==='stk-kg-inp'?input:null};
  context.rebuildAlimList=()=>{};
  for (const value of ['', ' ', '-1', 'NaN', 'Infinity']) {
    input.value=value;
    context.addStockLigne('corriger');
    assert.equal(context.S.fst.mvts.length,0);
  }
  input.value='0';
  context.addStockLigne('ajouter');
  assert.equal(context.S.fst.mvts.length,0);
  context.S.fst.stockInput='Ripas';
  context.addStockLigne('corriger');
  assert.equal(context.S.fst.mvts.length,1);
  assert.equal(context.S.fst.mvts[0].kg,0);
  const sop={date:'2026-10-27',net:'OUI',des:'NON',rat:'OUI',eau:'OUI',stk:'OUI',san:'OUI'};
  assert.equal(context._sopValidationError(sop),'');
  for (const field of ['net','des','rat','eau','stk','san']) assert.ok(context._sopValidationError({...sop,[field]:''}));
  assert.ok(context._sopValidationError({...sop,date:'2027-01-01'}));
  context.S={user:'gerant'};
  assert.equal(context._bilanValidationError({nb:2,stk:'',sem:'2'}),'','Gerant may submit a weekly report without entering stock');
  assert.match(context._bilanValidationError({nb:2,stk:'3.5',sem:'2'}),/ne peut pas être modifié/,'Gerant cannot enter stock in the weekly report');
  context.S={user:'gerant',fst:{stockInput:'Ripas',stockKg:'15',mvts:[]}};
  context.r=()=>{};
  assert.equal((await context.doSubmit('stock')).ok,false,'Gérant direct stock submission must be refused');
  assert.equal(context.S.fst.mvts.length,0);
  context.addStockLigne('corriger');
  assert.equal(context.S.fst.mvts.length,0,'Gérant direct addStockLigne call must not change stock');
  context.S={user:'fondateur'};
  assert.equal(context._bilanValidationError({nb:0,stk:0,sem:'2',nou:'',inc:'',poi:''}),'');
  for (const summary of [{nb:'',stk:'0',sem:'2'},{nb:'1',stk:'-1',sem:'2'},{nb:'1',stk:'0',sem:'0'}]) assert.ok(context._bilanValidationError(summary));
  context.calcSemaine=()=>4;
  context.CYCLE._lastBilanSem='4';
  context.HISTORY=[{type:'bilan',date:'27/10/2026',_sem:'2'}];
  context.today=()=>'27/10/2026';
  assert.equal(context.bilanDejaFaitCetteSemaine('2'),true);
  assert.equal(context.bilanDejaFaitCetteSemaine('3'),false);
  assert.equal(context.yn('','nou','fb').includes('Requis'),false);
  assert.equal(context.yn('','nourris','fi').includes('Requis'),true);
  return checkTypedWeighing();
}

async function checkTypedWeighing() {
  const previous={
    cycle:context.CYCLE,live:context.LIVE,todayISO:context.todayISO,nowDakar:context._nowDakar,
    sid:context.SID,user:context.S,mock:context.MOCK,spark:context.SPARK,offline:context._offlineWrites,ui:context.WEIGHING_UI,appendRow:context.appendRow,
    loadHistory:context.loadTypedWeighingHistory,readShared:context._readSharedRows,render:context.r,
    readSheet:context.readSheet,batchUpdate:context.sheetsProxyBatchUpdateSpreadsheet,
    sheetsProxy:context.sheetsProxy,ready:context._typedWeighingSheetReady,
    tableRanges:context.TABLE_RANGES,replay:context._replayOfflineWrite,
    ensure:context.ensureTypedWeighingSheet,rowMatches:context._rowMatchesWrite,
    removeOffline:context._removeOfflineWrite,clearReadCache:context._clearSheetReadCache,
    columnName:context._columnName
  };
  const writes=[];
  try {
    context.CYCLE={dateDebut:'2026-10-01',nbBetes:1,poidsDepart:270,betes:[
      {id:'B01',dateIntro:'2026-10-01',poidsEntree:270,race:'Gobra'}
    ]};
    context.LIVE={beteIds:['B01'],deceased:[],sold:[],loaded:false};
    context.todayISO=()=> '2026-10-27';
    context._nowDakar=()=>({hour:12,minute:0});

    const balance={id:'B01',date:'2026-10-12',time:'11:59',weight:'280'};
    assert.equal(context._balanceWeighingValidationError(balance),'');
    for (const weight of ['', '0', '-1', 'NaN', 'Infinity']) {
      assert.ok(context._balanceWeighingValidationError({...balance,weight}));
    }
    assert.ok(context._balanceWeighingValidationError({...balance,time:'12:01',date:'2026-10-27'}));
    assert.ok(context._balanceWeighingValidationError({...balance,id:'missing'}));
    assert.equal(context._tapeEstimateValidationError({id:'B01',date:'2026-10-12',tp:'150',length:'120'}),'');
    assert.equal(context._tapeEstimateValidationError({id:'B01',date:'2026-10-12',tp:'100',length:'108.4'}),'');
    assert.equal(context._tapeEstimateValidationError({id:'B01',date:'2026-10-12',tp:'200',length:'271'}),'');
    assert.ok(context._tapeEstimateValidationError({id:'B01',date:'2026-10-12',tp:'100',length:'108.3'}));
    assert.ok(context._tapeEstimateValidationError({id:'B01',date:'2026-10-12',tp:'200',length:'271.1'}));
    for (const tp of ['', '0', '-1', '69.9', '300.1', 'NaN']) {
      assert.ok(context._tapeEstimateValidationError({id:'B01',date:'2026-10-12',tp:tp,length:'120'}));
    }
    for (const length of ['69.9','300.1']) {
      assert.ok(context._tapeEstimateValidationError({id:'B01',date:'2026-10-12',tp:'150',length:length}));
    }

    const comparable=[
      {id:'B01',date:'11/10/2026',time:'10:00',type:'RÉELLE',weight:280,cycleStart:'2026-10-01'},
      {id:'B01',date:'12/10/2026',time:'10:00',type:'RÉELLE',weight:291,cycleStart:'2026-10-01'},
      {id:'B01',date:'11/10/2026',time:'',type:'ESTIMÉE',weight:250,cycleStart:'2026-10-01'},
      {id:'B01',date:'13/10/2026',time:'',type:'ESTIMÉE',weight:270,cycleStart:'2026-10-01'},
      {id:'B01',date:'10/10/2026',type:'INCONNUE',weight:275,cycleStart:''}
    ];
    assert.equal(context._typedWeighingGain(comparable[1],comparable),11);
    assert.equal(context._typedWeighingGain(comparable[3],comparable),20);
    assert.equal(context._typedWeighingGain(comparable[4],comparable),null);

    context.SID={gerant:'SIM-G',fondateur:'SIM-F'};
    context.SID={gerant:'SIM-G',fondateur:'SIM-F'};
    context.S={user:'gerant'};
    context.MOCK={gmq:0,betes:1};
    context.SPARK={gmq:[]};
    context.r=()=>{};
    context._readSharedRows=async range=>({confirmed:true,rows:range.indexOf('Pesees!')===0?[]:writes.filter(write=>write.range==='Pesees_Suivi!A:I').map(write=>write.values)});
    context.loadTypedWeighingHistory=()=>Promise.resolve([]);
    context.appendRow=async(sid,range,values)=>{writes.push({sid:sid,range:range,values:JSON.parse(JSON.stringify(values))});return{ok:true};};
    context.WEIGHING_UI={
      mode:'balance',saving:false,error:'',message:'',
      balance:{id:'B01',date:'2026-10-12',time:'11:59',weight:'280',observation:'Balance fictive'},
      tape:{id:'B01',date:'2026-10-13',tp:'150',length:'120',observation:'Ruban fictif',result:null},
      history:{id:'',loading:false,error:'',records:[],requestId:0}
    };
    assert.equal((await context.saveBalanceWeighing()).ok,true);
    context.WEIGHING_UI.mode='tape';
    assert.equal((await context.saveTapeEstimate()).ok,true);
    assert.equal(writes.length,4,'each typed row is mirrored to Gérant and Fondateur');
    assert.ok(writes.every(write=>write.range==='Pesees_Suivi!A:I'));
    assert.deepEqual(writes.slice(0,2).map(write=>write.values[3]),['RÉELLE','RÉELLE']);
    assert.deepEqual(writes.slice(2).map(write=>write.values[3]),['ESTIMÉE','ESTIMÉE']);
    assert.equal(writes[2].values[4],249,'tape estimates are saved rounded to the displayed kilogram');
    assert.equal(writes[3].values[4],249,'the mirrored tape estimate uses the same rounded weight');
    assert.equal(context.LIVE.pesees.length,2,'measured and tape records both enter the shared GMQ series');
    assert.ok(context.LIVE.pesees.some(function(reading){return reading.method==='ESTIMÉE';}));
    assert.equal(context.MOCK.gmq,context._gmqSummary(context.LIVE.pesees).value);
    assert.equal(context.MOCK.gmqIncludesTape,true);
    assert.equal(context._gmqLabel(),'GMQ mixte');
    context.LIVE.pesees=[{date:'13/10/2026',id:'B01',poids:290,method:'ESTIMÉE',gain:20,gmqDays:12,gmq:1.67}];
    context._refreshGmqFromPesees(context.LIVE.pesees);
    assert.equal(context._gmqLabel(),'GMQ estimé');
    context.LIVE.pesees.push({date:'12/10/2026',id:'B01',poids:280,method:'INCONNUE',gain:10,gmqDays:11,gmq:0.91});
    context._refreshGmqFromPesees(context.LIVE.pesees);
    assert.equal(context._gmqLabel(),'GMQ mixte');
    assert.equal(context._gmqLabel(),'GMQ mixte');
    context._offlineWrites=()=>[{range:'Pesees_Suivi!A:I',sid:'SIM-G',vals:writes[2].values}];
    context._readSharedRows=async()=>({confirmed:false,rows:null});
    await context.loadPesees();
    assert.equal(context.LIVE.pesees.length,2,'offline typed rows remain in the merged series without duplication');
    assert.equal(context.MOCK.gmq,1.67);
    assert.ok(html.includes("writeAll([SID.gerant,SID.fondateur],'Pesees!A:I'"),'The original weighing writer must remain intact');

    context.WEIGHING_UI={mode:'',saving:false,error:'',message:'',balance:{},tape:{},history:{id:'',loading:false,error:'',records:[],requestId:0}};
    context._readSharedRows=async range=>({confirmed:true,rows:range.indexOf('Pesees!')===0
      ? [['10/10/2026','B01','Gobra',275,'','','OK','','']]
      : [
        ['11/10/2026','10:00','B01','RÉELLE',280,'','','','2026-10-01'],
        ['12/10/2026','10:00','B01','RÉELLE',291,'','','','2026-10-01'],
        ['11/10/2026','','B01','ESTIMÉE',250,150,120,'','2026-10-01'],
        ['13/10/2026','','B01','ESTIMÉE',270,151,121,'','2026-10-01']
      ]});
    context.loadTypedWeighingHistory=previous.loadHistory;
    const history=await context.loadTypedWeighingHistory('B01');
    assert.deepEqual(JSON.parse(JSON.stringify(history.map(record=>record.type))),['INCONNUE','ESTIMÉE','RÉELLE','RÉELLE','ESTIMÉE']);
    assert.equal(history.filter(record=>record.type==='RÉELLE')[1].gain,11);
    assert.equal(history.filter(record=>record.type==='ESTIMÉE')[1].gain,20);
    assert.equal(history[0].gain,null);

    const sheetActions=[];
    context._typedWeighingSheetReady={};
    context.readSheet=async(sid,range)=>{sheetActions.push(['read',sid,range]);return[];};
    context.sheetsProxyBatchUpdateSpreadsheet=async(sid,requests)=>{sheetActions.push(['create',sid,requests[0].addSheet.properties.title]);return{ok:true};};
    context.sheetsProxy=async(action,sid,range,values)=>{sheetActions.push([action,sid,range,JSON.parse(JSON.stringify(values))]);return{ok:true};};
    assert.equal((await context.ensureTypedWeighingSheet('SIM-F')).ok,true);
    assert.equal((await context.ensureTypedWeighingSheet('SIM-F')).ok,true);
    assert.equal(sheetActions.filter(action=>action[0]==='create').length,1);
    assert.deepEqual(sheetActions.filter(action=>action[0]==='write')[0][3],['Date','Heure','Bete ID','Type','Poids kg','TP cm','LC cm','Observation','Cycle debut']);
    context._typedWeighingSheetReady={};
    context.readSheet=async()=>[['Existing incompatible header']];
    const refused=await context.ensureTypedWeighingSheet('SIM-F');
    assert.equal(refused.ok,false);
    assert.match(refused.err,/En-tête .* incompatible/);

    var ensureReplayCount=0;
    context.TABLE_RANGES={Pesees_Suivi:{start:4,end:500}};
    context.ensureTypedWeighingSheet=async()=>{ensureReplayCount++;return{ok:true};};
    context._rowMatchesWrite=()=>true;
    context._removeOfflineWrite=()=>{};
    context._clearSheetReadCache=()=>{};
    context._columnName=()=> 'I';
    context.sheetsProxy=async()=>({ok:true,values:[]});
    const replay=await context._replayOfflineWrite({
      id:'SIM-QUEUE',sid:'SIM-F',range:'Pesees_Suivi!A:I',targetLine:4,
      vals:['09/11/2026','','B01','ESTIMÉE',250,150,120,'','2026-10-01']
    });
    assert.equal(replay.ok,true);
    assert.equal(ensureReplayCount,1);
  } finally {
    context.CYCLE=previous.cycle;
    context.LIVE=previous.live;
    context.todayISO=previous.todayISO;
    context._nowDakar=previous.nowDakar;
    context.SID=previous.sid;
    context.S=previous.user;
    context.MOCK=previous.mock;
    context.SPARK=previous.spark;
    context._offlineWrites=previous.offline;
    context.WEIGHING_UI=previous.ui;
    context.appendRow=previous.appendRow;
    context.loadTypedWeighingHistory=previous.loadHistory;
    context._readSharedRows=previous.readShared;
    context.r=previous.render;
    context.readSheet=previous.readSheet;
    context.sheetsProxyBatchUpdateSpreadsheet=previous.batchUpdate;
    context.sheetsProxy=previous.sheetsProxy;
    context._typedWeighingSheetReady=previous.ready;
    context.TABLE_RANGES=previous.tableRanges;
    context._replayOfflineWrite=previous.replay;
    context.ensureTypedWeighingSheet=previous.ensure;
    context._rowMatchesWrite=previous.rowMatches;
    context._removeOfflineWrite=previous.removeOffline;
    context._clearSheetReadCache=previous.clearReadCache;
    context._columnName=previous.columnName;
  }
  return checkFeedPlanVersions();
}

async function checkFeedPlanVersions() {
  const previous={cycle:context.CYCLE,todayISO:context.todayISO,user:context.S,sync:context._syncConfigApp,render:context.r,editor:context.FEED_PLAN_EDITOR,m1:context.FEED_PLAN_MONTH_1,m2:context.FEED_PLAN_MONTH_2,feeds:context.FEED_PLAN_FEEDS,version:context.FEED_PLAN_VERSION};
  try {
    context.FEED_PLAN_MONTH_1=[{name:'Matin',items:[{type:'Ripas',kg:2},{type:'Maïs pilé',kg:1}]},{name:'Après-midi',roughage:true,items:[]},{name:'Soir',items:[{type:'Ripas',kg:2},{type:'Maïs pilé',kg:1}]}];
    context.FEED_PLAN_MONTH_2=[{name:'Matin',items:[{type:'Ripas',kg:2},{type:'Maïs pilé',kg:1},{type:'Koray',kg:2}]},{name:'Après-midi',roughage:true,items:[]},{name:'Soir',items:[{type:'Ripas',kg:1},{type:'Maïs pilé',kg:2},{type:'Koray',kg:1}]}];
    context.FEED_PLAN_FEEDS=['Ripas','Maïs pilé','Koray','Ruminant'];
    context.FEED_PLAN_VERSION='boan-meals-v1';
    context.CYCLE={dateDebut:'2026-11-01',nbBetes:2,feedPlanVersions:[]};
    context.todayISO=()=> '2026-11-14';
    context.FEED_PLAN_EDITOR={open:false,effectiveFrom:'',phases:{M1:{},'M2+':{}},error:'',saving:false};
    const defaultsMonth1=context._feedPlanForDate('2026-11-14');
    const defaultsMonth2=context._feedPlanForDate('2026-12-01');
    assert.deepEqual(JSON.parse(JSON.stringify(defaultsMonth1.perHead)),{'Ripas':4,'Maïs pilé':2,'Koray':0,'Ruminant':0});
    assert.equal(defaultsMonth1.totalPerHead,6);
    assert.equal(defaultsMonth2.totalPerHead,9);
    context.CYCLE.feedPlanVersions=[
      {id:'plan-2026-11-15',effectiveFrom:'2026-11-15',phases:{
        M1:{'Ripas':3,'Maïs pilé':2,'Koray':0,'Ruminant':1},
        'M2+':{'Ripas':4,'Maïs pilé':3,'Koray':2,'Ruminant':1}
      }},
      {id:'plan-2026-12-20',effectiveFrom:'2026-12-20',phases:{
        M1:{'Ripas':2,'Maïs pilé':2,'Koray':0,'Ruminant':1},
        'M2+':{'Ripas':3,'Maïs pilé':3,'Koray':2,'Ruminant':3}
      }}
    ];
    const before=context._feedPlanForDate('2026-11-14');
    const firstPhase=context._feedPlanForDate('2026-11-15');
    const secondPhase=context._feedPlanForDate('2026-12-15');
    const nextVersion=context._feedPlanForDate('2026-12-20');
    assert.equal(before.totalPerHead,6,'A future version must not change today’s legacy ration');
    assert.equal(firstPhase.totalPerHead,6);
    assert.equal(firstPhase.version,'plan-2026-11-15');
    assert.equal(firstPhase.dailyItems.length,1);
    assert.equal(firstPhase.dailyItems[0].type,'Ruminant');
    assert.equal(firstPhase.perHead.Ruminant,1);
    assert.equal(secondPhase.totalPerHead,10,'M2+ uses its configured daily quantities');
    assert.equal(secondPhase.month,2);
    assert.equal(nextVersion.version,'plan-2026-12-20');
    assert.equal(nextVersion.totalPerHead,11);

    context.S={user:'fondateur'};
    context.r=()=>{};
    context._syncConfigApp=async()=>({ok:true});
    context.openFeedPlanEditor();
    assert.equal(context.FEED_PLAN_EDITOR.effectiveFrom,'2026-11-15');
    assert.equal(context.FEED_PLAN_EDITOR.phases.M1.Ruminant,1,'Editor starts from the plan active on its effective date');
    assert.equal(context.FEED_PLAN_EDITOR.phases['M2+'].Ruminant,1,'Future plans do not seed earlier edits');
    context.FEED_PLAN_EDITOR.phases.M1.Ruminant='1';
    context.FEED_PLAN_EDITOR.phases['M2+'].Ruminant='1';
    assert.equal(await context.saveFeedPlanVersion().then(function(result){return result.ok;}),true);
    assert.equal(context.CYCLE.feedPlanVersions.length,3);
    assert.equal(context._feedPlanForDate('2026-11-14').totalPerHead,6);
    assert.equal(context._feedPlanForDate('2026-11-15').perHead.Ruminant,1);

    context.S={user:'gerant'};
    context.FEED_PLAN_EDITOR={open:true,saving:false,error:'',effectiveFrom:'2026-11-20',phases:{M1:{'Ripas':3},'M2+':{'Ripas':3}}};
    assert.equal((await context.saveFeedPlanVersion()).ok,false,'Gérant cannot publish a ration');
    assert.equal(context.CYCLE.feedPlanVersions.length,3);

    context.S={user:'fondateur'};
    context.FEED_PLAN_EDITOR={open:true,saving:false,error:'',effectiveFrom:'2026-11-20',phases:{M1:{'Ripas':3},'M2+':{'Ripas':3}}};
    context._syncConfigApp=async()=>({ok:false,err:'fixture failure'});
    const failed=await context.saveFeedPlanVersion();
    assert.equal(failed.ok,false);
    assert.equal(context.CYCLE.feedPlanVersions.length,3,'Failed sync rolls back the unpublished plan');
  } finally {
    context.CYCLE=previous.cycle;
    context.todayISO=previous.todayISO;
    context.S=previous.user;
    context._syncConfigApp=previous.sync;
    context.r=previous.render;
    context.FEED_PLAN_EDITOR=previous.editor;
    context.FEED_PLAN_MONTH_1=previous.m1;
    context.FEED_PLAN_MONTH_2=previous.m2;
    context.FEED_PLAN_FEEDS=previous.feeds;
    context.FEED_PLAN_VERSION=previous.version;
  }
}

async function checkSopRouting() {
  context._cycleSetupPending=()=>false;
  context.SID={fondateur:'SIM_F',gerant:'SIM_G'};
  context.haptic=()=>{};
  context.addHistory=()=>{};
  context.setStatusMsg=()=>{};
  context._syncConfigApp=async()=>({ok:true});
  context.loadLiveData=async()=>{};
  const checklist={date:'2026-10-27',net:'OUI',des:'NON',rat:'OUI',eau:'OUI',stk:'OUI',san:'OUI',prob:'',sopStep:0};
  for (const type of ['sante','pesee']) {
    const event={id:'SIM-SOP',type,label:'Acte fictif',note:'Note fictive',j:26};
    context._getSopProtocol=()=>[event];
    context.S={fs:{...checklist},fsa:{},sub:'sop'};
    context.appendRow=async()=>({ok:false,err:'Simulation failure'});
    await context.doSubmit('sop');
    assert.equal(context.S.sub,'sop','Failed checklist must not open the clinical form');
    context.appendRow=async()=>({ok:true});
    await context.doSubmit('sop');
    assert.equal(context.S.sub,type,'Confirmed checklist must open the selected clinical form');
    assert.equal(type==='sante'?context.S.fsa.sopId:context.S._sopCtx.sopId,event.id);
  }
}

function checkSopDashboardBoundary() {
  assert.equal(context._sopWithinInterval(13),true);
  assert.equal(context._sopWithinInterval(14),false);
  assert.equal(context._sopWithinInterval(15),false);
}

function checkDashboardFreshnessMarkers() {
  context.todayISO=()=> '2026-10-27';
  context.CYCLE={_lastStockDate:'27/10/2026',_lastPeseeDate:'27/10/2026'};
  context.HISTORY=[{type:'stock',date:'17/09/2026'},{type:'pesee',date:'17/09/2026'}];
  context.STOCK_MVTS=[];
  context.LIVE={pesees:[]};
  assert.equal(context._dashboardLatestDate('stock'),'27/10/2026');
  assert.equal(context._dashboardLatestDate('pesee'),'27/10/2026');
  assert.equal(context._dashboardDaysSince('pesee'),0);
  context.CYCLE._lastPeseeDate='';
  context.LIVE.pesees=[{date:'20/10/2026'}];
  assert.equal(context._dashboardLatestDate('pesee'),'20/10/2026');
  assert.equal(context._dashboardDaysSince('pesee'),7);
}

function checkDashboardStockKnowledge() {
  context.CYCLE={stockLines:[]};
  context.STOCK_MVTS=[];
  assert.equal(context._hasStockData(),false);
  context.STOCK_MVTS=[{type:'Ripas',mode:'corriger',kg:0}];
  assert.equal(context._hasStockData(),true);
  context.STOCK_MVTS=[];
  context.CYCLE.stockLines=[{type:'Ripas',kg:0}];
  assert.equal(context._hasStockData(),true);
}

function checkCommercialValidation() {
  context.todayISO=()=> '2026-10-27';
  context.CYCLE={dateDebut:'2026-10-01',betes:[{id:'B01'},{id:'B02'}]};
  context.LIVE={deceased:[],sold:[],beteIds:['B01','B02']};
  assert.equal(context._marketPriceValidationError({date:'2026-10-27',bas:'1800',moy:'2000',haut:'2200'}),'');
  assert.equal(context._marketPriceValidationError({date:'2026-10-27',bas:'1800',moy:'',haut:''}),'');
  for (const invalid of [{bas:'',moy:'',haut:''},{bas:'-1',moy:'2000'},{bas:'1900',moy:'1800'},{moy:'2000',haut:'1900'},{moy:'Infinity'},{date:'2026-10-28',moy:'2000'}]) assert.ok(context._marketPriceValidationError({date:'2026-10-27',...invalid}));
  assert.equal(context._feedPriceValidationError({date:'2026-10-27',type:'Ripas',prix:'270'}),'');
  for (const invalid of [{type:'',prix:'270'},{type:'Ripas',prix:'0'},{type:'Ripas',prix:'-1'},{type:'Ripas',prix:'NaN'},{type:'Ripas',prix:'270',date:'2026-10-28'}]) assert.ok(context._feedPriceValidationError({date:'2026-10-27',...invalid}));
  const sale={date:'2026-10-27',id:'B01',poids:'380',prixKg:'2000',acheteur:'Client'};
  assert.equal(context._saleValidationError(sale),'');
  for (const invalid of [{id:''},{id:'B99'},{poids:'-380'},{poids:'0'},{poids:'Infinity'},{prixKg:'-1'},{acheteur:' '},{date:'2026-10-28'},{date:'2026-09-30'}]) assert.ok(context._saleValidationError({...sale,...invalid}));
  context.LIVE.sold=['B01'];
  assert.ok(context._saleValidationError(sale));
}

function checkRgaProjectionConfidence() {
  assert.equal(context._projectionConfidenceLabel(-1,4),'🔴 Projection déficitaire');
  assert.equal(context._projectionConfidenceLabel(0,4),'🟡 Projection à l’équilibre');
  assert.equal(context._projectionConfidenceLabel(1,4),'🟢 Projection solide');
  assert.equal(context._projectionConfidenceLabel(1,2),'🟡 À surveiller');
}

function checkCycleResetClearsSubmissions() {
  const store={last_fiche:'2026-10-27'};
  const lsSet=context.lsSet;
  context.lsSet=(key,value)=>{store[key]=value;};
  context.CYCLE=Object.assign({},context.CYCLE,{_lastFicheDate:'27/10/2026',_lastBilanSem:'9',_lastSopDate:'27/10/2026',_lastStockDate:'x',_lastPeseeDate:'x',_lastIncDate:'x',_lastSanteDate:'x'});
  context.S=Object.assign({},context.S,{fi:{date:'2026-10-27',nb:'3',desc:'ancien'},fb:{sem:'9',msg:'ancien'},_sopInlineData:{a:1}});
  context._clearCycleActivityMarkers();
  context._resetCycleForms();
  context.lsSet=lsSet;
  for (const key of ['_lastFicheDate','_lastBilanSem','_lastSopDate','_lastStockDate','_lastPeseeDate','_lastIncDate','_lastSanteDate']) assert.equal(context.CYCLE[key],'');
  assert.equal(store.last_fiche,null);
  assert.equal(context.S.fi.desc,'');
  assert.equal(context.S.fi.nb,'');
  assert.equal(context.S.fb.sem,'');
  assert.equal(Object.keys(context.S._sopInlineData).length,0);
  const saveSource=html.slice(html.indexOf('function saveCycle('),html.indexOf('function saveCycle(')+12000);
  assert.ok(saveSource.indexOf('_clearCycleActivityMarkers()')>=0,'saveCycle must clear activity markers');
  assert.ok(saveSource.indexOf('_clearCycleActivityMarkers()')<saveSource.indexOf("lsSet('_cycleConfigPending'"),'Markers must be cleared before the pending config replays them to Config_App');
}

function checkSimulatorDefaults() {
  const saved={CYCLE:context.CYCLE,MOCK:context.MOCK,LIVE:context.LIVE,complete:context._feedPlanPricesComplete,cost:context._feedPlanCost};
  context.CYCLE={dateDebut:'2026-10-27',poidsDepart:270,poidsCible:400,gmqCible:1,budgetSante:60000,prixAlim:0,betes:[{poidsEntree:260},{poidsEntree:265}]};
  context.MOCK={gmq:0};
  context.LIVE={alimPrix:[]};
  context._feedPlanPricesComplete=()=>false;
  let d=context._simDefaultInputs(2,3);
  assert.equal(d.days,91);
  assert.equal(d.weight,Math.round(262.5+91));
  assert.equal(d.gmqReal,false);
  assert.equal(d.monthlyFeed,180000);
  assert.equal(d.feedPriced,false);
  assert.equal(d.vetPerHead,30000);
  assert.equal(d.guardMonthly,100000);
  assert.equal(d.purchaseFromRegistry,false);
  context.CYCLE.capital=1000000; context.CYCLE.nbBetes=2;
  assert.equal(context._simDefaultInputs(2,3).purchasePerHead,500000);
  context.CYCLE.betes=[{poidsEntree:260,prixAchat:420000},{poidsEntree:265,prixAchat:380000}];
  assert.equal(context._simDefaultInputs(2,3).purchasePerHead,400000,'Registry purchase prices replace capital ÷ heads');
  context.CYCLE.betes=[{poidsEntree:260,prixAchat:500000},{poidsEntree:265},{poidsEntree:270},{poidsEntree:275}];
  context.CYCLE.capital=1600000; context.CYCLE.nbBetes=4;
  d=context._simDefaultInputs(4,3);
  assert.equal(d.purchasePerHead,425000,'A missing animal price falls back to capital ÷ registered heads');
  assert.equal(d.purchasePricedHeads,1);
  assert.equal(d.purchaseEstimatedHeads,3);
  context.MOCK={gmq:1.6};
  context._feedPlanPricesComplete=()=>true;
  context._feedPlanCost=(start,days,heads)=>heads*days*1500;
  d=context._simDefaultInputs(2,3);
  assert.equal(d.weight,400,'Sale weight is capped at the target weight');
  assert.equal(d.capped,true);
  assert.equal(d.gmqReal,true);
  assert.equal(d.monthlyFeed,Math.round(2*91*1500/3));
  Object.assign(context,{CYCLE:saved.CYCLE,MOCK:saved.MOCK,LIVE:saved.LIVE,_feedPlanPricesComplete:saved.complete,_feedPlanCost:saved.cost});
}

function checkInsuranceAndMortality() {
  Object.assign(context,{CNAAS_RATE:0.10,CNAAS_SUBSIDY:0.50,CNAAS_FEES:5000});
  assert.equal(context._cnaasPremium(4,475000),100000,'CNAAS quote: 1 900 000 × 10 % − 50 % + 5 000');
  assert.equal(context._cnaasPremium(0,475000),0);
  assert.equal(context._mortalityRisk(2,3,708000,400000),18480);
  assert.equal(context._mortalityRisk(2,3,708000,0),42480);
  assert.equal(context._mortalityRisk(2,3,300000,400000),0,'Indemnity above sale value cannot create a gain');
  const fixed=1500000, price=context._breakEvenPrice(fixed,2,354,2,3,400000);
  const net=2*354*price*0.98-fixed-context._mortalityRisk(2,3,354*price,400000);
  assert.ok(net>=0&&net<2*354,'Break-even price cancels net profit including mortality risk');
  Object.assign(context,{CNAAS_FRANCHISE_LOCAL:0.20,CNAAS_FRANCHISE_EXOTIC_FIRST:0.20,CNAAS_FRANCHISE_EXOTIC_NEXT:0.60});
  assert.equal(context._isLocalRace('Gobra'),true);
  assert.equal(context._isLocalRace('Djakoré'),true);
  assert.equal(context._isLocalRace('Métisse Bouchra'),false);
  const savedCycle=context.CYCLE;
  context.CYCLE={race:'Gobra',betes:[{race:'Gobra'},{race:'Autre',raceCustom:'Métisse Bouchra'}]};
  assert.equal(context._herdExoticShare(),0.5);
  context.CYCLE=savedCycle;
  assert.equal(context._expectedIndemnityPerDeath(4,3,475000,0),380000,'Local breed: 20 % franchise');
  assert.equal(context._expectedIndemnityPerDeath(4,3,475000,1),380000,'First exotic claim: 20 % franchise');
  assert.equal(context._expectedIndemnityPerDeath(100,3,475000,1),Math.round(475000*(0.8+2*0.4)/3),'Exotic claims after the first: 60 % franchise');
  assert.equal(context._expectedIndemnityPerDeath(4,3,0,1),0,'No insured value, no indemnity');
}

function checkManualOffPlanConsumption() {
  const saved={CYCLE:context.CYCLE,todayISO:context.todayISO,plan:context._feedPlanForDate,m1:context.FEED_PLAN_MONTH_1,m2:context.FEED_PLAN_MONTH_2,status:context._feedStockStatus,iso:context._feedIso,canon:context._feedCanonicalType};
  for (const name of ['_feedStockStatus','_feedIso','_feedCanonicalType']) {
    const start=html.indexOf('function '+name+'(');
    let source='';
    for (const line of html.slice(start).split('\n')) { source+=line+'\n'; try { new vm.Script(source).runInContext(context); break; } catch {} }
  }
  context.CYCLE={dateDebut:'2026-10-25'};
  context.todayISO=()=> '2026-10-27';
  context.FEED_PLAN_MONTH_1=[{items:[{type:'Ripas',kg:2}]}];
  context.FEED_PLAN_MONTH_2=context.FEED_PLAN_MONTH_1;
  context._feedPlanForDate=()=>({perHead:{Ripas:2},totalPerHead:2});
  const status=context._feedStockStatus([
    {date:'25/10/2026',type:'Ripas',mode:'ajouter',kg:100},
    {date:'25/10/2026',type:'Ruminant',mode:'ajouter',kg:50},
    {date:'26/10/2026',type:'Ruminant',mode:'consommer',kg:8},
    {date:'26/10/2026',type:'Ripas',mode:'consommer',kg:30}
  ],1,'2026-10-27');
  const byType=Object.fromEntries(status.items.map(item=>[item.type,item]));
  assert.equal(byType.Ruminant.kg,42,'Off-plan feed is reduced by manual consumption');
  assert.equal(byType.Ruminant.consumed,8);
  assert.equal(byType.Ruminant.inPlan,false);
  assert.equal(byType.Ripas.kg,94,'Manual consumption of a planned feed is ignored (ration already deducted)');
  Object.assign(context,{CYCLE:saved.CYCLE,todayISO:saved.todayISO,_feedPlanForDate:saved.plan,FEED_PLAN_MONTH_1:saved.m1,FEED_PLAN_MONTH_2:saved.m2,_feedStockStatus:saved.status,_feedIso:saved.iso,_feedCanonicalType:saved.canon});
  assert.ok(/mode === 'ajouter' && S\.user !== 'fondateur'/.test(html),'Only the Founder records feed arrivals');
}

function checkTreasurySourceConsistency() {
  const simulated={dep:120000,veau:80000,trans:10000};
  const live=context._treasuryExpenseMetrics(1000000,0,990000,'kpi',simulated);
  assert.equal(live.hasRealTreso,true);
  assert.equal(live.expenses,10000);
  assert.equal(live.oneShotMismatch,true);
  assert.equal(live.recurringExpenses,null);
  const unchanged=context._treasuryExpenseMetrics(1000000,0,1000000,'kpi',simulated);
  assert.equal(unchanged.hasRealTreso,true);
  assert.equal(unchanged.expenses,0);
  assert.equal(unchanged.oneShotMismatch,true);
  const reconciled=context._treasuryExpenseMetrics(1000000,0,900000,'kpi',simulated);
  assert.equal(reconciled.oneShotMismatch,false);
  assert.equal(reconciled.recurringExpenses,10000);
  const surplus=context._treasuryExpenseMetrics(1000000,500000,1600000,'kpi',simulated);
  assert.equal(surplus.kpiSurplus,true);
  assert.equal(surplus.hasRealTreso,false);
  assert.equal(surplus.expenses,120000);
  const estimated=context._treasuryExpenseMetrics(1000000,0,880000,'sim',simulated);
  assert.equal(estimated.hasRealTreso,false);
  assert.equal(estimated.expenses,120000);
  assert.ok(html.includes('_depRecurrADate!==null'),'Dashboard must hide the daily burn rate when KPI one-shots are not reconciled');
  assert.ok(html.includes('burn rate masqué'),'Ledger must explain why the KPI burn rate is unavailable');
}

function checkTreasuryProjectionAccuracy() {
  const financial=vm.createContext({
    CYCLE:{dateDebut:'2026-10-08',nbBetes:4,dureeMois:3,capital:1600000,poidsCible:400,gmqCible:1,tauxMortMax:3,commission:2,prixAlim:0,simCharges:{},race:'Gobra',betes:[1,2,3,4].map(index=>({id:'C7-00'+index,race:'Gobra',prixAchat:400000}))},
    MOCK:{gmq:0},LIVE:{alimPrix:[{date:'2026-10-08',type:'Ripas',prix:150},{date:'2026-10-08',type:'Ruminant',prix:300}]},
    STOCK_MVTS:[{type:'Ruminant',mode:'consommer',date:'27/10/2026',kg:10}],
    HISTORY:[{type:'sante',date:'23/10/2026',cout:10000}],
    _simDefaultInputs:()=>({purchasePerHead:400000,vetPerHead:15000,guardMonthly:100000,waterMonthly:5000,weight:353}),
    _feedPlanPricesComplete:()=>true,
    _feedPlanCost:(start,days)=>Math.round(568400*days/91),
    _feedPlanTypes:()=>['Ripas','Maïs pilé','Koray'],
    _feedCanonicalType:value=>value,
    _feedCostFromMovements:rows=>rows.reduce((sum,row)=>sum+row.kg*(financial.LIVE.alimPrix.some(item=>item.type===row.type)?300:0),0),
    _feedPriceForType:type=>financial.LIVE.alimPrix.some(item=>item.type===type)?300:0,
    _feedActiveHeads:()=>4,
    _joursDepuisDebut:()=>21,
    _livePrixMax:()=>({moy:2000}),
    _cnaasPremium:()=>85000
  });
  for (const name of ['_mortalityRisk','_expectedIndemnityPerDeath','_isLocalRace','_herdExoticShare','_simManualFeedSummary','_calcDepSim','_simulatedCashBalance']) {
    const start=html.indexOf('function '+name+'(');
    assert.ok(start>=0,name+' must exist');
    let source='';
    for (const line of html.slice(start).split('\n')) { source+=line+'\n'; try { new vm.Script(source).runInContext(financial); break; } catch {} }
  }
  financial.CNAAS_FRANCHISE_LOCAL=0.2;
  financial.CNAAS_FRANCHISE_EXOTIC_FIRST=0.2;
  financial.CNAAS_FRANCHISE_EXOTIC_NEXT=0.6;
  const projection=financial._calcDepSim();
  assert.equal(projection.assur,85000);
  assert.equal(projection.riskTotal,46320,'Full-cycle mortality risk must match 4 × 3% × (706 000 − 320 000)');
  assert.equal(projection.risk,10689,'To-date mortality risk is prorated over 21 of 91 days');
  assert.equal(projection.vet,10000,'Recorded health spending replaces prorated health estimate');
  assert.equal(projection.alim,134169,'Manual Ruminant cost is included once alongside planned feed');
  assert.equal(projection.total,2805040,'Full-cycle total includes mortality risk and manual off-plan feed');
  assert.equal(projection.dep,1941933,'To-date expenses reconcile from one-shots and prorated costs');
  assert.equal(financial._simulatedCashBalance(1600000,500000,projection.dep),158067,'Sales remain credited in the simulated balance');
  assert.equal(financial._simulatedCashBalance(1600000,0,2000000),-400000,'Funding shortfall is not silently clamped to zero');
  financial.HISTORY=[];
  assert.equal(financial._calcDepSim().vet,13846,'Health cost stays estimated only until actual care is recorded');
  financial.STOCK_MVTS.push({type:'Ruminant',mode:'consommer',date:'27/10/2026',kg:10});
  financial.LIVE.alimPrix=financial.LIVE.alimPrix.filter(item=>item.type!=='Ruminant');
  const unpriced=financial._calcDepSim();
  assert.equal(unpriced.manualFeedUnpricedKg,20,'Unpriced manual feed is disclosed instead of counted as real-cost data');
  assert.equal(unpriced.useRealAlim,false);
  financial.LIVE.alimPrix.push({date:'2026-10-08',type:'Ruminant',prix:300});
  financial.CYCLE.simCharges={smdo:20000,sterrain:30000,sgestion:10000,smat:50000,sprospect:20000,sfoirail:10000};
  const withExtras=financial._calcDepSim();
  assert.equal(withExtras.mat,50000);
  assert.equal(withExtras.prospect,20000);
  assert.equal(withExtras.foirail,10000);
  assert.ok(withExtras.mdo>0&&withExtras.terrain>0&&withExtras.gestion>0&&withExtras.eau>0,'Monthly supplementary charges enter the cash forecast');
  assert.equal(withExtras.total,3077190,'One-shot, monthly extras and both manual feed entries enter the full-cycle cost');
  assert.ok(html.includes('_simulatedCashBalance(CYCLE.capital,_salesForSim,_simFallback.dep)'),'Fallback balance must retain cycle sales');
}
function checkSidebarNavigation() {
  let renders=0;
  const sidebar={innerHTML:''};
  const navigation=vm.createContext({SB:{tab:'today',open:true},Date:Date,
    document:{querySelector:()=>sidebar},buildSidebar:()=>{renders++;return 'sidebar';},r:()=>{throw new Error('sidebar should not rerender the page');}});
  const start=html.indexOf('function sbSetTab(');
  let source='';
  let script;
  for (const line of html.slice(start).split('\n')) {
    source+=line+'\n';
    try { script=new vm.Script(source); break; } catch {}
  }
  assert.ok(script,'sidebar navigation function must parse');
  script.runInContext(navigation);
  navigation.sbSetTab('week');
  assert.equal(navigation.SB.tab,'week','sidebar selection changes synchronously');
  navigation.sbSetTab('month');
  navigation.sbSetTab('today');
  assert.equal(navigation.SB.tab,'today','rapid selections keep the latest tab');
  assert.equal(renders,3,'each change renders the sidebar only once');
  navigation.sbSetTab('today');
  assert.equal(renders,3,'selecting the active tab does not rerender');
  const dateHelpers=html.slice(html.indexOf('var _dakarDateFormatter = null;'),html.indexOf('function isoToFr('));
  let formatters=0;
  const dates=vm.createContext({Date:Date,Intl:{DateTimeFormat:function(locale,options){
    formatters++;
    return new Intl.DateTimeFormat(locale,options);
  }}});
  new vm.Script(dateHelpers).runInContext(dates);
  const first=dates._nowDakar();
  assert.equal(dates.nowJour(),first.weekday);
  dates.today();
  dates.todayISO();
  assert.equal(formatters,1,'Dakar formatter is reused across renders');
  const fallback=vm.createContext({Date:Date,Intl:{DateTimeFormat:function(){throw new Error('unsupported');}}});
  new vm.Script(dateHelpers).runInContext(fallback);
  assert.equal(fallback.nowJour(),new Date().getUTCDay(),'Dakar date falls back to UTC');
}
function checkSidebarIndicators() {
  checkSidebarNavigation();
  for (const [age,cycleAge,expected] of [[13,56,'il y a 13j ✓'],[18,56,'il y a 18j ✓'],[19,56,'dans 2j ⚠'],[21,56,'aujourd’hui ⚠'],[22,56,'retard 1j ✗'],[999,5,'dans 16j ✓']]) {
    const status=context._sidebarPeseeStatus(age,21,cycleAge);
    assert.equal(status.label,expected);
    assert.equal(status.ok,age<19||(age===999&&cycleAge<18));
    assert.equal(status.warn,(age===19||age===21)||(age===999&&cycleAge>=18&&cycleAge<=21));
  }
  assert.equal(context._sidebarStockStatus(0,false),'inconnu ✗');
  assert.equal(context._sidebarStockStatus(0,true),'0 sem. ✗');
  assert.equal(context._sidebarStockStatus(5.6,true),'5.6 sem. ✓');
  assert.equal(context._sidebarStockStatus(3.9,true),'3.9 sem. ⚠');
  assert.equal(context._sidebarStockStatus(1.9,true),'1.9 sem. ✗');
  checkDashboardStockSummary();
}

function checkDashboardStockSummary() {
  context.todayISO=()=> '2026-10-27';
  context.CYCLE={stockLines:[]};
  context.STOCK_MVTS=[];
  context._feedMovementSummary=()=>({ajouts:{Ripas:20,'Maïs pilé':30}});
  context._feedPlanForDate=()=>({perHead:{Ripas:2,'Maïs pilé':1}});
  const summary=context._dashboardStockSummary({heads:3,items:[
    {type:'Ripas',kg:94,consumed:6,inventoryKg:100,inventoryDate:'2026-10-27',days:15,runout:'2026-11-12',inPlan:true},
    {type:'Maïs pilé',kg:47,consumed:3,inventoryKg:50,inventoryDate:'2026-10-27',days:15,runout:'2026-11-12',inPlan:true}
  ]});
  assert.equal(summary[0].perDay,6);
  assert.equal(summary[0].remaining,94);
  assert.equal(summary[0].consumed,6);
  assert.equal(summary[0].added,20);
  assert.equal(summary[0].reference,'Inventaire');
  assert.equal(summary[1].perDay,3);
  assert.equal(summary[1].added,30);
  context.CYCLE.stockLines=[{type:'Ripas',kg:80}];
  const initial=context._dashboardStockSummary({heads:3,items:[{type:'Ripas',kg:74,consumed:6,inventoryKg:null,inventoryDate:null,days:15,runout:'2026-11-12',inPlan:true}]});
  assert.equal(initial[0].reference,'Stock initial');
  assert.equal(initial[0].consumedSince,'depuis début cycle');
}

function checkKpiPdfUsesDashboardStockRows() {
  const drawn=[];
  const doc={
    internal:{getNumberOfPages:()=>1},
    setFillColor:()=>{},rect:()=>{},setTextColor:()=>{},setFontSize:()=>{},setFont:()=>{},
    text:value=>drawn.push(String(value)),addPage:()=>{},setPage:()=>{},save:()=>{}
  };
  const status={heads:3,items:[
    {type:'Ripas',kg:94.2,consumed:6.5,inventoryKg:100.5,inventoryDate:'2026-10-27',days:15,runout:'2026-11-12',inPlan:true},
    {type:'Ruminant',kg:25.7,consumed:5.2,inventoryKg:null,inventoryDate:null,days:null,runout:null,inPlan:false}
  ]};
  context.CYCLE={dateDebut:'2026-10-01',numCycle:7,nbBetes:3,betes:[],race:'Gobra',foirail:'Thies',poidsDepart:270,dureeMois:8,capital:1000000,objectifPrix:2000,gmqCible:1,gmqWarn:0.8,tauxMortMax:3,commission:2,stockLines:[{type:'Ruminant',kg:30.9}]};
  context.MOCK={betes:3,gmq:1.1,treso:800000};
  context.LIVE={sold:[],deceased:[]};
  context.STOCK_MVTS=[
    {type:'Ripas',mode:'ajouter',kg:20.4},
    {type:'Ruminant',mode:'ajouter',kg:30.8},
    {type:'Ruminant',mode:'consommer',kg:5.2}
  ];
  context.todayISO=()=> '2026-10-27';
  context._feedPlanForDate=()=>({totalPerHead:2.1,perHead:{Ripas:2.1}});
  context._feedMovementSummary=()=>({ajouts:{Ripas:20.4,Ruminant:30.8}});
  context._feedStockStatus=()=>status;
  context._feedStockSource=()=>[];
  context._feedActiveHeads=()=>3;
  context._hasStockData=()=>true;
  context._feedPlanSummary=()=> '2 kg Ripas';
  context._nowDakar=()=>({day:29,month:10,year:2026});
  context.calcSemaine=()=>5;
  context.calcStockLocal=()=>5;
  context._gmqLabel=()=> 'GMQ moyen';
  context.isoToFr=date=>date==='2026-11-12'?'12/11/2026':'27/10/2026';
  context.fmt=value=>String(Math.round(Number(value)||0));
  context.S={msg:''};
  context.r=()=>{};
  context.window=context;
  context.jspdf={jsPDF:function(){return doc;}};

  const rows=context._dashboardStockSummary(status);
  assert.equal(rows[0].added,20.4);
  assert.equal(rows[1].added,30.8);
  context.exportKpiPDF();
  const pdfText=drawn.join(' | ');
  assert.ok(pdfText.includes('Synthese Stock du Cycle'));
  var kgLabel=value=>String(Math.round((Number(value)||0)*10)/10).replace(/\.0$/,'');
  rows.forEach(function(item){
    var coverage=!item.inPlan?'Hors ration':item.days===null?'>365 j':item.days+' j'+(item.runout?' · rupture '+context.isoToFr(item.runout):'');
    var reference=item.inventoryDate
      ? '100.5 kg · '+context.isoToFr(item.inventoryDate)
      : item.reference==='Stock initial'?'Initial : 30.9 kg':'—';
    [item.type,kgLabel(item.remaining)+' kg',coverage,'-'+kgLabel(item.consumed)+' kg',kgLabel(item.perDay)+' kg/j',reference,'+'+kgLabel(item.added)+' kg']
      .forEach(function(value){assert.ok(pdfText.includes(value),'KPI PDF must include Dashboard stock value: '+value);});
  });
  var totalRemaining=rows.reduce(function(sum,item){return sum+(Number(item.remaining)||0);},0);
  var totalConsumed=rows.reduce(function(sum,item){return sum+(Number(item.consumed)||0);},0);
  var totalPerDay=rows.reduce(function(sum,item){return sum+(Number(item.perDay)||0);},0);
  var totalAdded=rows.reduce(function(sum,item){return sum+(Number(item.added)||0);},0);
  ['TOTAL',kgLabel(totalRemaining)+' kg','-'+kgLabel(totalConsumed)+' kg',kgLabel(totalPerDay)+' kg/j','+'+kgLabel(totalAdded)+' kg']
    .forEach(function(value){assert.ok(pdfText.includes(value),'KPI PDF total must match Dashboard stock total: '+value);});
}

function checkGerantKeepsAliments() {
  context.S={user:'gerant'};
  assert.ok(context.getSaisieSubtabs().some(function(tab){return tab[0]==='stock';}));
}

function checkSwipeIgnoresHorizontalScroller() {
  const listeners={};
  const wrap={addEventListener:(name,handler)=>{listeners[name]=handler;}};
  const scroller={overflowX:'auto',scrollWidth:700,clientWidth:400,parentElement:wrap};
  const cell={overflowX:'visible',scrollWidth:100,clientWidth:100,parentElement:scroller};
  const outside={overflowX:'visible',scrollWidth:100,clientWidth:100,parentElement:wrap};
  const swipes=[];
  context.S={user:'fondateur',tab:'dashboard'};
  context.USERS={fondateur:{tabs:['dashboard','saisie','livrables','marche','rapports']}};
  context.SWIPE={active:false,dir:0,x0:0,y0:0};
  context.document={getElementById:id=>id==='tab-wrap'?wrap:null};
  context.window=context;
  context.getComputedStyle=element=>({overflowX:element.overflowX||'visible'});
  context._initScrollHide=()=>{};
  context.chTabSwipe=(tab,direction)=>swipes.push({tab,direction});
  context.initSwipe();
  listeners.touchstart({target:cell,touches:[{clientX:300,clientY:100}]});
  listeners.touchend({changedTouches:[{clientX:180,clientY:104}]});
  assert.equal(swipes.length,0,'Horizontal table scrolling must not swipe the app tab');
  listeners.touchstart({target:outside,touches:[{clientX:300,clientY:100}]});
  listeners.touchend({changedTouches:[{clientX:180,clientY:104}]});
  assert.deepEqual(swipes,[{tab:'saisie',direction:'left'}],'Horizontal swipe outside a scroller must still change tabs');
}

function checkLivrablesBeteEmptyState() {
  context.S = {user:'fondateur',sub:'betes',selectedBete:null};
  context.CYCLE = {numCycle:7,dateDebut:'2026-10-01',nbBetes:0,betes:[],poidsDepart:270,dureeMois:8,capital:0,objectifPrix:2000,poidsCible:400,poidsVenteMin:340,gmqCible:1,gmqWarn:0.8};
  context.LIVE = {loaded:true,beteIds:[],pesees:[],sold:[],deceased:[]};
  context.MOCK = {betes:0,gmq:0};
  context.STOCK_MVTS = [];
  context.calcSemaine = () => 1;
  context._gmqSummary = () => ({value:0});
  context.fmt = value => String(Math.round(Number(value)||0));

  const liveEmpty = context.viewLiv();
  assert.ok(liveEmpty.includes('Aucune bête active enregistrée pour ce cycle.'));
  for (const id of ['C1-001','C1-002','C1-003','C1-004']) {
    assert.ok(!liveEmpty.includes(id),'Confirmed empty herd must not show demo ID '+id);
  }

  context.LIVE.beteIds = ['SIM-B01'];
  context.MOCK.betes = 1;
  const livePopulated = context.viewLiv();
  assert.ok(livePopulated.includes('SIM-B01'));
  assert.ok(!livePopulated.includes('C1-001'),'Loaded live herd must not show demo IDs');

  context.LIVE.loaded = false;
  context.LIVE.beteIds = [];
  const loading = context.viewLiv();
  assert.ok(loading.includes('C1-001'),'Keep demo fallback while live data is not loaded');
}

function checkFounderSheetsAccess() {
  const knownMatch=sheetsApi.match(/var KNOWN_SHEETS = \[([\s\S]*?)\];/);
  const rolesMatch=sheetsApi.match(/var ROLE_WRITABLE_SHEETS = \{([\s\S]*?)\n\};/);
  assert.ok(knownMatch,'Sheets allowlist must exist');
  assert.ok(rolesMatch,'Sheets write-role map must exist');
  const known=new Set(Array.from(knownMatch[1].matchAll(/'([^']+)'/g),match=>match[1]));
  const roleBlock=rolesMatch[1];
  const roleSheets=function(role){
    const match=roleBlock.match(new RegExp(role+": \\[([^\\]]*)\\]"));
    return new Set(match?Array.from(match[1].matchAll(/'([^']+)'/g),item=>item[1]):[]);
  };
  const rga=roleSheets('rga');
  const commerciale=roleSheets('fallou');
  for (const sheet of ['Contacts_Refs','Ventes_CNAAS']) assert.ok(known.has(sheet),sheet+' must be readable by the Founder');
  assert.ok(rga.has('Contacts_Refs'),'RGA contact editing must be authorized');
  assert.ok(rga.has('Ventes_CNAAS'),'RGA CNAAS task updates must be authorized');
  assert.ok(commerciale.has('Ventes_CNAAS'),'Commerciale must be able to create a CNAAS task after a sale');
}

function checkSheetsAuthorization() {
  const start=sheetsApi.indexOf('var KNOWN_SHEETS =');
  const end=sheetsApi.length;
  assert.ok(start>=0&&end>start,'Sheets authorization policy must exist');
  const policy=vm.createContext({
    process:{env:{SID_FONDATEUR:'F',SID_GERANT:'G',SID_RGA:'R',SID_FALLOU:'C'}},
    columnNumber:letters=>letters.split('').reduce((number,letter)=>number*26+letter.charCodeAt(0)-64,0)
  });
  new vm.Script(sheetsApi.slice(start,end)).runInContext(policy);
  const authorize=(role,sid,range,action,extra)=>policy.authorizeSheetsAccess({role:role},sid,range,action,extra||{});
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4:H200','read').ok,true);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','13:30','SIM-B01','RÉELLE',290,'','','Simulation','2026-10-01']}).ok,true);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4:H200','write',{values:['bad range']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','','SIM-B01','RÉELLE',290,'','','','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','13:30','SIM-B01','RÉELLE',0,'','','','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','','SIM-B01','ESTIMÉE',290,'',120,'','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','','SIM-B01','INCONNUE',290,150,120,'','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A1','write',{values:['Date','Heure','Bete ID','Type','Poids kg','TP cm','LC cm','Observation','Cycle debut']}).ok,true);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A1','write',{values:['arbitrary header']}).ok,false);
  assert.equal(authorize('commerciale','F','Pesees_Suivi!A4:I500','read').ok,true,'Commerciale can read the typed weights needed for shared GMQ');
  assert.equal(authorize('commerciale','F','Pesees_Suivi!A4','append',{values:['09/11/2026','13:30','SIM-B01','ESTIMÉE',290,150,120,'Simulation','2026-10-01']}).ok,false);
  assert.equal(authorize('commerciale','F','Pesees_Suivi!A4','append',{values:['09/11/2026','13:30','SIM-B01','ESTIMÉE',290,150,120,'Simulation','2026-10-01']}).ok,false);
  assert.equal(authorize('fondateur','F','KPI_Mensuels!A4:K50','read').ok,true);
  assert.equal(authorize('fondateur','F','Config_Passwords!A:D','read').ok,false);
  assert.equal(authorize('fondateur','F','Config_Passwords!A:D','append').ok,false);
  assert.equal(authorize('rga','F','Contacts_Refs!A4:N500','read').ok,true);
  assert.equal(authorize('gerant','F','Contacts_Refs!A4:N500','read').ok,false);
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4:K50','read').ok,false);
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4:A50','read').ok,true,'Gérant may read only KPI event/date keys needed for append');
  assert.equal(authorize('gerant','F','KPI_Hebdo!A4:A50','read').ok,true,'Gérant may read weekly KPI keys needed for append');
  assert.equal(authorize('gerant','F','KPI_Hebdo!A4:J50','read').ok,false,'Gérant must not read KPI amounts');
  assert.equal(authorize('commerciale','F','Suivi_Marche!A4:J500','read').ok,true);
  assert.equal(authorize('commerciale','F','KPI_Mensuels!A4:K50','read').ok,false);
  assert.equal(authorize('commerciale','F','Ventes_CNAAS!A4:A500','read').ok,true);
  assert.equal(authorize('commerciale','F','Ventes_CNAAS!A4:I500','read').ok,false);
  assert.equal(authorize('gerant','G','Stock_Nourriture!A5:G500','clear').ok,false);
  assert.equal(authorize('gerant','G','Stock_Nourriture!A5','write',{values:['01/10/2026','Ruminant',5,18,'','NON','CONSOMMATION']}).ok,false,'Gérant cannot add, correct or consume stock');
  assert.equal(authorize('fondateur','F','Stock_Nourriture!A5','write',{values:['01/10/2026','Ruminant',5,18,'','NON','CONSOMMATION']}).ok,true,'Founder retains stock control');
  assert.equal(authorize('gerant','G','Stock_Nourriture!A1','write',{values:['overwrite header']}).ok,false);
  assert.equal(authorize('gerant','G','Stock_Nourriture!A5:G500','write',{values:['bad range']}).ok,false);
  assert.equal(authorize('gerant','G','Incidents!A5:G5','batchUpdateValues',{data:[{range:'Incidents!A5:G5',values:[['01/10/2026','SIM-B01','Fixture','1','','','OUI']]}]}).ok,true);
  assert.equal(authorize('gerant','G','Incidents!A1:G500','batchUpdateValues',{data:[{range:'Incidents!A1:G500',values:[['overwrite headers']]}]}).ok,false);
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4','write',{values:['01/10/2026','','',40,'','','','','','','']}).ok,false,'Gérant cannot write a stock KPI');
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4','write',{values:['01/10/2026','','','','','','',9999999,'','','']}).ok,false,'Gérant cannot inject treasury into KPI_Mensuels');
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4','write',{values:['01/10/2026','VENTE_SIM-B01','1','','','','',9999999,'','','Vente']}).ok,false,'Gérant cannot inject a sale/treasury KPI row');
  assert.equal(authorize('gerant','F','KPI_Hebdo!A4','write',{values:['S5','3','','','','OUI','','NON','','SEMAINE OK']}).ok,true,'Gérant may append a weekly operational KPI without editing stock');
  assert.equal(authorize('gerant','F','KPI_Hebdo!A4','write',{values:['S5','3','4','','','OUI','','NON','','SEMAINE OK']}).ok,false,'Gérant cannot edit weekly stock values');
  assert.equal(authorize('gerant','G','Hebdomadaire!A4:H4','append',{values:[['Semaine 5','3','OUI','','NON','270','SEMAINE OK','']]}).ok,true,'Gérant may submit a weekly report with read-only stock blank');
  assert.equal(authorize('gerant','G','Hebdomadaire!A4:H4','append',{values:[['Semaine 5','3','OUI','2.1','NON','270','SEMAINE OK','']]}).ok,false,'Gérant cannot submit a changed stock quantity');
  assert.equal(authorize('fondateur','F','Stock_Nourriture!A5:G500','clear').ok,true);
  assert.equal(authorize('rga','F','SOP_Protocol!A5:G55','clear').ok,true);
  assert.equal(authorize('rga','F','Contacts_Refs!A4:N500','clear').ok,false);
  assert.equal(authorize('fondateur','F','', 'batchUpdateSpreadsheet',{requests:[{addSheet:{properties:{title:'Config_App'}}}]}).ok,true);
  assert.equal(authorize('fondateur','F','', 'batchUpdateSpreadsheet',{requests:[
    {addSheet:{properties:{title:'Config_App'}}},
    {updateSheetProperties:{properties:{sheetId:1},fields:'title'}}
  ]}).ok,false);
  assert.equal(authorize('rga','F','', 'batchUpdateValues',{data:[{range:'Contacts_Refs!A1',values:[['Contacts']]}]}).ok,true);
  assert.equal(authorize('rga','F','', 'batchUpdateValues',{data:[{range:'Contacts_Refs!A3',values:[['headers']]}]}).ok,true);
  assert.equal(authorize('commerciale','F','', 'batchUpdateValues',{data:[{range:'Ventes_CNAAS!A1',values:[['CNAAS']]}]}).ok,true);
  assert.equal(authorize('commerciale','F','', 'batchUpdateValues',{data:[{range:'Ventes_CNAAS!A3',values:[['headers']]}]}).ok,true);
  assert.equal(authorize('commerciale','F','', 'batchUpdateValues',{data:[{range:'Contacts_Refs!A3',values:[['headers']]}]}).ok,false);
  const commercialHealth=JSON.parse(JSON.stringify(policy.projectReadValues('commerciale','Sante_Mortalite',[
    ['01/10/2026','SIM-B01','Secret symptom','Secret treatment',50000,'Secret result','OUI','BCS','muqueuse','SOP label','SOP ID']
  ])));
  assert.deepEqual(commercialHealth,[['01/10/2026','SIM-B01','','','','','OUI']]);
  const commercialTypedWeight=JSON.parse(JSON.stringify(policy.projectReadValues('commerciale','Pesees_Suivi',[
    ['09/11/2026','','SIM-B01','ESTIMÉE',290,150,120,'Private observation','2026-10-01']
  ])));
  assert.deepEqual(commercialTypedWeight,[['09/11/2026','','SIM-B01','ESTIMÉE',290,'','','','2026-10-01']],'Commerciale GMQ projection omits tape dimensions and observation but retains cycle start');
  const gerantSales=JSON.parse(JSON.stringify(policy.projectReadValues('gerant','Ventes_Betes',[
    ['01/10/2026','SIM-B01','Gobra',390,2100,819000,'Buyer name','+221700000000']
  ])));
  assert.deepEqual(gerantSales,[['01/10/2026','SIM-B01']]);
}

function checkSecurityPolicies() {
  const secret='cron-secret-with-at-least-thirty-two-characters';
  const securityContext=vm.createContext({
    Buffer:Buffer,
    timingSafeEqual:require('node:crypto').timingSafeEqual,
    process:{env:{CRON_SECRET:secret,ALLOWED_ORIGINS:'https://preview.boan.example'}}
  });
  installSecurityHelpers(securityContext);
  assert.equal(securityContext.isAllowedOrigin('https://boan-app-9u5e.vercel.app'),true);
  assert.equal(securityContext.isAllowedOrigin('https://preview.boan.example'),true);
  assert.equal(securityContext.isAllowedOrigin('http://localhost:3000'),true);
  assert.equal(securityContext.isAllowedOrigin('https://attacker-project.vercel.app'),false);
  assert.equal(securityContext.isAllowedOrigin('https://vercel.app'),false);
  assert.equal(securityContext.isAuthorizedCronCall({headers:{},query:{secret:secret}}),false,'cron secrets in URLs are rejected');
  assert.equal(securityContext.isAuthorizedCronCall({headers:{authorization:'Bearer '+secret},query:{}}),true);
  assert.equal(securityContext.isAuthorizedCronCall({headers:{'x-cron-secret':secret},query:{}}),true);
  assert.equal(securityContext.isAllowedImmediateNotification('fondateur','vente_bete'),true);
  assert.equal(securityContext.isAllowedImmediateNotification('fallou','vente_bete'),true);
  assert.equal(securityContext.isAllowedImmediateNotification('gerant','vente_bete'),false);
  assert.equal(securityContext.isAllowedImmediateNotification('rga','vente_bete'),false);
  assert.equal(securityContext.isAllowedImmediateNotification('fondateur','arbitrary_event'),false);
  const headers=(vercelConfig.headers||[]).flatMap(function(entry){return entry.headers||[];});
  ['X-Content-Type-Options','Strict-Transport-Security','X-Frame-Options','Referrer-Policy','Permissions-Policy','Cache-Control'].forEach(function(key){
    assert.ok(headers.some(function(header){return header.key===key;}),key+' security header must be configured');
  });
}

async function checkNotificationRoleGuard() {
  const secret='test-session-secret-at-least-32-characters';
  const source=notifyApi.replace(/^import .*;\r?\n/gm,'')
    .replace(/import \{[\s\S]*?\} from '\.\/\_notify\.js';\r?\n/,'')
    .replace('export default async function handler','async function notifyHandler')
    +'\nglobalThis.notifyHandler=notifyHandler;';
  const context=vm.createContext({
    Buffer:Buffer,
    createHmac:require('node:crypto').createHmac,
    timingSafeEqual:require('node:crypto').timingSafeEqual,
    process:{env:{SESSION_SECRET:secret}},
    isSendGridConfigured:()=>false,
    resolveNotificationRecipients:()=>['fixture@example.invalid'],
    sendSendGridMail:async()=>({ok:true})
  });
  installSecurityHelpers(context);
  new vm.Script(source).runInContext(context);
  async function call(role,eventType='vente_bete') {
    const payload=JSON.stringify({login:role,role,exp:Date.now()+3600000});
    const token=Buffer.from(payload).toString('base64')+'.'+require('node:crypto').createHmac('sha256',secret).update(payload).digest('hex');
    let status=0,body=null;
    const response={setHeader:()=>{},status(code){status=code;return this;},json(value){body=value;return this;},end(){return this;}};
    await context.notifyHandler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':token},body:{eventType,payload:{id:'SIM-B01'}}},response);
    return {status,body};
  }
  assert.equal((await call('gerant')).status,403,'Gérant cannot trigger the sale notification endpoint');
  assert.equal((await call('rga')).status,403,'RGA cannot trigger the sale notification endpoint');
  assert.equal((await call('fallou')).status,200,'Commerciale can trigger the notification for a sale');
  assert.equal((await call('fondateur')).status,200,'Fondateur can trigger the notification for a sale');
  assert.equal((await call('fondateur','arbitrary_event')).status,403,'Unknown events are denied');
}

async function checkCronQuerySecretRejected() {
  const source=cronApi.replace(/^import .*;\r?\n/gm,'')
    .replace(/import \{[\s\S]*?\} from '\.\/\_notify\.js';\r?\n/,'')
    .replace('export default async function handler','async function cronHandler')
    +'\nglobalThis.cronHandler=cronHandler;';
  const context=vm.createContext({process:{env:{CRON_SECRET:'test-cron-secret-with-at-least-32-characters'}}});
  installSecurityHelpers(context);
  new vm.Script(source).runInContext(context);
  let status=0;
  const response={setHeader:()=>{},status(code){status=code;return this;},json(){return this;},end(){return this;}};
  await context.cronHandler({method:'GET',headers:{},query:{secret:context.process.env.CRON_SECRET}},response);
  assert.equal(status,401,'Cron secrets supplied in URLs must not authorize requests');
}

async function checkTokenEndpointRetired() {
  assert.ok(!html.includes('https://sheets.googleapis.com'),'Browser must not call Google Sheets directly');
  assert.ok(!html.includes("fetch('/api/token'"),'Browser must not request a Google OAuth token');
  const source=tokenApi.replace('export default function handler','async function retiredTokenHandler')
    +'\nglobalThis.retiredTokenHandler=retiredTokenHandler;';
  const tokenContext=vm.createContext({});
  new vm.Script(source).runInContext(tokenContext);
  let status=0,body=null;
  const res={
    setHeader:()=>{},
    status:function(code){status=code;return this;},
    json:function(value){body=value;return this;}
  };
  await tokenContext.retiredTokenHandler({method:'POST'},res);
  assert.equal(status,410);
  assert.ok(body&&body.error);
  assert.equal(Object.prototype.hasOwnProperty.call(body,'access_token'),false);
}

function checkPasswordHash() {
  const password = 'Test-Password-2026';
  const hashed = passwordHash.hashPassword(password);
  assert.match(hashed, /^scrypt\$v1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(hashed, password);
  assert.equal(passwordHash.verifyPassword(password, hashed, false), true);
  assert.equal(passwordHash.verifyPassword('wrong-password', hashed, false), false);
  assert.equal(passwordHash.verifyPassword(password, 'scrypt$v2$invalid', true), false);
  const legacy = Buffer.from(password).toString('base64');
  assert.equal(passwordHash.verifyPassword(password, legacy, true), true);
  assert.equal(passwordHash.verifyPassword('wrong-password', legacy, true), false);
}

async function checkAuthPasswordIntegration() {
  const authApi = fs.readFileSync(path.join(__dirname, '..', 'api', 'auth.js'), 'utf8');
  const source = authApi.replace(/^import .*;\r?\n/gm, '')
    .replace('export default async function handler', 'async function authHandler')
    + '\nglobalThis.authHandler=authHandler;';
  const secret = 'test-session-secret-at-least-32-characters';
  const credential = passwordHash.hashPassword('founder-password');
  const authContext = vm.createContext({
    Buffer: Buffer,
    createHmac: require('node:crypto').createHmac,
    timingSafeEqual: require('node:crypto').timingSafeEqual,
    createSign: () => ({ update: () => {}, sign: () => 'simulation-signature' }),
    passwordHash: passwordHash,
    process: { env: {
      SESSION_SECRET: secret,
      PWD_FONDATEUR: 'environment-password',
      PWD_GERANT: 'gerant-password',
      PWD_RGA: 'rga-password',
      PWD_FALLOU: 'commercial-password',
      SID_FONDATEUR: 'SIM-FOUNDER',
      SA_PRIVATE_KEY: 'SIM-PRIVATE-KEY',
      SA_CLIENT_EMAIL: 'sim@example.invalid'
    } },
    fetch: async (url) => ({
      json: async () => String(url).includes('oauth2.googleapis.com')
        ? { access_token: 'SIM-TOKEN', expires_in: 3600 }
        : { values: [['fondateur', credential, '', '']] }
    })
  });
  installSecurityHelpers(authContext);
  new vm.Script(source).runInContext(authContext);

  async function login(login, password) {
    let status = 0;
    const response = {
      setHeader: () => {},
      status: function(code) { status = code; return this; },
      json: function(body) { return { status: status, body: body }; }
    };
    const result = await authContext.authHandler({
      method: 'POST',
      headers: { origin: 'https://boan-app-9u5e.vercel.app' },
      body: { login: login, password: password }
    }, response);
    return result || { status: status };
  }

  const accepted = await login('fondateur','founder-password');
  assert.equal(accepted.status, 200, JSON.stringify(accepted));
  const wrongPassword=await login('fondateur','wrong-password');
  const unknownLogin=await login('unknown_actor','wrong-password');
  assert.equal(wrongPassword.status,401);
  assert.equal(unknownLogin.status,401);
  assert.equal(unknownLogin.body.error,wrongPassword.body.error,'Unknown login and incorrect password must be indistinguishable');
  assert.equal((await login('x'.repeat(129),'any-password')).status,400,'Oversized login is rejected before override lookup');
  assert.equal((await login('fondateur','x'.repeat(1025))).status,400,'Oversized password is rejected before scrypt');
}

async function checkSheetsHandlerProjection() {
  const source = sheetsApi.replace(/^import .*;\r?\n/gm, '')
    .replace('export default async function handler', 'async function sheetsHandler')
    + '\nglobalThis.sheetsHandler=sheetsHandler;';
  const secret = 'test-session-secret-at-least-32-characters';
  const payload = JSON.stringify({ login: 'fallou', role: 'fallou', exp: Date.now() + 3600000 });
  const sessionToken = Buffer.from(payload).toString('base64') + '.'
    + require('node:crypto').createHmac('sha256', secret).update(payload).digest('hex');
  const sheetRows = [['2026-10-01', 'SIM-B01', 'Private symptom', 'Private treatment', 45000,
    'Private result', 'OUI', 'Private BCS', 'Private mucosa', 'Private SOP', 'Private ID']];
  const sheetsContext = vm.createContext({
    Buffer: Buffer,
    createSign: () => ({ update: () => {}, sign: () => 'simulation-signature' }),
    createHmac: require('node:crypto').createHmac,
    timingSafeEqual: require('node:crypto').timingSafeEqual,
    process: { env: {
      SESSION_SECRET: secret,
      SA_PRIVATE_KEY: 'SIM-PRIVATE-KEY',
      SA_CLIENT_EMAIL: 'sim@example.invalid',
      SID_FONDATEUR: 'SIM-FOUNDER',
      SID_GERANT: 'SIM-GERANT',
      SID_RGA: 'SIM-RGA',
      SID_FALLOU: 'SIM-COMMERCIAL'
    } },
    fetch: async (url) => String(url).includes('oauth2.googleapis.com')
      ? { json: async () => ({ access_token: 'SIM-TOKEN', expires_in: 3600 }) }
      : { ok: true, json: async () => ({ values: sheetRows }) }
  });
  installSecurityHelpers(sheetsContext);
  new vm.Script(source).runInContext(sheetsContext);
  let status = 0;
  let body = null;
  const response = {
    setHeader: () => {},
    status: function(code) { status = code; return this; },
    json: function(value) { body = value; return this; }
  };
  await sheetsContext.sheetsHandler({
    method: 'POST',
    headers: {
      origin: 'https://boan-app-9u5e.vercel.app',
      'x-session-token': sessionToken
    },
    body: {
      action: 'read',
      sid: 'SIM-FOUNDER',
      range: 'Sante_Mortalite!A5:K200'
    }
  }, response);
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(body.values)), [
    ['2026-10-01', 'SIM-B01', '', '', '', '', 'OUI']
  ]);
}

async function checkAiFounderRoleGuard() {
  const source=aiApi
    .replace(/^import .*;\r?\n/gm,'')
    .replace('export default async function handler','async function aiHandler')
    +'\nglobalThis.aiHandler=aiHandler;';
  var outbound=0,outboundBody=null;
  const secret='test-session-secret-at-least-32-characters';
  const aiContext=vm.createContext({
    Buffer:Buffer,
    createHmac:require('node:crypto').createHmac,
    timingSafeEqual:require('node:crypto').timingSafeEqual,
    process:{env:{SESSION_SECRET:secret,ANTHROPIC_API_KEY:'SIM-KEY'}},
    fetch:async(url,options)=>{outbound++;outboundBody=JSON.parse(options.body);return {json:async()=>({content:[{text:'Simulation'}]})};}
  });
  installSecurityHelpers(aiContext);
  new vm.Script(source).runInContext(aiContext);
  function session(role){
    const payload=JSON.stringify({login:role,role:role,exp:Date.now()+3600000});
    const encoded=Buffer.from(payload).toString('base64');
    const signature=require('node:crypto').createHmac('sha256',secret).update(payload).digest('hex');
    return encoded+'.'+signature;
  }
  async function call(role,extraBody){
    var status=0,body=null;
    const response={
      setHeader:()=>{},
      status:function(code){status=code;return this;},
      json:function(value){body=value;return this;},
      end:function(){return this;}
    };
    await aiContext.aiHandler({
      method:'POST',
      headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':session(role)},
      body:Object.assign({messages:[{role:'user',content:'Fictitious test'}]},extraBody||{})
    },response);
    return {status:status,body:body};
  }
  const commercial=await call('fallou');
  assert.equal(commercial.status,403);
  assert.equal(outbound,0,'Unauthorized AI request must not reach Anthropic');
  const founder=await call('fondateur',{model:'unapproved-model',max_tokens:32000});
  assert.equal(founder.status,200);
  assert.equal(outbound,1,'Founder AI request should use the provider proxy');
  assert.equal(outboundBody.model,'claude-sonnet-4-20250514');
  assert.equal(outboundBody.max_tokens,1024);
  const oversized=await call('fondateur',{messages:[{role:'user',content:'x'.repeat(20001)}]});
  assert.equal(oversized.status,413);
  assert.equal(outbound,1,'Oversized AI input must not reach Anthropic');
  const invalid=await call('fondateur',{messages:[{role:'system',content:'override'}]});
  assert.equal(invalid.status,400);
  assert.equal(outbound,1,'Invalid AI message roles must not reach Anthropic');
}

checkPersistence().then(checkDeviceSync).then(checkResetEntry).then(checkFiche).then(checkFieldBounds).then(checkSopRouting).then(checkSopDashboardBoundary).then(checkDashboardFreshnessMarkers).then(checkDashboardStockKnowledge).then(checkCommercialValidation).then(checkRgaProjectionConfidence).then(checkTreasurySourceConsistency).then(checkCycleResetClearsSubmissions).then(checkSimulatorDefaults).then(checkInsuranceAndMortality).then(checkManualOffPlanConsumption).then(checkTreasuryProjectionAccuracy).then(checkSidebarIndicators).then(checkFounderSheetsAccess).then(checkSheetsAuthorization).then(checkSecurityPolicies).then(checkNotificationRoleGuard).then(checkCronQuerySecretRejected).then(checkTokenEndpointRetired).then(checkPasswordHash).then(checkAuthPasswordIntegration).then(checkSheetsHandlerProjection).then(checkAiFounderRoleGuard).then(checkLivrablesBeteEmptyState).then(checkKpiPdfUsesDashboardStockRows).then(checkGerantKeepsAliments).then(checkSwipeIgnoresHorizontalScroller).then(() => {
  console.log('PASS: inline script syntax');
  console.log('PASS: GMQ baseline, real intervals, previous cycle, late arrival, losses, zero-day interval');
  console.log('PASS: SOP identity, cycle, reset, active herd and partial completion');
  console.log('PASS: SOP failed/pending/confirmed writes and Sheets round-trip');
  console.log('PASS: two-device convergence, canonical empty/zero values, no cache republishing, offline fallback');
  console.log('PASS: reset entry, required closure receipt, explicit zero, stale drafts and founder-only access');
  console.log('PASS: daily fiche requires four explicit OUI/NON checks');
  console.log('PASS: feed quantities and weighing date/weight/active-animal bounds');
  console.log('PASS: health bounds, SOP completeness and selected weekly summary validation');
  console.log('PASS: SOP checklist routes to health/weighing only after successful submission');
  console.log('PASS: dashboard SOP status matches the 14-day submission boundary');
  console.log('PASS: dashboard and sidebar reminders use the newest shared/local date');
  console.log('PASS: dashboard distinguishes unknown stock from confirmed zero');
  console.log('PASS: commercial market/feed prices and animal sales reject invalid values and dates');
  console.log('PASS: RGA projection confidence cannot be green when projected margin is non-positive');
  console.log('PASS: treasury cash source is consistent between Dashboard and ledger');
  console.log('PASS: new cycle clears fiche/bilan/SOP markers and forms before Config_App sync');
  console.log('PASS: simulator defaults use entry weight + GMQ, ration cost and health budget');
  console.log('PASS: CNAAS premium, mortality risk net of indemnity and break-even price');
  console.log('PASS: off-plan feed manual consumption; arrivals restricted to the Founder');
    console.log('PASS: treasury projection reconciles mortality, actual health, manual feed and sales');
  console.log('PASS: Founder Sheets allowlist and RGA/Commerciale Contacts/CNAAS write permissions');
  console.log('PASS: Sheets role read scopes, clear/batch restrictions and sensitive data projections');
  console.log('PASS: allowlisted CORS origins, header-only cron secret and notification role guard');
  console.log('PASS: browser-facing Google token endpoint retired');
  console.log('PASS: new password overrides use scrypt; legacy Base64 overrides remain verifiable');
  console.log('PASS: typed balance/tape validation, same-type gains, isolated writes and offline sheet bootstrap');
  console.log('PASS: auth handler accepts a valid scrypt override and rejects an invalid password');
  console.log('PASS: Sheets read handler applies the commercial health-data projection');
  console.log('PASS: AI proxy is Founder-only and blocks provider calls from other roles');
  console.log('PASS: Livrables Bêtes shows an empty live herd without demo IDs and keeps the pre-load fallback');
  console.log('PASS: KPI PDF stock rows use the same Dashboard stock summary data');
  console.log('PASS: Gerant retains the Aliments tab for inventory and off-plan feed');
  console.log('PASS: tab swipes ignore horizontal table scrollers and still work elsewhere');
  console.log('PASS: sidebar weighing and stock indicators at schedule boundaries');
  console.log('PASS: immediate sidebar navigation and cached Dakar date formatting');
  console.log('PASS: dashboard stock summary shows inventory, estimated consumption and daily ration');
}).catch(error => { console.error(error); process.exitCode = 1; });