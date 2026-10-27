const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
  new vm.Script(match[1]);
}
const context = vm.createContext({
  CYCLE: {dateDebut: '2026-10-01', poidsDepart: 270, betes: [], peseeFreq: 30}
});
for (const name of [
  'normalizeCycleDate', 'parseISO', '_peseeDateValue', '_sopEntryAfterReset',
  '_sopEntryMatchesEvent', '_gmqLabel', '_peseeReference', '_applyGmqToPesees', '_gmqSummary',
  '_historyEntryKey', '_sopActiveBeteIds', '_sopDoneBeteIds',
  '_sopInlineSave', 'buildHistoryFromSheets', '_mergeMirroredRows', '_readSharedRows',
  'loadLiveData', 'pickLatestCycleDate', '_refreshGmqFromPesees', '_refreshOnForeground',
  'refreshActorData'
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

assert.equal(context._gmqLabel(), 'GMQ moyen');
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
    return JSON.stringify({cycle:context.CYCLE,heads:context.MOCK.betes,cash:context.MOCK.treso,price:context.CYCLE.prixAlim});
  }
  const first = await phone('2026-10-25',99,999);
  const second = await phone('2026-09-01',1,12);
  assert.equal(first,second,'Two different phone caches must converge');
  const rga = await phone('2026-10-25',77,300,'rga');
  const commercial = await phone('2026-09-15',3,20,'commerciale');
  assert.equal(first,rga,'RGA must read the same central cycle');
  assert.equal(first,commercial,'Commerciale must read the same central cycle');
  assert.equal(context.CYCLE.numCycle,2);
  assert.equal(context.CYCLE.dateDebut,'2026-10-01');
  assert.equal(context.CYCLE.prixAlim,0);
  assert.equal(context.CYCLE.commission,0);
  assert.equal(context.CYCLE.veterinaire,'');
  assert.equal(context.MOCK.treso,0);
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

checkPersistence().then(checkDeviceSync).then(() => {
  console.log('PASS: inline script syntax');
  console.log('PASS: GMQ baseline, real intervals, previous cycle, late arrival, losses, zero-day interval');
  console.log('PASS: SOP identity, cycle, reset, active herd and partial completion');
  console.log('PASS: SOP failed/pending/confirmed writes and Sheets round-trip');
  console.log('PASS: two-device convergence, canonical empty/zero values, no cache republishing, offline fallback');
}).catch(error => { console.error(error); process.exitCode = 1; });