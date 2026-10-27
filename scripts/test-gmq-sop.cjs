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
  '_sopInlineSave', 'buildHistoryFromSheets'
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

checkPersistence().then(() => {
  console.log('PASS: inline script syntax');
  console.log('PASS: GMQ baseline, real intervals, previous cycle, late arrival, losses, zero-day interval');
  console.log('PASS: SOP identity, cycle, reset, active herd and partial completion');
  console.log('PASS: SOP failed/pending/confirmed writes and Sheets round-trip');
}).catch(error => { console.error(error); process.exitCode = 1; });