'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const writes=[],messages=[],storage=new Map([
  ['boanr_offline_writes','[{"id":"legacy-pending"}]'],
  ['boanr_treasury_pending_F_fondateur','{"input":{"id":"uncertain"},"uncertain":true}']
]);
const context=vm.createContext({
  ONLINE:false,
  S:{user:'fondateur',_sopEd:{idx:-1,j:12,label:'Brouillon',type:'sante',note:'Note'},
    fs:{sopStep:0,sopStepId:'old'},fst:{stockInput:'Ripas',stockKg:'10',mvts:[]}},
  SID:{fondateur:'F'},
  CYCLE:{sopProtocol:[{id:'old',j:1,label:'Ancien',type:'sante'}],gonogo:{cash:false},
    numCnaas:'EXISTANT',simCharges:{sveau:100},dureeMois:8,peseeFreq:30,feedPlanVersions:[]},
  FEED_PLAN_EDITOR:{open:true,effectiveFrom:'2027-01-03',phases:{},error:'',saving:false},
  CONTACT_DRAFTS:{CNAAS:{contactId:'contact-1',name:'Brouillon',rowIndex:4}},
  _isContactEditable:()=>true,
  _getSopProtocol:()=>context.CYCLE.sopProtocol,
  _normalizeSopProtocol:steps=>steps,
  _sopCreateId:()=> 'new-id',
  lsSet:(key,value)=>{writes.push(key);storage.set('boanr_'+key,JSON.stringify(value));return true;},
  setStatusMsg:msg=>messages.push(msg),
  r:()=>{},
  confirm:()=>{throw new Error('Offline reset must not request confirmation');}
});
function install(name) {
  const start=html.indexOf('function '+name+'(');
  assert.notEqual(start,-1,name);
  let source='';
  for (const line of html.slice(start).split('\n')) {
    source+=line+'\n';
    try {new vm.Script(source).runInContext(context);return;} catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw new Error('Function does not parse: '+name);
}
[
  '_sopSave','_sopDel','_sopReset','resetSop','_saveContactType','_disableContactType','_reactivateContactType',
  'saveFeedPlanVersion','saveObjectifs','updateDureeMois','updatePeseeFreq','addStockLigne','_simSet',
  '_goNoGoToggle','_goNoGoCnaasInput'
].forEach(install);

async function main() {
  const before=JSON.stringify(context.CYCLE),draft=JSON.stringify(context.S._sopEd);
  const existing=Array.from(storage.entries());
  context._sopSave(true);
  assert.equal(JSON.stringify(context.S._sopEd),draft,'Refusal retains the SOP draft');
  context.S._sopEd.idx=0;context.S._sopEd.id='old';
  const editDraft=JSON.stringify(context.S._sopEd);
  context._sopSave(false);
  assert.equal(JSON.stringify(context.S._sopEd),editDraft,'Refusal retains an edit draft');
  context._sopDel(0,'old');
  context._sopReset();
  context.resetSop();
  context._saveContactType('CNAAS');
  context._disableContactType('CNAAS');
  context._reactivateContactType('CNAAS');
  assert.equal(context.CONTACT_DRAFTS.CNAAS.name,'Brouillon');
  assert.equal((await context.saveFeedPlanVersion()).ok,false);
  assert.equal(context.FEED_PLAN_EDITOR.open,true);
  context.saveObjectifs();
  context.updateDureeMois(9);
  context.updatePeseeFreq(14);
  context.addStockLigne('ajouter');
  assert.equal(context.S.fst.stockInput,'Ripas');
  assert.equal(context.S.fst.stockKg,'10');
  assert.equal(context.S.fst.mvts.length,0);
  context._simSet('sveau',200);
  assert.equal(context.S.sveau,200,'Simulation value remains available in memory');
  context._goNoGoToggle('cash');
  context._goNoGoCnaasInput('BROUILLON');
  assert.equal(context.S._cnaasDraft,'BROUILLON');
  assert.equal(JSON.stringify(context.CYCLE),before,'Offline saves cannot mutate cycle data');
  assert.deepEqual(writes,[]);
  assert.deepEqual(Array.from(storage.entries()),existing,'Legacy and uncertain queues remain untouched');
  assert.ok(messages.some(message=>/Connexion requise/.test(message)));

  context.ONLINE=true;
  context.S._sopEd={idx:-1,j:12,label:'Brouillon',type:'sante',note:'Note'};
  context._sopSave(true);
  assert.ok(context.CYCLE.sopProtocol.some(item=>item.label==='Brouillon'));
  assert.equal(context.S._sopEd,null,'Connected save preserves existing behavior');
  context._goNoGoToggle('cash');
  assert.equal(context.CYCLE.gonogo.cash,true);
  context._goNoGoCnaasInput('CONFIRME');
  assert.equal(context.CYCLE.numCnaas,'CONFIRME');
  assert.equal(storage.get('boanr_offline_writes'),existing[0][1]);
  assert.equal(storage.get('boanr_treasury_pending_F_fondateur'),existing[1][1]);

  let attempted=0,preserved=0;
  Object.assign(context,{
    _ensureContactDraft:()=>({...context.CONTACT_DRAFTS.CNAAS}),
    _contactsNowLabel:()=> 'date',
    _cloneContactRef:value=>({...value}),
    _saveContactDrafts:()=>{},
    _updateContactInSheet:async()=>{attempted++;return {ok:false,err:'Réponse perdue'};},
    _upsertContactInMemory:()=>{preserved++;},
    _contactTypeLabel:()=> 'CNAAS'
  });
  context._saveContactType('CNAAS');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attempted,1);
  assert.equal(preserved,1,'An already-started uncertain contact write keeps its prior recovery behavior');
  assert.ok(messages.some(message=>/echec sync Sheets/.test(message)));
  console.log('PASS: offline direct-save guards, drafts, legacy queues and started-write behavior');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
