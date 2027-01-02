const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const passwordHash = require('../api/password-hash.cjs');
const weightEstimation = require('../services/weight-estimation.js');
const gerantParcours = require('../services/gerant-parcours.js');
const {createIdempotencyStore}=require('../api/parcours-idempotency.cjs');
const {runLocked}=require('../api/financial-lock.cjs');
const {parseEntry:projectParcoursEntry,parsePendingDeathEntry:projectPendingDeathEntry,expectedCycleTotal:expectedParcoursCycleTotal,
  noHerdExemptRanges:serverNoHerdExemptRanges,normalizeSheetDay}=require('../api/parcours-projection.cjs');
const {writeProjections:writeParcoursProjections}=require('../api/parcours-sheet-writer.cjs');
const deathReportModule=require('../api/parcours-death-report.cjs');
const treasuryLedger=require('../services/treasury-ledger.js');
const sopProtocolDefault=require('../services/sop-protocol.js');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const previewHtml = fs.readFileSync(path.join(__dirname, '..', 'simulation-parcours.html'), 'utf8');
assert.match(html,/var GERANT_PARCOURS_ENABLED = true;/,'The guided Gérant workflow is enabled for deployment');
assert.doesNotMatch(html,/<meta name="viewport"[^>]*(?:user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0*)?(?:[,\s"]))/i,
  'The application must not prevent users from zooming');
assert.match(previewHtml,/connect-src 'none'/,'The local preview must not connect to a network');
assert.doesNotMatch(previewHtml,/(?:src|href)=["']https?:/i,'The local preview must not load external assets');
assert.equal(gerantParcours.questionnaireDay('2026-10-02T17:59:00Z'),null);
assert.equal(gerantParcours.questionnaireDay('2026-10-02T18:00:00Z'),'2026-10-02');
assert.equal(gerantParcours.questionnaireDay('2026-10-03T01:59:00Z'),'2026-10-02');
assert.equal(gerantParcours.questionnaireDay('2026-10-03T02:00:00Z'),null);
assert.equal(gerantParcours.questionnaireDay('2027-01-01T01:00:00Z'),'2026-12-31');
assert.equal(normalizeSheetDay('1/12/2026'),'2026-12-01','Sheets may format dates without a leading zero');
assert.equal(normalizeSheetDay('31/2/2026'),'','Invalid dates remain rejected');
assert.throws(()=>gerantParcours.questionnaireDay(null),RangeError);
assert.deepEqual(gerantParcours.scheduledChecks('2026-05-01'),{weekly:true,facilities:false},
  'An SOP check is never inferred from the calendar day');
assert.deepEqual(gerantParcours.scheduledChecks('2026-05-01',true),{weekly:true,facilities:true});
assert.deepEqual(gerantParcours.scheduledChecks('2026-05-03'),{weekly:false,facilities:false});
assert.equal(gerantParcours.protocolTasks('2026-10-04','2026-10-01',['SIM01'],[],[]).length,0,
  'Sunday never invents a veterinary visit without a Founder protocol');
assert.equal(gerantParcours.protocolTasks('2026-10-04','2026-10-01',['SIM01'],[
  {id:'founder-care',j:3,type:'sante',label:'Soin du plan'}
],[])[0].id,'founder-care','A Founder protocol act is requested on its actual due day, including Sunday');
assert.equal(gerantParcours.cycleWeekNumber('2026-10-01','2026-10-02'),1);
assert.equal(gerantParcours.cycleWeekNumber('2026-10-01','2026-10-05'),2);
assert.throws(()=>gerantParcours.scheduledChecks('2026-02-30'),RangeError);
assert.equal(gerantParcours.sopDue('2026-12-14','2026-12-01',['14/12/2026']),false,'A checklist already recorded today is not due again');
assert.equal(gerantParcours.sopDue('2026-12-15','2026-12-01',['14/12/2026']),false,'The checklist is not due the following day');
assert.equal(gerantParcours.sopDue('2026-12-15','2026-12-14',['13/12/2026']),true,'A prior-cycle checklist does not satisfy today’s check');
assert.equal(gerantParcours.sopDue('2026-12-28','2026-12-01',['15/12/2026']),false,'A checklist is not due after 13 days');
assert.equal(gerantParcours.sopDue('2026-12-29','2026-12-01',['15/12/2026']),true,'A checklist is due after 14 days');
assert.equal(gerantParcours.sopDue('2027-01-01','2026-12-01',['25/12/2026']),false,'The interval crosses months and years');
assert.equal(gerantParcours.sopDue('2027-01-08','2026-12-01',['25/12/2026']),true,'A checklist becomes due across years');
assert.equal(gerantParcours.sopDue('2026-12-31','2026-12-01',['15/12/2026']),true,'An overdue checklist stays due');
assert.equal(gerantParcours.sopDue('2026-12-31','2026-12-01',['15/12/2026','30/12/2026']),false,'A delayed completion starts a new 14-day interval');
assert.equal(gerantParcours.sopDue('2026-12-15','2026-12-01',['1/12/2026']),true,'Sheets dates without leading zeroes are accepted');
assert.equal(gerantParcours.sopDue('2026-12-15','2026-12-01',['16/12/2026','01/12/2026']),true,'A later checklist cannot close an earlier day');
assert.equal(gerantParcours.sopDue('2026-12-15','2026-12-01',[]),true,'No recorded checklist requires an initial one');
assert.throws(()=>gerantParcours.sopDue('2026-12-15','2026-12-01',['invalid']),RangeError);
assert.throws(()=>gerantParcours.sopDue('2026-12-15','2026-12-01',['2026-02-30']),RangeError);
assert.equal(gerantParcours.previousDraftDay('2026-10-01#1','2026-10-02',{days:{}}),null);
assert.equal(gerantParcours.previousDraftDay('2026-10-01#1','2026-10-02',{days:{'2026-10-01#1|2026-10-01':{status:'brouillon'}}}),'2026-10-01');
assert.equal(gerantParcours.previousDraftDay('2026-10-01#1','2026-10-02',{days:{'2026-10-01#1|2026-10-01':{status:'termine'}}}),null);
assert.equal(gerantParcours.previousDraftDay('2026-10-01#1','2026-10-01',{days:{'2026-10-01#1|2026-09-30':{status:'brouillon'}}}),null);
const dailyQuestions=gerantParcours.dailyQuestions({incident:'OUI'},['SIM01','SIM02','SIM03']);
assert.equal(dailyQuestions.length,11);
assert.deepEqual(dailyQuestions[0].choices,[['1','1'],['2','2'],['3','3']]);
assert.deepEqual(dailyQuestions[8].choices,[['SIM01','SIM01'],['SIM02','SIM02'],['SIM03','SIM03'],['aucune','Pas de bête précise']]);
assert.equal(dailyQuestions[9].key,'incidentSeverity');
assert.equal(dailyQuestions[10].key,'incidentDescription');
assert.equal(dailyQuestions[10].type,'text');
assert.equal(gerantParcours.dailyQuestions({incident:'NON'},['SIM01']).length,7);
assert.throws(()=>gerantParcours.dailyQuestions({},['SIM01','']),TypeError);
assert.equal(gerantParcours.questionsForDay({},['SIM01'],'2026-10-03',[],[],false).length,7,
  'A completed SOP check is not asked twice on the same day');
assert.ok(!gerantParcours.questionsForDay({},['SIM01'],'2026-10-03',[],[],false).some(question=>question.key.indexOf('facility_')===0),
  'A daily response omits SOP controls when the checklist is not due');
assert.equal(gerantParcours.questionsForDay({},['SIM01'],'2026-10-02').length,10,'Friday includes the weekly questions');
assert.equal(gerantParcours.questionsForDay({},['SIM01'],'2026-05-01',[],[],true).length,13,
  'A due SOP check is included alongside weekly questions');
assert.equal(gerantParcours.questionsForDay({},['SIM01'],'2026-10-03',[],[],true).length,10,
  'A due SOP check is added to ordinary daily questions');
assert.deepEqual(gerantParcours.questionsForDay({},['SIM01'],'2026-12-15',[],[],true)
  .filter(q=>q.key.indexOf('facility_')===0).map(q=>q.key),['facility_waterers','facility_equipment','facility_health']);
assert.equal(gerantParcours.questionsForDay({},['SIM01'],'2027-01-01',[],[],false).filter(q=>q.key.indexOf('facility_')===0).length,0);
const damagedFacilities=gerantParcours.questionsForDay({facility_equipment:'NON'},['SIM01'],'2026-10-01',[],[],true);
assert.ok(damagedFacilities.some(question=>question.key==='facility_equipment_severity'),'A failed stock check requires its severity');
assert.ok(!gerantParcours.questionsForDay({facility_equipment:'NON_VERIFIE'},['SIM01'],'2026-10-01',[],[],true).some(question=>question.key==='facility_equipment_severity'));
assert.ok(!gerantParcours.questionsForDay({facility_fence:'NON'},['SIM01'],'2026-10-01',[],[],true)
  .some(question=>question.key==='facility_fence'),'Removed SOP checks are not asked again');
const weighingFixture=[{id:'SIM01',date:'30/10/2026',poids:307,method:'ESTIMÉE',cycleStart:'2026-10-01'},
  {id:'SIM02',date:'30/09/2026',poids:500},{id:'SIM03',date:'01/11/2026',poids:300}];
assert.deepEqual(gerantParcours.weighingStatus('2026-10-30','2026-10-01',30,['SIM01','SIM02','SIM03'],weighingFixture).due,[]);
assert.deepEqual(gerantParcours.weighingStatus('2026-10-31','2026-10-01',30,['SIM01','SIM02','SIM03'],weighingFixture).due,['SIM02','SIM03']);
assert.deepEqual(gerantParcours.weighingStatus('2026-10-31','2026-10-01',30,['SIM01','SIM02'],weighingFixture).due,['SIM02'],'Removed animals are not requested');
assert.throws(()=>gerantParcours.weighingStatus('2026-10-31','2026-10-01',0,['SIM01'],[]),RangeError);
[7,14,21,30].forEach(frequency=>{
  const start=new Date('2026-10-01T00:00:00Z');
  const day=offset=>new Date(start.getTime()+offset*86400000).toISOString().slice(0,10);
  assert.deepEqual(gerantParcours.weighingStatus(day(frequency-1),'2026-10-01',frequency,['SIM01'],[]).due,[]);
  assert.deepEqual(gerantParcours.weighingStatus(day(frequency),'2026-10-01',frequency,['SIM01'],[]).due,['SIM01']);
});
const protocolFixture=[{id:'acte_A',j:1,type:'sante',label:'Acte A',note:'Note validée'},
  {id:'acte_B',j:7,type:'sante',label:'Acte B'},{id:'pesee',j:2,type:'pesee',label:'Pesée'}];
const weighingProtocol=[{id:'weight_A',j:2,type:'pesee',label:'Pesée A'},{id:'weight_B',j:2,type:'pesee',label:'Pesée B'},
  {id:'weight_C',j:7,type:'pesee',label:'Pesée C'}];
assert.deepEqual(gerantParcours.protocolWeighingDue('2026-10-02','2026-10-01',['SIM01'],weighingProtocol,[]),[]);
assert.deepEqual(gerantParcours.protocolWeighingDue('2026-10-03','2026-10-01',['SIM01','SIM02'],weighingProtocol,[]),['SIM01','SIM02']);
assert.deepEqual(gerantParcours.protocolWeighingDue('2026-10-03','2026-10-01',['SIM01'],weighingProtocol,[
  {date:'03/10/2026',id:'SIM01',poids:280}
]),[],'One measurement satisfies weighings scheduled for the same day');
assert.deepEqual(gerantParcours.protocolWeighingDue('2026-10-08','2026-10-01',['SIM01'],weighingProtocol,[
  {date:'03/10/2026',id:'SIM01',poids:280}
]),['SIM01'],'An earlier measurement does not satisfy a later scheduled weighing');
assert.deepEqual(gerantParcours.protocolWeighingDue('2026-10-08','2026-10-01',['SIM01'],weighingProtocol,[
  {date:'03/10/2026',id:'SIM01',poids:280},{date:'08/10/2026',id:'SIM01',poids:285}
]),[]);
assert.deepEqual(gerantParcours.protocolWeighingDue('2026-10-08','2026-10-01',['SIM01'],weighingProtocol,[
  {date:'03/10/2026',id:'SIM01',poids:280,sopId:'weight_C'}
]),['SIM01'],'A measurement linked to another event does not validate these scheduled weighings');
const healthFixture=[{type:'sante',id:'SIM01',date:'02/10/2026',sopId:'acte_A'},
  {type:'sante',id:'SIM02',date:'02/10/2026',sym:'Observation sans lien'}];
const protocolDue=gerantParcours.protocolTasks('2026-10-03','2026-10-01',['SIM01','SIM02'],protocolFixture,healthFixture);
assert.equal(protocolDue.length,1);
assert.equal(protocolDue[0].id,'acte_A');
assert.deepEqual(protocolDue[0].animals,['SIM02'],'A nearby unrelated health record must not validate the protocol act');
assert.equal(gerantParcours.protocolTasks('2026-10-03','2026-10-01',['SIM01','SIM02'],protocolFixture,healthFixture,'2026-10-03')[0].animals.length,2,'A protocol reset invalidates older acts');
assert.equal(gerantParcours.protocolTasks('2026-10-03','2026-10-01',['SIM01'],protocolFixture,healthFixture).length,0,'A completed act for the only active animal is not due');
const dueQuestions=gerantParcours.questionsForDay({},['SIM01','SIM02'],'2026-10-31',['SIM02']);
assert.equal(dueQuestions[dueQuestions.length-1].label,'SIM02 a été pesée ?');
assert.deepEqual(dailyQuestions.find(question=>question.key==='incidentType').choices.filter(choice=>['absente','deces'].includes(choice[0])).map(choice=>choice[1]),['Bête absente','Bête morte']);
assert.ok(!gerantParcours.dailyQuestions({incident:'OUI',incidentType:'deces'},['SIM01']).find(question=>question.key==='incidentAnimal').choices.some(choice=>choice[0]==='aucune'));
assert.ok(gerantParcours.dailyQuestions({incident:'OUI',incidentType:'eau'},['SIM01']).find(question=>question.key==='incidentAnimal').choices.some(choice=>choice[0]==='aucune'));
assert.equal(gerantParcours.answerForQuestion({weighings:[{id:'SIM02',value:'OUI'}]},dueQuestions[dueQuestions.length-1]),'OUI');
assert.equal(gerantParcours.answerForQuestion({weighings:[{id:'SIM01',value:'OUI'}]},dueQuestions[dueQuestions.length-1]),undefined);
assert.throws(()=>gerantParcours.questionsForDay({},['SIM01'],'2026-10-31',['SIM02']),TypeError);
const dailyAnswers={headcount:'3',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'};
assert.deepEqual(gerantParcours.assessDaily(dailyAnswers,{activeCount:3}).legacy,{nb:'3',nourris:'OUI',eau:'OUI',enclos:'OUI',incident:'NON'});
const unverified=gerantParcours.assessDaily({...dailyAnswers,water:'NON_VERIFIE'},{activeCount:3});
assert.equal(unverified.canScore,true,'Non vérifié is an explicit answer and does not invent an unfinished task');
assert.equal(unverified.legacy.eau,'NON','The current views display non vérifié as NON');
assert.equal(gerantParcours.assessDaily({...dailyAnswers,morning:'NON'},{activeCount:3}).state,'actions_pending');
assert.equal(gerantParcours.assessDaily({...dailyAnswers,morning:'NON',resolutions:{morning:'third_party'}},{activeCount:3}).canScore,true);
assert.ok(gerantParcours.assessDaily({...dailyAnswers,facility_equipment:'NON',facility_equipment_severity:'2'},{activeCount:3}).outstanding.includes('facility_equipment'));
assert.equal(gerantParcours.assessDaily({...dailyAnswers,facility_equipment:'NON',facility_equipment_severity:'2',resolutions:{facility_equipment:'third_party'}},{activeCount:3}).canScore,true);
assert.deepEqual(gerantParcours.assessDaily({...dailyAnswers,weighings:[{id:'SIM01',value:'NON'}]},{activeCount:3}).outstandingWeighings,['SIM01']);
assert.equal(gerantParcours.assessDaily({...dailyAnswers,weighings:[{id:'SIM01',value:'NON',resolution:'third_party'}]},{activeCount:3}).canScore,true);
assert.deepEqual(gerantParcours.assessDaily({...dailyAnswers,protocols:[{eventId:'acte_A',animalId:'SIM01',value:'NON'}]},{activeCount:3}).outstandingProtocols,[{eventId:'acte_A',animalId:'SIM01'}]);
assert.equal(gerantParcours.assessDaily({...dailyAnswers,protocols:[{eventId:'acte_A',animalId:'SIM01',value:'NON',resolution:'third_party'}]},{activeCount:3}).canScore,true);
assert.equal(gerantParcours.assessDaily({...dailyAnswers,incident:'OUI'},{activeCount:3}).state,'incomplete','An incident requires a linked report');
assert.equal(gerantParcours.assessDaily(dailyAnswers,{activeCount:0}).state,'suspended');
assert.throws(()=>gerantParcours.assessDaily(dailyAnswers,{activeCount:null}),RangeError,'Unknown herd size must not be treated as zero');
assert.throws(()=>gerantParcours.assessDaily(dailyAnswers,{activeCount:'  '}),RangeError,'Blank herd size must not be treated as zero');
assert.equal(gerantParcours.assessDaily({...dailyAnswers,incident:'OUI',incidentId:{}},{activeCount:3}).state,'incomplete');
const awaitingDeath=gerantParcours.assessDaily({...dailyAnswers,headcount:''},{activeCount:0,lastDeathPending:true});
assert.equal(awaitingDeath.state,'awaiting_direction');
assert.equal(awaitingDeath.canScore,true);
assert.equal(awaitingDeath.legacy,null,'Do not submit a fabricated herd count while the death is awaiting a decision');
const noAnimalsToFeed=gerantParcours.assessDaily({enclosure:'OUI',incident:'NON'},{activeCount:0,lastDeathPending:true});
assert.equal(noAnimalsToFeed.canScore,true,'Tasks requiring an animal must not block points while the last death awaits direction');
assert.ok(gerantParcours.assessDaily({...dailyAnswers,headcount:'4'},{activeCount:3}).missing.includes('headcount'));
assert.equal(gerantParcours.dayPoints('complete'),4);
assert.equal(gerantParcours.dayPoints('complete_late'),2);
assert.equal(gerantParcours.dayPoints('unknown'),-2);
assert.equal(gerantParcours.dayPoints('exempt'),0);
assert.deepEqual(gerantParcours.completionResult(dailyAnswers,{day:'2026-10-03',animals:['SIM01','SIM02','SIM03'],late:false}),{status:'complete',points:4});
assert.deepEqual(gerantParcours.completionResult(dailyAnswers,{day:'2026-10-03',animals:['SIM01','SIM02','SIM03'],late:true}),{status:'complete_late',points:2});
assert.equal(gerantParcours.completionResult({...dailyAnswers,water:'NON_VERIFIE'},{day:'2026-10-03',animals:['SIM01','SIM02','SIM03']}),null,'Unverified answers cannot earn points');
assert.equal(gerantParcours.completionResult({...dailyAnswers,morning:'NON'},{day:'2026-10-03',animals:['SIM01','SIM02','SIM03']}),null,'Unresolved tasks cannot earn points');
assert.equal(gerantParcours.completionResult({...dailyAnswers,incident:'OUI'},{day:'2026-10-03',animals:['SIM01','SIM02','SIM03']}),null,'Unlinked incidents cannot earn points');
assert.equal(gerantParcours.completionResult({...dailyAnswers,weighings:[{id:'SIM01',value:'OUI'}]},
  {day:'2026-10-03',animals:['SIM01','SIM02','SIM03'],dueWeighings:['SIM01'],dueProtocols:[]}),null,'A declared weighing without a saved measurement cannot earn points');
assert.equal(gerantParcours.completionResult({...dailyAnswers,protocols:[{eventId:'ACT',animalId:'SIM01',value:'OUI'}]},
  {day:'2026-10-03',animals:['SIM01','SIM02','SIM03'],dueWeighings:[],dueProtocols:[{id:'ACT',label:'Soin',animals:['SIM01']}]}),null,'A declared care act without a saved record cannot earn points');
const unverifiedCare={...dailyAnswers,protocols:[{eventId:'ACT',animalId:'SIM01',label:'Contrôle',value:'NON_VERIFIE'}]};
const noLongerDue={day:'2026-10-03',animals:['SIM01','SIM02','SIM03'],dueWeighings:[],dueProtocols:[]};
assert.equal(gerantParcours.completionResult(unverifiedCare,noLongerDue),null,
  'A task disappearing from the schedule does not erase its unverified answer');
assert.equal(gerantParcours.completionResult({...unverifiedCare,protocol_review:'third_party'},noLongerDue),null,
  'An unrelated answer cannot bypass the review');
assert.deepEqual(gerantParcours.completionResult({...unverifiedCare,protocols:[{...unverifiedCare.protocols[0],resolution:'third_party'}]},noLongerDue),
  {status:'complete',points:4},'An explicit delegation permits completion without claiming the care was done');
assert.equal(gerantParcours.questionsForDay(unverifiedCare,noLongerDue.animals,noLongerDue.day,[],[{id:'ACT',label:'Contrôle',animals:['SIM01']}],false)
  .filter(q=>q.key==='protocol_review').length,0,'A still-due task uses the normal verification question');
assert.equal(gerantParcours.questionsForDay(unverifiedCare,noLongerDue.animals,noLongerDue.day,[],null,false)
  .filter(q=>q.key==='protocol_review').length,0,'An unavailable schedule is not interpreted as an absent task');
assert.equal(gerantParcours.questionsForDay(unverifiedCare,['SIM02'],noLongerDue.day,[],[],false)
  .filter(q=>q.key==='protocol_review').length,0,'An animal no longer active does not block the current herd');
assert.deepEqual(gerantParcours.completionResult({...dailyAnswers,weighings:[{id:'SIM01',value:'NON',resolution:'third_party'}]},
  {day:'2026-10-03',animals:['SIM01','SIM02','SIM03'],dueWeighings:['SIM01'],dueProtocols:[]}),{status:'complete',points:4},'A third-party dependency is not penalized');
assert.equal(gerantParcours.completionResult({...dailyAnswers,headcount:''},{day:'2026-10-03',animals:[],lastDeathPending:true}),null,'A pending final death cannot earn points');
const fridayAnswers={...dailyAnswers,weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'OUI'};
assert.deepEqual(gerantParcours.completionResult(fridayAnswers,{day:'2026-10-02',animals:['SIM01','SIM02','SIM03']}),{status:'complete',points:4});
assert.equal(gerantParcours.completionResult(dailyAnswers,{day:'2026-10-02',animals:['SIM01','SIM02','SIM03']}),null,'Missing scheduled questions cannot earn points');
assert.equal(gerantParcours.completionResult({...fridayAnswers,weeklyFeed:'NON'},{day:'2026-10-02',animals:['SIM01','SIM02','SIM03']}),null,'A missed weekly task blocks points until resolved');
assert.deepEqual(gerantParcours.completionResult({...fridayAnswers,weeklyFeed:'NON',resolutions:{weeklyFeed:'third_party'}},
  {day:'2026-10-02',animals:['SIM01','SIM02','SIM03']}),{status:'complete',points:4});
assert.equal(gerantParcours.completionResult({...fridayAnswers,weeklyIncidents:'OUI'},{day:'2026-10-02',animals:['SIM01','SIM02','SIM03']}),null,'A reported weekly incident needs follow-up');
assert.deepEqual(gerantParcours.completionResult({...fridayAnswers,weeklyIncidents:'OUI',weeklyIncidentDescription:'Bête malade',resolutions:{weeklyIncidents:'third_party'}},
  {day:'2026-10-02',animals:['SIM01','SIM02','SIM03']}),{status:'complete',points:4});
assert.deepEqual(gerantParcours.weeklyFicheRow('2026-10-02',{headcount:'3',weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'OUI',weekNumber:1}),
  ['Semaine 1','3','OUI','','NON','OUI','',''],'Weekly answers map to the existing Hebdomadaire columns without filling stock');
assert.throws(()=>gerantParcours.weeklyFicheRow('2026-10-03',{headcount:'3',weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'OUI',weekNumber:1}),/vendredi/);
assert.deepEqual(gerantParcours.sopChecklistRow('2026-12-15',{
  facility_waterers:'OUI',facility_equipment:'OUI',facility_health:'OUI'
}),['15/12/2026','OUI','OUI','OUI'],'Daily answers map to the remaining SOP_Check columns');
assert.deepEqual(gerantParcours.sopChecklistRow('2026-12-15',{
  facility_waterers:'NON',facility_waterers_severity:'3',facility_equipment:'OUI',facility_health:'OUI'
}),['15/12/2026','NON','OUI','OUI'],'The SOP sheet stores only its remaining checks');
assert.throws(()=>gerantParcours.sopChecklistRow('2026-12-15',{
  facility_waterers:'OUI',facility_equipment:'NON',facility_health:'OUI'
}),/Niveau d’urgence manquant/);
assert.deepEqual(projectParcoursEntry(['fixture_projection_daily_01','2026-10-01#1','2026-10-03','termine',JSON.stringify({answers:dailyAnswers})]),[
  {sheet:'Fiche_Quotidienne',range:'Fiche_Quotidienne!A:G',key:'2026-10-03',values:['03/10/2026','3','OUI','OUI','OUI','NON','']}
]);
const projectedFriday=projectParcoursEntry(['fixture_projection_weekly_01','2026-10-01#1','2026-10-02','termine',JSON.stringify({answers:fridayAnswers})]);
assert.deepEqual(projectedFriday.map(item=>item.sheet),['Fiche_Quotidienne','Hebdomadaire']);
assert.deepEqual(projectedFriday[1].values,['Semaine 1','3','OUI','','NON','OUI','','']);
const dailySopAnswers={...dailyAnswers,weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'OUI',facility_waterers:'OUI',facility_equipment:'OUI',facility_health:'OUI'};
assert.equal(gerantParcours.completionResult(dailyAnswers,{day:'2026-12-15',animals:['SIM01','SIM02','SIM03'],sopDue:true}),null,
  'A due checklist must be completed before the daily report');
assert.deepEqual(gerantParcours.completionResult(dailySopAnswers,{day:'2026-12-15',animals:['SIM01','SIM02','SIM03'],sopDue:true}),
  {status:'complete',points:4});
assert.deepEqual(projectParcoursEntry(['fixture_sop_daily_001','2026-12-01#1','2026-12-15','termine',JSON.stringify({answers:dailySopAnswers,sopDue:true})])
  .map(item=>item.sheet),['Fiche_Quotidienne','SOP_Check'],'A due checklist projects on a non-monthly date');
assert.deepEqual(projectParcoursEntry(['fixture_sop_already_done_001','2027-01-01#1','2027-01-01','termine',JSON.stringify({answers:fridayAnswers,sopDue:false})])
  .map(item=>item.sheet),['Fiche_Quotidienne','Hebdomadaire'],'Projection follows the explicit daily SOP status');
const projectedDailyAfterSop=projectParcoursEntry(['fixture_sop_daily_after_01','2026-12-15#1','2026-12-16','termine',
  JSON.stringify({answers:dailySopAnswers,sopDue:true})]);
assert.deepEqual(projectedDailyAfterSop.map(item=>item.sheet),['Fiche_Quotidienne','SOP_Check'],
  'The next day can write another SOP checklist after yesterday’s check');
assert.deepEqual(projectParcoursEntry(['fixture_projection_periodic_01','2026-05-01#1','2026-05-01','termine',
  JSON.stringify({answers:dailySopAnswers,sopDue:true})]).map(item=>item.sheet),['Fiche_Quotidienne','Hebdomadaire','SOP_Check']);
const projectedIncident=projectParcoursEntry(['fixture_projection_incident_01','2026-10-01#1','2026-10-03','termine',JSON.stringify({answers:{...dailyAnswers,
  incident:'OUI',incidentType:'sante',incidentId:'SIM01',incidentSeverity:'2',incidentDescription:'Bête blessée'}})]);
assert.deepEqual(projectedIncident.map(item=>item.sheet),['Fiche_Quotidienne','Incidents']);
assert.deepEqual(projectedIncident[1].values,['03/10/2026','SIM01','Bête malade ou blessée','2','Bête blessée','','NON']);
const pendingDeathAnswers={...dailyAnswers,incident:'OUI',incidentType:'deces',incidentId:'SIM01',incidentSeverity:'3',incidentDescription:'Bête morte'};
for (const id of ['', ' ', '__tous__', ' __tous__ ']) {
  assert.throws(()=>gerantParcours.incidentFicheRow('2026-10-04',{...pendingDeathAnswers,incidentId:id}),/Incident incomplet/,
    'A death report must identify one animal');
}
assert.deepEqual(projectPendingDeathEntry(['fixture_pending_death_01','2026-10-01#1','2026-10-04','brouillon',JSON.stringify({answers:pendingDeathAnswers})]),[
  {sheet:'Incidents',range:'Incidents!A:G',key:JSON.stringify(['04/10/2026','SIM01','Décès à confirmer']),values:['04/10/2026','SIM01','Décès à confirmer','3','Bête morte','','NON']}
],'A complete death declaration is projected before the daily questionnaire can finish');
assert.deepEqual(projectPendingDeathEntry(['fixture_pending_death_02','2026-10-01#1','2026-10-04','brouillon',JSON.stringify({answers:{...pendingDeathAnswers,incidentDescription:''}})]),[],
  'An incomplete death declaration is not projected');
const weatherNow=Date.parse('2026-10-03T18:00:00Z');
const weatherHours=Array.from({length:14},(_,index)=>({
  time:new Date(weatherNow+index*3600000).toISOString().slice(0,16),rain:0,code:0
}));
weatherHours[12].rain=5;
assert.match(gerantParcours.weatherNotice(weatherNow,weatherHours).text,/Forte pluie prévue demain vers 06 h/,'An event exactly 12 hours away is included');
weatherHours[12].rain=0;weatherHours[13].code=95;
assert.equal(gerantParcours.weatherNotice(weatherNow,weatherHours),null,'A storm beyond 12 hours is not shown');
weatherHours[1].code=95;
assert.match(gerantParcours.weatherNotice(weatherNow,weatherHours).text,/Orage prévu vers 19 h/);
weatherHours[1].code=0;weatherHours[1].rain=4.9;
assert.equal(gerantParcours.weatherNotice(weatherNow,weatherHours),null,'Rain below the agreed threshold is not an alert');
assert.throws(()=>gerantParcours.weatherNotice(weatherNow,weatherHours.slice(0,12)),/incomplètes/);
weatherHours[1].rain=5;
assert.match(gerantParcours.weatherNotice(weatherNow,weatherHours.slice(0,12)).text,/Forte pluie.*Météo incomplète/);
const eveningForecast=Array.from({length:25},(_,index)=>({
time:new Date(weatherNow+index*3600000).toISOString().slice(0,16),rain:0,code:0
}));
const eveningEnd=weatherNow+24*3600000;
eveningForecast[23].code=95;
assert.match(gerantParcours.weatherNotice(weatherNow,eveningForecast,eveningEnd).text,/Orage prévu demain vers 17 h/);
eveningForecast[23].code=0;eveningForecast[24].rain=5;
assert.equal(gerantParcours.weatherNotice(weatherNow,eveningForecast,eveningEnd),null,'The following 18 h is outside the 24-hour window');
eveningForecast[0].rain=5;
assert.match(gerantParcours.weatherNotice(weatherNow+1800000,eveningForecast,eveningEnd).text,/Forte pluie prévue vers 18 h/,
'An ongoing alert in the current hour is included');
eveningForecast[0].rain=0;
assert.throws(()=>gerantParcours.weatherNotice(weatherNow,eveningForecast.slice(0,23),eveningEnd),/incomplètes/);
assert.deepEqual(gerantParcours.dailyFicheRow('2026-10-03',dailyAnswers),['03/10/2026','3','OUI','OUI','OUI','NON',''],
  'Daily answers map exactly to the existing seven Fiche_Quotidienne columns');
assert.deepEqual(gerantParcours.dailyFicheRow('2026-10-03',{...dailyAnswers,afternoon:'NON',resolutions:{afternoon:'third_party'}}),
  ['03/10/2026','3','NON','OUI','OUI','NON',''],'Any missed meal maps to the existing single nourris field');
assert.deepEqual(gerantParcours.dailyFicheRow('2026-10-03',{...dailyAnswers,incident:'OUI',incidentId:'SIM01',incidentDescription:'Bête blessée'}),
  ['03/10/2026','3','OUI','OUI','OUI','OUI','Voir onglet Incidents'],
  'Incident details are recorded once in Incidents; the daily sheet only points to the register');
assert.deepEqual(gerantParcours.incidentFicheRow('2026-10-03',{incident:'OUI',incidentId:'SIM01',incidentType:'sante',incidentSeverity:'2',incidentDescription:'Bête blessée'}),
  ['03/10/2026','SIM01','Bête malade ou blessée','2','Bête blessée','','NON']);
assert.deepEqual(gerantParcours.incidentFicheRow('2026-10-03',{incident:'OUI',incidentId:'SIM01',incidentType:'deces',incidentSeverity:'3',incidentDescription:'Signalé à la RGA'}),
  ['03/10/2026','SIM01','Décès à confirmer','3','Signalé à la RGA','','NON'],'A reported death must not appear as confirmed');
assert.equal(gerantParcours.incidentFicheRow('2026-10-03',{incident:'NON'}),null);
assert.throws(()=>gerantParcours.incidentFicheRow('2026-10-03',{incident:'OUI',incidentType:'sante',incidentDescription:'Bête blessée'}),/Incident incomplet/);
assert.equal(gerantParcours.completionResult({...dailyAnswers,incident:'OUI',incidentId:'SIM01'},{day:'2026-10-03',animals:['SIM01','SIM02','SIM03']}),null,
  'An incident without a description cannot be finalized');
assert.throws(()=>gerantParcours.dailyFicheRow('2026-10-03',{...dailyAnswers,incident:'OUI',incidentId:'SIM01'}),/Description de l’incident requise/);
assert.throws(()=>gerantParcours.dailyFicheRow('2026-10-03',{...dailyAnswers,water:'NON_VERIFIE'}),/Réponse quotidienne incomplète/);
assert.deepEqual(gerantParcours.completionReward({status:'termine',payload:{reward:{status:'complete',points:4}}}),{points:4,message:'Merci pour ton travail.'});
assert.deepEqual(gerantParcours.completionReward({status:'termine',payload:{reward:{status:'complete_late',points:2}}}),{points:2,message:'Merci pour ton travail.'});
assert.deepEqual(gerantParcours.completionReward({status:'termine',payload:{reward:{status:'complete',points:4,cycleTotal:8}}}),
  {points:4,message:'Merci pour ton travail.',cycleTotal:8},'A verified cycle snapshot remains available for the archive');
assert.equal(gerantParcours.completionReward({status:'brouillon',payload:{reward:{status:'complete',points:4}}}),null);
assert.equal(gerantParcours.completionReward({status:'incertain',payload:{reward:{status:'complete',points:4}}}),null);
assert.equal(gerantParcours.completionReward({status:'termine',payload:{reward:{status:'complete',points:2}}}),null,'Inconsistent reward metadata cannot display points');
assert.equal(gerantParcours.completionReward({status:'termine',payload:{}}),null,'No points are invented for an old completed record');
assert.deepEqual(gerantParcours.cycleScoreArchive({days:{
  '2026-10-01#1|2026-10-02':{status:'termine',payload:{reward:{status:'complete',points:4,cycleTotal:4}}},
  '2026-10-01#1|2026-10-03':{status:'termine',payload:{reward:{status:'complete_late',points:2,cycleTotal:6}}},
  '2026-11-01#2|2026-11-03':{status:'termine',payload:{reward:{status:'complete',points:4}}}
}}),[{cycle:'2026-10-01#1',through:'2026-10-03',points:6}],
  'Only cycles with a verified cumulative snapshot appear in the archive');
assert.equal(gerantParcours.cycleScore([{day:'2026-10-02',status:'complete_late'}]),2);
assert.equal(gerantParcours.cycleScore([{day:'2026-10-02',status:'missed'}]),0);
assert.equal(gerantParcours.cycleScore([{day:'2026-10-03',status:'complete'},{day:'2026-10-02',status:'complete_late'}]),6);
assert.throws(()=>gerantParcours.cycleScore([{day:'2026-10-02',status:'complete'},{day:'2026-10-02',status:'missed'}]),RangeError);
const scoreJournal={days:{
  '2026-10-01#1|2026-10-01':{status:'termine',payload:{reward:{status:'complete',points:4}}},
  '2026-10-01#1|2026-10-03':{status:'termine',payload:{reward:{status:'complete_late',points:2}}},
  '2026-10-01#1|2026-10-04':{status:'brouillon',payload:{answers:{resolutions:{morning:'third_party'}}}}
}};
assert.deepEqual(gerantParcours.scoreThrough({cycle:'2026-10-01#1',startDay:'2026-10-01',endDay:'2026-10-05',journal:scoreJournal}),
  {points:2,missed:2,complete:1,late:1,exempt:1},'Missed days are penalized once and third-party delays are exempt');
assert.deepEqual(gerantParcours.scoreThrough({cycle:'2026-10-01#1',startDay:'2026-10-05',endDay:'2026-10-06',journal:scoreJournal}),
  {points:0,missed:2,complete:0,late:0,exempt:0},'Cumulative points never go below zero');
assert.deepEqual(gerantParcours.scoreThrough({cycle:'2026-10-01#1',startDay:'2026-10-05',endDay:'2026-10-06',journal:scoreJournal,
  exemptRanges:[{start:'2026-10-05',end:'2026-10-06'}]}),{points:0,missed:0,complete:0,late:0,exempt:2},'Death-pending days are exempt');
assert.deepEqual(gerantParcours.pendingDeathAnimalIds([
  {id:'SIM01',type:'Décès à confirmer',clos:'NON'},
  {id:'SIM02',type:'Décès à confirmer',clos:'OUI'},
  {id:'SIM03',type:'Bête absente',clos:'NON'},
  {id:'SIM01',type:'Décès à confirmer',clos:'NON'}
],['SIM01']),[],'Confirmed deaths are not pending, even if a mirror incident remains open');
assert.deepEqual(gerantParcours.pendingDeathAnimalIds([{id:'SIM01',type:'Décès à confirmer',clos:'NON'}],[]),['SIM01']);
assert.deepEqual(gerantParcours.dailyQuestions({},[]).map(question=>question.key),['enclosure','incident'],
  'When all animals await direction, no headcount or animal-care tasks are asked');
assert.deepEqual(gerantParcours.questionsForDay({},[],'2026-10-02').map(question=>question.key),['enclosure','incident'],
  'Weekly weighing and feeding are skipped when the herd is awaiting direction');
assert.equal(gerantParcours.cycleKey('2026-10-01',2),'2026-10-01#2');
assert.throws(()=>gerantParcours.cycleKey('2026-10-01',0),RangeError);
const journalDraft=['fixture_event_123456789','2026-10-01#1','2026-10-02','brouillon','{"answers":{"water":"OUI"}}'];
const journalSecond=['fixture_event_987654321','2026-10-01#1','2026-10-02','brouillon','{"answers":{"water":"NON"}}'];
const journalDone=['fixture_event_complete_01','2026-10-01#1','2026-10-02','termine','{"answers":{"water":"OUI"}}'];
const journalLate=['fixture_event_tardy_0001','2026-10-01#1','2026-10-02','brouillon','{"answers":{"water":"NON"}}'];
const journal=gerantParcours.readJournal([journalDraft,journalDraft,journalSecond,journalDone,journalLate]);
assert.equal(journal.duplicates,1,'Retried events are counted only once');
assert.equal(journal.days['2026-10-01#1|2026-10-02'].status,'termine');
assert.equal(journal.days['2026-10-01#1|2026-10-02'].payload.answers.water,'OUI');
assert.equal(journal.days['2026-10-01#1|2026-10-02'].history.length,2,'Previous drafts remain in the journal history');
assert.equal(journal.conflicts[0].reason,'completed','A late draft cannot overwrite a completed report');
const journalUnknown=['fixture_event_unknown_001','2026-10-01#1','2026-10-02','incertain','{"answers":{"headcount":"2"},"unknownQuestion":"morning"}'];
const unknownJournal=gerantParcours.readJournal([journalDraft,journalUnknown,journalLate]);
assert.equal(unknownJournal.days['2026-10-01#1|2026-10-02'].status,'incertain');
assert.equal(unknownJournal.conflicts[0].reason,'completed','An uncertain previous-day report must not be silently overwritten');
assert.equal(gerantParcours.previousDraftDay('2026-10-01#1','2026-10-03',unknownJournal),null);
assert.throws(()=>gerantParcours.readJournal([['fixture_event_unknown_002','2026-10-01#1','2026-10-02','incertain','{}']]),RangeError);
assert.throws(()=>gerantParcours.readJournal([['fixture_event_unknown_003','2026-10-01#1','2026-10-02','incertain','{"answers":{},"unknownQuestion":"weighing"}']]),RangeError);
assert.equal(gerantParcours.readJournal([journalDraft,[...journalDraft.slice(0,4),'{}']]).conflicts[0].reason,'duplicate_id');
assert.throws(()=>gerantParcours.readJournal([['fixture_event_123456789','2026-10-01#1','2026-09-30','brouillon','{}']]),RangeError);
const sameDayCycles=gerantParcours.readJournal([journalDraft,['fixture_event_cycle_two_1','2026-10-01#2','2026-10-02','brouillon','{}']]);
assert.equal(Object.keys(sameDayCycles.days).length,2,'Cycles starting on the same day must remain distinct');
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
for (const match of previewHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
  new vm.Script(match[1]);
}
const context = vm.createContext({
  CYCLE: {dateDebut: '2026-10-01', poidsDepart: 270, betes: [], peseeFreq: 30},
  GERANT_PARCOURS_SCORE_START: '2026-12-13',
  _parcoursMethodRevision: 0,
  _configAppSyncQueue: Promise.resolve(),
  _configAppBaselineErrors: {},
  sessionStorage: (()=>{const values=new Map();return {
    getItem:key=>values.has(key)?values.get(key):null,
    setItem:(key,value)=>values.set(key,value),
    removeItem:key=>values.delete(key)
  };})(),
  _nowDakar: () => ({year:2026,month:12,day:13,hour:12,minute:0,weekday:0}),
  todayISO: () => '2026-12-13',
  BoanWeightEstimation: weightEstimation, BoanSopProtocol:sopProtocolDefault, BoanGerantParcours:gerantParcours,
  BoanTreasuryLedger:treasuryLedger,
  BoanCycleSales:require('../services/cycle-sales.js'),
  GERANT_LOCAL_DEATH_CACHE:{controller:null,raw:null,cycle:'',reports:[]},
  GERANT_LOCAL_DEATH_ERROR:'',
  GERANT_DEATH_REPORT_UI:{open:false,form:null,error:'',saved:false},
  GERANT_QUARANTINE:{running:null,sent:{},error:''},
  GERANT_PARCOURS_GROUP_JOB:null,GERANT_PARCOURS_GROUP_NOTICE:'',
  FONDATEUR_QUARANTINE:null,GERANT_PARCOURS_DECISION:null,
  GERANT_RATION_SYNC: {loading:false,error:'',versions:null,key:''},
  GERANT_PARCOURS_INVENTORY: {open:false},
  _storeSoldCache:()=>{},
  _storeDeathCache:()=>{},_readDeathCache:()=>({error:''}),_herdCacheWarning:()=> 'Mortalités non confirmées',
  _offlineWrites:()=>[]
});
for (const name of [
  'lsGet', 'lsSet', 'normalizeCycleDate', '_validCalendarDay', 'parseISO', '_peseeDateValue', '_sopEntryAfterReset', '_hasStockData',
  '_sopEntryMatchesEvent', '_sopCreateId', '_sopFallbackId', '_normalizeSopProtocol', '_sopSave', '_sopDel', '_sopReset', '_syncSopProtocol',
  '_notifySopProjection', 'chSub', 'doLogin', '_defaultSubForTab', '_getSubtabsForTab', '_normalizeSubForTab', 'pageApp',
  '_gmqLabel', '_scopeLegacyWeighings', '_scopeTypedWeighings', '_scopeHealthRows', '_setHealthCycleError', '_scopeIncidentRows', '_setIncidentCycleError', '_setWeighingError', '_mergeGmqPesees', '_peseeReference', '_applyGmqToPesees', '_gmqSummary',
  'addHistory', '_historyEntryKey', '_liveIncidentsFromRows', '_sopActiveBeteIds', '_sopDoneBeteIds', '_sopScheduleSummary', '_fallbackCycleConflict',
  '_sopInlineSave', '_sopValider', 'buildHistoryFromSheets', '_mergeMirroredRows', '_readSharedRows',
  'loadLiveData', 'loadPesees', 'pickLatestCycleDate', '_refreshGmqFromPesees', '_refreshOnForeground',
  'refreshActorData', '_cycleClosureData', '_cycleClosureValidationError', '_cycleIndividualGain', '_archiveCycle', '_cycleArchiveId',
  '_ouvrirModalInit', '_verifyCycleFirstFicheRows', 'saveCycle', '_syncPendingCycleSetup', '_captureCycleOperationalArchive', '_prepareCycleTransitionArchives', '_cycleArchiveDetailHtml', '_hasConfirmedCycleRevenue', '_cycleSaveValidationError',
  '_configAppRows', '_configAppBaselineRead', '_configAppHasLocalChanges', '_configAppBaselineSave', '_configAppPinTransitionBaseline',
  '_syncConfigObjectives', '_syncConfigAppOnce', '_syncCycle', 'saveObjectifs',
  '_openCycleInitModal', '_previewCycleInventory', 'addModalStock', 'removeModalStock', 'addBeteModal', '_cycleRaceEntry', '_cycleRaceName', '_setCycleRace', '_cycleFoirailEntry', '_cycleFoirailName', '_setCycleFoirail', '_ficheValidationError',
  '_peseeValidationError', 'addStockLigne', '_santeValidationError',
  '_typedWeighingDateError', '_balanceWeighingValidationError', '_tapeEstimateValidationError', '_typedWeighingGain',
  '_appendTypedWeighingRow', 'saveBalanceWeighing', 'saveTapeEstimate', 'loadTypedWeighingHistory',
  '_taskToRowVals', '_venteCnaasTaskKey', '_venteCnaasMatches', '_taskBelongsToCurrentCycle', '_cloneVenteCnaasTask', '_mergeVenteCnaasTasks', '_getVenteCnaasTasks', '_getVenteCnaasPendingTasks', '_queueVenteCnaasTask', '_resolveVenteCnaasTaskRowIndex', '_updateVenteCnaasTaskInSheet', '_markVenteCnaasDone',
  'ensureTypedWeighingSheet',
  '_offlineCycleScoped', '_offlineCycleKey', '_pendingWriteMatchesCycle', '_offlineWritesForMutation', '_enqueueOfflineWrite', '_replayOfflineWrite', '_offlinePendingResult', '_sendOfflineTableWrite', 'appendRow',
  '_sopValidationError', '_bilanValidationError', 'bilanDejaFaitCetteSemaine', 'joursSince', 'sopDejaFait', '_sopDoneToday', '_sopCurrentStatus', '_sopStatusLabel', '_dashboardLatestDate', '_dashboardDaysSince', '_sidebarPeseeStatus', '_weighingBannerText', '_stockCoverageStatus', '_stockCoverageAlert', '_sidebarStockStatus',
  '_submitActual', 'doSubmit', 'isoToFr', 'yn', '_projectionConfidenceLabel', '_marketPriceValidationError', '_initMarketFormDates',
  '_feedPriceValidationError', '_saleValidationError', '_feedStockStatus', '_feedStockLine', '_feedNextPurchaseText', '_feedStockStatusHtml', '_feedCanonicalType', '_feedActiveHeads', '_feedIso', '_feedStockSource', '_dashboardStockSummary', '_dashboardStockCoverage', '_dashboardStockForecast', '_stockScoreContribution', '_dashboardGmqContribution', '_stockPageSync', '_stockPageGo', '_stockPageRestore', '_dashboardStockPanel', '_treasuryExpenseMetrics', '_treasuryFloor', 'gc',
  '_resetCycleForms', '_clearCycleActivityMarkers', '_marketCyclePrices', '_simDefaultInputs',
  '_cnaasPremium', '_mortalityRisk', '_breakEvenPrice', '_isLocalRace', '_herdExoticShare', '_expectedIndemnityPerDeath',
  '_feedPlanTypes', '_feedMovementSummary', 'stockSyntheseHtml', '_feedPlanDefaults', '_feedPlanVersionForDate', '_feedCycleMonth', '_feedPlanForDate', '_feedPlanHtml', '_feedMealIcon', '_feedTodayHtml', '_commercialHistoryNotice', '_subtabIcon', 'viewLiv', '_dashboardGmqStatus', '_kpiFinalProjection', '_kpiRevenueProjection', 'exportKpiPDF', 'exportPDF', 'getSaisieSubtabs', 'initSwipe',
  '_feedPlanEditorBase', '_nextFeedPlanDate', '_feedPlanEditorValidationError', 'openFeedPlanEditor', 'saveFeedPlanVersion',
  '_parcoursCreateId', '_deathReportDraftKey', '_deathReportOpen', '_deathReportInput', '_deathReportSave',
  '_parcoursDeathReportFlush', '_deathReportHtml',
  '_themeToggleButton', '_parcoursController', '_parcoursRead', '_parcoursSaveDraft', '_parcoursSaveFinished', '_parcoursSaveUnknown', '_parcoursFlush',
  '_parcoursQuarantineSync', '_parcoursQuarantinePage', '_parcoursQuarantineRecordHtml', '_parcoursQuarantineHtml', '_parcoursSendConflictCopies',
  '_parcoursDecisionButtons', '_parcoursDecisionPrepare', '_parcoursCorrectionPrepare', '_parcoursDecisionHtml', '_parcoursDecisionSave',
  '_parcoursAcceptReviewCopy', '_parcoursEditReviewCopy', '_parcoursReviewCurrentAnswers',
  '_parcoursMonitorOpen', '_parcoursMonitorReload', '_parcoursMonitorHtml', '_isPendingDeathIncident', '_parcoursPendingDeathIds', '_parcoursRefusalMatches', '_pendingDeathIdsForHerd',
  '_contactPhoneForSheet', '_contactToRowVals', '_cloneContactRef', '_contactDefault', '_contactsNowLabel', '_parseContactTs', '_rgaDialNumber', '_rgaQuickContactsHtml', '_openRgaContactSettings', 'pageResetPwd', 'pageClotureCycle',
  '_parcoursMethodKey', '_parcoursMethodPending', '_parcoursMethodConfig', '_parcoursCheckCurrentWeighingMethod',
  '_parcoursWeighingMethodHtml', '_parcoursSetCurrentWeighingMethod',
  '_parcoursArchiveCycleScore',
  '_treasuryId', '_treasuryCurrentMonth', '_treasuryMoney', '_treasuryRender', '_treasuryConfirmReversal', '_treasurySavingsAction', '_treasurySavingsSubmit', '_treasuryRetrySavings', '_treasuryError', '_treasuryParseAssignments', '_treasuryCycleOpening', '_treasuryDurableKey', '_treasuryDurableRead', '_treasuryDurableValidate', '_treasuryDurableSave', '_treasuryDurableClear', '_treasuryWithLock', '_treasurySetOpeningCycle', '_treasuryRetryAssignment', '_treasuryCycleExpenses', '_treasuryCycleBalance', '_treasuryPeriodSnapshot', '_treasuryCycleSnapshot', '_treasuryHistoricalExpenseActions', '_treasuryDashboardCard', '_loadTreasuryLedger', '_treasuryPendingKey', '_treasuryReadPending', '_treasurySavePending', '_treasuryClearPending', '_treasuryEventMatches', '_treasuryRetryPending', '_treasuryAppend', 'sheetsProxy',
  'openParcoursDeathDecision', '_parcoursDeathActionHtml', '_parcoursEnsureConfirmedDeathRow', '_parcoursCloseDeathIncidentOnSid', 'submitParcoursDeathDecision',
  '_parcoursNoHerdExemptRanges', '_parcoursScoreThrough', '_parcoursScoreSnapshot', '_parcoursScorePanel',
  '_normCell', '_frDateLoose', '_cycleSetupPending', '_closeIncidentOnSid', 'submitCloseInc',
  '_parcoursHasPendingSourceWrites', '_parcoursWeighingRows', '_parcoursScreenContext', '_parcoursScreenCurrent', '_parcoursScreenNext', '_parcoursScreenApply', '_parcoursScreenOpen', '_parcoursScreenSave', '_parcoursScreenFinish', '_parcoursScreenAutoFinish', '_parcoursScreenAnswer', '_parcoursScreenResolve', '_parcoursScreenSync',
  '_parcoursTextDraftKey', '_parcoursTextDraftSubject', '_parcoursTextDraftValue', '_parcoursTextChanged',
  '_parcoursInputDraftKey', '_parcoursPersistInput', '_parcoursInputChanged', '_parcoursRestoreInput', '_parcoursMarkInputUncertain',
  '_parcoursScreenRebase', '_parcoursRetrySources',
  '_parcoursScreenTextAnswer', '_parcoursWeighingNext', '_parcoursWeighingBack', '_parcoursScreenSaveWeighing', '_appendMirroredRows', '_parcoursAppendCareRow', '_parcoursScreenSaveCare',
  '_parcoursGroupKey', '_parcoursGroupPersist', '_parcoursGroupOpen', '_parcoursGroupSelect', '_parcoursGroupSelectAll', '_parcoursGroupDescription', '_parcoursGroupSave',
  '_parcoursScreenPick', '_parcoursScreenBack', '_parcoursScreenReview', '_parcoursScreenRetry', '_parcoursScreenAskUnknown', '_parcoursScreenConfirmUnknown', '_parcoursScreenResolveWeighing', '_parcoursScreenResolveProtocol', '_parcoursRationKey', '_parcoursRationOpen', '_parcoursRationRefresh', '_parcoursRationHtml', '_parcoursScreenPage', '_parcoursPhone', '_parcoursEmergencyOpen', '_escHtml',
  '_parcoursScreenWaitWeighing', '_parcoursRefreshWeighingMethod', '_parcoursOpenExtra', '_parcoursCloseExtra', '_parcoursExtraHtml', '_parcoursExtraAnimalSelect', '_parcoursExtraCompletedAnimals', '_parcoursExtraPendingAnimals', '_parcoursPreviousTapeValues', '_parcoursExtraWeighingSelect', '_parcoursSaveExtraCare', '_parcoursSaveExtraWeighing', '_parcoursWeatherRefresh',
  'toggleLight', 'applyLight', 'fetchMeteo',
  'saveMvts', '_parcoursInventoryTypes', '_parcoursInventoryKey', '_parcoursInventoryOpen', '_parcoursInventoryChanged',
  '_parcoursInventoryStatus', '_parcoursSaveInventory', '_parcoursInventoryHtml', '_parcoursWeatherHtml',
  '_gerantPreviewEnabled', '_gerantPreviewLoad', '_gerantPreviewSave', '_gerantPreviewBack', '_gerantPreviewRestart',
  '_gerantPreviewApplyTheme', '_gerantPreviewToggleTheme',
  '_gerantPreviewQuestions', '_gerantPreviewAnswer', '_gerantPreviewTextAnswer', '_gerantPreviewResolve', '_gerantPreviewPage'
]) {
  const sourceHtml = name.startsWith('_gerantPreview') ? previewHtml : html;
  const start = sourceHtml.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' must exist');
  const lines = sourceHtml.slice(start).split('\n');
  let source = '';
  let script;
  for (const line of lines) {
    source += line + '\n';
    try { script = new vm.Script(source); break; } catch {}
  }
  assert.ok(script, name + ' must parse');
  script.runInContext(context);
}
{
  const keys=['S','CYCLE','LIVE','MOCK','_pendingDeathIdsForHerd'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    Object.assign(context,{
      S:{user:'fondateur',_clotureOpen:true,_clotureData:{}},
      CYCLE:{dateDebut:'2026-11-24',nbBetes:2,betes:[{id:'B01'},{id:'B02'}]},
      LIVE:{loaded:true,beteIds:[],sold:['B01','B02'],deceased:[],pesees:[
        {date:'24/12/2026',gmqDays:30,gain:30},{date:'24/12/2026',gmqDays:30,gain:45}
      ]},
      MOCK:{betes:0,gmq:1.25,treso:1450000},
      _pendingDeathIdsForHerd:()=>[]
    });
    let closure=context.pageClotureCycle();
    assert.match(closure,/>0<\/div><div[^>]*>bêtes<\/div>/,'Zero remaining animals must not revert to the opening herd');
    assert.match(closure,/>1\.25<\/div><div[^>]*>kg\/j GMQ<\/div>/);
    assert.doesNotMatch(closure,/bénéf\. estim\./,'Treasury minus capital is not the archived profit');
    context.LIVE.pesees=[];
    closure=context.pageClotureCycle();
    assert.match(closure,/>—<\/div><div[^>]*>kg\/j GMQ<\/div>/,'A missing weighing interval is not a zero GMQ');
  } finally { Object.assign(context,saved); }
}
{
  const keys=['S','CYCLE','LIVE','_findContactByType','_getSopProtocol','_sopActiveBeteIds','_sopDoneBeteIds'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    Object.assign(context,{
      S:{user:'fondateur',sub:'sopvet',msg:'',_resetGoCheck:false},
      CYCLE:{dateDebut:'2026-12-01',gonogo:{},initialized:false},
      LIVE:{incidents:[]},_findContactByType:()=>null,
      _getSopProtocol:()=>[
        {id:'done',j:1,type:'sante',label:'Acte réalisé',ico:'🩺'},
        {id:'late',j:2,type:'sante',label:'Acte en retard',ico:'🩺'},
        {id:'soon',j:15,type:'sante',label:'Acte proche',ico:'🩺'},
        {id:'future',j:30,type:'sante',label:'Acte futur',ico:'🩺'}
      ],
      _sopActiveBeteIds:()=>['B01'],
      _sopDoneBeteIds:event=>event.id==='done'?['B01']:[]
    });
    const reset=context.pageResetPwd();
    assert.match(reset,/class="confirm-inner cycle-confirm"/);
    assert.match(reset,/class="cycle-confirm-submit"[^>]*disabled/);
    context.S._resetGoCheck=true;
    assert.match(context.pageResetPwd(),/cycle-confirm-consent is-checked/);
    assert.doesNotMatch(context.pageResetPwd(),/class="cycle-confirm-submit"[^>]*disabled/);
    let view=context.viewLiv();
    assert.match(view,/class="sop-vet"/);
    assert.doesNotMatch(view,/class="al al-o">Calendrier indicatif/,'Routine protocol guidance is not shown as an alert');
    assert.match(view,/<details class="sop-note"[^>]*><summary>Informations sur le protocole<\/summary>/,
      'Protocol guidance remains available without cluttering the calendar');
    assert.match(view,/Faites valider les actes et leurs dates par un vétérinaire/);
    assert.match(view,/class="sop-event is-done"[\s\S]*Acte réalisé[\s\S]*Acte enregistré/);
    assert.match(view,/class="sop-event is-late"[\s\S]*Acte en retard[\s\S]*En retard/);
    assert.match(view,/class="sop-event is-soon"[\s\S]*Acte proche[\s\S]*Dans 3 j/);
    assert.match(view,/class="sop-event"[\s\S]*Acte futur/);
    context.S._sopEd={idx:-1,j:30,type:'sante',label:'',note:''};
    assert.match(context.viewLiv(),/class="sop-editor"[\s\S]*_sopSave\(true\)/);
    context.CYCLE.dateDebut='';
    view=context.viewLiv();
    assert.match(view,/Cycle non démarré/);
    assert.match(view,/class="sop-event-status"[^>]*>Non démarré/);
  } finally { Object.assign(context,saved); }
}
{
  const dashboard=vm.createContext({
    S:{user:'fondateur'}, CYCLE:{dateDebut:'2026-10-01',numCycle:1,dureeMois:8,nbBetes:4,peseeFreq:30},
    LIVE:{loaded:true,pesees:[],deceased:[],incidents:[]}, MOCK:{betes:4,gmq:0,stock:0}, HISTORY:[],
    SPARK:{betes:[],gmq:[],stk:[]}, METEO:{loaded:false},
    calcSemaine:()=>2, calcStockLocal:()=>0, _feedActiveHeads:()=>3, _hasStockData:()=>false, _dashboardLatestDate:()=>null,
    _nowDakar:()=>({year:2026,month:10,day:10,weekday:6}), today:()=>'10/10/2026',
    bilanDejaFaitCetteSemaine:()=>false, _gmqLabel:()=>'GMQ moyen', gc:()=>'', sparkline:()=>'',
    _parcoursMonitorHtml:()=>'<div>Suivi terrain</div>',
    _parcoursQuarantineHtml:()=>{throw new Error('Le tableau de bord ne doit pas charger les copies');},
    _venteCnaasBannerHtml:()=>'<div>Alerte CNAAS</div>',
    _treasuryCycleSnapshot:()=>({value:{balance:125000}}), _treasuryMoney:value=>value+' FCFA',
    _escHtml:value=>String(value), setTimeout:()=>{}, animateCounters:()=>{},
    _getVenteCnaasPendingTasks:()=>[], _isPendingDeathIncident:()=>false,
    _feedStockStatus:()=>({heads:3}), _feedStockSource:()=>({}), _feedActiveHeads:()=>3,
    _dashboardStockSummary:()=>[], _stockPageType:'', parseISO:value=>new Date(value+'T00:00:00Z')
  });
  for (const name of ['_peseeDateValue','normalizeCycleDate','_treasuryDashboardCard','_founderDashboardInputs','_dashboardStockPanel','_dashboardGmqStatus','viewDash']) {
    let source='';
    for (const line of html.slice(html.indexOf('function '+name+'(')).split('\n')) {
      source+=line+'\n';
      try { new vm.Script(source).runInContext(dashboard); break; } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    assert.equal(typeof dashboard[name],'function',name+' must be available to the dashboard fixture');
  }
  let rendered=dashboard.viewDash();
  assert.match(rendered,/class="cnt role-dashboard founder-dashboard"/);
  assert.match(rendered,/Mois 1 \/ 8 · 3 bêtes actives/,'Dashboard active count uses the same effective herd as stock and projections');
  assert.match(rendered,/data-count="3">3<\/strong>/,'Dashboard KPI uses the effective active-head count');
  assert.match(rendered,/GMQ moyen<\/span><strong class="founder-metric-value">—<\/strong>/,
    'An absent GMQ must not receive a counter that turns the dash into zero');
  assert.match(rendered,/Stock aliments<\/span><strong class="founder-metric-value">—<\/strong>/,
    'Unknown stock must not be animated into a confirmed zero');
  assert.ok(rendered.indexOf('Indicateurs Cycle')<rendered.indexOf('Saisies du gérant'));
  assert.match(rendered,/Ventes encaissées − dépenses du cycle/);
  assert.match(rendered,/Alerte CNAAS/);
  assert.doesNotMatch(rendered,/Copies à vérifier|Copies non intégrées aux fiches/,
    'The quarantine panel is not displayed on the dashboard');
  assert.match(rendered,/Stock inconnu/);
  assert.match(rendered,/Non envoyé/);
  dashboard.MOCK.gmq=1.2;
  assert.match(dashboard.viewDash(),/GMQ moyen<\/span><strong class="founder-metric-value">—<\/strong>/,
    'A stale positive value is not shown when the current cycle has no measurements');
  dashboard.MOCK.gmq=0;
  dashboard.LIVE.pesees=[{date:'05/10/2026',gmqDays:10,gain:0}];
  assert.equal(dashboard._dashboardGmqStatus().available,true,'A valid interval remains available when its measured gain is zero');
  rendered=dashboard.viewDash();
  assert.match(rendered,/GMQ moyen<\/span><strong class="founder-metric-value" data-count="0">0<\/strong>/,
    'A measured zero gain is different from missing data');
  assert.match(rendered,/GMQ 0 kg\/j — en dessous de la cible/);
  dashboard.MOCK.gmq=-2;
  dashboard.LIVE.pesees[0].gain=-20;
  assert.match(dashboard.viewDash(),/GMQ -2 kg\/j — en dessous de la cible/,
    'A real weight loss remains a critical GMQ rather than missing data');
  dashboard.MOCK.gmq=0;
  dashboard.LIVE.pesees=[{date:'30/09/2026',gmqDays:10,gain:0}];
  assert.equal(dashboard._dashboardGmqStatus().available,false,'A prior-cycle interval is unavailable for the current cycle');
  rendered=dashboard.viewDash();
  assert.match(rendered,/GMQ moyen<\/span><strong class="founder-metric-value">—<\/strong>/,
    'A previous-cycle interval must not make the current cycle GMQ available');
  assert.match(rendered,/aucune pesée enregistrée ce cycle/);
  dashboard.CYCLE.dateDebut='';
  dashboard.LIVE.pesees=[{date:'05/10/2026',gmqDays:10,gain:10}];
  assert.equal(dashboard._dashboardGmqStatus().available,false,'GMQ is unavailable when no cycle start is configured');
  dashboard.CYCLE.dateDebut='2026-10-01';
  dashboard.LIVE.pesees=['01/09/2026','08/09/2026','15/09/2026','22/09/2026']
    .map(date=>({date,gmqDays:7,gain:7,gmq:1}));
  rendered=dashboard.viewDash();
  assert.match(rendered,/aucune pesée enregistrée ce cycle/);
  assert.doesNotMatch(rendered,/GMQ 1 kg\/j — au-dessus de la cible/,
    'Old-cycle measurements must not produce a contradictory current-cycle alert');
  dashboard.LIVE.pesees=[{date:'05/10/2026',gmqDays:0,gain:0}];
  assert.match(dashboard.viewDash(),/données insuffisantes pour calculer le GMQ/,
    'A measurement without an interval must not be reported as no measurements');
  dashboard.LIVE.deceased=[{id:'one'}];
  dashboard.LIVE.incidents=[{clos:'NON'}];
  dashboard._hasStockData=()=>true;
  dashboard._treasuryCycleSnapshot=()=>({error:'Lecture des ventes non confirmée'});
  rendered=dashboard.viewDash();
  assert.match(rendered,/Mortalité 25% — AU-DESSUS DU SEUIL/);
  assert.match(rendered,/Stock critique/);
  assert.match(rendered,/1 incident\(s\) ouvert/);
  assert.match(rendered,/Lecture des ventes non confirmée/);
  assert.match(dashboard._founderDashboardInputs(29),/is-warn[^>]*>Il y a 29j — planifier/);
  assert.match(dashboard._founderDashboardInputs(35),/is-bad[^>]*>Retard de 5j/);
  dashboard.HISTORY=[{type:'fiche',date:'10/10/2026'},{type:'bilan',date:'09/10/2026'}];
  dashboard.bilanDejaFaitCetteSemaine=()=>true;
  assert.match(dashboard._founderDashboardInputs(0),/Reçue aujourd’hui/);
  assert.match(dashboard._founderDashboardInputs(0),/Gérant a envoyé le 09\/10\/2026/);
  dashboard.S.user='rga';
  rendered=dashboard.viewDash();
  assert.match(rendered,/class="cnt role-dashboard"/);
  assert.match(rendered,/Vue d’ensemble · RGA/);
  assert.match(rendered,/class="founder-hero"/);
  assert.match(rendered,/class="founder-metric/);
  assert.doesNotMatch(rendered,/founder-dashboard|founder-inputs/);
  assert.match(rendered,/Télécharger le rapport KPI en PDF/);
  assert.match(rendered,/onclick="exportKpiPDF\(\)"/);
  assert.match(rendered,/Suivi terrain/);
  assert.match(rendered,/Mortalité 25% — AU-DESSUS DU SEUIL/);
  assert.doesNotMatch(rendered,/onclick="chTab\('saisie'\);chSub\('stock'\)"/,
    'RGA cannot be offered a shortcut to a forbidden tab');
  dashboard.S.user='commerciale';
  rendered=dashboard.viewDash();
  assert.match(rendered,/Vue d’ensemble · Commerciale/);
  assert.match(rendered,/class="founder-metric/);
  assert.match(rendered,/Finances<\/span><strong class="founder-metric-value money">Masquées/);
  assert.doesNotMatch(rendered,/exportKpiPDF|Lecture des ventes non confirmée|Suivi terrain/,
    'Commerciale cannot gain financial information or Founder/RGA actions');
  assert.doesNotMatch(rendered,/onclick="chTab\('saisie'\);chSub\('stock'\)"/);
  dashboard.calcStockLocal=()=>null;
  dashboard._feedStockStatus=()=>({heads:3,limit:null,unknownTypes:[]});
  rendered=dashboard.viewDash();
  assert.doesNotMatch(rendered,/Stock inconnu|Stock critique/, 'No ration does not create a stock emergency');
  dashboard._feedActiveHeads=()=>0;
  rendered=dashboard.viewDash();
  assert.doesNotMatch(rendered,/Stock inconnu|Stock critique/, 'No active animals do not create a stock emergency');
}
{
  let monitorReads=0,archiveReads=0;
  const archive=vm.createContext({
    S:{user:'fondateur',sub:'fiche',fi:{}}, MOCK:{betes:4},
    todayISO:()=>'2026-10-10',_subtabIcon:()=>'',formProgress:()=>'',countFilled:()=>0,
    calBadge:()=>'',ficheDejaSoumise:()=>false,fl:()=>'',yn:()=>'',msgHtml:()=> '',
    _parcoursMonitorOpen:()=>{monitorReads++;},
    _parcoursQuarantineHtml:()=>{archiveReads++;return '<section>Copies à vérifier</section>';}
  });
  for (const name of ['getSaisieSubtabs','_parcoursArchiveHtml','viewSaisie']) {
    let source='';
    for (const line of html.slice(html.indexOf('function '+name+'(')).split('\n')) {
      source+=line+'\n';
      try { new vm.Script(source).runInContext(archive); break; } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
  }
  assert.match(archive.viewSaisie(),/Anciennes saisies/);
  assert.equal(archiveReads,0,'The archive is loaded only when opened');
  archive.S._parcoursArchiveOpen=true;
  assert.match(archive.viewSaisie(),/Copies à vérifier/);
  assert.equal(monitorReads,1,'Decisions still load the manager journal');
  assert.equal(archiveReads,1);
  archive.S.user='gerant';
  assert.equal(archive._parcoursArchiveHtml(),'','Only the founder can access the archive');
}
const actualTaskBelongsToCurrentCycle=context._taskBelongsToCurrentCycle;
const actualAppendRow=context.appendRow;
const actualReplayOfflineWrite=context._replayOfflineWrite;
const actualSendOfflineTableWrite=context._sendOfflineTableWrite;
const actualSaveMvts=context.saveMvts;
const actualSheetsProxy=context.sheetsProxy;
const actualSyncSopProtocol=context._syncSopProtocol;
for (const name of ['_readCommercialHistory','loadAlimPrix']) {
  const start=html.indexOf('function '+name+'(');
  let source='';
  for (const line of html.slice(start).split('\n')) {
    source+=line+'\n';
    try {new vm.Script(source).runInContext(context);break;} catch (error) {if (!(error instanceof SyntaxError)) throw error;}
  }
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
  ['11/10/2026','B01','Gobra',265,'','','','','','2026-10-01#1'],
  ['15/10/2026','B01','Gobra',280,'','','','','','2026-10-01#1']
],[
  ['13/10/2026','','B01','ESTIMÉE',275,150,120,'','2026-10-01','2026-10-01#1'],
  ['15/10/2026','','B01','ESTIMÉE',290,151,121,'','2026-10-01','2026-10-01#1'],
  ['15/10/2026','10:00','B01','RÉELLE',285,'','','','2026-10-01','2026-10-01#1'],
  ['18/10/2026','','B01','ESTIMÉE',300,152,122,'','2026-09-01']
]);
context._applyGmqToPesees(mergedReadings);
assert.deepEqual(JSON.parse(JSON.stringify(mergedReadings.map(function(p){return p.method;}))),['INCONNUE','ESTIMÉE','RÉELLE']);
assert.equal(mergedReadings[2].poids,285,'real weigh-in wins over a tape estimate on the same day');
assert.equal(context._gmqSummary(mergedReadings).value,3.21,'the cycle GMQ includes valid tape estimates');
{
  const savedCycle=context.CYCLE, savedOffline=context._offlineWrites, savedSid=context.SID;
  try {
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:2,betes:[{id:'B01'}]};
    context.SID={fondateur:'SIM-F',gerant:'SIM-G'};
    const row=['15/10/2026','10:00','B01','RÉELLE',285,'','','','2026-10-01'];
    const pending=cycle=>({sid:'SIM-F',range:'Pesees_Suivi!A:I',cycle:cycle,vals:row});
    assert.equal(context._scopeTypedWeighings([row.concat('2026-10-01#1')]).length,0,
      'a persisted weighing from the previous same-day cycle is excluded');
    assert.equal(context._scopeTypedWeighings([row.concat('2026-10-01#2')]).length,1);
    assert.throws(()=>context._scopeTypedWeighings([row]),/pesée.*cycle/i,
      'a historical weighing without an identity is explicitly uncertain');
    assert.throws(()=>context._scopeTypedWeighings([row.concat('invalid')]),/pesée.*cycle/i);
    const legacy=['15/10/2026','B01','Gobra',285,'','','','',''];
    assert.equal(context._scopeLegacyWeighings([legacy.concat('2026-10-01#1')]).length,0);
    assert.equal(context._scopeLegacyWeighings([legacy.concat('2026-10-01#2')]).length,1);
    assert.throws(()=>context._scopeLegacyWeighings([legacy]),/pesée.*cycle/i);
    const health=['01/10/2026','B01','Soin','','','','OUI','','','',''];
    assert.equal(context._scopeHealthRows([health.concat('2026-10-01#1')]).length,0,
      'A prior cycle death on the shared day does not affect the current herd');
    assert.equal(context._scopeHealthRows([health.concat('2026-10-01#2')]).length,1);
    assert.throws(()=>context._scopeHealthRows([health]),/santé.*sans cycle identifié/i);
    context._offlineWrites=()=>[];
    const persisted=context._mergeGmqPesees([],[
      row.concat('2026-10-01#1'),
      ['16/10/2026','10:00','B01','RÉELLE',300,'','','','2026-10-01','2026-10-01#2']
    ]);
    assert.equal(persisted.length,1);
    assert.equal(persisted[0].poids,300,'only the current cycle contributes to the merged GMQ readings');
    assert.equal(persisted[0].cycle,'2026-10-01#2','the cycle identity survives the merge and cache');
    assert.throws(()=>context._mergeGmqPesees([],[row]),/pesée.*cycle/i);
    const queuedLegacy=cycle=>({sid:'SIM-F',range:'Pesees!A:I',cycle:cycle,vals:legacy});
    context._offlineWrites=()=>[queuedLegacy('2026-10-01#1')];
    assert.equal(context._mergeGmqPesees([],[]).length,0);
    context._offlineWrites=()=>[queuedLegacy('2026-10-01#2')];
    assert.equal(context._mergeGmqPesees([],[])[0].cycle,'2026-10-01#2');
    context._offlineWrites=()=>[queuedLegacy('')];
    assert.throws(()=>context._mergeGmqPesees([],[]),/pesée.*cycle/i);
    context._offlineWrites=()=>[pending('2026-10-01#1')];
    assert.equal(context._mergeGmqPesees([],[]).length,0,'a queued weighing from the previous same-day cycle is not included');
    context._offlineWrites=()=>[{...pending('2026-10-01#2'),sid:'OLD-WORKBOOK'}];
    assert.equal(context._mergeGmqPesees([],[]).length,0,'a queued weighing from another workbook is not included');
    context._offlineWrites=()=>[pending('2026-10-01#2')];
    const sourceRows=[];
    assert.equal(context._mergeGmqPesees([],sourceRows)[0].poids,285,'a queued weighing for the current cycle remains visible');
    assert.equal(sourceRows.length,0,'merging queued records does not mutate the source rows');
    context._offlineWrites=()=>[pending('')];
    assert.throws(()=>context._mergeGmqPesees([],[]),/pesée.*cycle/i,'a pending weighing without an identity requires review');
    context._offlineWrites=()=>[pending('not-a-cycle')];
    assert.throws(()=>context._mergeGmqPesees([],[]),/pesée.*cycle/i,'an invalid queued identity requires review');
  } finally {
    context.CYCLE=savedCycle;
    context._offlineWrites=savedOffline;
    context.SID=savedSid;
  }
}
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
assert.equal(context._sopEntryMatchesEvent(
  {type:'sante',date:'02/10/2026'},event,target,7
),false,'An unrelated health record must not validate a protocol act');
assert.equal(context._sopEntryMatchesEvent(
  {type:'sante',date:'2027-01-01',sopId:'stepA'},event,target,7
),false,'Future records cannot complete an act today');
assert.equal(context._sopEntryMatchesEvent(
  {type:'sante',date:'31/02/2026',sopId:'stepA'},event,target,7
),false,'Invalid dates must not be normalized into a different day');
assert.equal(context._sopEntryMatchesEvent(
  {type:'sante',date:'02/10/2026',sopId:'stepA',pending:true},event,target,7
),false,'Pending health records cannot validate a stage');
context.CYCLE._sopResetAt = '2026-10-05';
assert.equal(context._sopEntryMatchesEvent(
  {type: 'sante', date: '02/10/2026', sopId: 'stepA'}, event, target, 3
), false);
assert.equal(context._sopEntryMatchesEvent(
  {type:'sante',date:'2026-10-02',sopId:'stepA'},event,target,7
),false,'Reset filtering also applies to ISO dates');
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
{
  const steps=[{id:'w1',label:'Première',type:'pesee',j:10},{id:'w2',label:'Deuxième',type:'pesee',j:20}];
  const readings=[{id:'B01',date:'25/01/2026',poids:300}];
  let state=gerantParcours.protocolWeighingState('2026-02-01','2026-01-01',['B01'],steps,readings,'');
  assert.deepEqual(state.completed.w1,['B01']);
  assert.deepEqual(state.completed.w2,[],'One unlinked weighing cannot complete two different due dates');
  assert.deepEqual(state.due,['B01']);
  assert.deepEqual(gerantParcours.protocolWeighingDue('2026-02-01','2026-01-01',['B01'],steps,readings,''),state.due);
  state=gerantParcours.protocolWeighingState('2026-02-01','2026-01-01',['B01'],steps,
    readings.concat([{id:'B01',date:'28/01/2026',poids:305}]),'');
  assert.deepEqual(state.completed.w2,['B01']);
  assert.deepEqual(state.due,[]);
  state=gerantParcours.protocolWeighingState('2026-02-01','2026-01-01',['B01'],steps,
    [{id:'B01',date:'08/01/2026',poids:300,sopId:'w2'}],'');
  assert.deepEqual(state.completed.w2,['B01'],'An explicitly linked weighing remains associated even if early');
  const saved={CYCLE:context.CYCLE,LIVE:context.LIVE,HISTORY:context.HISTORY,
    _getSopProtocol:context._getSopProtocol,todayISO:context.todayISO};
  context.CYCLE={dateDebut:'2026-01-01',numCycle:1,betes:[{id:'B01'}]};
  context.LIVE={deceased:[],sold:[],beteIds:['B01'],
    _parcoursData:{cycle:'2026-01-01#1',schedulePesees:readings}};
  context.HISTORY=[];context._getSopProtocol=()=>steps;context.todayISO=()=> '2026-02-01';
  assert.deepEqual(Array.from(context._sopDoneBeteIds(steps[0],null,['B01'],7)),['B01']);
  assert.deepEqual(Array.from(context._sopDoneBeteIds(steps[1],null,['B01'],7)),[],
    'SOP status uses the same allocation as the guided manager flow');
  assert.match(context._sopScheduleSummary(),/^1\/2 suivis/,'The assistant summary uses the complete active herd and the same stage allocation');
  context.LIVE._parcoursData.schedulePesees=[];
  context.HISTORY=[{type:'pesee',id:'B01',date:'25/01/2026',poids:300,sopId:'w1',pending:true}];
  assert.equal(context._sopDoneBeteIds(steps[0],null,['B01'],7).length,0,'Pending weighings do not confirm a stage');
  Object.assign(context,saved);
}
{
  const saved={cycle:context.CYCLE,live:context.LIVE,mock:context.MOCK,service:context.BoanGerantParcours,
    screen:context.GERANT_PARCOURS_SCREEN};
  context.BoanGerantParcours=gerantParcours;
  context.CYCLE={dateDebut:'2026-10-01',numCycle:1,nbBetes:3,betes:[{id:'B01'},{id:'B02'},{id:'B03'}]};
  context.MOCK={betes:2};
  context.LIVE={loaded:true,beteIds:['B01','B02'],deceased:[],sold:['B03'],
    incidents:[{date:'03/10/2026',id:'B01',type:'Décès à confirmer',clos:'NON'},
      {date:'03/10/2026',id:'B01',type:'Décès à confirmer',clos:'NON'}]};
  context.GERANT_PARCOURS_SCREEN=null;
  assert.equal(context._feedActiveHeads(),1,'A reported animal is removed once from the herd ration');
  assert.deepEqual(Array.from(context._sopActiveBeteIds()),['B02'],'A reported animal is excluded from SOP tasks');
  context.LIVE.incidents=[{date:'03/10/2026',id:'B01',type:'Décès à confirmer',grav:'3',desc:'Signalement fictif',clos:'OUI',act:'Décès non confirmé le 04/10/2026 par la RGA'}];
  context.GERANT_PARCOURS_SCREEN={cycle:'2026-10-01#1',day:'2026-10-03',
    answers:{incident:'OUI',incidentType:'deces',incidentId:'B01',incidentSeverity:'3',incidentDescription:'Signalement fictif'}};
  assert.equal(context._feedActiveHeads(),2,'A refused report restores the ration despite an old local screen');
  context.GERANT_PARCOURS_SCREEN.answers.incidentDescription='Nouveau signalement';
  assert.equal(context._feedActiveHeads(),1,'A refusal of a different report cannot restore a new local report');
  context.GERANT_PARCOURS_SCREEN.answers.incidentDescription='Signalement fictif';
  context.LIVE.incidents[0].act='Décès confirmé le 04/10/2026 par la RGA';
  assert.equal(context._feedActiveHeads(),1,'A confirmed incident stays suspended while the death row is unavailable');
  context.GERANT_PARCOURS_SCREEN=null;
  assert.equal(context._feedActiveHeads(),1,'A remote confirmation also stays suspended during a partial health read');
  context.GERANT_PARCOURS_SCREEN={cycle:'2026-10-01#1',day:'2026-10-03',
    answers:{incident:'OUI',incidentType:'deces',incidentId:'B01',incidentDescription:'Signalement fictif'}};
  context.LIVE.incidents[0].act='';
  assert.equal(context._feedActiveHeads(),1,'A closed incident without a recorded refusal must not restore a local report');
  context.LIVE.incidents=[];
  assert.equal(context._feedActiveHeads(),1,'A locally saved offline report suspends the ration');
  context.GERANT_PARCOURS_SCREEN.cycle='2026-10-01#2';
  assert.equal(context._feedActiveHeads(),2,'A local draft from another cycle is not reused');
  context.GERANT_PARCOURS_SCREEN=null;
  context.LIVE.deceased=['B01'];context.MOCK.betes=1;
  context.LIVE.incidents=[{date:'03/10/2026',id:'B01',type:'Décès à confirmer',clos:'NON'}];
  assert.equal(context._feedActiveHeads(),1,'A confirmed death is not subtracted twice');
  Object.assign(context,{CYCLE:saved.cycle,LIVE:saved.live,MOCK:saved.mock,BoanGerantParcours:saved.service,
    GERANT_PARCOURS_SCREEN:saved.screen});
}
{
  const saved={state:context.S,live:context.LIVE};
  context.S={user:'rga',sub:'incidents',msg:'',_closeInc:null};
  context.LIVE={loaded:true,incidents:[{date:'03/10/2026',id:'B01',type:'Décès à confirmer',
    grav:'3',desc:'<img src=x onerror=alert(1)>',act:'',clos:'NON'}]};
  const view=context.viewLiv();
  assert.ok(view.includes('&lt;img src=x onerror=alert(1)&gt;'),'Incident descriptions are displayed as text');
  assert.ok(!view.includes('<img src=x onerror=alert(1)>'));
  context.S=saved.state;context.LIVE=saved.live;
}
{
  const keys=['S','SID','CYCLE','LIVE','MOCK','BoanGerantParcours','GERANT_PARCOURS_ENABLED','GERANT_PARCOURS_SCREEN',
    'GERANT_LOCAL_DEATH_CACHE','GERANT_LOCAL_DEATH_ERROR','GERANT_PARCOURS_EMERGENCY','LIGHT_MODE','localStorage','_parcoursController','todayISO'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const data=new Map();
  const storage={getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,value)};
  let sequence=0;
  const controller=gerantParcours.createController({storage,namespace:'SIM_F',createId:()=>`fixture_death_${String(++sequence).padStart(6,'0')}`,
    append:async()=>({ok:true}),readRemote:async()=>({ok:false})});
  try {
    Object.assign(context,{S:{user:'gerant',sessionToken:'SIM'},SID:{fondateur:'SIM_F'},
      CYCLE:{initialized:true,dateDebut:'2026-10-01',numCycle:1,nbBetes:2,betes:[{id:'SIM01'},{id:'SIM02'}]},
      LIVE:{loaded:false,incidents:[],deceased:[],sold:[],beteIds:[]},MOCK:{betes:2},
      BoanGerantParcours:gerantParcours,GERANT_PARCOURS_ENABLED:true,GERANT_PARCOURS_SCREEN:null,GERANT_PARCOURS_EMERGENCY:false,LIGHT_MODE:false,
      GERANT_LOCAL_DEATH_CACHE:{controller:null,raw:null,cycle:'',reports:[]},GERANT_LOCAL_DEATH_ERROR:'',
      localStorage:storage,_parcoursController:()=>controller,todayISO:()=> '2026-10-04'});
    const report={incident:'OUI',incidentType:'deces',incidentId:'SIM01',incidentDescription:'Signalement fictif',incidentSeverity:'3'};
    controller.saveDraft('2026-10-01#1','2026-10-03',report);
    context.GERANT_PARCOURS_SCREEN={cycle:'2026-10-01#1',day:'2026-10-03',busy:true,animals:['SIM01','SIM02'],answers:{incident:'NON'}};
    assert.deepEqual(Array.from(context._pendingDeathIdsForHerd()),[],'Saving a new report must not invalidate its in-flight screen');
    context.GERANT_PARCOURS_SCREEN=null;
    assert.equal(context._feedActiveHeads(),1,'The offline ration stays suspended after closing the screen');
    assert.deepEqual(Array.from(context._parcoursScreenContext('2026-10-04').animals),['SIM02'],
      'A reopened questionnaire excludes the locally reported animal');
    controller.saveDraft('2026-10-01#1','2026-10-03',{incident:'NON'});
    assert.equal(context._feedActiveHeads(),1,'An earlier submitted report is retained even if a later draft changed');
    context.LIVE.incidents=[{date:'03/10/2026',id:'SIM01',type:'Décès à confirmer',grav:'3',desc:'Ancien signalement',clos:'OUI',act:'Décès non confirmé le 04/10/2026 par la RGA'}];
    assert.equal(context._feedActiveHeads(),1,'A refusal of a different report cannot resolve the local journal event');
    context.LIVE.incidents[0].desc='Signalement fictif';
    assert.equal(context._feedActiveHeads(),1,'A matching refusal cannot resolve a report still awaiting synchronization');
    const queueKey='boanr_parcours_queue_v1_SIM_F',synchronized=JSON.parse(data.get(queueKey));
    synchronized.pending=[];
    data.set(queueKey,JSON.stringify(synchronized));
    assert.equal(context._feedActiveHeads(),2,'A synchronized refusal overrides the local report');
    const standalone=gerantParcours.createDeathReportQueue(storage,async()=>({ok:false}),'SIM_F');
    standalone.enqueue({id:'fixture_standalone_death_01',cycle:'2026-10-01#1',day:'2026-10-04',animalId:'SIM01',
      description:'Nouveau signalement',health:{treatment:'',cost:'',result:'',bodyCondition:'',mucosa:'',sopLabel:'',sopId:''}});
    assert.equal(context._feedActiveHeads(),1,'An unsent standalone report suspends the animal even after an earlier refusal');
    data.delete('boanr_death_reports_v1_SIM_F');
    assert.equal(context._feedActiveHeads(),2);
    const state=JSON.parse(data.get(queueKey));
    state.events.push(['fixture_completed_0001','2026-10-01#1','2026-10-04','termine',JSON.stringify({answers:{}})],
      ['fixture_conflicted_0001','2026-10-01#1','2026-10-04','brouillon',JSON.stringify({answers:{...report,incidentId:'SIM02'}})]);
    data.set(queueKey,JSON.stringify(state));
    assert.equal(context._feedActiveHeads(),1,'A conflicted local report remains suspended for verification');
    context.LIVE.incidents=[];context.CYCLE.numCycle=2;
    assert.equal(context._feedActiveHeads(),2,'Local reports are scoped to the cycle number even with the same start date');
    context.CYCLE.numCycle=1;data.set('boanr_parcours_queue_v1_SIM_F','invalid json');
    assert.equal(context._parcoursScreenContext('2026-10-04'),null,'A corrupt local journal must not silently restore the animal');
    assert.match(context.GERANT_LOCAL_DEATH_ERROR,/impossibles à vérifier/);
    const errorPage=context._parcoursScreenPage();
    assert.match(errorPage,/Signalements sur ce téléphone impossibles à vérifier/);
    assert.match(errorPage,/Urgence · contacter la RGA/,'RGA contact remains accessible if the local journal fails');
  } finally {keys.forEach(key=>{context[key]=saved[key];});}
}
{
  const saved = {history:context.HISTORY, today:context.today, lsSet:context.lsSet};
  context.today = () => '13/12/2026';
  context.lsSet = () => {};
  context.HISTORY = Array.from({length:110}, (_,index) => ({type:'fiche',date:'13/12/2026',id:String(index)}));
  context.HISTORY.push({type:'sante',date:'02/10/2026',id:'__tous__',sopId:'stepA'});
  context.HISTORY.push({type:'sante',date:'02/10/2026',id:'B01',sopLabel:'Acte A'});
  context.addHistory('marche','Vente B03');
  assert.equal(context.HISTORY.length,102,'a sale retains the latest history and older SOP care');
  assert.equal(context._sopDoneBeteIds(event,target,context._sopActiveBeteIds(),7).length,2,
    'selling an animal must not erase the remaining herd’s completed SOP care');
  context.HISTORY = context.HISTORY.filter(entry => entry.id !== '__tous__');
  assert.equal(context._sopDoneBeteIds(event,target,context._sopActiveBeteIds(),7).length,1,
    'individual care identified by its label also survives a sale');
  context.HISTORY = saved.history;
  context.today = saved.today;
  context.lsSet = saved.lsSet;
}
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
  const savedService=context.BoanGerantParcours;
  context.BoanGerantParcours=gerantParcours;
  context.LIVE.incidents=[{id:'B02',type:'Décès à confirmer',clos:'NON'}];
  await context._sopInlineSave(0,true);
  assert.match(context.S.msg,/bête par bête/,'A group care cannot mark a suspended animal as treated');
  context.S._sopInlineData={id:'B02',res:'Test'};
  await context._sopInlineSave(0,false);
  assert.match(context.S.msg,/hors du troupeau actif/);
  context.S._sopInlineData={id:'B01',res:'Décès'};
  await context._sopInlineSave(0,false);
  assert.match(context.S.msg,/vérifié par la RGA/);
  assert.equal(written.length,0);
  context.LIVE.incidents=[];context.BoanGerantParcours=savedService;
  const savedQueue=context._offlineWrites;
  context._offlineWrites=()=>[{sid:'founder',range:'Sante_Mortalite!A:K',vals:['02/10/2026','B01','','','','','','','','Acte A','stepA']}];
  context.S._sopInlineData={id:'B01',res:''};
  await context._sopInlineSave(0,false);
  assert.match(context.S.msg,/confirmation en attente/,'A queued act must not be sent twice');
  context._offlineWrites=savedQueue;
  context.S._sopInlineData={id:'B01',res:'Test'};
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
  let founderWrites=0;
  context.appendRow=async (sid,range,row)=>{
    written.push({sid,range,row});
    if(sid==='founder'&&++founderWrites===2) return {ok:false,err:'Deuxième écriture refusée'};
    return {ok:true};
  };
  await context._sopInlineSave(0,true);
  assert.equal(context.HISTORY.length,1,'A confirmed first animal survives a later batch failure');
  assert.match(context.S.msg,/1\/2 acte\(s\) confirmé\(s\).*Deuxième écriture refusée/);
  context.HISTORY=[];written=[];
  context.appendRow=async sid=>sid==='field'?{ok:false,err:'Miroir indisponible'}:{ok:true};
  await context._sopInlineSave(0,false);
  assert.equal(context.HISTORY.length,1);
  assert.match(context.S.msg,/^err:1\/1 acte\(s\) confirmé\(s\).*copie miroir échouée.*Miroir indisponible/);
  context.HISTORY=[];written=[];context.S._sopInlineData={id:'B01',res:'Test'};
  context.appendRow = async (sid, range, row) => {
    written.push({sid,range,row});
    return {ok:true};
  };
  await context._sopInlineSave(0,true);
  assert.equal(context.HISTORY.length,2);
  assert.equal(context.HISTORY[0].sopId,event.id);
  assert.deepEqual(Array.from(context.HISTORY,entry=>entry.id),['B01','B02'],
    'Group actions record each animal so later arrivals are not marked treated');
  assert.equal(context.HISTORY[0].tra,'','A protocol note must not be recorded as an administered treatment');
  assert.equal(context.S._sopInlineIdx,null);
  assert.equal(written[0].range,'Sante_Mortalite!A:K');
  assert.equal(written[0].row[9],event.label);
  assert.equal(written[0].row[10],event.id);

  const secondEvent = {id:'stepB',label:'Acte B',type:'sante',j:1};
  context._getSopProtocol = () => [{...event,label:'Renamed A',j:1},secondEvent];
  context.HISTORY = [];
  const healthRows = [written[0].row,written[2].row,
    ['02/10/2026','B01','Acte B','','','Test','','','','Acte B','stepB']];
  const restored = context.buildHistoryFromSheets([],[],healthRows,[],[],[],[]);
  assert.equal(restored.filter(entry => entry.type==='sante').length,3);
  assert.equal(context._sopDoneBeteIds({...event,label:'Renamed A'},target,['B01','B02'],7).length,2,
    'SOP must survive reload and label changes');
  assert.equal(context._sopDoneBeteIds(secondEvent,target,['B01','B02'],7).length,1);

  const weighingRows = [['11/10/2026','B01','Test',280,270,10,'OK','Pesée A','weighA']];
  context.buildHistoryFromSheets([],[],healthRows,[],weighingRows,[],[]);
  assert.equal(context.HISTORY.find(entry => entry.type==='pesee').sopId,'weighA');

  const busyHistory = Array.from({length:110},(_,index) =>
    ['20/10/2026','B'+index,'Incident','1','Test','','NON']);
  context.buildHistoryFromSheets([],busyHistory,healthRows,[],[],[],[]);
  assert.equal(context.HISTORY.filter(entry => entry.sopId).length,3,
    'Old SOP treatments must survive the recent-history limit');
  context.buildHistoryFromSheets([],[],[['02/10/2026','B01','Acte B','','','','']],[],[],[],[]);
  assert.equal(context.HISTORY[0].sopId,'','A symptom matching an event name is not an explicit SOP association');
}

function checkCnaasAcrossCycles() {
  const previous = {cycle:context.CYCLE,live:context.LIVE,lsGet:context.lsGet,belongs:context._taskBelongsToCurrentCycle,
    save:context._saveVenteCnaasTasks,persist:context._persistVenteCnaasTask};
  try {
    context._taskBelongsToCurrentCycle=actualTaskBelongsToCurrentCycle;
    context.CYCLE={dateDebut:'2026-11-30'};
    const oldPending={id:'OLD-1',dateVente:'01/11/2026',cycleDebut:'2026-10-01',status:'PENDING'};
    const oldDone={id:'OLD-2',dateVente:'02/11/2026',cycleDebut:'2026-10-01',status:'DONE'};
    context.LIVE={venteCnaas:[oldPending,oldDone],ventes:[{id:'NEW-1',date:'01/12/2026',total:100} ]};
    context.lsGet=()=>[{...oldDone,status:'PENDING'}];
    const pending=context._getVenteCnaasPendingTasks();
    assert.deepEqual(JSON.parse(JSON.stringify(pending.map(task=>task.id))).sort(),['NEW-1','OLD-1']);
    assert.equal(context._getVenteCnaasTasks().find(task=>task.id==='OLD-2').status,'DONE',
      'A confirmed completion from an old cycle overrides a stale local pending copy');
    context.LIVE.venteCnaas.push({id:'NEW-1',dateVente:'01/12/2026',cycleDebut:'2026-10-01',status:'DONE'});
    assert.ok(context._getVenteCnaasPendingTasks().some(task=>task.id==='NEW-1'&&task.cycleDebut==='2026-11-30'),
      'A completed task from another cycle cannot hide the current sale');
    assert.equal(context._venteCnaasMatches({id:'NEW-1',dateVente:'01/12/2026',cycleDebut:'2026-10-01'},'NEW-1','01/12/2026','2026-11-30'),false);
    assert.equal(context._venteCnaasMatches({id:'NEW-1',dateVente:'01/12/2026',cycleDebut:'2026-11-30'},'NEW-1','01/12/2026','2026-11-30'),true);
    let savedTasks=[];
    context.lsGet=()=>Array.from({length:60},(_,index)=>({id:'PENDING-'+index,dateVente:'01/11/2026',cycleDebut:'2026-10-01',status:'PENDING'}));
    context._saveVenteCnaasTasks=tasks=>{savedTasks=tasks;};
    context._persistVenteCnaasTask=()=>Promise.resolve({ok:true});
    context._queueVenteCnaasTask({id:'NEW-2',dateVente:'01/12/2026'});
    assert.equal(savedTasks.length,61,'Pending CNAAS tasks must not be dropped when the local history exceeds 50');
  } finally {
    context.CYCLE=previous.cycle;
    context.LIVE=previous.live;
    context.lsGet=previous.lsGet;
    context._taskBelongsToCurrentCycle=previous.belongs;
    context._saveVenteCnaasTasks=previous.save;
    context._persistVenteCnaasTask=previous.persist;
  }
}

async function checkCnaasCompletionReliability() {
  const previous={state:context.S,window:context.window,live:context.LIVE,sid:context.SID,lsGet:context.lsGet,
    save:context._saveVenteCnaasTasks,read:context.readSheet,update:context._updateVenteCnaasTaskInSheet,
    persist:context._persistVenteCnaasTask,offline:context._offlineWrites,render:context.r,proxy:context.sheetsProxy,
    clearCache:context._clearSheetReadCache,
    status:context.setStatusMsg,history:context.addHistory,now:context._nowDakar,today:context.today};
  try {
    const pending={id:'SIM01',dateVente:'14/12/2026',cycleDebut:'2026-12-01',status:'PENDING'};
    let stored=[pending],appends=0;
    context.S={user:'rga'};context.window={prompt:()=> 'Agent fictif'};context.SID={fondateur:'F'};
    context.LIVE={venteCnaas:[pending],ventes:[]};
    context.lsGet=()=>stored;context._saveVenteCnaasTasks=tasks=>{stored=tasks;};
    context._offlineWrites=()=>[];context.r=()=>{};context.setStatusMsg=()=>{};context.addHistory=()=>{};
    context._nowDakar=()=>({hour:19,minute:15});context.today=()=> '14/12/2026';
    context.readSheet=async()=>[['14/12/2026','SIM01','','',0,'PENDING','','','2026-12-01'],
      ['14/12/2026','SIM01','','',0,'PENDING','','','2026-12-01']];
    assert.equal((await context._resolveVenteCnaasTaskRowIndex({...pending,rowIndex:4})).ok,false,
      'Even a cached row index must not hide ambiguous CNAAS rows');
    context.readSheet=async()=>null;
    assert.equal((await context._resolveVenteCnaasTaskRowIndex({...pending,rowIndex:4})).ok,false,
      'A failed read must not be interpreted as a missing row');
    let cnaasRange='',writtenRange='';
    context.readSheet=async(sid,range)=>{
      cnaasRange=range;
      return Array.from({length:498},(_,index)=>index===497
        ? ['14/12/2026','SIM01','','',0,'PENDING','','','2026-12-01'] : []);
    };
    context.sheetsProxy=async(action,sid,range)=>{writtenRange=range;return {ok:true};};
    context._clearSheetReadCache=()=>{};
    assert.equal((await context._updateVenteCnaasTaskInSheet({...pending})).ok,true);
    assert.equal(cnaasRange,'Ventes_CNAAS!A4:I');
    assert.equal(writtenRange,'Ventes_CNAAS!A501','The matching task beyond row 500 is updated');
    context._updateVenteCnaasTaskInSheet=async()=>({ok:false,err:'Échec fictif'});
    context._persistVenteCnaasTask=async()=>{appends++;return {ok:true};};
    assert.equal((await context._markVenteCnaasDone('SIM01','14/12/2026','2026-12-01')).ok,false);
    assert.equal(appends,0,'A failed update must never append a duplicate row');
    assert.equal(stored[0].status,'PENDING','Failure must not hide the pending action');
    assert.ok(context.S._cnaasError.includes('Échec fictif'));
    context._updateVenteCnaasTaskInSheet=async()=>({ok:false,missing:true});
    context._offlineWrites=()=>[{sid:'F',range:'Ventes_CNAAS!A:I',vals:['14/12/2026','SIM01','','','','','','','2026-12-01']}];
    assert.equal((await context._markVenteCnaasDone('SIM01','14/12/2026','2026-12-01')).ok,false);
    assert.equal(appends,0,'A queued CNAAS row must not be added twice');
    context._offlineWrites=()=>[];
    context._updateVenteCnaasTaskInSheet=async()=>({ok:true});
    assert.equal((await context._markVenteCnaasDone('SIM01','14/12/2026','2026-12-01')).ok,true);
    assert.equal(stored[0].status,'DONE','Only a confirmed write closes the action');
  } finally {
    context.S=previous.state;context.window=previous.window;context.LIVE=previous.live;context.SID=previous.sid;
    context.lsGet=previous.lsGet;context._saveVenteCnaasTasks=previous.save;context.readSheet=previous.read;
    context._updateVenteCnaasTaskInSheet=previous.update;context._persistVenteCnaasTask=previous.persist;
    context._offlineWrites=previous.offline;context.r=previous.render;context.setStatusMsg=previous.status;
    context.sheetsProxy=previous.proxy;
    context._clearSheetReadCache=previous.clearCache;
    context.addHistory=previous.history;context._nowDakar=previous.now;context.today=previous.today;
  }
}

async function checkProtectedSopProjection() {
  const keys=['S','SID','CYCLE','LIVE','MOCK','HISTORY','sheetsProxy','sheetsProxyBatchUpdateSpreadsheet',
    '_getSopProtocol','_syncSopProtocol','_syncConfigApp','_syncConfigObjectives','lsSet','r','setStatusMsg',
    'confirm','todayISO','_nowDakar','SOP_PROTOCOL_DEFAULT'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    let messages=[],events=[],releaseFirst,firstStarted;
    Object.assign(context,{
      S:{user:'fondateur'},SID:{fondateur:'F',gerant:'G'},
      CYCLE:{dateDebut:'2026-10-01',numCycle:1,sopProtocol:null,_sopResetAt:'',betes:[{id:'SIM01'}]},
      LIVE:{deceased:[],sold:[]},MOCK:{betes:1},HISTORY:[],
      lsSet:()=>{},r:()=>{},setStatusMsg:msg=>messages.push(msg),
      _syncSopProtocol:actualSyncSopProtocol,SOP_PROTOCOL_DEFAULT:sopProtocolDefault,
      confirm:()=>true,todayISO:()=> '2026-10-02',_nowDakar:()=>({year:2026,month:10,day:2})
    });
    context._getSopProtocol=()=>context._normalizeSopProtocol(context.CYCLE.sopProtocol||context.SOP_PROTOCOL_DEFAULT);
    const firstGate=new Promise(resolve=>{releaseFirst=resolve;});
    const firstCall=new Promise(resolve=>{firstStarted=resolve;});
    context.sheetsProxy=async (action,sid,range,values,extra)=>{
      events.push(action+':'+sid);
      assert.equal(extra.expectedCycle,'2026-10-01#1');
      if (sid==='F') {firstStarted();await firstGate;}
      return {ok:true};
    };
    const projecting=context._syncSopProtocol();
    await Promise.race([firstCall,projecting]);
    assert.deepEqual(events,['syncSopProjection:F'],'The mirror cannot start before the Founder copy completes');
    releaseFirst();
    assert.equal((await projecting).ok,true);
    assert.deepEqual(events,['syncSopProjection:F','syncSopProjection:G']);
    events=[];
    let missing=true;
    context.sheetsProxy=async (action,sid)=>{
      events.push(action+':'+sid);
      if (sid==='F'&&missing) {missing=false;return {ok:false,error:'Unable to parse range: SOP_Protocol!A1'};}
      return {ok:true};
    };
    context.sheetsProxyBatchUpdateSpreadsheet=async sid=>{events.push('create:'+sid);return {ok:true};};
    assert.equal((await context._syncSopProtocol()).ok,true);
    assert.deepEqual(events,['syncSopProjection:F','create:F','syncSopProjection:F','syncSopProjection:G']);
    context.sheetsProxy=async ()=>({ok:false,error:'échec fictif'});
    events=[];
    assert.equal((await context._syncSopProtocol()).ok,false);
    assert.deepEqual(events,[],'An unrelated Sheets error never creates a tab');

    let projections=0,configResult={ok:true};
    context._syncSopProtocol=async ()=>{projections++;return {ok:true};};
    context._syncConfigApp=async ()=>{events.push('founder-config');return configResult;};
    context._syncConfigObjectives=async updates=>{events.push('rga-config');assert.equal(updates.sopProtocol,null);return configResult;};
    context.S.fs={sopStep:0,sopStepId:'old'};
    context.S._sopEd={j:366,label:'Hors limites',type:'sante',note:''};
    context._sopSave(true);
    assert.match(messages[messages.length-1],/entre 1 et 365/);
    assert.equal(context.CYCLE.sopProtocol,null,'Invalid day must not change the protocol or discard the draft');
    assert.equal(context.S._sopEd.j,366);
    context.S._sopEd={id:'fixture',j:1,label:'Essai',type:'sante',note:''};
    context._sopSave(true);
    assert.equal(context.S.fs.sopStep,-1,'Reordering clears the old checklist selection');
    const savedCount=context.CYCLE.sopProtocol.length;
    context.S._sopEd={j:2,label:'Essai',type:'sante',note:''};
    context._sopSave(true);
    assert.match(messages[messages.length-1],/existe déjà/);
    assert.equal(context.CYCLE.sopProtocol.length,savedCount);
    context._sopDel(0,'wrong-id');
    assert.equal(context.CYCLE.sopProtocol.length,savedCount,'A stale deletion must not remove another event');
    let fixtureIndex=context.CYCLE.sopProtocol.findIndex(step=>step.id==='fixture');
    context.S._sopEd={idx:fixtureIndex,id:'fixture',j:365,label:'Essai',type:'pesee',note:''};
    context._sopSave(false);
    const changed=context.CYCLE.sopProtocol.find(step=>step.label==='Essai');
    assert.notEqual(changed.id,'fixture','Changing a stage type creates a new identity rather than reusing old completions');
    assert.equal(context.CYCLE.sopProtocol[context.CYCLE.sopProtocol.length-1].id,changed.id,'An edited day reorders the protocol');
    assert.equal(projections,0,'Editing a step does not immediately project an unconfirmed protocol');
    context._sopDel(0);
    assert.equal(projections,0,'Deleting a step does not immediately project an unconfirmed protocol');
    events=[];
    await context._sopReset();
    assert.deepEqual(events,['founder-config']);
    assert.equal(projections,1);
    context.S.user='rga';events=[];
    await context._sopReset();
    assert.deepEqual(events,['rga-config']);
    assert.equal(projections,2,'RGA reset confirms Config_App before projection');
    configResult={ok:false,error:'conflit fictif'};
    await context._sopReset();
    assert.equal(projections,2,'A failed reset is not projected');
    assert.match(messages[messages.length-1],/conflit fictif/);
  } finally {
    Object.assign(context,saved);
  }
  await checkSopTabRetry();
}

async function checkSopTabRetry() {
  const keys=['S','r','_normalizeSubForTab','_animateTabContent','_saveNavState','setTimeout',
    '_syncSopProtocol','setStatusMsg'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    let timer,calls=0,message='',result={ok:false,error:'conflit fictif'};
    Object.assign(context,{
      S:{user:'fondateur',tab:'livrables'},r:()=>{},_normalizeSubForTab:(tab,sub)=>sub,
      _animateTabContent:()=>{},_saveNavState:()=>{},setTimeout:callback=>{timer=callback;},
      _syncSopProtocol:async()=>{calls++;return result;},setStatusMsg:value=>{message=value;}
    });
    context.chSub('sopvet');
    assert.equal(context.S._sopSyncDone,true);
    await timer();
    assert.equal(context.S._sopSyncDone,false,'A failed automatic projection can be retried');
    assert.match(message,/conflit fictif/);
    result={ok:true};message='';
    context.chSub('sopvet');
    await timer();
    assert.equal(context.S._sopSyncDone,true);
    assert.equal(calls,2,'Reopening the tab retries the failed projection');
    context.S._sopSyncDone=false;
    context.chSub('sopvet');
    context.S.user='rga';
    await timer();
    assert.equal(calls,2,'A delayed projection does not run under a different role');
    assert.equal(context.S._sopSyncDone,false);
    assert.equal(message,'');
    let finish;
    context.S.user='fondateur';
    context._syncSopProtocol=()=>new Promise(resolve=>{finish=resolve;});
    context.chSub('sopvet');
    const pending=timer();
    context.S.user='rga';
    finish({ok:false,error:'ancien rôle'});
    await pending;
    assert.equal(context.S._sopSyncDone,false);
    assert.equal(message,'','A late result does not report an error to a different role');
  } finally {
    Object.assign(context,saved);
  }
}

async function checkDeviceSync() {
  await checkCycleProjections();
  const reads = [];
  const writes = [];
  const errors = [];
  let centralAvailable = true;
  let saved = {};
  const centralRow = ['2026-10-01',2,270,'Gobra',6,0,2000,0,'','Thies',0,'Direction',30,'[]','[]',8,'{}',0,2];
  const centralApp = [
    ['cycleDebut','"2026-10-01"'], ['numCycle','99'], ['alimentTypes','[]'],
    ['gonogo','{}'], ['sopProtocol','null'], ['prixAlim','0'],
    ['alerteSeuilTreso','0'], ['sopResetAt','""'], ['lastFicheDate','""'],
    ['peseeMethode',JSON.stringify({dateDebut:'2026-10-01',numCycle:2,methode:'ruban'})]
  ];
  context.SID = {fondateur:'canonical',gerant:'mirror'};
  context.sheetsProxy=async (action,sid,range)=>{
    assert.equal(action,'readCommercialHistory');
    assert.equal(sid,'canonical');
    assert.equal(range,'Ventes_Betes!A4:L');
    return centralAvailable?{ok:true,values:[]}:{ok:false,error:'Classeur Fondateur : Ventes_Betes indisponible'};
  };
  context.S = {user:'fondateur',page:'login',_parcoursMethodError:'Connexion et synchronisation du cycle et des pesées requises. Réessaie.'};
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
    if (range==='Ventes_CNAAS!A4:I') return Array.from({length:498},(_,index)=>index===497
      ? ['02/10/2026','SIM-501','','',0,'PENDING','','','2026-10-01'] : []);
    if (range==='Incidents!A5:H200') return [
      ['20/09/2026','SIM01','Incident ancien ouvert','2','','','NON'],
      ['21/09/2026','SIM02','Incident ancien clos','1','','','OUI'],
      ['02/10/2026','SIM01','Incident du cycle','1','','','NON','2026-10-01#2']
    ];
    return [];
  };
  async function phone(date,num,price,role) {
    reads.length = 0;
    saved = {};
    context.S.user = role || 'fondateur';
    context.CYCLE = {
      dateDebut:date,numCycle:num,nbBetes:5,poidsDepart:300,prixAlim:price,
      commission:5,budgetSante:500,veterinaire:'obsolete',capital:5000,peseeMethode:'balance',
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
  assert.equal(context.LIVE.venteCnaas[0].id,'SIM-501','The dashboard loads tasks beyond row 500');
  assert.ok(first.reads.includes('Ventes_CNAAS!A4:I'));
  assert.equal(context.S._parcoursMethodError,'','A confirmed cycle method clears a stale synchronization warning');
  context.S._cycleSaveInProgress=true;
  const readsDuringTransition=reads.length;
  assert.equal((await context.loadLiveData()).ok,false,'A refresh cannot start during a cycle transition');
  assert.equal(reads.length,readsDuringTransition);
  context.S._cycleSaveInProgress=false;
  {
    const savedOffline=context._offlineWrites, savedStatus=context.setStatusMsg;
    try {
      const weighing={sid:'canonical',range:'Pesees_Suivi!A:I',cycle:'2026-10-01#1',
        vals:['02/10/2026','10:00','B01','RÉELLE',285,'','','','2026-10-01']};
      const death={sid:'canonical',range:'Sante_Mortalite!A:K',cycle:'2026-10-01#1',
        vals:['02/10/2026','B01','','','','','OUI','','','','']};
      context._offlineWrites=()=>[weighing,death];
      await context.loadLiveData();
      assert.equal(context.LIVE.pesees.length,0,'The general refresh excludes queued weighings from a previous same-day cycle');
      assert.equal(context.LIVE.deceased.length,0,'The general refresh excludes queued deaths from a previous same-day cycle');
      context._offlineWrites=()=>[{...weighing,cycle:'2026-10-01#2'},{...death,cycle:'2026-10-01#2'}];
      await context.loadLiveData();
      assert.equal(context.LIVE.pesees.length,1,'Current-cycle queued weighings still enter the general refresh');
      assert.deepEqual(Array.from(context.LIVE.deceased),['B01'],'Current-cycle queued deaths remain visible');
      context._offlineWrites=()=>[{...death,cycle:''}];
      context.setStatusMsg=message=>{context.S.msg=message;};
      await context.loadLiveData();
      assert.equal(context.LIVE.source,'cache','An unidentified pending health write cannot yield a confirmed refresh');
      assert.match(context.S.msg,/saisie.*cycle/i,'An unidentified health write is visible to the user');
    } finally {
      context._offlineWrites=savedOffline;
      context.setStatusMsg=savedStatus;
    }
    await phone('2026-10-25',99,999);
  }
  {
    const savedOffline=context._offlineWrites, savedStatus=context.setStatusMsg;
    try {
      context._offlineWrites=()=>[{sid:'canonical',range:'Pesees_Suivi!A:I',vals:['02/10/2026','','B01','RÉELLE',285]}];
      context.setStatusMsg=message=>{context.S.msg=message;};
      await context.loadLiveData();
      assert.equal(context.LIVE.source,'cache','a refresh with an unidentified queued weighing is not confirmed');
      assert.match(context.S.msg,/pesée.*cycle/i,'refresh exposes the unidentified queued weighing to the user');
    } finally {
      context._offlineWrites=savedOffline;
      context.setStatusMsg=savedStatus;
    }
  }
  const originalStatus=context.setStatusMsg,originalRefreshRead=context.readSheet,
    originalResume=context._resumePendingCycleSetup;
  try {
    context.S.page='app';
    context.setStatusMsg=message=>{context.S.msg=message;};
    const originalTarget=context.CYCLE.poidsCible;
    context.CYCLE.poidsCible=450;
    const blocked=await context.loadLiveData();
    assert.equal(blocked.ok,false,'Unsaved objective changes block a refresh');
    assert.equal(context.CYCLE.poidsCible,450,'A refresh must not overwrite an unsaved target');
    assert.equal(context.LIVE.source,'cache');
    assert.match(context.S.msg,/réglages locaux/i);
    let resumed=false;
    saved._cycleTransitionPending={cycle:{dateDebut:'2026-10-01',numCycle:2},transitionId:'SIM'};
    context._resumePendingCycleSetup=async()=>{
      resumed=true;
      saved._cycleTransitionPending=null;
      saved._cycleConfigPending=null;
    };
    await context.loadLiveData();
    assert.equal(resumed,true,'An existing cycle transition must be resumed before applying the refresh guard');
    context.CYCLE.poidsCible=originalTarget;
    let release,started;
    const gate=new Promise(resolve=>{release=resolve;});
    const entered=new Promise(resolve=>{started=resolve;});
    context.readSheet=async(sid,range,options)=>{
      if (range==='Config_App!A:B') {started();await gate;}
      return originalRefreshRead(sid,range,options);
    };
    const pending=context.loadLiveData();
    await entered;
    context.CYCLE.poidsCible=460;
    release();
    assert.equal((await pending).ok,false,'An edit made during a refresh also blocks application of remote data');
    assert.equal(context.CYCLE.poidsCible,460);
    assert.equal(context._LIVE_LOADING,false);
    context.CYCLE.poidsCible=originalTarget;
    context.S.user='rga';
    context._configAppBaselineSave('canonical',centralApp,context._configAppRows());
    context.CYCLE.poidsCible=470;
    assert.equal((await context.loadLiveData()).ok,false,'The RGA’s unsaved objectives are protected too');
    assert.equal(context.CYCLE.poidsCible,470);
    context.CYCLE.poidsCible=originalTarget;
    context.S.user='fondateur';
  } finally {
    context.S.page='login';
    context.setStatusMsg=originalStatus;
    context.readSheet=originalRefreshRead;
    context._resumePendingCycleSetup=originalResume;
  }
  const second = await phone('2026-09-01',1,12);
  assert.deepEqual(first,second,'Two different phone caches must converge');
  const rga = await phone('2026-10-25',77,300,'rga');
  assert.equal(context.LIVE.venteCnaas[0].id,'SIM-501','The RGA dashboard also loads the task');
  const gerant = await phone('2026-10-26',88,400,'gerant');
  assert.deepEqual(Array.from(context.LIVE.incidents,item=>item.type),['Incident ancien ouvert','Incident du cycle'],
    'An open incident from a previous cycle remains visible; a closed old incident does not');
  const commercial = await phone('2026-09-15',3,20,'commerciale');
  assert.deepEqual(rga,first,'RGA must read the same central cycle and KPI balance');
  assert.equal(first.cash,0,'Founder reads the canonical empty treasury KPI as zero');
  assert.equal(rga.cash,0,'RGA reads the canonical empty treasury KPI as zero');
  assert.equal(gerant.cycle,first.cycle,'Gerant must read the same central cycle');
  assert.equal(gerant.heads,first.heads);
  assert.equal(JSON.parse(gerant.cycle).peseeMethode,'ruban','The manager receives the method chosen for the current cycle');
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
  centralApp[centralApp.length-1][1]=JSON.stringify({dateDebut:'2026-10-01',numCycle:1,methode:'balance'});
  const staleMethod=await phone('2026-10-01',2,0,'gerant');
  assert.equal(JSON.parse(staleMethod.cycle).peseeMethode,'','A method from an older cycle must not be applied');
  centralApp.pop();
  const missingMethod=await phone('2026-10-01',2,0,'gerant');
  assert.equal(JSON.parse(missingMethod.cycle).peseeMethode,'','A confirmed missing method must not retain an old cached choice');
  centralApp.push(['peseeMethode','invalid json']);
  const invalidMethod=await phone('2026-10-01',2,0,'gerant');
  assert.equal(JSON.parse(invalidMethod.cycle).peseeMethode,'','An invalid remote method must not leave the cached method usable');
  centralApp.pop();
  assert.equal(writes.length,0,'Reading must never republish old local configuration');
  const originalReadSheet=context.readSheet,originalParcoursController=context._parcoursController;
  const originalParcoursService=context.BoanGerantParcours;
  let failedRange='Stock_Nourriture!A5:G500';
  try {
    context.BoanGerantParcours=gerantParcours;
    context._parcoursController=()=>({});
    context.GERANT_PARCOURS_SCREEN=null;
    context._getSopProtocol=()=>[{id:'acte_A',type:'sante',label:'Soin A',j:1}];
    context.readSheet=async (sid,range,options)=>{
      if (range===failedRange) return null;
      if (sid==='canonical'&&range==='Sante_Mortalite!A5:L200')
        return [['02/10/2026','B01','','','','','','','','Soin A','acte_A','2026-10-01#2']];
      return originalReadSheet(sid,range,options);
    };
    await context.loadLiveData();
    assert.equal(context.LIVE.source,'partial');
    let taskContext=context._parcoursScreenContext('2026-10-02');
    assert.deepEqual(Array.from(taskContext.weighings),[],'An unrelated stock failure must not block verified weighing data');
    assert.deepEqual(Array.from(taskContext.protocols[0].animals),['B02'],'Care tasks use the confirmed health rows, not stale history');
    context._offlineWrites=()=>[{range:'Sante_Mortalite!A:K',vals:[]}];
    assert.equal(context._parcoursScreenContext('2026-10-02').protocols,null,'A newly queued care write invalidates the snapshot immediately');
    context._offlineWrites=()=>[];
    failedRange='Sante_Mortalite!A5:L200';
    await context.loadLiveData();
    taskContext=context._parcoursScreenContext('2026-10-02');
    assert.equal(taskContext.weighings,null,'An unconfirmed herd or health source must not permit completion');
    assert.equal(taskContext.protocols,null);
    failedRange='Pesees_Suivi!A4:J500';
    await context.loadLiveData();
    taskContext=context._parcoursScreenContext('2026-10-02');
    assert.equal(taskContext.weighings,null,'A missing typed-weighing read must not be treated as an empty sheet');
    failedRange='Stock_Nourriture!A5:G500';
    context._offlineWrites=()=>[{range:'Sante_Mortalite!A:K',vals:[]}];
    await context.loadLiveData();
    taskContext=context._parcoursScreenContext('2026-10-02');
    assert.equal(taskContext.protocols,null,'Pending relevant writes must not be treated as confirmed');
    context._offlineWrites=()=>[];
    context.S.user='rga';
    let deathRows=[['02/10/2026','SIM01','Décès à confirmer','3','Signalement fictif','','NON','2026-10-01#2']];
    context.readSheet=async (sid,range,options)=>{
      if (range===failedRange) return null;
      if (sid==='canonical'&&range==='Incidents!A5:H200') return deathRows;
      return originalReadSheet(sid,range,options);
    };
    context.LIVE.incidents=[];
    await context.loadLiveData();
    assert.equal(context.LIVE.source,'partial');
    assert.equal(context.LIVE.incidents[0].id,'SIM01','A stock failure must not hide a confirmed death report from the RGA');
    deathRows=[['02/10/2026','SIM01','Décès à confirmer','3','Signalement fictif','Décès non confirmé le 02/10/2026 par la RGA','OUI','2026-10-01#2']];
    await context.loadLiveData();
    assert.equal(context.LIVE.incidents[0].clos,'OUI','A confirmed refusal can update the incident despite an unrelated failure');
    failedRange='Incidents!A5:H200';deathRows=[];
    await context.loadLiveData();
    assert.equal(context.LIVE.incidents[0].clos,'OUI','An unconfirmed incident read must not erase the last known decision');
    failedRange='Stock_Nourriture!A5:G500';
    context._offlineWrites=()=>[{sid:'canonical',range:'Incidents!A:G',vals:['02/10/2026','SIM02','Autre','1','Incident','','NON']}];
    await context.loadLiveData();
    assert.equal(context.LIVE.incidents[0].id,'SIM01','A pending local incident write must not replace the known incident snapshot');
  } finally {
    context.S.user='gerant';
    context.readSheet=originalReadSheet;
    context._parcoursController=originalParcoursController;
    context.BoanGerantParcours=originalParcoursService;
    context._getSopProtocol=()=>[];
    context._offlineWrites=()=>[];
  }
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
  sequence.length=0;
  context.loadLiveData=async()=>{sequence.push('cycle');return {ok:false,error:'Réglages locaux non synchronisés'};};
  assert.equal((await context.refreshActorData(true)).ok,false);
  assert.deepEqual(sequence,['cycle'],'A blocked cycle refresh must not continue with price refreshes');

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

async function checkWeighingMethodConfiguration() {
  const previous={cycle:context.CYCLE,user:context.S,sid:context.SID,enabled:context.GERANT_PARCOURS_ENABLED,
    ready:context._sessionReady,clear:context.sheetsProxyClear,write:context.sheetsProxyWriteMatrix,
    tab:context._configAppTabOk,floor:context._treasuryFloor,version:context.FEED_PLAN_VERSION,
    read:context.readSheet,live:context.LIVE,store:context.lsSet,proxy:context.sheetsProxy,ledger:context.BoanTreasuryLedger};
  try {
    context.BoanTreasuryLedger=treasuryLedger;
    const cycle={dateDebut:'2026-10-01',numCycle:2,nbBetes:1,poidsDepart:270,race:'Gobra',ration:6,
      capital:0,objectifPrix:2000,dureeMois:8,peseeFreq:30,betes:[{id:'SIM01',race:'Gobra',poidsEntree:270}],
      financialOpening:{available:0,envelopes:Object.fromEntries(treasuryLedger.CATEGORIES.map(category=>[category.id,0]))}};
    context.CYCLE={initialized:false};
    context.GERANT_PARCOURS_ENABLED=true;
    assert.match(context._cycleSaveValidationError(cycle),/méthode de pesée/);
    cycle.peseeMethode='ruban';
    assert.equal(context._cycleSaveValidationError(cycle),'');
    assert.match(context._cycleSaveValidationError({...cycle,capital:''}),/capital/i,
      'An unspecified capital is not treated as an explicit zero');
    assert.match(context._cycleSaveValidationError({...cycle,poidsDepart:''}),/poids de départ/i);
    assert.match(context._cycleSaveValidationError({...cycle,nbBetes:''}),/nombre de bêtes/i);
    assert.match(context._cycleSaveValidationError({...cycle,race:'Autre',raceCustom:''}),/race/i,
      'A custom cycle race requires a name');
    assert.equal(context._cycleSaveValidationError({...cycle,race:'Autre',raceCustom:'Zébu Maure'}),'',
      'A named custom cycle race is accepted');
    assert.match(context._cycleSaveValidationError({...cycle,foirail:'Autre',foirailCustom:'  '}),/foirail/i,
      'A custom market requires a name');
    assert.equal(context._cycleSaveValidationError({...cycle,foirail:'Autre',foirailCustom:'  Louga  '}),'',
      'A named custom market is accepted');
    assert.match(context._cycleSaveValidationError({...cycle,foirail:'Autre',foirailCustom:'=1+1'}),/foirail/i,
      'A market name cannot be interpreted as a spreadsheet formula');
    assert.match(context._cycleSaveValidationError({...cycle,betes:[{...cycle.betes[0],race:'Autre',raceCustom:''}]}),/Précisez la race/i,
      'A custom animal race requires a name');
    assert.match(context._cycleSaveValidationError({...cycle,financialOpening:{...cycle.financialOpening,available:''}}),/ouverture financière/i,
      'An empty declared balance must not be interpreted as zero');
    assert.match(context._cycleSaveValidationError({...cycle,financialOpening:{available:0,envelopes:{...cycle.financialOpening.envelopes,food:1}}}),/dépasse/i);
    context.CYCLE={initialized:true,dateDebut:'01/10/2026',numCycle:2};
    assert.match(context._cycleSaveValidationError(cycle),/déjà utilisés/,'The outgoing cycle identity cannot be reused');
    assert.equal(context._cycleSaveValidationError({...cycle,numCycle:3}),'','A different cycle number is allowed on the same day');
    assert.equal(context._cycleSaveValidationError({...cycle,dateDebut:'2026-10-02'}),'','The same number on another day is allowed');
    context.CYCLE=cycle;context.S={user:'fondateur'};context.SID={fondateur:'SIM-FOUNDER'};
    context._configAppTabOk=true;context._sessionReady=async()=>true;context._treasuryFloor=()=>150000;context.FEED_PLAN_VERSION='SIM';
    context.LIVE={};context.lsSet=()=>{};
    let remote=[];
    context._configAppBaselineSave('SIM-FOUNDER',remote,context._configAppRows());
    context.readSheet=async()=>remote;
    let clears=0;
    context.sheetsProxyClear=async()=>{clears++;return {ok:true};};
    let rows=[];
    context.sheetsProxy=async(action,sid,range,values,extra)=>{
      assert.equal(action,'syncConfigApp');
      assert.equal(range,'Config_App!A:B');
      assert.equal(extra.expectedConfigApp,remote);
      rows=values;return {ok:true,baselineRows:remote};
    };
    assert.equal((await context._syncConfigAppOnce()).ok,true);
    assert.equal(clears,0,'Configuration synchronization never clears the sheet');
    assert.deepEqual(JSON.parse(rows.find(row=>row[0]==='peseeMethode')[1]),{dateDebut:'2026-10-01',numCycle:2,methode:'ruban'});
    remote=[['peseeMethode',JSON.stringify({dateDebut:'2026-10-01',numCycle:2,methode:'ruban'})]];
    context.CYCLE.peseeMethode='';
    assert.equal((await context._syncConfigAppOnce()).ok,true);
    assert.equal(JSON.parse(rows.find(row=>row[0]==='peseeMethode')[1]).methode,'ruban',
      'A stale Founder cache must not erase the confirmed method');
    assert.equal(context.CYCLE.peseeMethode,'ruban');
    context.CYCLE.peseeMethode='balance';
    const beforeConflict=clears;
    assert.equal((await context._syncConfigAppOnce()).ok,false);
    assert.equal(clears,beforeConflict,'Conflicting choices must not erase the remote configuration');
    remote=null;
    assert.equal((await context._syncConfigAppOnce()).ok,false);
    assert.equal(clears,beforeConflict,'An unavailable configuration must not be overwritten');
    context.S.user='gerant';rows=[];
    assert.equal((await context._syncConfigAppOnce()).skipped,true,'The manager cannot change the cycle weighing method');
    assert.equal(rows.length,0);
  } finally {
    context.CYCLE=previous.cycle;context.S=previous.user;context.SID=previous.sid;context.GERANT_PARCOURS_ENABLED=previous.enabled;
    context._sessionReady=previous.ready;context.sheetsProxyClear=previous.clear;context.sheetsProxyWriteMatrix=previous.write;
    context.sheetsProxy=previous.proxy;
    context._configAppTabOk=previous.tab;context._treasuryFloor=previous.floor;context.FEED_PLAN_VERSION=previous.version;
    context.readSheet=previous.read;context.LIVE=previous.live;context.lsSet=previous.store;context.BoanTreasuryLedger=previous.ledger;
  }
  await checkRgaConfigMerge();
}

async function checkCycleProjections() {
  const keys=['S','SID','CYCLE','_sessionReady','sheetsProxyBatchUpdateValues'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const writes=[];
  let busy=false;
  try {
    context.S={user:'fondateur'};
    context.SID={fondateur:'F',gerant:'G'};
    context.CYCLE={dateDebut:'2026-10-01',numCycle:1,objectifPrix:1800,peseeFreq:30};
    context._sessionReady=async()=>true;
    context.sheetsProxyBatchUpdateValues=async(sid,data,extra)=>{
      assert.equal(busy,false,'Copies sharing the cycle lease are written sequentially');
      busy=true;
      await Promise.resolve();
      writes.push(JSON.parse(JSON.stringify({sid,data,extra})));
      busy=false;
      return {ok:true};
    };
    assert.equal((await context._syncCycle({objectifPrix:2400})).ok,true);
    assert.deepEqual(writes.map(item=>item.sid),['F','G']);
    assert.deepEqual(writes[0].data,[{range:'Config_Cycle!G1',values:[[2400]]}]);
    assert.deepEqual(writes[0].extra,{expectedCycle:'2026-10-01#1',expectedCycleConfig:{objectifPrix:'2400'}});
    writes.length=0;
    assert.equal((await context._syncCycle({peseeFreq:14})).ok,true);
    assert.deepEqual(writes[0].data,[{range:'Config_Cycle!M1',values:[[14]]}],
      'A weighing-frequency change never republishes a stale objective');
    context.S.user='rga';writes.length=0;
    assert.equal((await context._syncCycle({prixAlim:200})).ok,true);
    assert.deepEqual(writes.map(item=>item.sid),['F'],'RGA writes only its authorized workbook');
    context.S.user='fondateur';writes.length=0;
    context.sheetsProxyBatchUpdateValues=async(sid)=>{
      writes.push(sid);
      return {ok:false,error:'conflit'};
    };
    assert.match((await context._syncCycle({dureeMois:9})).error,/conflit/);
    assert.deepEqual(writes,['F'],'A failed first copy prevents a misleading mirror write');
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

async function checkRgaConfigMerge() {
  const keys=['S','SID','CYCLE','readSheet','sheetsProxy','sessionStorage','_syncConfigObjectives',
    '_syncCycle','_syncSopProtocol','_treasuryFloor','lsSet','setStatusMsg'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const storage=new Map();
  try {
    context.S={user:'rga'};
    context.SID={fondateur:'F'};
    context.sessionStorage={
      getItem:key=>storage.has(key)?storage.get(key):null,
      setItem:(key,value)=>storage.set(key,value)
    };
    const remote=[['gmqCible',1]],local=[['gmqCible','1'],['other','"local"']];
    context._configAppBaselineSave('F',remote,local);
    context.readSheet=async()=>[['gmqCible',1]];
    context.sheetsProxy=async(action,sid,range,rows,extra)=>{
      assert.equal(action,'syncConfigApp');
      assert.deepEqual(JSON.parse(JSON.stringify(extra.baselineConfigApp)),remote);
      assert.deepEqual(JSON.parse(JSON.stringify(rows)),[['gmqCible','2']]);
      return {ok:true,baselineRows:[['gmqCible','2']]};
    };
    assert.equal((await context._syncConfigObjectives({gmqCible:2})).ok,true);
    const saved=context._configAppBaselineRead('F');
    assert.deepEqual(JSON.parse(JSON.stringify(saved.local)),[['gmqCible','2'],['other','"local"']],
      'Saving RGA objectives retains the baseline of unrelated local settings');
    let finish;
    context.sheetsProxy=()=>new Promise(resolve=>{finish=resolve;});
    const pending=context._syncConfigObjectives({gmqCible:3});
    await new Promise(resolve=>setImmediate(resolve));
    context.S={user:'fondateur'};
    finish({ok:true,baselineRows:[['gmqCible','3']]});
    assert.equal((await pending).ok,false,'Changing role during the response cannot store a baseline for another role');
    assert.equal(context._configAppBaselineRead('F'),null);
    let cycleWrites=0,protocolWrites=0,message='';
    context.S={user:'rga'};
    context.CYCLE={};
    context._treasuryFloor=()=>0;
    context.lsSet=()=>true;
    context._syncConfigObjectives=async()=>({ok:false,error:'conflit'});
    context._syncCycle=()=>{cycleWrites++;return Promise.resolve({ok:true});};
    context._syncSopProtocol=()=>{protocolWrites++;return Promise.resolve({ok:true});};
    context.setStatusMsg=value=>{message=value;};
    context.saveObjectifs();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(cycleWrites,0,'A rejected configuration must not write the cycle');
    assert.equal(protocolWrites,0,'A rejected configuration must not write the protocol');
    assert.match(message,/conflit/);
    let projected;
    context.CYCLE={objectifPrix:1800,prixAlim:100};
    context._syncConfigObjectives=async()=>({ok:true,configRows:[['objectifPrix','2400'],['prixAlim','200']]});
    context._syncCycle=fields=>{projected=JSON.parse(JSON.stringify(fields));return Promise.resolve({ok:true});};
    context.saveObjectifs();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(projected,{objectifPrix:2400,prixAlim:200},
      'Cycle copies use confirmed server values rather than another device’s stale local cache');
    let releaseCycle,finishedProjection=false;
    context._syncCycle=()=>new Promise(resolve=>{releaseCycle=resolve;});
    context._syncSopProtocol=()=>{finishedProjection=true;return Promise.resolve({ok:true});};
    context.saveObjectifs();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(finishedProjection,false,'SOP waits for the cycle copy and its shared lock');
    releaseCycle({ok:true});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(finishedProjection,true);
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

function checkConfigTransitionBaseline() {
  const keys=['S','CYCLE','lsGet','lsSet','sessionStorage'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const session=new Map(),storage=new Map();
  try {
    context.S={user:'fondateur'};
    context.CYCLE={initialized:true};
    context.sessionStorage={
      getItem:key=>session.has(key)?session.get(key):null,
      setItem:(key,value)=>session.set(key,value)
    };
    context.lsGet=key=>storage.get(key)||null;
    context.lsSet=(key,value)=>{storage.set(key,value);return true;};
    const remote=[['objectif','1']],local=[['objectif','1']];
    assert.equal(context._configAppBaselineSave('F',remote,local),true);
    assert.equal(context._configAppPinTransitionBaseline('F','transition-01'),true);
    session.clear();
    assert.deepEqual(JSON.parse(JSON.stringify(context._configAppBaselineRead('F','transition-01'))),{remote,local},
      'A cycle transition keeps its original baseline after the session is lost');
    assert.equal(context._configAppPinTransitionBaseline('F','transition-01'),true);
    assert.equal(context._configAppPinTransitionBaseline('F','transition-02'),false,
      'An existing cycle cannot start a new transition without a known baseline');
    context.CYCLE.initialized=false;
    assert.equal(context._configAppPinTransitionBaseline('F','transition-02'),true,
      'A first cycle may initialize an empty configuration');
    assert.deepEqual(JSON.parse(JSON.stringify(context._configAppBaselineRead('F','transition-02'))),{remote:[],local:[]},
      'Even a first-cycle attempt retains a baseline for recovery after a lost response');
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

function checkResetEntry() {
  checkConfigTransitionBaseline();
  const treasuryReadPending=context._treasuryReadPending,treasuryDurableRead=context._treasuryDurableRead,treasuryState=context.TREASURY_LEDGER_STATE;
  context._treasuryReadPending=()=>null;
  context._treasuryDurableRead=()=>null;
  context.TREASURY_LEDGER_STATE={busy:false,assignmentPending:null};
  const animals=[{id:'A',poidsEntree:300},{id:'B',poidsEntree:250},{id:'C',poidsEntree:400}];
  const weights=[{id:'A',date:'2026-12-10',poids:310},{id:'A',date:'2026-12-15',poids:325},
    {id:'B',date:'2026-12-15',poids:280}];
  const sales=[{id:'C',date:'2026-12-12',poids:430}];
  const gain=context._cycleIndividualGain(animals,weights,sales,['C'],'2026-11-01','2026-12-15',true);
  assert.equal(gain.complete,true);
  assert.equal(gain.total,85,'Gain sums each animal including its actual sale weight');
  assert.equal(context._cycleIndividualGain(animals,weights,[],['C'],'2026-11-01','2026-12-15',true).complete,false,
    'A missing sale weight cannot be presented as a complete gain');
  assert.equal(context._cycleIndividualGain(animals,weights,sales,['C'],'2026-11-01','2026-12-15',false),null,
    'Unconfirmed sources cannot produce a cycle gain');
  assert.equal(context._cycleIndividualGain([{id:'A',poidsEntree:300}],[{id:'A',date:'2026-12-15',poids:280}],[],[],
    '2026-11-01','2026-12-15',true).total,-20,'Weight losses remain negative');
  assert.equal(context._cycleIndividualGain(animals,weights,sales.concat(sales),['C'],'2026-11-01','2026-12-15',true).complete,false,
    'Duplicate sales cannot be used to guess an exit weight');
  const saved = {};
  const openDraft = context._openCycleInitModal;
  context.lsGet = key => saved[key] || null;
  context.S = {user:'fondateur',_clotureData:{},_cycleSaveInProgress:false,_clotureOpen:true};
  context.CYCLE = {initialized:true,dateDebut:'2026-09-01',numCycle:2};
  context.MODAL = {open:false,data:{},cycleEffectsAccepted:true};
  context._openCycleInitModal = () => { context.MODAL.open=true; context.S._clotureOpen=false; };
  context.r = () => {};
  const initialCycle = JSON.stringify(context.CYCLE);
  const previousLive=context.LIVE;
  context._LIVE_LOADING=true;
  context.LIVE={};
  context.saveCycle();
  assert.match(context.S.msg,/actualisation.*cours/i,'A cycle transition waits for an ongoing refresh');
  assert.equal(JSON.stringify(context.CYCLE),initialCycle);
  context._LIVE_LOADING=false;
  for (const warning of [{_cycleIdentityError:'Cycle non confirmé'}, {_salesAmbiguous:true,_salesError:'Ventes non confirmées'},
    {_salesError:'Ventes non confirmées'}, {_deathCacheError:'Mortalités non confirmées'},
    {_weighingError:'Pesées non confirmées'},
    {_healthCycleError:'Santé non confirmée'}, {_incidentCycleError:'Incidents non confirmés'},
    {_readWarnings:['Sante_Mortalite!A5:L200']}]) {
    context.LIVE=warning;
    context.S.msg='';
    context.saveCycle();
    assert.match(context.S.msg,/non confirm/,'An unconfirmed herd cannot be archived');
    assert.equal(JSON.stringify(context.CYCLE),initialCycle);
  }
  context.LIVE=Object.assign({},previousLive||{},{_healthCycleError:'',_incidentCycleError:''});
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
  context.MODAL.data={dateDebut:'2026-09-01',numCycle:2,nbBetes:1,poidsDepart:270,race:'Gobra',ration:6,
    capital:0,objectifPrix:2000,dureeMois:8,peseeFreq:30,peseeMethode:'ruban',
    betes:[{id:'SIM01',race:'Gobra',poidsEntree:270}]};
  context.saveCycle();
  assert.match(context.S.msg,/déjà utilisés/,'A duplicate cycle must be blocked before archiving');
  assert.equal(JSON.stringify(context.CYCLE),initialCycle,'Rejecting a duplicate must not reset the current cycle');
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
  context.CYCLE.nbBetes = 4;
  context.CYCLE.poidsDepart = 270;
  context.CYCLE.capital = 1450000;
  context.closeSB = () => {};
  context.rebuildAlimList = () => {};
  context.setTimeout = () => {};
  context.document = {getElementById:() => ({value:'100'})};
  let syncs = 0;
  context._syncConfigApp = async () => { syncs++; return {ok:true}; };
  const oldCycle = JSON.stringify(context.CYCLE);
  openDraft();
  assert.equal(context.MODAL.data.stockLines.length,0,'The new cycle starts with a fresh inventory');
  assert.equal(context.MODAL.data.nbBetes,'','The new herd size must be entered rather than copied');
  assert.equal(context.MODAL.data.poidsDepart,'','The new entry weight must be entered rather than copied');
  assert.equal(context.MODAL.data.capital,'','The new capital must be entered rather than copied');
  context.MODAL.data.stockLines.push({type:'Ripas',kg:20});
  context.MODAL.data._msi = 'Maïs pilé';
  context.addModalStock();
  context.removeModalStock(0);
  assert.equal(JSON.stringify(context.CYCLE),oldCycle,'Draft stock changes must not mutate the active cycle');
  assert.equal(context.MODAL.data.stockLines[0].type,'Maïs pilé');
  assert.equal(syncs,0,'Draft stock changes must not synchronize before confirmation');
  context._treasuryReadPending=treasuryReadPending;
  context._treasuryDurableRead=treasuryDurableRead;
  context.TREASURY_LEDGER_STATE=treasuryState;
  return checkFirstCycleEntry();
}

async function checkFirstCycleEntry() {
  let opened=0;
  const first=vm.createContext({
    S:{user:'fondateur',_resetGoCheck:true,_resetPwd:'fixture'},CYCLE:{initialized:false},
    document:{getElementById:()=>null},fetch:async()=>({json:async()=>({ok:true})}),
    _openCycleInitModal:()=>{opened++;},r:()=>{}
  });
  let source='';
  for (const line of html.slice(html.indexOf('function confirmResetWithPwd(')).split('\n')) {
    source+=line+'\n';
    try {new vm.Script(source).runInContext(first);break;} catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  first.confirmResetWithPwd();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(opened,1,'The first cycle uses the same clean initialization as later cycles');
  const keys=['S','SID','CYCLE','MODAL','LIVE','STOCK_MVTS','lsGet','lsSet','r','_LIVE_LOADING',
    '_offlineWrites','_treasuryReadPending','_treasuryDurableRead','TREASURY_LEDGER_STATE','_cycleSaveValidationError',
    '_configAppPinTransitionBaseline','_cycleClosureData','_sessionReady','_parcoursCreateId','sheetsProxy'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  let sessionCalls=0,row4={F:[],G:[[0]]},failRow4=false;
  try {
    Object.assign(context,{
      S:{user:'fondateur'},SID:{fondateur:'F',gerant:'G'},CYCLE:{initialized:false,dateDebut:'',numCycle:1},
      MODAL:{open:true,cycleEffectsAccepted:true,data:{dateDebut:'2026-11-01',numCycle:1,financialOpening:{
        available:0,envelopes:{salaries:0,security:0,food:0,veterinary:0,wifi:0,utilities:0,transport:0}}}},
      LIVE:{},STOCK_MVTS:[],_LIVE_LOADING:false,r:()=>{},lsGet:()=>null,
      lsSet:(key)=>key!=='_cycleConfigPending',
      _offlineWrites:()=>[],_treasuryReadPending:()=>null,_treasuryDurableRead:()=>null,TREASURY_LEDGER_STATE:{},
      _cycleSaveValidationError:()=>'',_configAppPinTransitionBaseline:()=>true,_cycleClosureData:()=>({}),
      _parcoursCreateId:()=>'opening_fixture_000001',
      sheetsProxy:async(action,sid,range)=>{
        assert.equal(action,'read');assert.equal(range,'Fiche_Quotidienne!A4:Z4');
        return failRow4?{ok:false,error:'Panne simulée'}:{ok:true,values:row4[sid]};
      },
      _sessionReady:()=>{sessionCalls++;return Promise.resolve(true);}
    });
    const before=JSON.stringify(context.CYCLE);
    context.saveCycle();
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(context.S.msg,/ligne 4 non vide.*Gérant/);
    assert.equal(JSON.stringify(context.CYCLE),before,'A blocked first cycle must not reset local state');
    assert.equal(sessionCalls,0,'The initial row check does not start a transition');
    row4={F:[],G:[]};
    failRow4=true;
    context.saveCycle();
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(context.S.msg,/ligne 4.*non confirmée/i);
    assert.equal(JSON.stringify(context.CYCLE),before,'An unreadable first row cannot reset local state');
    failRow4=false;
    context.saveCycle();
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(context.S.msg,/Conservation locale du nouveau cycle impossible/);
    assert.equal(JSON.stringify(context.CYCLE),before,'A first cycle cannot reset local state without durable recovery');
    assert.equal(sessionCalls,0,'No remote transition starts when local persistence fails');
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

function checkFiche() {
  const complete = {nb:'2',nourris:'OUI',eau:'OUI',enclos:'OUI',incident:'NON'};
  assert.equal(context._ficheValidationError(complete),'');
  for (const field of ['nb','nourris','eau','enclos','incident']) {
    assert.ok(context._ficheValidationError({...complete,[field]:''}),field+' must be answered');
  }
  assert.equal(context._ficheValidationError({...complete,nourris:'NON',incident:'OUI'}),'');
}

async function checkIncidentDescriptionRequired() {
  const previous={S:context.S,r:context.r};
  context.S={user:'gerant',fin:{type:'Eau',desc:'  '},msg:''};
  context.r=()=>{};
  const result=await context.doSubmit('inc');
  assert.equal(result,undefined);
  assert.equal(context.S.msg,'err:Décrire brièvement l’incident');
  context.S=previous.S;
  context.r=previous.r;
  await checkIncidentKpiFailure();
}

function checkIncidentDraftRecovery() {
  const data=new Map(),status={textContent:''};
  let blocked=false;
  const draftContext=vm.createContext({
    S:{user:'gerant',fin:{date:'',id:'',type:'',grav:'1',desc:'',act:'',clos:''}},
    SID:{fondateur:'F'},
    CYCLE:{dateDebut:'2026-10-01'},
    cycle:'2026-10-01#1',
    _offlineCycleKey:()=>draftContext.cycle,
    document:{getElementById:()=>status},
    console:{error:()=>{}},
    localStorage:{
      getItem:key=>data.has(key)?data.get(key):null,
      setItem:(key,value)=>{if(blocked) throw new Error('storage unavailable');data.set(key,value);},
      removeItem:key=>data.delete(key)
    }
  });
  for (const name of ['_incidentDraftKey','_incidentDraftStatus','_saveIncidentDraft',
    '_clearIncidentDraft','_restoreIncidentDraft','_incidentDraftInput']) {
    let source='';
    for (const line of html.slice(html.indexOf('function '+name+'(')).split('\n')) {
      source+=line+'\n';
      try {new vm.Script(source).runInContext(draftContext);break;} catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
  }
  const input=(key,value)=>draftContext._incidentDraftInput(key,value);
  draftContext._restoreIncidentDraft();
  input('id','B01');input('type','Eau');input('grav','3');input('desc','Alerte');input('clos','NON');
  draftContext.S.fin={date:'',id:'',type:'',grav:'1',desc:'',act:'',clos:''};
  draftContext._restoreIncidentDraft();
  assert.equal(draftContext.S.fin.id,'B01');
  assert.equal(draftContext.S.fin.grav,'3');
  assert.equal(draftContext.S.fin.desc,'Alerte');
  input('desc','');draftContext._restoreIncidentDraft();
  assert.equal(draftContext.S.fin.desc,'','A rerender must not restore text deleted by the user');
  draftContext.cycle='2026-10-01#2';
  draftContext.S.fin={date:'',id:'',type:'',grav:'1',desc:'',act:'',clos:''};
  draftContext._restoreIncidentDraft();
  assert.equal(draftContext.S.fin.id,'','Cycles sharing a start date must not share drafts');
  draftContext.cycle='2026-10-01#1';draftContext.SID.fondateur='OTHER';
  draftContext.S.fin={date:'',id:'',type:'',grav:'1',desc:'',act:'',clos:''};
  draftContext._restoreIncidentDraft();
  assert.equal(draftContext.S.fin.id,'','Different workbooks must not share drafts');
  draftContext.SID.fondateur='F';draftContext.S.user='rga';
  draftContext.S.fin={date:'',id:'',type:'',grav:'1',desc:'',act:'',clos:''};
  draftContext._restoreIncidentDraft();
  assert.equal(draftContext.S.fin.id,'','Different roles must not share drafts');
  blocked=true;input('desc','Saisie non sauvegardée');
  assert.match(status.textContent,/non enregistré/);
  blocked=false;draftContext.S.user='gerant';
  draftContext._clearIncidentDraft();
  draftContext.S.fin={date:'',id:'',type:'',grav:'1',desc:'',act:'',clos:''};
  draftContext._restoreIncidentDraft();
  assert.equal(draftContext.S.fin.id,'','A cleared draft must not reappear');
}

async function checkIncidentKpiFailure() {
  let incidentPending=false,kpiResult={ok:false,err:'KPI indisponible'},cleared=0;
  const c=vm.createContext({
    S:{user:'fondateur',fin:{date:'2026-10-02',id:'B01',type:'Eau',grav:'2',desc:'Incident',act:'',clos:'NON'}},
    ONLINE:true,
    SID:{fondateur:'F',gerant:'G'},CYCLE:{},
    _cycleSetupPending:()=>false,r:()=>{},haptic:()=>{},addHistory:()=>{},
    today:()=> '02/10/2026',todayISO:()=> '2026-10-02',isoToFr:()=> '02/10/2026',
    lsSet:()=>true,_syncConfigApp:async()=>({ok:false}),_clearIncidentDraft:()=>{cleared++;},
    setStatusMsg:()=>{},setTimeout:()=>{},_flushOfflineWrites:()=>{},console,
    appendRow:async (sid,range)=>range==='KPI_Mensuels!A:K'
      ? kpiResult : {ok:true,pending:incidentPending}
  });
  for (const name of ['_incidentKpiResult','_submitActual']) {
    let source='';
    for (const line of html.slice(html.indexOf('function '+name+'(')).split('\n')) {
      source+=line+'\n';
      try {new vm.Script(source).runInContext(c);break;} catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
  }
  let result=await c._submitActual('inc');
  assert.equal(result.ok,true,'A failed KPI must not turn a recorded incident into a failed submission');
  assert.equal(result.pending,false);
  assert.match(c.S.msg,/KPI non confirmé/);
  assert.equal(cleared,1);
  c.S.fin={date:'2026-10-02',id:'B01',type:'Eau',grav:'2',desc:'Incident',act:'',clos:'NON'};
  incidentPending=true;kpiResult={ok:true};
  result=await c._submitActual('inc');
  assert.equal(result.pending,true,'A queued incident remains pending even if the KPI is confirmed');
  assert.match(c.S.msg,/synchronisation Sheets en attente/);
}

async function checkStockWriteRecovery() {
  for (const scenario of ['Ripas','Maïs pilé','mirror','kpi','uncertain']) {
    let fail=true;
    const written=[], mirrorWritten=[], kpis=[];
    const c=vm.createContext({
      S:{user:'fondateur',fst:{date:'2026-10-02',mvts:[
        {type:'Ripas',mode:'ajouter',kg:10},{type:'Maïs pilé',mode:'ajouter',kg:20}]}},
      ONLINE:true,
      SID:{fondateur:'F',gerant:'G'},CYCLE:{dateDebut:'2026-10-01'},STOCK_MVTS:[],MOCK:{},
      _cycleSetupPending:()=>false,r:()=>{},haptic:()=>{},addHistory:()=>{},saveMvts:()=>true,
      normalizeCycleDate:value=>value,today:()=> '02/10/2026',todayISO:()=> '2026-10-02',isoToFr:()=> '02/10/2026',
      _feedCanonicalType:value=>value,_feedActiveHeads:()=>1,_feedPlanForDate:()=>({totalPerHead:2}),
      _feedStockSource:()=>[{type:'initial',kg:5}],
      _feedStockStatus:movements=>{assert.equal(movements[0].type,'initial');return {items:[]};},
      calcStockLocal:()=>1,lsSet:()=>true,_syncConfigApp:async()=>({ok:false}),setStatusMsg:()=>{},
      setTimeout:()=>{},_flushOfflineWrites:()=>{},console,
      appendRow:async (sid,range,values)=>{
        if (range==='KPI_Mensuels!A:K') {
          kpis.push(values[3]);
          return scenario==='kpi'?{ok:false,err:'KPI indisponible'}:{ok:true};
        }
        if (fail&&((sid==='F'&&(values[1]===scenario||scenario==='uncertain'))||(sid==='G'&&scenario==='mirror'))) {
          fail=false;return {ok:false,requiresReview:scenario==='uncertain',err:'panne simulée'};
        }
        if (sid==='F') written.push(values[1]);
        if (sid==='G') mirrorWritten.push(values[1]);
        return {ok:true};
      }
    });
    let source='';
    for (const line of html.slice(html.indexOf('function _submitActual(')).split('\n')) {
      source+=line+'\n';
      try {new vm.Script(source).runInContext(c);break;} catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    let result=await c._submitActual('stock');
    if (scenario==='uncertain') {
      assert.equal(result.requiresReview,true);
      assert.equal(c.S.fst._stockRequiresReview,true);
      assert.equal((await c._submitActual('stock')).requiresReview,true, 'Uncertain writes cannot be blindly retried');
      assert.deepEqual(written,[]);
      assert.deepEqual(mirrorWritten,[]);
      continue;
    }
    if (scenario==='Ripas'||scenario==='Maïs pilé') {
      assert.equal(result.ok,false);
      assert.equal(c.S.fst._stockPendingKpiNet,scenario==='Ripas'?0:10,
        'Only confirmed arrivals are retained after a partial failure');
      result=await c._submitActual('stock');
    }
    assert.equal(result.ok,true);
    assert.deepEqual(kpis,[30],'A retry records each arrival once in the KPI total');
    assert.deepEqual(written,['Ripas','Maïs pilé']);
    if (scenario!=='mirror') assert.deepEqual(mirrorWritten,['Ripas','Maïs pilé'],
      'A failed founder write does not create a duplicate in the manager workbook on retry');
    assert.equal(c.STOCK_MVTS.length,2);
    if (scenario==='mirror') assert.match(c.S.msg,/copie\(s\) miroir en échec/,
      'A failed mirror is explicitly reported even after later movements succeed');
    if (scenario==='kpi') {
      assert.match(c.S.msg,/KPI non confirmé/);
      assert.ok(!result.pending,'A non-queued KPI failure is not presented as pending synchronization');
    }
  }
}

function checkStockMovementDateAndPrecision() {
  const quantity={value:'1'};
  const c=vm.createContext({
    S:{user:'fondateur',fst:{date:'2026-10-25',stockInput:'Ripas',mvts:[]}},
    ONLINE:true,
    CYCLE:{alimentTypes:['Ripas','Son']},document:{getElementById:id=>id==='stk-kg-inp'?quantity:null},
    _feedCanonicalType:value=>value,normalizeCycleDate:value=>value,todayISO:()=> '2026-10-27',
    _feedPlanForDate:date=>({perHead:date==='2026-10-25'?{Ripas:1}:{}}),
    _feedStockSource:()=>[],_feedActiveHeads:()=>1,
    _feedStockStatus:(_movements,_heads,date)=>{assert.equal(date,'2026-10-27');return {items:[{type:'Son',kg:2,balanceKg:1.96}]};},
    r:()=>{},setTimeout:()=>{},lsSet:()=>true,rebuildAlimList:()=>{},_syncConfigApp:()=>{}
  });
  let source='';
  for (const line of html.slice(html.indexOf('function addStockLigne(')).split('\n')) {
    source+=line+'\n';
    try {new vm.Script(source).runInContext(c);break;} catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  c.addStockLigne('consommer');
  assert.match(c.S.msg,/déduit chaque jour/, 'The selected date determines whether a feed is in the ration');
  c.S.fst.date='2026-10-27';c.S.fst.stockInput='Son';quantity.value='1.97';
  c.addStockLigne('consommer');
  assert.match(c.S.msg,/Stock insuffisant/, 'Rounded display values cannot authorize excess consumption');
  quantity.value='1.96';c.addStockLigne('consommer');
  assert.equal(c.S.fst.mvts.length,1);
  const manager=vm.createContext({
    todayISO:()=> '2026-10-27',_feedActiveHeads:()=>0,
    _feedPlanForDate:()=>({phase:'M1'}),_feedStockSource:()=>[],
    _feedStockStatus:(_movements,heads)=>({heads,weeks:null,unknownTypes:[],limit:null}),_hasStockData:()=>true,
    _feedNextPurchaseText:context._feedNextPurchaseText,
    _stockCoverageStatus:context._stockCoverageStatus,_escHtml:value=>value,isoToFr:()=> '27/10/2026',
    _feedTodayHtml:()=> ''
  });
  source='';
  for (const line of html.slice(html.indexOf('function _feedGerantPlanViewHtml(')).split('\n')) {
    source+=line+'\n';
    try {new vm.Script(source).runInContext(manager);break;} catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  assert.match(manager._feedGerantPlanViewHtml(),/Aucune bête active/);
  assert.doesNotMatch(manager._feedGerantPlanViewHtml(),/renseigner pour/);
  manager._feedActiveHeads=()=>1;
  assert.match(manager._feedGerantPlanViewHtml(),/Aucune ration prévue/);
  assert.doesNotMatch(manager._feedGerantPlanViewHtml(),/al-r/, 'An absent ration is not a critical stock alert');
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
  const sop={date:'2026-10-27',des:'NON',stk:'OUI',san:'OUI'};
  assert.equal(context._sopValidationError(sop),'');
  for (const field of ['des','stk','san']) assert.ok(context._sopValidationError({...sop,[field]:''}));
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
  context.S={user:'fondateur',fst:{date:'2026-09-30',mvts:[{type:'Ripas',mode:'ajouter',kg:1}]}};
  context.doSubmit('stock');
  assert.match(context.S.msg,/précéder le début du cycle/,'A stock entry cannot disappear after reload by predating the cycle');
  context.S.fst.date='date invalide';
  context.doSubmit('stock');
  assert.match(context.S.msg,/date de stock valide/);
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
  checkStockMovementDateAndPrecision();
  await checkStockWriteRecovery();
  return checkTypedWeighing();
}

async function checkTypedWeighing() {
  const previous={
    cycle:context.CYCLE,live:context.LIVE,todayISO:context.todayISO,nowDakar:context._nowDakar,
    sid:context.SID,user:context.S,mock:context.MOCK,spark:context.SPARK,offline:context._offlineWrites,ui:context.WEIGHING_UI,appendRow:context.appendRow,status:context.setStatusMsg,
    screen:context.GERANT_PARCOURS_SCREEN,
    loadHistory:context.loadTypedWeighingHistory,readShared:context._readSharedRows,render:context.r,
    readSheet:context.readSheet,batchUpdate:context.sheetsProxyBatchUpdateSpreadsheet,
    sheetsProxy:context.sheetsProxy,ready:context._typedWeighingSheetReady,
    tableRanges:context.TABLE_RANGES,replay:context._replayOfflineWrite,sendTable:context._sendOfflineTableWrite,
    ensure:context.ensureTypedWeighingSheet,rowMatches:context._rowMatchesWrite,
    removeOffline:context._removeOfflineWrite,clearReadCache:context._clearSheetReadCache,
    columnName:context._columnName
  };
  const writes=[];
  try {
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1,nbBetes:1,poidsDepart:270,betes:[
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
      {id:'B01',date:'11/10/2026',time:'10:00',type:'RÉELLE',weight:280,cycleStart:'2026-10-01',cycle:'2026-10-01#1'},
      {id:'B01',date:'12/10/2026',time:'10:00',type:'RÉELLE',weight:291,cycleStart:'2026-10-01',cycle:'2026-10-01#1'},
      {id:'B01',date:'11/10/2026',time:'',type:'ESTIMÉE',weight:250,cycleStart:'2026-10-01',cycle:'2026-10-01#1'},
      {id:'B01',date:'13/10/2026',time:'',type:'ESTIMÉE',weight:270,cycleStart:'2026-10-01',cycle:'2026-10-01#1'},
      {id:'B01',date:'10/10/2026',type:'INCONNUE',weight:275,cycleStart:''}
    ];
    assert.equal(context._typedWeighingGain(comparable[1],comparable),11);
    assert.equal(context._typedWeighingGain(comparable[3],comparable),20);
    assert.equal(context._typedWeighingGain(comparable[4],comparable),null);
    assert.equal(context._typedWeighingGain({...comparable[1],cycle:'2026-10-01#2'},comparable),null);
    assert.equal(context._typedWeighingGain({...comparable[1],cycle:''},comparable),null);

    context.SID={gerant:'SIM-G',fondateur:'SIM-F'};
    context.SID={gerant:'SIM-G',fondateur:'SIM-F'};
    context.S={user:'gerant'};
    context.MOCK={gmq:0,betes:1};
    context.SPARK={gmq:[]};
    context.r=()=>{};
    context._readSharedRows=async range=>({confirmed:true,rows:range.indexOf('Pesees!')===0?[]:writes.filter(write=>write.range==='Pesees_Suivi!A:I').map(write=>write.values.concat(['2026-10-01#1']))});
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
    const simulatedAppend=context.appendRow;
    context.appendRow=async sid=>sid==='SIM-F'?{ok:false,err:'Feuille indisponible'}:{ok:true};
    assert.equal((await context._appendTypedWeighingRow(writes[0].values)).uncertain,true,
      'A manager copy saved without the founder copy requires verification');
    context.appendRow=async()=>{throw new Error('Panne fictive');};
    assert.equal((await context._appendTypedWeighingRow(writes[0].values)).uncertain,true,
      'An unexpected write rejection requires verification');
    context.appendRow=simulatedAppend;
    assert.equal(context.LIVE.pesees.length,2,'measured and tape records both enter the shared GMQ series');
    assert.ok(context.LIVE.pesees.some(function(reading){return reading.method==='ESTIMÉE';}));
    assert.equal(context.MOCK.gmq,context._gmqSummary(context.LIVE.pesees).value);
    assert.equal(context.MOCK.gmqIncludesTape,true);
    assert.equal(context._gmqLabel(),'GMQ mixte');
    const savedAppend=context._appendTypedWeighingRow;
    const savedHistory=context.loadTypedWeighingHistory;
    let historyLoads=0;
    try {
      context.loadTypedWeighingHistory=()=>{historyLoads++;return Promise.resolve([]);};
      for (const method of ['saveBalanceWeighing','saveTapeEstimate']) {
        let settle;
        context._appendTypedWeighingRow=()=>new Promise(resolve=>{settle=resolve;});
        context.WEIGHING_UI={mode:'tape',saving:false,error:'',message:'',
          balance:{id:'B01',date:'2026-10-12',time:'11:59',weight:'280',observation:''},
          tape:{id:'B01',date:'2026-10-13',tp:'150',length:'120',observation:'',result:null},
          history:{id:'',loading:false,error:'',records:[],requestId:0}};
        const pending=context[method]();
        context._resetCycleForms();
        settle({ok:true});
        await pending;
        assert.equal(context.WEIGHING_UI.message,'','An old-cycle save must not alter the new-cycle UI');
        assert.equal(context.WEIGHING_UI.history.id,'');
      }
      assert.equal(historyLoads,0,'Old-cycle saves must not reload the old animal history');
    } finally {
      context._appendTypedWeighingRow=savedAppend;
      context.loadTypedWeighingHistory=savedHistory;
    }
    context.LIVE.pesees=[{date:'13/10/2026',id:'B01',poids:290,method:'ESTIMÉE',cycleStart:'2026-10-01',cycle:'2026-10-01#1',gain:20,gmqDays:12,gmq:1.67}];
    context._refreshGmqFromPesees(context.LIVE.pesees);
    assert.equal(context._gmqLabel(),'GMQ estimé');
    context.LIVE.pesees.push({date:'12/10/2026',id:'B01',poids:280,method:'INCONNUE',cycle:'2026-10-01#1',gain:10,gmqDays:11,gmq:0.91});
    context._refreshGmqFromPesees(context.LIVE.pesees);
    assert.equal(context._gmqLabel(),'GMQ mixte');
    assert.equal(context._gmqLabel(),'GMQ mixte');
    context._offlineWrites=()=>[{range:'Pesees_Suivi!A:I',sid:'SIM-G',cycle:'2026-10-01#1',vals:writes[2].values}];
    context._readSharedRows=async()=>({confirmed:false,rows:null});
    await context.loadPesees();
    assert.equal(context.LIVE.pesees.length,2,'offline typed rows remain in the merged series without duplication');
    assert.equal(context.MOCK.gmq,1.67);
    context._offlineWrites=()=>[{range:'Pesees_Suivi!A:I',sid:'SIM-G',vals:writes[2].values}];
    context.setStatusMsg=message=>{context.S.msg=message;};
    const unconfirmedWeighing=await context.loadPesees();
    assert.equal(unconfirmedWeighing.ok,false,'unidentified pending weighings must not be reported as loaded');
    assert.match(unconfirmedWeighing.error,/pesée.*cycle/i);
    assert.match(context.S.msg,/pesée.*cycle/i,'the weighing error is shown to the user');
    assert.match(context.LIVE._weighingError,/pesée.*cycle/i,'an ambiguous weighing blocks dependent calculations and closure');
    context._offlineWrites=()=>[];
    context.S.msg='';
    const unavailableWeighings=await context.loadPesees();
    assert.equal(unavailableWeighings.ok,false,'unavailable weighing sources are not reported as a successful refresh');
    assert.match(context.S.msg,/pesées.*indisponibles/i,'an unavailable weighing refresh is visible to the user');
    assert.match(context.LIVE._weighingError,/pesée.*cycle/i,'an unavailable refresh cannot clear the ambiguity');
    context.setStatusMsg=previous.status;
    assert.ok(html.includes("writeAll([SID.gerant,SID.fondateur],'Pesees!A:I'"),'The original weighing writer must remain intact');
    context.LIVE.source='live';
    context._offlineWrites=()=>[];
    context._readSharedRows=async range=>range.indexOf('Pesees!')===0?{confirmed:true,rows:[]}:{confirmed:false,rows:null};
    await context.loadPesees();
    assert.equal(context.LIVE.source,'partial','An unavailable typed-weighing source cannot be reported as complete');

    context.LIVE._parcoursData={pesees:[],schedulePesees:[]};
    context._readSharedRows=async range=>({confirmed:true,rows:range.indexOf('Pesees!')===0
      ? [['10/10/2026','B01','Gobra',275,'','','','Pesée prévue','event_1','2026-10-01#1']]
      : [['13/10/2026','','B01','ESTIMÉE',270,151,121,'','2026-10-01','2026-10-01#1']]});
    await context.loadPesees();
    assert.equal(context.LIVE._parcoursData.schedulePesees.length,2,'A weighing refresh updates both sources used for scheduled questions');
    assert.match(context.LIVE._weighingError,/pesée.*cycle/i,'a standalone weighing refresh cannot clear the warning without confirming the cycle');
    assert.equal(context.LIVE._parcoursData.schedulePesees[0].sopId,'event_1');
    assert.equal(context.LIVE._parcoursData.schedulePesees[1].cycleStart,'2026-10-01');
    assert.equal(context.LIVE._parcoursData.schedulePesees[1].method,'ESTIMÉE');
    assert.equal(context.LIVE._parcoursData.schedulePesees[1].tp,151);
    assert.equal(context.LIVE._parcoursData.schedulePesees[1].length,121);
    context.LIVE._parcoursData.previousPesees.push({date:'25/09/2026',id:'B02',method:'ESTIMÉE',tp:160,length:130,cycleStart:'2026-09-01'});
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursPreviousTapeValues('B02','2026-10-27'))),{tp:'160',length:'130'},
      'previous tape values remain available across cycles');
    context.LIVE._parcoursData.previousPesees.pop();

    const extraScreen={animals:['B01','B02'],day:'2026-10-27',cycle:'cycle-test',weighingMethod:'ruban',
      extraForm:'pesee',extraWeighingDate:'2026-10-27',extraWeighedDate:'2026-10-27',extraWeighed:['B02']};
    context._offlineWrites=()=>[{sid:'SIM-G',range:'Pesees_Suivi!A:I',cycle:'2026-10-01#2',
      vals:['27/10/2026','','B01','ESTIMÉE',270,151,121,'','2026-10-01']}];
    assert.deepEqual(Array.from(context._parcoursExtraPendingAnimals(extraScreen)),[],
      'a pending weighing from another same-day cycle cannot complete the current questionnaire');
    context._offlineWrites=()=>[{sid:'SIM-G',range:'Pesees_Suivi!A:I',
      vals:['27/10/2026','','B01','ESTIMÉE',270,151,121,'','2026-10-01']}];
    assert.equal(context._parcoursExtraPendingAnimals(extraScreen),null);
    assert.match(extraScreen._pendingWeighingError,/pesée.*cycle/i);
    context._offlineWrites=()=>[];
    context.LIVE._parcoursData.schedulePesees.push({date:'27/10/2026',id:'B01',method:'ESTIMÉE',tp:151,length:121,poids:''});
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursExtraCompletedAnimals({
      animals:['B01'],extraWeighingDate:'2026-10-27',extraWeighedDate:'2026-10-27',extraWeighed:[]
    }))),[],'an incomplete weighing row does not hide an animal');
    context.LIVE._parcoursData.schedulePesees.pop();
    context.GERANT_PARCOURS_SCREEN=extraScreen;
    context.WEIGHING_UI={mode:'',saving:false,error:'',message:'',
      balance:{id:'',weight:'',date:'2026-10-27'},tape:{id:'',tp:'',length:'',date:'2026-10-27'},
      history:{id:'',loading:false,error:'',records:[],requestId:0}};
    context._parcoursExtraWeighingSelect('B01');
    assert.equal(context.WEIGHING_UI.tape.tp,'151','the latest known tape girth is prefilled');
    assert.equal(context.WEIGHING_UI.tape.length,'121','the latest known body length is prefilled');
    let extraHtml=context._parcoursExtraHtml(extraScreen);
    assert.ok(!extraHtml.includes('<option value="B02"'),'a completed animal is removed from the selection');

    const previousScreenContext=context._parcoursScreenContext;
    const previousSaveTape=context.saveTapeEstimate;
    const previousOfflineWrites=context._offlineWrites;
    try {
      context._parcoursScreenContext=()=>({cycle:'cycle-test',weighingMethod:'ruban',animals:extraScreen.animals});
      context.saveTapeEstimate=()=>Promise.resolve({ok:true});
      context._offlineWrites=()=>[];
      context.WEIGHING_UI.tape.id='B01';
      context.WEIGHING_UI.tape.tp='151';
      context.WEIGHING_UI.tape.length='121';
      await context._parcoursSaveExtraWeighing();
      assert.ok(extraScreen.extraWeighed.includes('B01'),'a saved animal is marked complete');
      assert.equal(context.WEIGHING_UI.tape.id,'','the next animal can be selected immediately');
      extraHtml=context._parcoursExtraHtml(extraScreen);
      assert.ok(extraHtml.includes('Dernière estimation pour B01'));
      assert.ok(extraHtml.includes('Toutes les bêtes actives ont une pesée saisie aujourd’hui.'));
      context._offlineWrites=()=>[{sid:'SIM-F',range:'Pesees_Suivi!A:I',cycle:'2026-10-01#1',vals:['27/10/2026','','B01','ESTIMÉE',250]}];
      assert.match(context._parcoursExtraHtml(extraScreen),/Synchronisation en attente pour : B01/);
      context._offlineWrites=()=>[];
      assert.doesNotMatch(context._parcoursExtraHtml(extraScreen),/Synchronisation en attente pour : B01/);
      extraScreen.extraWeighed=['B02'];
      context.WEIGHING_UI.tape.id='B01';
      context.saveTapeEstimate=()=>Promise.resolve({ok:false,uncertain:true,err:'Panne fictive'});
      const uncertain=await context._parcoursSaveExtraWeighing();
      assert.equal(uncertain.ok,false);
      assert.match(context._parcoursExtraHtml(extraScreen),/Envoi partiel ou incertain/);
      assert.equal((await context._parcoursSaveExtraWeighing()).ok,false,'An uncertain write cannot be resubmitted');
    } finally {
      context._parcoursScreenContext=previousScreenContext;
      context.saveTapeEstimate=previousSaveTape;
      context._offlineWrites=previousOfflineWrites;
    }

    context.WEIGHING_UI={mode:'',saving:false,error:'',message:'',balance:{},tape:{},history:{id:'',loading:false,error:'',records:[],requestId:0}};
    context._readSharedRows=async range=>({confirmed:true,rows:range.indexOf('Pesees!')===0
      ? [['10/10/2026','B01','Gobra',275,'','','OK','','']]
      : [
        ['11/10/2026','10:00','B01','RÉELLE',280,'','','','2026-10-01','2026-10-01#1'],
        ['12/10/2026','10:00','B01','RÉELLE',291,'','','','2026-10-01','2026-10-01#1'],
        ['11/10/2026','','B01','ESTIMÉE',250,150,120,'','2026-10-01','2026-10-01#1'],
        ['13/10/2026','','B01','ESTIMÉE',270,151,121,'','2026-10-01','2026-10-01#1']
      ]});
    context.loadTypedWeighingHistory=previous.loadHistory;
    const history=await context.loadTypedWeighingHistory('B01');
    assert.deepEqual(JSON.parse(JSON.stringify(history.map(record=>record.type))),['INCONNUE','ESTIMÉE','RÉELLE','RÉELLE','ESTIMÉE']);
    assert.equal(history.filter(record=>record.type==='RÉELLE')[1].gain,11);
    assert.equal(history.filter(record=>record.type==='ESTIMÉE')[1].gain,20);
    assert.equal(history[0].gain,null);
    context._readSharedRows=async range=>({confirmed:true,rows:range.indexOf('Pesees!')===0?[]:[
      ['11/10/2026','10:00','B01','RÉELLE',280,'','','','2026-10-01','invalid'],
      ['12/10/2026','10:00','B01','RÉELLE',291,'','','','2026-10-01','invalid']
    ]});
    const invalidHistory=await context.loadTypedWeighingHistory('B01');
    assert.ok(invalidHistory.every(record=>record.gain===null));
    assert.match(context.WEIGHING_UI.history.error,/cycle non confirmé/i);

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
    context._removeOfflineWrite=()=>true;
    context._clearSheetReadCache=()=>{};
    context._columnName=()=> 'I';
    context.sheetsProxy=async()=>({ok:true,values:[]});
    context._sendOfflineTableWrite=async()=>({ok:true});
    const replay=await context._replayOfflineWrite({
      id:'SIM-QUEUE',sid:'SIM-F',range:'Pesees_Suivi!A:I',targetLine:4,
      vals:['09/11/2026','','B01','ESTIMÉE',250,150,120,'','2026-10-01']
    },false,false,true);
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
    context.setStatusMsg=previous.status;
    context.WEIGHING_UI=previous.ui;
    context.GERANT_PARCOURS_SCREEN=previous.screen;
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
    context._sendOfflineTableWrite=previous.sendTable;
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
    assert.deepEqual(JSON.parse(JSON.stringify(firstPhase.meals[1].items)),[{type:'Ruminant',kg:1}]);
    assert.equal(firstPhase.dailyItems.length,0,'Ruminant is not shown twice');
    assert.equal(firstPhase.perHead.Ruminant,1);
    assert.match(context._feedPlanHtml('2026-11-15',2),/Après-midi<\/strong> : 1 kg Ruminant\/tête · 2 kg troupeau/);
    assert.match(context._feedTodayHtml('2026-11-15',2),/Après-midi<\/strong> : <strong[^>]*>2 kg<\/strong> Ruminant/);
    assert.match(context._feedTodayHtml('2026-11-14',2),/Après-midi<\/strong> : Aucun Ruminant prévu/);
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
  await checkGerantRationSync();
}

async function checkGerantRationSync() {
  const keys=['CYCLE','todayISO','S','SID','ONLINE','r','readSheet','lsSet','appendRow','sheetsProxy',
    'FEED_PLAN_MONTH_1','FEED_PLAN_MONTH_2','FEED_PLAN_FEEDS','FEED_PLAN_VERSION',
    'GERANT_PARCOURS_RATION','GERANT_RATION_SYNC','GERANT_PARCOURS_SCREEN'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    context.FEED_PLAN_FEEDS=['Ripas','Maïs pilé','Koray','Ruminant'];
    context.FEED_PLAN_MONTH_1=[{name:'Matin',items:[{type:'Ripas',kg:2}]},{name:'Après-midi',roughage:true,items:[]},{name:'Soir',items:[]}];
    context.FEED_PLAN_MONTH_2=context.FEED_PLAN_MONTH_1;
    context.FEED_PLAN_VERSION='boan-meals-v1';
    const phase={'Ripas':6,'Maïs pilé':0,'Koray':0,'Ruminant':1};
    let versions=[{id:'new',effectiveFrom:'2026-11-15',phases:{M1:phase,'M2+':phase}}];
    let day='2026-11-14',row=Array(19).fill('');row[0]='2026-11-01';row[18]=1;
    const config=value=>[['feedPlanVersions',value],['cycleDebut',JSON.stringify('2026-11-01')],['numCycle','1']];
    context.todayISO=()=>day;
    context.CYCLE={initialized:true,dateDebut:'2026-11-01',numCycle:1,feedPlanVersions:[]};
    context.S={user:'gerant',sessionToken:'session'};
    context.SID={fondateur:'SIM_F'};context.ONLINE=true;context.r=()=>{};context.lsSet=()=>{};
    context.GERANT_PARCOURS_SCREEN={answers:{water:'OUI'}};
    context.appendRow=()=>{throw new Error('Ration must never write to Sheets');};
    context.sheetsProxy=()=>{throw new Error('Ration must never write to Sheets');};
    context.readSheet=async(sid,range,options)=>{
      assert.equal(sid,'SIM_F');assert.equal(options.force,true);
      return range==='Config_Cycle!A1:S1'?[row]:config(JSON.stringify(versions));
    };
    assert.equal((await context._parcoursRationOpen()).ok,true);
    assert.equal(context._feedPlanForDate(day,undefined,context.GERANT_RATION_SYNC.versions).perHead.Ruminant,0,
      'A newly published future plan must not change today’s ration');
    assert.match(context._parcoursRationHtml(),/Changement prévu le 15\/11\/2026/);
    assert.match(context._parcoursRationHtml(),/Aucun Ruminant prévu/);
    assert.match(context._parcoursRationHtml(),/🌅<\/span> <strong>Matin<\/strong>/);
    assert.match(context._parcoursRationHtml(),/☀️<\/span> <strong>Après-midi<\/strong>/);
    assert.match(context._parcoursRationHtml(),/🌙<\/span> <strong>Soir<\/strong>/);
    day='2026-11-15';
    assert.equal((await context._parcoursRationRefresh()).ok,true);
    assert.equal(context._feedPlanForDate(day,undefined,context.GERANT_RATION_SYNC.versions).perHead.Ruminant,1);
    versions=[{id:'updated',effectiveFrom:day,phases:{M1:{...phase,Ruminant:3},'M2+':phase}}];
    assert.equal((await context._parcoursRationRefresh()).ok,true);
    assert.equal(context._feedPlanForDate(day,undefined,context.GERANT_RATION_SYNC.versions).perHead.Ruminant,3,
      'An open manager session must pick up a newly published plan');
    assert.match(context._parcoursRationHtml(),/Après-midi<\/strong><div>Ruminant : 3 kg/);
    assert.doesNotMatch(context._parcoursRationHtml(),/à volonté|Chaque jour/);
    assert.equal(context.GERANT_PARCOURS_SCREEN.answers.water,'OUI');
    context.readSheet=async()=>null;
    assert.equal((await context._parcoursRationRefresh()).ok,false);
    assert.match(context._parcoursRationHtml(),/non confirmé/i);
    assert.match(context._parcoursRationHtml(),/Actualiser la ration/);
    context.readSheet=async(sid,range)=>range==='Config_Cycle!A1:S1'?[row]:config('invalid');
    assert.equal((await context._parcoursRationRefresh()).ok,false);
    assert.match(context._parcoursRationHtml(),/illisible/);
    context.readSheet=async(sid,range)=>range==='Config_Cycle!A1:S1'?[row]:config(JSON.stringify([{...versions[0],effectiveFrom:'2026-02-30'}]));
    assert.equal((await context._parcoursRationRefresh()).ok,false,'An invalid effective date must not be accepted');
    context.readSheet=async(sid,range)=>range==='Config_Cycle!A1:S1'?[row]:[...config(JSON.stringify(versions)),['numCycle','2']];
    assert.equal((await context._parcoursRationRefresh()).ok,false,'Ambiguous cycle metadata must not be accepted');
    context.readSheet=async(sid,range)=>range==='Config_Cycle!A1:S1'?[row]:[['feedPlanVersions',JSON.stringify(versions)],['cycleDebut',JSON.stringify('2026-10-01')],['numCycle','1']];
    assert.equal((await context._parcoursRationRefresh()).ok,false,'A plan from another cycle must not be accepted');
    context.readSheet=async(sid,range)=>range==='Config_Cycle!A1:S1'?[row]:config(JSON.stringify(versions));
    row[18]=2;
    assert.equal((await context._parcoursRationRefresh()).ok,false,'A different cycle must not be accepted');
    row[18]=1;
    assert.equal((await context._parcoursRationRefresh()).ok,true,'Retry succeeds when the source is restored');
    let resolveConfig;
    context.readSheet=(sid,range)=>range==='Config_Cycle!A1:S1'?Promise.resolve([row]):new Promise(resolve=>{resolveConfig=resolve;});
    const pending=context._parcoursRationRefresh();
    context.GERANT_PARCOURS_RATION=false;
    resolveConfig(config(JSON.stringify([{...versions[0],id:'late'}])));
    assert.equal((await pending).ok,false);
    assert.equal(context.CYCLE.feedPlanVersions[0].id,'updated','Late results after closing cannot overwrite the plan');
    context.GERANT_PARCOURS_RATION=true;
    const changedCycle=context._parcoursRationRefresh();
    context.CYCLE.numCycle=2;
    resolveConfig(config(JSON.stringify([{...versions[0],id:'wrong-cycle'}])));
    assert.equal((await changedCycle).ok,false);
    assert.equal(context.CYCLE.feedPlanVersions[0].id,'updated','Late results after a cycle change cannot overwrite the plan');
    assert.equal(context.GERANT_PARCOURS_SCREEN.answers.water,'OUI');
  } finally {
    keys.forEach(key=>{context[key]=previous[key];});
  }
}

async function checkCycleGainArchive() {
  const keys=['SID','CYCLE','LIVE','STOCK_MVTS','_feedCostFromMovements','sheetsProxy','appendRow','S','LIGHT_MODE',
    'TREASURY_LEDGER_STATE','_treasuryPeriodSnapshot','_treasuryMoney','fmt'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    let written=null, archiveCells=[['Snapshot cycle JSON']], appendCount=0, gridExtra;
    Object.assign(context,{
      SID:{fondateur:'SIM_F'},CYCLE:{prixAlim:0},LIVE:{alimPrix:[]},STOCK_MVTS:[],
      _feedCostFromMovements:()=>0,
      sheetsProxy:async(action,sid,range,row,extra)=> {
        if(action==='read') return {ok:true,values:archiveCells};
        if(action==='ensureHistoryGrid') gridExtra=extra;
        if(action==='appendTableRow') {written=row;appendCount++;return {ok:true};}
        return {ok:true};
      },
      appendRow:async(sid,range,row)=>{written=row;appendCount++;return {ok:true};}
    });
    const snapshot={dateDebut:'2026-11-01',dateFin:'2026-12-15',numCycle:1,nbBetes:2,nbBetesFin:1,
      deces:0,poidsDepart:300,poidsFin:350,capital:1000,recetteVente:2000,recetteVenteConfirmee:true,
      gainIndividuel:{complete:true,total:85,details:[]}};
    assert.equal((await context._archiveCycle(snapshot)).ok,true);
    assert.equal(written[12],85,'The archive stores the individual total rather than the remaining-herd average');
    assert.equal(JSON.parse(written[28]).snapshot.gainIndividuel.total,85);
    assert.equal((await context._archiveCycle(snapshot,'fixture-transition')).ok,true);
    assert.equal(gridExtra.cycleTransitionId,'fixture-transition',
      'Preparing the archive grid must carry the active transition identity');
    Object.assign(context,{
      S:{user:'fondateur',sub:'cycles',_cycleExpanded:{0:true}},LIGHT_MODE:false,
      TREASURY_LEDGER_STATE:{loaded:true},LIVE:{_histCycles:[written]},
      _treasuryPeriodSnapshot:()=>({value:{sales:500,expenses:100,balance:400},opening:515000}),
      _treasuryMoney:value=>value+' FCFA',fmt:value=>String(value)
    });
    written[4]='<Louga>';
    let cycleView=context.viewLiv();
    assert.match(cycleView,/&lt;Louga&gt;/,'Archived market names are escaped in HTML');
    assert.match(cycleView,/85kg[\s\S]*Gain total/);
    assert.match(cycleView,/Ventes encaissées : 500 FCFA · Dépenses : 100 FCFA · Solde : 400 FCFA/);
    assert.match(cycleView,/Ouvertures des mois concernés non rattachées : 515000 FCFA/);
    snapshot.gainIndividuel={complete:false,total:null,details:[]};
    assert.equal((await context._archiveCycle(snapshot)).ok,true);
    assert.equal(written[12],'','Incomplete individual data must not produce an invented total');
    context.LIVE._histCycles=[written];
    cycleView=context.viewLiv();
    assert.match(cycleView,/Gain total indisponible/);
    written[12]=660;
    delete snapshot.gainIndividuel;
    written[28]=JSON.stringify({snapshot});
    cycleView=context.viewLiv();
    assert.match(cycleView,/660kg[\s\S]*Gain estimé/);
    assert.match(cycleView,/bêtes vendues ne sont pas incluses/);

    const stored={id:'2026-11-01|1',cycle:{},snapshot:{...snapshot}};
    archiveCells=[['Snapshot cycle JSON'],[JSON.stringify(stored)]];
    const previousCount=appendCount;
    const retry=await context._archiveCycle({...snapshot});
    assert.equal(retry.ok,true);
    assert.equal(retry.alreadyArchived,true,'An identical snapshot is a confirmed retry');
    assert.equal(appendCount,previousCount);
    const reordered={...snapshot};
    delete reordered.dateDebut;
    reordered.dateDebut=snapshot.dateDebut;
    assert.equal((await context._archiveCycle(reordered)).alreadyArchived,true,'Property order does not change archive identity');
    const conflict=await context._archiveCycle({...snapshot,capital:9999});
    assert.equal(conflict.ok,false,'An existing identity with different content must block closure');
    assert.match(conflict.err,/archive différente/);
    assert.equal(appendCount,previousCount);
    archiveCells.push([JSON.stringify(stored)]);
    assert.equal((await context._archiveCycle(snapshot)).ok,false,'Duplicate archive identities require verification');
    archiveCells=[['Snapshot cycle JSON'],['{invalide']];
    const malformed=await context._archiveCycle(snapshot);
    assert.equal(malformed.ok,false,'Unreadable archive data cannot be silently ignored');
    assert.match(malformed.err,/illisible/);
    assert.equal(appendCount,previousCount);
  } finally { keys.forEach(key=>{context[key]=previous[key];}); }
}

async function checkPendingArchiveBeforeReplacement() {
  const keys=['S','CYCLE','MODAL','LIVE','MOCK','STOCK_MVTS','lsGet','lsSet','r','todayISO',
    '_cycleClosureData','_cycleClosureValidationError','_cycleSaveValidationError',
    '_cycleIndividualGain','_parcoursArchiveCycleScore','_archiveCycle','_cycleConfigRow','_parcoursCreateId','sheetsProxy',
    '_configAppPinTransitionBaseline','_treasuryReadPending','_treasuryDurableRead','TREASURY_LEDGER_STATE','SID'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const pending={dateDebut:'2026-11-01',numCycle:1,capital:123};
  const saved={_cycleToArchive:pending};
  const attempts=[];
  try {
    Object.assign(context,{
      S:{user:'fondateur'},SID:{fondateur:'F'},CYCLE:{initialized:true,dateDebut:'2026-11-01',numCycle:1,capital:456},
      MODAL:{open:true,data:{dateDebut:'2026-12-15',numCycle:2,foirail:'Autre',foirailCustom:'  Louga  ',financialOpening:{available:0,
        envelopes:Object.fromEntries(treasuryLedger.CATEGORIES.map(category=>[category.id,0]))}},cycleEffectsAccepted:true},
      LIVE:{loaded:false,pesees:[],deceased:[],sold:[],ventes:[],alimPrix:[]},
      MOCK:{},STOCK_MVTS:[],lsGet:key=>saved[key]||null,lsSet:(key,value)=>{saved[key]=value;},
      r:()=>{},todayISO:()=> '2026-12-15',_cycleClosureData:()=>({recetteVente:'0'}),
      _cycleClosureValidationError:()=>'',_cycleSaveValidationError:()=>'',_cycleIndividualGain:()=>null,
      _cycleConfigRow:()=>Array(19).fill(''),_parcoursCreateId:()=> 'p_0123456789abcdef0123456789abcdef',
      _configAppPinTransitionBaseline:()=>true,
      _treasuryReadPending:()=>null,_treasuryDurableRead:()=>null,TREASURY_LEDGER_STATE:{busy:false,assignmentPending:null},
      sheetsProxy:async (action,sid,range)=>action==='read'
        ?{ok:true,values:range==='Config_Cycle!A1:S1'?[['2026-11-01']]:[]}:{ok:true},
      _parcoursArchiveCycleScore:async()=>({ok:true}),
      _archiveCycle:async snap=>{attempts.push(snap);return {ok:false,err:'simulation'};}
    });
    context.saveCycle();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(attempts.length,1);
    assert.equal(attempts[0],pending,'A pending snapshot with the same identity must be attempted first');
    assert.equal(saved._cycleToArchive,pending,'A failed pending archive must remain recoverable');
    assert.equal(context.CYCLE.capital,456,'An archive failure must not replace the active cycle');
    assert.equal(saved._cycleTransitionPending.cycle.foirail,'Louga',
      'The transition stores the custom market name before archiving');
    assert.equal(saved._cycleConfigPending.cycle.foirail,'Louga',
      'The prepared configuration retains the custom market name');
  } finally { keys.forEach(key=>{context[key]=previous[key];}); }
}

async function checkSopRouting() {
  context._cycleSetupPending=()=>false;
  context.SID={fondateur:'SIM_F',gerant:'SIM_G'};
  context.haptic=()=>{};
  context.addHistory=()=>{};
  context.setStatusMsg=()=>{};
  context._syncConfigApp=async()=>({ok:true});
  context.loadLiveData=async()=>{};
  const previous={cycle:context.CYCLE,history:context.HISTORY,todayISO:context.todayISO,now:context._nowDakar,
    state:context.S,appendRow:context.appendRow,render:context.r};
  let duplicateWrites=0;
  try {
    context.todayISO=()=> '2026-12-18';
    context._nowDakar=()=>({year:2026,month:12,day:18});
    context.CYCLE={dateDebut:'2026-10-01',_lastSopDate:'18/12/2026'};
    context.HISTORY=[{type:'sop',date:'18/12/2026'}];
    context.S={fs:{date:'2026-12-18',net:'OUI',des:'OUI',rat:'OUI',eau:'OUI',stk:'OUI',san:'OUI',prob:'',sopStep:0},
      fsa:{},sub:'sop',sending:false,msg:''};
    context.appendRow=async()=>{duplicateWrites++;return {ok:true};};
    context.r=()=>{};
    await context.doSubmit('sop');
    assert.equal(duplicateWrites,0,'A checklist cannot be resubmitted on the same day via a protocol step');
    assert.match(context.S.msg,/Prochaine échéance dans 14 jours/);
  } finally {
    context.CYCLE=previous.cycle;context.HISTORY=previous.history;context.todayISO=previous.todayISO;context._nowDakar=previous.now;
    context.S=previous.state;context.appendRow=previous.appendRow;context.r=previous.render;
  }
  context.todayISO=()=> '2026-10-27';
  context._nowDakar=()=>({year:2026,month:10,day:27});
  context.CYCLE=Object.assign({},context.CYCLE||{},{dateDebut:'2026-10-01',_lastSopDate:''});
  context.HISTORY=[];
  const checklist={date:'2026-10-27',net:'OUI',des:'NON',rat:'OUI',eau:'OUI',stk:'OUI',san:'OUI',prob:'',sopStep:0};
  for (const type of ['sante','pesee']) {
    context.CYCLE._lastSopDate='';
    context.HISTORY=[];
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
  assert.equal(context._sopDoneToday(0),true);
  assert.equal(context._sopDoneToday(1),false);
  assert.equal(context._sopDoneToday(14),false);
  assert.equal(context._sopDoneToday(null),false);
  const previous={cycle:context.CYCLE,history:context.HISTORY,now:context._nowDakar,today:context.todayISO,live:context.LIVE,service:context.BoanGerantParcours};
  try {
    context._nowDakar=()=>({year:2026,month:12,day:18});
    context.todayISO=()=> '2026-12-18';
    context.BoanGerantParcours=gerantParcours;
    context.LIVE={};
    context.CYCLE={dateDebut:'2026-12-01',numCycle:1,_lastSopDate:'01/12/2026'};
    context.HISTORY=[{type:'sante',date:'18/12/2026',sopLabel:'Soin vétérinaire'}];
    assert.equal(context.joursSince('sop'),17,'A veterinary protocol act must not count as a checklist submission');
    assert.equal(context._sopCurrentStatus().due,true,'The checklist remains due after 14 days');
    context.HISTORY=[{type:'sop',date:'15/12/2026'}];
    assert.equal(context.joursSince('sop'),3,'The checklist history remains available to dashboards');
    assert.equal(context._sopCurrentStatus().remaining,11,'A recent checklist postpones the next deadline');
    assert.equal(context._sopStatusLabel(context._sopCurrentStatus()),'Prochain dans 11 j');
    context.HISTORY=[{type:'sop',date:'18/12/2026'}];
    assert.equal(context.joursSince('sop'),0);
    assert.equal(context.sopDejaFait(),true,'A confirmed checklist satisfies today’s check');
    assert.equal(context._sopCurrentStatus().remaining,14);
    context.HISTORY=[{type:'sop',date:'19/12/2026'},{type:'sop',date:'30/11/2026'}];
    context.CYCLE._lastSopDate='';
    assert.equal(context._sopCurrentStatus().due,true,'Future and previous-cycle entries do not defer the first checklist');
    context.LIVE._parcoursData={cycle:'2026-12-01#1',sops:['16/12/2026']};
    assert.equal(context._sopCurrentStatus().remaining,12,'The dashboard uses the confirmed shared checklist date');
  } finally {
    context.CYCLE=previous.cycle;
    context.HISTORY=previous.history;
    context._nowDakar=previous.now;
    context.todayISO=previous.today;
    context.LIVE=previous.live;
    context.BoanGerantParcours=previous.service;
  }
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
  const previousState=context.S;
  context.S={fm:{date:''},falim:{date:''},fv:{date:''}};
  context._initMarketFormDates();
  assert.deepEqual([context.S.fm.date,context.S.falim.date,context.S.fv.date],['2026-10-27','2026-10-27','2026-10-27']);
  context.S.fm.date='';
  context._initMarketFormDates();
  assert.equal(context.S.fm.date,'','An explicitly cleared date must not silently revert to today');
  context.S=previousState;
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
  context.S=Object.assign({},context.S,{fi:{date:'2026-10-27',nb:'3'},fb:{sem:'9',msg:'ancien'},_sopInlineData:{a:1}});
  context.WEIGHING_UI={mode:'tape',message:'old',history:{id:'OLD-1',records:[{weight:307}],requestId:7}};
  context._clearCycleActivityMarkers();
  context._resetCycleForms();
  context.lsSet=lsSet;
  for (const key of ['_lastFicheDate','_lastBilanSem','_lastSopDate','_lastStockDate','_lastPeseeDate','_lastIncDate','_lastSanteDate']) assert.equal(context.CYCLE[key],'');
  assert.equal(store.last_fiche,null);
  assert.equal(Object.prototype.hasOwnProperty.call(context.S.fi,'desc'),false);
  assert.equal(context.S.fi.nb,'');
  assert.equal(context.S.fb.sem,'');
  assert.equal(Object.keys(context.S._sopInlineData).length,0);
  assert.equal(context.WEIGHING_UI.history.id,'');
  assert.equal(context.WEIGHING_UI.history.records.length,0);
  assert.equal(context.WEIGHING_UI.history.requestId,8,'Pending history responses from the previous cycle must be ignored');
  assert.equal(context.WEIGHING_UI.message,'');
  const saveStart=html.indexOf('function saveCycle(');
  const saveSource=html.slice(saveStart,html.indexOf('\nfunction ',saveStart));
  const setupSource=html.slice(html.indexOf('function _syncPendingCycleSetup('),html.indexOf('function _openCycleInitModal('));
  assert.ok(!setupSource.includes("'Incidents!A5:Z200'"),'A new cycle must not clear the incidents sheet');
  const resetRanges=setupSource.slice(setupSource.indexOf('var dataRanges=['),setupSource.indexOf('var clearTasks=[]'));
  assert.doesNotMatch(resetRanges,/Suivi_Marche|Suivi_Aliments/,'Cycle setup must not clear price history');
  assert.doesNotMatch(resetRanges,/Pesees!|Sante_Mortalite!/,'Cycle setup must preserve weighing and health history');
  assert.doesNotMatch(saveSource,/lsSet\('alimPrix',\s*\[\]\)|LIVE\.alimPrix\s*=\s*\[\]/,
    'Closing a cycle must not erase the cached feed history');
  assert.ok(setupSource.indexOf("var beginTransition=setupStage==='config'?sheetsProxy('beginCycleTransition'")>=0
    &&setupSource.indexOf("var beginTransition=setupStage==='config'?sheetsProxy('beginCycleTransition'")
      <setupSource.indexOf("sheetsProxyWriteMatrix(sid,'Config_Cycle!A1'"),
    'The transition marker must be persisted before the first Config_Cycle write');
  assert.ok(setupSource.indexOf("sheetsProxy('ensureCycleFicheGrid'")>=0,'Cycle setup must prepare the daily fiche grid');
  assert.ok(setupSource.indexOf("sheetsProxy('ensureCycleFicheGrid'")<setupSource.indexOf('var dataRanges=['),
    'Cycle setup must extend both fiche grids before clearing operational data');
  assert.ok(saveSource.indexOf('_clearCycleActivityMarkers()')>=0,'saveCycle must clear activity markers');
  assert.ok(saveSource.indexOf("preparedCycle[key]=''")<saveSource.indexOf("lsSet('_cycleConfigPending',{cycle:preparedCycle,stage:'config'"),
    'The persisted cycle must already contain cleared activity markers before it can be replayed');
}

async function checkArchiveRecovery() {
  const keys=['S','SID','CYCLE','lsGet','lsSet','sheetsProxy','_parcoursArchiveCycleScore','_archiveCycle','_cycleConfigRow','_sessionReady'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const snapshot={dateDebut:'2026-10-01',numCycle:1};
  const pending={cycle:{dateDebut:'2026-11-01',numCycle:2},stage:'archive',transitionId:'fixture-transition',archives:[snapshot]};
  const store={_cycleConfigPending:pending,_cycleTransitionPending:pending};
  let archiveCalls=0,failArchive=true;
  try {
    Object.assign(context,{
      S:{user:'fondateur'},SID:{fondateur:'F'},CYCLE:{},
      lsGet:key=>store[key]||null,lsSet:(key,value)=>{store[key]=JSON.parse(JSON.stringify(value));return true;},
      _cycleConfigRow:()=>[],_sessionReady:async()=>true,
      sheetsProxy:async(action,sid,range)=>action==='beginCycleTransition'&&store._cycleConfigPending.stage!=='archive'
        ?{ok:false,error:'Arrêt fictif après archive'}
        :action==='read'?{ok:true,values:range==='Config_Cycle!A1:S1'?[['2026-10-01']]:[]}:{ok:true},
      _parcoursArchiveCycleScore:async snap=>{snap.gerantScore={through:'2026-10-31'};return {ok:true};},
      _archiveCycle:async()=>{
        assert.equal(store._cycleConfigPending.archives[0].gerantScore.through,'2026-10-31',
          'The final score must be persisted before an uncertain archive write');
        archiveCalls++;return failArchive?{ok:false,err:'Panne fictive'}:{ok:true};
      }
    });
    await assert.rejects(context._syncPendingCycleSetup(),/Panne fictive/);
    assert.equal(store._cycleConfigPending.archives[0].dateDebut,snapshot.dateDebut,'A failed retry must preserve its snapshot');
    failArchive=false;
    await assert.rejects(context._syncPendingCycleSetup(),/Arrêt fictif après archive/);
    assert.equal(archiveCalls,2,'A retry must archive the retained snapshot before changing the cycle');
    store._cycleConfigPending={...pending,archives:undefined};
    store._cycleTransitionPending=pending;
    failArchive=true;
    await assert.rejects(context._syncPendingCycleSetup(),/Panne fictive/);
    assert.equal(store._cycleConfigPending.archives[0].dateDebut,snapshot.dateDebut,'The matching transition can recover a lost local list');
    store._cycleConfigPending={...pending,archives:undefined};
    store._cycleTransitionPending=null;
    await assert.rejects(context._syncPendingCycleSetup(),/Archive du cycle manquante/);
    assert.equal(archiveCalls,3,'A missing snapshot must not silently advance the transition');
  } finally {
    keys.forEach(key=>{context[key]=previous[key];});
  }
  await checkDetailedCycleArchive();
  await checkCycleOpeningRecovery();
  await checkCycleStagePersistence();
  await checkCycleMalformedWriteRecovery();
  await checkCycleInventoryPreview();
}

async function checkCycleStagePersistence() {
  const keys=['S','SID','CYCLE','lsGet','lsSet','sheetsProxy','sheetsProxyWriteMatrix','sheetsProxyClear',
    '_sessionReady','_clearSheetReadCache','_cycleConfigRow','_syncConfigApp'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const cycle={dateDebut:'2026-11-01',numCycle:2,stockLines:[],financialOpening:{
    date:'2026-11-01',number:2,available:0,
    envelopes:{salaries:0,security:0,food:0,veterinary:0,wifi:0,utilities:0,transport:0}}};
  try {
    for (const [start,failedStage] of [['config','config'],['config','clear'],['clear','stock'],['stock','configApp']]) {
      const store={_cycleConfigPending:{cycle,stage:start,transitionId:'opening_fixture_000001'}},calls=[];
      let writes=0;
      Object.assign(context,{
        S:{user:'fondateur'},SID:{fondateur:'F'},CYCLE:{},
        lsGet:key=>store[key]||null,
        lsSet:(key,value)=>{
          if(key==='_cycleConfigPending'&&value&&value.stage===failedStage
            &&(start!==failedStage||writes===0)) {writes++;return false;}
          store[key]=JSON.parse(JSON.stringify(value));return true;
        },
        _sessionReady:async()=>true,_clearSheetReadCache:()=>{},_cycleConfigRow:()=>[],
        sheetsProxy:async(action)=>{calls.push(action);return {ok:true};},
        sheetsProxyWriteMatrix:async()=>{calls.push('write');return {ok:true};},
        sheetsProxyClear:async()=>{calls.push('clear');return {ok:true};},
        _syncConfigApp:async()=>{calls.push('configApp');return {ok:true};}
      });
      await assert.rejects(context._syncPendingCycleSetup(),/Conservation locale/);
      assert.equal(store._cycleConfigPending.stage,start,'The last confirmed stage remains available for retry');
      if(failedStage==='config') assert.equal(calls.length,0,'No remote operation starts without a durable transition');
      if(failedStage==='clear') assert.ok(!calls.includes('clear'),'Clearing cannot start before its stage is saved');
      if(failedStage==='stock') assert.ok(!calls.includes('recordCycleOpening'),'The opening waits for a durable stock stage');
      if(failedStage==='configApp') assert.ok(!calls.includes('configApp'),'The transition stays locked until the final stage is saved');
    }
    const firstCycle={...cycle,numCycle:1,financialOpening:{...cycle.financialOpening,number:1}};
    const store={_cycleConfigPending:{cycle:firstCycle,stage:'config',transitionId:'opening_fixture_000001'}};
    const calls=[],stages=[];
    Object.assign(context,{
      S:{user:'fondateur'},SID:{fondateur:'F',gerant:'G'},CYCLE:{},
      lsGet:key=>store[key]||null,
      lsSet:(key,value)=>{store[key]=JSON.parse(JSON.stringify(value));if(key==='_cycleConfigPending') stages.push(value.stage);return true;},
      _sessionReady:async()=>true,_clearSheetReadCache:()=>{},_cycleConfigRow:()=>[],
      sheetsProxy:async(action,sid,range,input,extra)=>{calls.push({action,sid,range,input,extra});return {ok:true};},
      sheetsProxyWriteMatrix:async(sid,range)=>{calls.push({action:'write',sid,range});return {ok:true};},
      sheetsProxyClear:async(sid,range)=>{calls.push({action:'clear',sid,range});return {ok:true};},
      _syncConfigApp:async()=>{calls.push({action:'configApp'});return {ok:true};}
    });
    await context._syncPendingCycleSetup();
    assert.deepEqual(stages,['config','clear','stock','configApp'],'A first cycle persists every recovery stage');
    assert.equal(calls[0].action,'beginCycleTransition');
    assert.equal(calls[0].extra.cycleLedgerVersion,1);
    assert.deepEqual(calls.filter(item=>item.action==='write'&&item.range==='Config_Cycle!A1').map(item=>item.sid),['F','G']);
    assert.equal(calls.filter(item=>item.action==='clear').length,10,'Only the operational and Founder KPI ranges are cleared');
    assert.ok(calls.filter(item=>item.action==='clear').every(item=>
      /^(Fiche_Quotidienne|SOP_Check|Stock_Nourriture|Hebdomadaire|KPI_Mensuels|KPI_Hebdo)!/.test(item.range)));
    const openingIndex=calls.findIndex(item=>item.action==='recordCycleOpening');
    assert.equal(calls[openingIndex].input.available,0,'A confirmed zero opening is transmitted');
    assert.ok(openingIndex>calls.map(item=>item.action).lastIndexOf('clear'));
    assert.ok(openingIndex<calls.findIndex(item=>item.action==='configApp'),'The opening precedes transition completion');
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

async function checkCycleMalformedWriteRecovery() {
  const keys=['S','SID','CYCLE','lsGet','lsSet','sheetsProxy','sheetsProxyWriteMatrix','sheetsProxyClear',
    '_sessionReady','_clearSheetReadCache','_cycleConfigRow','_syncConfigApp','_feedCanonicalType',
    'calcFeedTypeStockWeeks','_feedPlanForDate','isoToFr'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const cycle={dateDebut:'2026-11-01',numCycle:2,nbBetes:2,stockLines:[{type:'food',kg:42}]};
  const cases=[
    {start:'config',stage:'config',match:call=>call.action==='write'&&call.range==='Config_Cycle!A1',error:/Config_Cycle/},
    {start:'clear',stage:'clear',match:call=>call.action==='ensureCycleFicheGrid',error:/Préparation/},
    {start:'clear',stage:'clear',match:call=>call.action==='clear',error:/Nettoyage/},
    {start:'clear',stage:'clear',match:call=>call.action==='write'&&call.range==='Stock_Nourriture!G4',error:/Nettoyage/},
    {start:'stock',stage:'stock',match:call=>call.action==='write'&&call.range==='Stock_Nourriture!A5',error:/stock initial/}
  ];
  try {
    for (const spec of cases) for (const malformed of [{},{ok:'true'}]) {
      const store={_cycleConfigPending:{cycle,stage:spec.start,transitionId:'opening_fixture_000001'}},calls=[];
      let rejectOnce=true,failedCall;
      const respond=call=>{
        calls.push(JSON.parse(JSON.stringify(call)));
        if(rejectOnce&&spec.match(call)) {rejectOnce=false;failedCall=JSON.parse(JSON.stringify(call));return malformed;}
        return {ok:true};
      };
      Object.assign(context,{
        S:{user:'fondateur'},SID:{fondateur:'F',gerant:'G'},CYCLE:{},
        lsGet:key=>store[key]||null,lsSet:(key,value)=>{store[key]=JSON.parse(JSON.stringify(value));return true;},
        _sessionReady:async()=>true,_clearSheetReadCache:()=>{},_cycleConfigRow:()=>['configuration'],
        _feedCanonicalType:value=>value,calcFeedTypeStockWeeks:()=>5,_feedPlanForDate:()=>({totalPerHead:1}),isoToFr:value=>value,
        sheetsProxy:async(action,sid,range,input,extra)=>respond({action,sid,range,input,extra}),
        sheetsProxyWriteMatrix:async(sid,range,values,extra)=>respond({action:'write',sid,range,values,extra}),
        sheetsProxyClear:async(sid,range,extra)=>respond({action:'clear',sid,range,extra}),
        _syncConfigApp:async()=>{calls.push({action:'configApp'});return {ok:true};}
      });
      await assert.rejects(context._syncPendingCycleSetup(),spec.error);
      assert.equal(store._cycleConfigPending.stage,spec.stage,'A malformed response must not advance the recovery stage');
      assert.ok(failedCall,'The intended operation received the malformed response');
      assert.ok(!calls.some(call=>call.action==='configApp'),'The transition is not finalized after an unconfirmed write');
      if(spec.start==='config') assert.ok(!calls.some(call=>call.action==='ensureCycleFicheGrid'));
      if(spec.match({action:'ensureCycleFicheGrid'})) assert.ok(!calls.some(call=>call.action==='clear'));
      const boundary=calls.length;
      await context._syncPendingCycleSetup();
      assert.equal(store._cycleConfigPending.stage,'configApp');
      assert.deepEqual(calls.slice(boundary).find(spec.match),failedCall,'Retry preserves the operation and transition identity');
      assert.ok(calls.slice(boundary).some(call=>call.action==='configApp'),'A confirmed retry can complete setup');
    }
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

async function checkCycleInventoryPreview() {
  const keys=['S','SID','MODAL','sheetsProxy','r'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]])),requests=[];
  let invalidFinancialHeader=false;
  try {
    Object.assign(context,{
      S:{user:'fondateur'},SID:{fondateur:'F',gerant:'G'},MODAL:{open:true},r:()=>{},
      sheetsProxy:async(action,sid,range)=>{
        requests.push({action,sid,range});
        if(range==='Incidents!A5:H200') return {ok:false,error:'Lecture refusée'};
        if(action==='readTreasury'||action==='readFounderSavings') return {ok:true,values:[[invalidFinancialHeader?'unexpected':'ID'],[0],['']]};
        return {ok:true,values:[[''],[0],[false],['valeur']]};
      }
    });
    await context._previewCycleInventory();
    const items=context.MODAL.cycleInventory.items;
    assert.equal(items.length,26);
    assert.ok(requests.every(item=>['read','readTreasury','readFounderSavings','readCommercialHistory'].includes(item.action)),
      'The inventory cannot send a mutating action');
    assert.equal(items.find(item=>item.range==='Fiche_Quotidienne!A5:Z9999').count,3,
      'Zero and false remain populated values');
    assert.equal(items.filter(item=>item.range==='Fiche_Quotidienne!A4:Z4'&&item.status==='À vérifier').length,2,
      'Both workbooks expose the daily fiche row outside the reset');
    assert.equal(items.find(item=>item.range==='Tresorerie!A1:K10000').count,1,'The financial header is not a data row');
    assert.match(items.find(item=>item.range==='Incidents!A5:H200').error,/Lecture refusée/,
      'An unreadable sheet is not presented as empty');
    assert.ok(requests.some(item=>item.range==='Suivi_Marche!A4:E'));
    assert.ok(requests.some(item=>item.range==='Suivi_Aliments!A4:C'));
    invalidFinancialHeader=true;
    await context._previewCycleInventory();
    assert.match(context.MODAL.cycleInventory.items.find(item=>item.range==='Tresorerie!A1:K10000').error,/En-tête financier non confirmé/);
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

async function checkCycleOpeningRecovery() {
  const keys=['S','SID','CYCLE','lsGet','lsSet','sheetsProxy','_sessionReady','_clearSheetReadCache','_syncConfigApp','_cycleConfigRow'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const cycle={dateDebut:'2026-11-01',numCycle:2,stockLines:[],financialOpening:{
    date:'2026-11-01',number:2,available:50,
    envelopes:{salaries:10,security:0,food:20,veterinary:0,wifi:0,utilities:0,transport:0}}};
  const store={_cycleConfigPending:{cycle,stage:'stock',transitionId:'opening_fixture_000001'}};
  let recorded=null,attempts=0,configCalls=0;
  try {
    Object.assign(context,{
      S:{user:'fondateur'},SID:{fondateur:'F'},CYCLE:{},
      lsGet:key=>store[key]||null,lsSet:(key,value)=>{store[key]=JSON.parse(JSON.stringify(value));return true;},
      _sessionReady:async()=>true,_clearSheetReadCache:()=>{},_cycleConfigRow:()=>[],
      sheetsProxy:async(action,sid,range,input)=>{
        assert.equal(action,'recordCycleOpening');
        attempts++;
        if(!recorded) {recorded=JSON.parse(JSON.stringify(input));throw new Error('Réponse perdue');}
        assert.deepEqual(JSON.parse(JSON.stringify(input)),recorded);
        return {ok:true,duplicate:true};
      },
      _syncConfigApp:async()=>{configCalls++;return {ok:true};}
    });
    await assert.rejects(context._syncPendingCycleSetup(),/Réponse perdue/);
    assert.equal(store._cycleConfigPending.stage,'stock');
    assert.equal(configCalls,0,'The transition remains locked until the opening is confirmed');
    await context._syncPendingCycleSetup();
    assert.equal(attempts,2);
    assert.equal(configCalls,1);
    assert.equal(store._cycleConfigPending.stage,'configApp');
    await context._syncPendingCycleSetup();
    assert.equal(attempts,2,'A later config-only retry does not append another opening');
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

async function checkDetailedCycleArchive() {
  const keys=['SID','lsSet','sheetsProxy','CYCLE','LIVE','STOCK_MVTS','_feedCostFromMovements'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const calls=[],saved={};
  let badRead=false,oversize=false,sourceDay='2026-10-01',sourceNumber=1;
  try {
    context.SID={fondateur:'F',gerant:'G'};
    context.lsSet=(key,value)=>{saved[key]=JSON.parse(JSON.stringify(value));return true;};
    context.sheetsProxy=async(action,sid,range)=>{
      calls.push({action,sid,range});
      if(action==='ensureCycleFicheGrid') return {ok:true};
      if(range==='Config_Cycle!A1:S1') {
        const row=Array(19).fill('');row[0]=sourceDay;row[18]=sourceNumber;
        return {ok:true,values:[row]};
      }
      if(badRead&&sid==='G') return {ok:false,error:'Lecture interrompue'};
      return {ok:true,values:[[sid,range,oversize?'x'.repeat(46000):'<test>']]};
    };
    const snapshot={dateDebut:'2026-10-01',numCycle:1};
    await context._prepareCycleTransitionArchives([snapshot],{dateDebut:'2026-11-01'},'transition');
    assert.equal(calls.filter(item=>item.action==='ensureCycleFicheGrid').length,2);
    assert.equal(calls.filter(item=>item.action==='read').length,12);
    assert.equal(snapshot.operationalArchive.workbooks.length,2);
    assert.equal(saved._cycleConfigPending.archives[0].operationalArchive.workbooks[1].workbook,'gerant');
    assert.ok(!calls.some(item=>/Suivi_Marche|Suivi_Aliments/.test(item.range)));
    const rendered=context._cycleArchiveDetailHtml(snapshot.operationalArchive);
    assert.match(rendered,/&lt;test&gt;/);
    assert.doesNotMatch(rendered,/<test>/);
    const sourceProxy=context.sheetsProxy,archiveCells=[['Snapshot cycle JSON']];
    context.CYCLE={prixAlim:0};context.LIVE={alimPrix:[]};context.STOCK_MVTS=[];
    context._feedCostFromMovements=()=>0;
    let appends=0;
    context.sheetsProxy=async(action,sid,range,row)=>{
      if(action==='ensureHistoryGrid') return {ok:true};
      if(action==='read'&&range==='Historique_Cycles!AC1:AC200') return {ok:true,values:archiveCells};
      if(action==='appendTableRow') {
        appends++;archiveCells.push([row[28]]);
        return {ok:false,error:'Réponse perdue'};
      }
      throw new Error('Action inattendue : '+action);
    };
    assert.equal((await context._archiveCycle(snapshot,'transition')).ok,false);
    assert.equal((await context._archiveCycle(snapshot,'transition')).alreadyArchived,true,
      'A lost response must recover the same detailed archive without a duplicate');
    assert.equal(appends,1);
    assert.equal(JSON.parse(archiveCells[1][0]).snapshot.operationalArchive.workbooks[1].workbook,'gerant');
    context.sheetsProxy=sourceProxy;
    calls.length=0;
    await context._prepareCycleTransitionArchives([snapshot],{dateDebut:'2026-11-01'},'transition');
    assert.equal(calls.length,0,'A retry keeps the original captured data');
    const mismatch={dateDebut:'2026-10-02',numCycle:2};
    await assert.rejects(context._captureCycleOperationalArchive(mismatch,'transition'),/Cycle sortant différent/);
    badRead=true;sourceDay='2026-10-02';sourceNumber=2;
    const incomplete={dateDebut:'2026-10-02',numCycle:2};
    await assert.rejects(context._captureCycleOperationalArchive(incomplete,'transition'),/Données à archiver illisibles/);
    assert.equal(incomplete.operationalArchive,undefined);
    badRead=false;oversize=true;sourceDay='2026-10-03';sourceNumber=3;
    const large={dateDebut:'2026-10-03',numCycle:3};
    await assert.rejects(context._captureCycleOperationalArchive(large,'transition'),/trop volumineuse/);
    assert.equal(large.operationalArchive,undefined,'Oversized archives never advance to cleanup');
    context.lsSet=()=>false;
    await assert.rejects(context._prepareCycleTransitionArchives([snapshot],{},'transition'),/Conservation locale/);
  } finally {keys.forEach(key=>{context[key]=previous[key];});}
}

function checkSimulatorDefaults() {
  const saved={CYCLE:context.CYCLE,MOCK:context.MOCK,LIVE:context.LIVE,complete:context._feedPlanPricesComplete,cost:context._feedPlanCost};
  context.CYCLE={dateDebut:'2026-10-27',poidsDepart:270,poidsCible:400,gmqCible:1,budgetSante:60000,prixAlim:0,betes:[{poidsEntree:260},{poidsEntree:265}]};
  context.MOCK={gmq:0};
  context.LIVE={loaded:true,alimPrix:[],pesees:[]};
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
  assert.equal(context._simDefaultInputs(2,3).gmqReal,false,'A stale positive GMQ is not accepted without a current-cycle interval');
  assert.equal(context._simDefaultInputs(2,3).weight,Math.round(267.5+91),'Missing measurements use the target GMQ rather than stale data');
  context.LIVE.pesees=[{date:'28/10/2026',gmqDays:10,gain:16}];
  context._feedPlanPricesComplete=()=>true;
  context._feedPlanCost=(start,days,heads)=>heads*days*1500;
  d=context._simDefaultInputs(2,3);
  assert.equal(d.weight,400,'Sale weight is capped at the target weight');
  assert.equal(d.capped,true);
  assert.equal(d.gmqReal,true);
  assert.equal(d.monthlyFeed,Math.round(2*91*1500/3));
  context.MOCK={gmq:0};
  context.LIVE.pesees=[{date:'28/10/2026',gmqDays:10,gain:0}];
  d=context._simDefaultInputs(2,3);
  assert.equal(d.gmqReal,true,'A measured zero GMQ is used as measured data, not replaced by the target');
  assert.equal(d.weight,268);
  context.MOCK={gmq:-0.5};
  context.LIVE.pesees=[{date:'28/10/2026',gmqDays:10,gain:-5}];
  d=context._simDefaultInputs(2,3);
  assert.equal(d.gmqReal,true,'A measured negative GMQ is preserved in the forecast');
  assert.equal(d.weight,222);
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
  const saved={CYCLE:context.CYCLE,STOCK_MVTS:context.STOCK_MVTS,todayISO:context.todayISO,plan:context._feedPlanForDate,m1:context.FEED_PLAN_MONTH_1,m2:context.FEED_PLAN_MONTH_2,feeds:context.FEED_PLAN_FEEDS,version:context.FEED_PLAN_VERSION,status:context._feedStockStatus,iso:context._feedIso,canon:context._feedCanonicalType,source:context._feedStockSource,heads:context._feedActiveHeads,document:context.document};
  for (const name of ['_feedStockStatus','_feedIso','_feedCanonicalType','_feedStockSource']) {
    const start=html.indexOf('function '+name+'(');
    let source='';
    for (const line of html.slice(start).split('\n')) { source+=line+'\n'; try { new vm.Script(source).runInContext(context); break; } catch {} }
  }
  context.CYCLE={dateDebut:'2026-10-25',stockLines:[{type:'Ripas',kg:100},{type:'Maïs pilé',kg:50}]};
  context.STOCK_MVTS=[{date:'25/10/2026',type:'Ripas',mode:'ajouter',kg:100}];
  const mergedSource=context._feedStockSource();
  assert.equal(mergedSource.filter(item=>item.type==='Ripas').length,1,'A recorded cycle opening is not duplicated');
  assert.equal(mergedSource.find(item=>item.type==='Maïs pilé').kg,50,
    'A feed with no movement row retains its configured initial stock');
  context.CYCLE.stockLines.push({type:'Koray',kg:0});
  assert.equal(context._feedStockSource().find(item=>item.type==='Koray').kg,0,
    'An explicit zero opening remains known');
  context.STOCK_MVTS=[];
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
  assert.equal(byType.Ripas.days,47,'Coverage counts complete future days after today’s ration');
  assert.equal(byType.Ripas.runout,'2026-12-14');
  assert.equal(status.weeks,6.7);
  const evening=[
    {date:'25/10/2026',type:'Ripas',mode:'ajouter',kg:100},
    {date:'26/10/2026',type:'Ripas',mode:'corriger',kg:40,afterMeals:true}
  ];
  assert.equal(context._feedStockStatus(evening,1,'2026-10-26').items[0].kg,40,
    'An evening count is already after the daily ration: never deduct meals twice');
  assert.equal(context._feedStockStatus(evening,1,'2026-10-27').items[0].kg,38);
  assert.equal(context._feedStockStatus(evening.concat([{...evening[1],kg:0}]),1,'2026-10-26').items[0].kg,0,
    'An explicit empty inventory remains zero');
  assert.equal(context._feedStockStatus([{...evening[1],afterMeals:false}],1,'2026-10-26').items[0].kg,38,
    'Existing before-meals inventories preserve their calculation');
  const exact=context._feedStockStatus([{date:'2026-10-27',type:'Ripas',mode:'corriger',kg:4,afterMeals:true}],1,'2026-10-27');
  assert.equal(exact.items[0].days,2,'Exactly two rations cover two full days');
  assert.equal(exact.items[0].runout,'2026-10-30');
  const partial=context._feedStockStatus([{date:'2026-10-27',type:'Ripas',mode:'corriger',kg:1.9,afterMeals:true}],1,'2026-10-27');
  assert.equal(partial.items[0].days,0,'A partial ration does not cover a full day');
  const rounding=context._feedStockStatus([{date:'2026-10-27',type:'Ripas',mode:'corriger',kg:1.96,afterMeals:true}],1,'2026-10-27');
  const roundingRow=context._dashboardStockSummary(rounding)[0];
  assert.equal(roundingRow.remaining,1.96,'The dashboard keeps the stock precision used by the forecast');
  assert.equal(roundingRow.currentDays,0,'Display rounding cannot create a complete day of coverage');
  const year=context._feedStockStatus([{date:'2026-10-27',type:'Ripas',mode:'corriger',kg:730,afterMeals:true}],1,'2026-10-27');
  assert.equal(year.items[0].days,365);
  assert.equal(year.items[0].runout,null,'The simulation stops after 365 covered days');
  context._feedPlanForDate=day=>({perHead:{Ruminant:day>='2026-10-28'?0:4}});
  const changing=context._feedStockStatus([{date:'2026-10-27',type:'Ruminant',mode:'corriger',kg:222,afterMeals:true}],1,'2026-10-27');
  const changingRow=context._dashboardStockSummary(changing)[0];
  assert.equal(changingRow.perDay,4);
  assert.equal(changingRow.currentDays,55,'222 kg at 4 kg/day covers 55 complete days at the current ration');
  assert.equal(changingRow.days,365,'A separately labelled forecast respects future ration changes');
  context._stockPageType='';
  const changingPanel=context._dashboardStockPanel(changing);
  assert.match(changingPanel,/Ration actuelle · 55 j/);
  assert.match(changingPanel,/Prévision selon le plan : ≥ 365 j/);
  context._feedPlanForDate=()=>({perHead:{Ruminant:4}});
  const steady=context._feedStockStatus([{date:'2026-10-27',type:'Ruminant',mode:'corriger',kg:222,afterMeals:true}],1,'2026-10-27');
  assert.equal(steady.items[0].days,55,'The planned forecast agrees with the current rate when the ration stays constant');
  assert.doesNotMatch(context._dashboardStockPanel(steady),/Prévision selon le plan/,
    'A matching forecast is not duplicated');
  context._feedPlanForDate=day=>({perHead:{Ripas:2,Koray:day>='2026-10-29'?3:0}});
  const future=context._feedStockStatus([{date:'2026-10-27',type:'Ripas',mode:'corriger',kg:100,afterMeals:true}],1,'2026-10-27');
  assert.equal(future.limit,null,'A future ration with no recorded stock cannot imply a confirmed rupture');
  assert.equal(future.weeks,null);
  assert.deepEqual(Array.from(future.unknownTypes),['Koray']);
  const noHeadsStatus=context._feedStockStatus([{date:'2026-10-27',type:'Koray',mode:'ajouter',kg:10}],0,'2026-10-27');
  assert.equal(noHeadsStatus.items.find(item=>item.type==='Koray').planned,true);
  assert.equal(noHeadsStatus.limit,null,'No coverage can be calculated without active heads');
  assert.equal(noHeadsStatus.weeks,null,'No animals must not become a zero-week stock emergency');
  const noHeadsHtml=context._feedStockStatusHtml(noHeadsStatus);
  assert.match(noHeadsHtml,/Koray : ~10 kg · couverture indisponible/);
  assert.match(noHeadsHtml,/Aucune bête active/);
  assert.doesNotMatch(noHeadsHtml,/Koray[^<]*hors ration/);
  context._feedPlanForDate=()=>({perHead:{}});
  const withoutRation=context._feedStockStatus([{date:'2026-10-27',type:'Son',mode:'corriger',kg:0}],1,'2026-10-27');
  assert.equal(withoutRation.weeks,null,'No planned ration has no calculable coverage');
  assert.ok(context._dashboardStockSummary(withoutRation).some(item=>item.type==='Son'&&item.remaining===0),
    'A known empty off-ration ingredient remains visible');
  context.CYCLE={dateDebut:'2026-10-25',stockLines:[{type:'Son <fin>',kg:1.96}]};
  context.STOCK_MVTS=[];
  context._feedPlanForDate=()=>({perHead:{Ripas:1}});
  context._feedActiveHeads=()=>1;
  context.document={body:{classList:{contains:()=>false}}};
  const compact=context.stockSyntheseHtml(true);
  assert.match(compact,/Son &lt;fin&gt;[\s\S]*1\.96 kg/, 'Sidebar and dashboard use the same precise stock balance');
  assert.match(compact,/Ripas[\s\S]*indisponible/, 'Unknown stock is not shown as zero in the sidebar');
  context._feedPlanForDate=()=>({perHead:{Ripas:2,'Maïs pilé':1}});
  const partialSource=context._feedStockStatus([
    {date:'2026-10-25',type:'Ripas',mode:'corriger',kg:100,afterMeals:true}
  ],1,'2026-10-27');
  assert.equal(partialSource.items.find(item=>item.type==='Ripas').stockKnown,true);
  assert.equal(partialSource.items.find(item=>item.type==='Maïs pilé').stockKnown,false);
  assert.equal(partialSource.items.find(item=>item.type==='Maïs pilé').days,null,
    'A planned feed without an inventory or arrival has unknown coverage, not zero-day coverage');
  assert.deepEqual(Array.from(partialSource.unknownTypes),['Maïs pilé']);
  assert.equal(partialSource.weeks,null,'An unrecorded ration feed cannot make total coverage look like zero');
  assert.equal(partialSource.limit,null,'Do not announce a next purchase from incomplete ingredient stock');
  context.CYCLE={dateDebut:'2023-01-01'};
  context._feedPlanForDate=()=>({perHead:{Ripas:1}});
  const longCycle=context._feedStockStatus([{date:'2023-01-01',type:'Ripas',mode:'ajouter',kg:1500}],1,'2026-10-27');
  assert.equal(longCycle.items[0].kg,104,'Historical consumption must not stop after 1,000 days');
  assert.equal(longCycle.items[0].days,104);
  context.CYCLE={dateDebut:'2026-10-01',feedPlanVersions:[
    {id:'initial',effectiveFrom:'2026-10-01',phases:{M1:{Ripas:2,Koray:0},'M2+':{Ripas:1,Koray:3}}}
  ]};
  context.FEED_PLAN_FEEDS=['Ripas','Maïs pilé','Koray','Ruminant'];
  context.FEED_PLAN_MONTH_1=[];
  context.FEED_PLAN_MONTH_2=[];
  context.FEED_PLAN_VERSION='test';
  context._feedPlanForDate=saved.plan;
  const inventories=[
    {date:'2026-10-30',type:'Ripas',mode:'corriger',kg:20,afterMeals:true},
    {date:'2026-10-30',type:'Koray',mode:'corriger',kg:3,afterMeals:true}
  ];
  const phaseChange=context._feedStockStatus(inventories,1,'2026-10-30');
  assert.equal(phaseChange.limit.type,'Koray');
  assert.equal(phaseChange.limit.days,2,'The M2 ration starts on the cycle anniversary');
  assert.equal(phaseChange.limit.runout,'2026-11-02');
  context.CYCLE.feedPlanVersions.push(
    {id:'future',effectiveFrom:'2026-11-01',phases:{M1:{Ripas:2,Koray:0},'M2+':{Ripas:1,Koray:1}}}
  );
  const revised=context._feedStockStatus(inventories,1,'2026-10-30');
  assert.equal(revised.limit.days,4,'The future ration version is applied on its effective date');
  assert.equal(revised.limit.runout,'2026-11-04');
  Object.assign(context,{CYCLE:saved.CYCLE,STOCK_MVTS:saved.STOCK_MVTS,todayISO:saved.todayISO,_feedPlanForDate:saved.plan,FEED_PLAN_MONTH_1:saved.m1,FEED_PLAN_MONTH_2:saved.m2,FEED_PLAN_FEEDS:saved.feeds,FEED_PLAN_VERSION:saved.version,_feedStockStatus:saved.status,_feedIso:saved.iso,_feedCanonicalType:saved.canon,_feedStockSource:saved.source,_feedActiveHeads:saved.heads,document:saved.document});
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
  assert.ok(html.includes('burn rate masqué'),'Ledger must explain why the KPI burn rate is unavailable');
}

async function checkTreasuryLedger() {
  const event=(id,kind,date,category,amount,extra={})=>Object.assign({
    id:id+'-treasury-entry-0001',kind,date,enteredAt:date+'T12:00:00.000Z',
    role:'fondateur',month:date.slice(0,7),category,amount,label:id,reason:'',linkedId:''
  },extra);
  assert.ok(treasuryLedger.CATEGORIES.some(category=>category.id==='utilities'
    &&category.label==='Factures eau et électricité'));
  assert.ok(treasuryLedger.CATEGORIES.some(category=>category.id==='transport'&&category.label==='Transport'));
  const namedEnvelopes=treasuryLedger.replay([
    event('utilities-allocation','allocation','2026-12-01','utilities',20000),
    event('transport-allocation','allocation','2026-12-01','transport',30000),
    event('utilities-expense','expense','2026-12-14','utilities',5000),
    event('transport-expense','expense','2026-12-15','transport',8000)
  ],'2026-12');
  assert.equal(namedEnvelopes.ok,true,'Water/electricity and transport are valid tracked envelope categories');
  assert.equal(namedEnvelopes.month.categories.utilities.remaining,15000);
  assert.equal(namedEnvelopes.month.categories.transport.remaining,22000);
  const declared={date:'2026-12-01',number:1,available:500,
    envelopes:{salaries:50,security:50,food:100,veterinary:0,wifi:0,utilities:0,transport:0}};
  const actualExpense=event('cycle-food','expense','2026-12-01','food',120);
  const cycleBudget=treasuryLedger.replayCycle(declared,[actualExpense],'2026-12');
  assert.equal(cycleBudget.ok,true);
  assert.equal(cycleBudget.month.available,380,'The opening total is the actual initial budget, not an extra legacy allocation');
  assert.equal(cycleBudget.month.categories.food.poolUsed,20);
  assert.equal(cycleBudget.month.poolBalance,330,'Security and the unallocated amount form the shared pool');
  assert.equal(treasuryLedger.replayCycle(declared,[actualExpense],'2027-01').month.available,380,'Remaining amounts roll into the next month');
  assert.equal(treasuryLedger.replayCycle({...declared,number:2,available:50,
    envelopes:{salaries:0,security:0,food:50,veterinary:0,wifi:0,utilities:0,transport:0}},[],'2026-12').month.available,50,
    'A second cycle starting the same day uses its own base');
  assert.equal(treasuryLedger.replayCycle(declared,[event('too-expensive','expense','2026-12-01','food',501)],'2026-12').ok,false);
  const cycleRow=[actualExpense.id,actualExpense.kind,actualExpense.date,actualExpense.enteredAt,actualExpense.role,
    actualExpense.month,actualExpense.category,actualExpense.amount,actualExpense.label,'','','2026-12-01#1'];
  assert.equal(treasuryLedger.cycleEventsFromRows([treasuryLedger.CYCLE_EVENT_HEADERS,cycleRow],[declared])[0].cycle,'2026-12-01#1');
  assert.throws(()=>treasuryLedger.cycleEventsFromRows([treasuryLedger.CYCLE_EVENT_HEADERS,cycleRow,cycleRow],[declared]),/incompatible/);
  assert.throws(()=>treasuryLedger.cycleEventsFromRows([treasuryLedger.CYCLE_EVENT_HEADERS,[...cycleRow.slice(0,11),'2026-12-01#2']],[declared]),/introuvable/);
  const entries=[
    event('salary-allocation','allocation','2026-12-01','salaries',100000),
    event('security-allocation','allocation','2026-12-01','security',50000),
    event('opening','opening','2026-12-01','salaries',10000),
    event('expense','expense','2026-12-14','salaries',110000)
  ];
  const current=treasuryLedger.replay(entries,'2026-12');
  assert.equal(current.ok,true);
  assert.equal(current.month.budgetTotal,150000,'Monthly budget sums allocations but not opening consumption');
  assert.equal(current.month.spentTotal,110000);
  assert.equal(current.month.openingTotal,10000);
  assert.equal(current.month.categories.salaries.remaining,0);
  assert.equal(current.month.categories.salaries.poolUsed,20000,'Post expense draws the shortfall from the shared pool');
  assert.equal(current.month.poolBalance,30000);
  assert.equal(current.month.available,30000);

  const backdated=treasuryLedger.replay(entries.concat([
    event('late-expense','expense','2026-12-05','salaries',60000,{enteredAt:'2026-12-18T12:00:00.000Z'})
  ]),'2026-12');
  assert.equal(backdated.ok,false,'Backdated spend must be replayed and rejected if it exceeds available funds');
  const addedTranche=treasuryLedger.replay(entries.concat([
    event('new-tranche','allocation','2026-12-18','salaries',40000,{enteredAt:'2026-12-18T13:00:00.000Z'})
  ]),'2026-12');
  assert.equal(addedTranche.ok,true);
  assert.equal(addedTranche.month.categories.salaries.remaining,20000,'Additional allocation preserves the previous available remainder');
  assert.equal(addedTranche.month.poolBalance,50000);

  const rollover=treasuryLedger.replay(entries.concat([
    event('next-month','allocation','2027-01-03','wifi',25000)
  ]),'2027-01');
  assert.equal(rollover.ok,true);
  assert.equal(rollover.month.poolStart,30000);
  assert.equal(rollover.month.budgetTotal,25000,'Carry-forward is not counted in the new monthly allocation total');
  assert.equal(rollover.month.available,55000,'Previous month remainder carries forward once');

  const reversal=event('reversal','reversal','2026-12-14','salaries',110000,{linkedId:entries[3].id,reason:'Correction'});
  const reversed=treasuryLedger.replay(entries.concat([reversal]),'2026-12');
  assert.equal(reversed.ok,true);
  assert.equal(reversed.month.spentTotal,0,'A linked reversal cancels the original expense without rewriting it');
  assert.equal(reversed.month.poolBalance,50000);
  assert.equal(treasuryLedger.replay(entries.concat([
    reversal,
    event('duplicate-reversal','reversal','2026-12-14','salaries',110000,{linkedId:entries[3].id,reason:'Correction'})
  ]),'2026-12').ok,false,'An event cannot be reversed twice');

  const reversedOpening=treasuryLedger.replay(entries.concat([
    event('opening-reversal','opening_reversal','2026-12-01','salaries',10000,{linkedId:entries[2].id,reason:'Correction'})
  ]),'2026-12');
  assert.equal(reversedOpening.ok,true,'Opening consumption can be reversed on its original effective date');
  assert.equal(reversedOpening.month.openingTotal,0);
  const reversedAllocation=treasuryLedger.replay([
    entries[0],entries[1],event('allocation-reversal','allocation_reversal','2026-12-01','security',50000,
      {linkedId:entries[1].id,reason:'Correction'})
  ],'2026-12');
  assert.equal(reversedAllocation.ok,true,'An allocation can be reversed on its original effective date');
  assert.equal(reversedAllocation.month.budgetTotal,100000);
  assert.throws(()=>treasuryLedger.eventsFromRows([['incomplete-row']]),/Ligne de trésorerie invalide/);

  const savingsEvent=(id,kind,date,amount)=>({
    id:id+'-treasury-entry-0001',kind,date,enteredAt:date+'T12:00:00.000Z',
    role:'fondateur',category:'next_cycle',amount,label:id,linkedId:''
  });
  const savingsEvents=[
    savingsEvent('savings-opening','opening','2026-12-01',200000),
    savingsEvent('savings-add','add','2026-12-02',30000),
    savingsEvent('savings-consume','consume','2026-12-03',50000)
  ];
  const savings=treasuryLedger.savingsBalances(savingsEvents);
  assert.equal(savings.next_cycle.balance,180000,'Founder savings are kept in a separate ledger');
  assert.throws(()=>treasuryLedger.savingsFromRows([
    ['savings-invalid-000001','unknown','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','next_cycle',200000,'Initial']
  ]),/Ligne d’épargne invalide/,'Unknown savings event kinds must stop extraction');
  assert.throws(()=>treasuryLedger.savingsFromRows([
    ['savings-invalid-000002','opening','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','other',200000,'Initial']
  ]),/Ligne d’épargne invalide/,'Unknown savings categories must stop extraction');
  assert.deepEqual(treasuryLedger.savingsFromRows([
    ['savings-valid-000001','opening','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','next_cycle',200000,'Initial']
  ]).map(item=>item.amount),[200000],'Well-formed Google Sheets savings rows round-trip');
  assert.throws(()=>treasuryLedger.savingsBalances([
    savingsEvent('savings-opening-overdraw','opening','2026-12-01',100),
    savingsEvent('savings-consume-overdraw','consume','2026-12-02',150),
    savingsEvent('savings-late-add','add','2026-12-03',100)
  ]),/Solde d’épargne insuffisant/,'Savings history must not hide an overdraft behind a later deposit');
  assert.throws(()=>treasuryLedger.savingsBalances([
    savingsEvent('savings-opening-dup-1','opening','2026-12-01',100),
    savingsEvent('savings-opening-dup-2','opening','2026-12-02',100)
  ]),/dupliqué/,'Each savings category can only have one opening balance');

  const prior={S:context.S,todayISO:context.todayISO,BoanTreasuryLedger:context.BoanTreasuryLedger,
    TREASURY_LEDGER_STATE:context.TREASURY_LEDGER_STATE,fmt:context.fmt,MOCK:context.MOCK,CYCLE:context.CYCLE};
  context.BoanTreasuryLedger=treasuryLedger;
  context.S={user:'rga'};
  context.todayISO=()=> '2026-12-18';
  context.fmt=value=>String(Math.round(Number(value)||0));
  context.MOCK={treso:250000,tresoSource:'kpi',kpiDate:'18/12/2026'};
  context.CYCLE={dateDebut:'2026-12-01'};
  context.TREASURY_LEDGER_STATE={loaded:true,loading:false,busy:false,error:'',events:entries,assignments:[],savings:[],month:'2026-12',cancelId:'',cancelKind:'',salesConfirmed:true,salesRows:[]};
  const rendered=context._treasuryRender();
  assert.match(rendered,/Factures eau et électricité/,'Water/electricity has its own visible envelope');
  assert.match(rendered,/>Transport</,'Transport has its own visible envelope');
  assert.ok(!rendered.startsWith('<div class="cnt">'),
    'Treasury content shares the Livrables container instead of adding extra padding');
  assert.match(rendered,/<section class="treasury-summary" aria-labelledby="treasury-summary-title">/);
  assert.match(rendered,/Budget du mois : 2026-12/,
    'The summary identifies the selected month without changing the cycle amounts');
  assert.match(rendered,/onclick="_loadTreasuryLedger\(true\)"/,'The summary keeps its refresh action');
  assert.match(rendered,/<div class="treasury-table-wrap" role="region" aria-label="Journal financier du mois" tabindex="0">/,
    'The horizontally scrollable journal is identified and keyboard focusable');
  assert.match(rendered,/<th scope="col">Date réelle<\/th>/,'Journal columns retain accessible headers');
  assert.match(rendered,/Dotations du mois/);
  assert.doesNotMatch(rendered,/Dont ouverture rattachée/,'Unassigned opening consumption is not counted in the cycle');
  const assignmentHeaders=['ID','Action','ID ouverture','Début cycle','Numéro cycle','Saisi le'];
  const assignmentRow=['assignment-test-00001','assign',entries[2].id,'2026-12-01',1,'2026-12-18T12:00:00.000Z'];
  const assignments=context._treasuryParseAssignments([assignmentHeaders,assignmentRow],entries);
  const boundaryExpense=event('expense-boundary-test','expense','2026-12-01','salaries',1000);
  assert.throws(()=>context._treasuryCycleExpenses([boundaryExpense],'2026-12-01','2026-12-18',[],2),
    /dépense.*cycle/i,'A same-day expense cannot silently migrate into another cycle');
  const resolvedBoundary={openingId:boundaryExpense.id,cycleStart:'2026-12-01',cycleNumber:2};
  assert.equal(context._treasuryCycleExpenses([boundaryExpense],'2026-12-01','2026-12-18',[resolvedBoundary],2),1000);
  assert.equal(context._treasuryCycleExpenses([boundaryExpense],'2026-12-01','2026-12-18',[{...resolvedBoundary,excluded:true}],2),0);
  assert.equal(context._treasuryCycleExpenses([boundaryExpense],'2026-12-01','2026-12-18',[resolvedBoundary],1),0,
    'An expense explicitly assigned to another same-day cycle is excluded');
  assert.throws(()=>context._treasuryCycleExpenses([boundaryExpense],'2026-11-01','2026-12-01',[],1),/dépense.*cycle/i,
    'A closed cycle cannot assume an expense on its closing day belongs to it');
  const excludedRow=['expense-decision-00001','exclude',boundaryExpense.id,'2026-12-01',2,'2026-12-18T12:00:00.000Z'];
  const exclusion=context._treasuryParseAssignments([assignmentHeaders,excludedRow],entries.concat([boundaryExpense]));
  assert.equal(exclusion[0].excluded,true);
  assert.equal(context._treasuryCycleExpenses([boundaryExpense],'2026-12-01','2026-12-18',exclusion,2),0);
  const unexcludedRow=['expense-decision-00002','unexclude',boundaryExpense.id,'2026-12-01',2,'2026-12-18T12:01:00.000Z'];
  assert.equal(context._treasuryParseAssignments([assignmentHeaders,excludedRow,unexcludedRow],entries.concat([boundaryExpense])).length,0);
  assert.throws(()=>context._treasuryParseAssignments([assignmentHeaders,excludedRow,excludedRow],entries.concat([boundaryExpense])),/invalide/);
  context.CYCLE.numCycle=2;
  context.TREASURY_LEDGER_STATE.events=entries.concat([boundaryExpense]);
  context.S.user='fondateur';
  const ambiguousExpenseHtml=context._treasuryRender();
  assert.match(ambiguousExpenseHtml,/Dépense du .* sans cycle confirmé/);
  assert.match(ambiguousExpenseHtml,/Cette dépense concerne ce cycle/);
  assert.match(ambiguousExpenseHtml,/Elle ne concerne pas ce cycle/);
  context.S.user='rga';
  assert.doesNotMatch(context._treasuryRender(),/Cette dépense concerne ce cycle/,
    'Only the Founder can resolve ambiguous expense attribution');
  context.CYCLE.numCycle=1;
  context.TREASURY_LEDGER_STATE.events=entries;
  context.S.user='rga';
  context.TREASURY_LEDGER_STATE.assignments=assignments;
  assert.match(context._treasuryRender(),/Dépenses enregistrées · cycle<\/div><div[^>]*>120000 FCFA/,
    'An explicitly assigned opening is counted once in cycle expenses');
  assert.match(context._treasuryRender(),/Dont ouverture rattachée : 10000 FCFA/);
  const closed=context._treasuryPeriodSnapshot('2026-12-01','2026-12-18',1);
  assert.equal(closed.value.expenses,120000,'A closed cycle retains its assigned opening');
  assert.equal(closed.value.balance,-120000,'The opening is also deducted from the cycle balance');
  assert.equal(closed.opening,0,'An assigned opening is not presented as unassigned');
  assert.equal(context._treasuryPeriodSnapshot('2026-12-18','2026-12-18',2).value.expenses,0,
    'A new cycle does not inherit the previous cycle’s opening');
  context.TREASURY_LEDGER_STATE.salesConfirmed=false;
  assert.match(context._treasuryRender(),/Dépenses enregistrées · cycle<\/div><div[^>]*>120000 FCFA/,
    'Assigned openings remain in expenses when the sales journal is unavailable');
  context.TREASURY_LEDGER_STATE.salesConfirmed=true;
  assert.equal(context._treasuryCycleExpenses(entries,'2026-12-01','2026-12-18',assignments,2),110000,
    'An opening is not assigned to a different cycle even if the date is shared');
  assert.equal(context._treasuryCycleExpenses(entries.concat([
    event('opening-reversal-test','opening_reversal','2026-12-01','salaries',10000,{linkedId:entries[2].id,reason:'Correction'})
  ]),'2026-12-01','2026-12-18',assignments,1),110000,'A reversed opening is not counted');
  const revokeRow=['assignment-test-00002','revoke',entries[2].id,'2026-12-01',1,'2026-12-18T13:00:00.000Z'];
  assert.equal(context._treasuryParseAssignments([assignmentHeaders,assignmentRow,revokeRow],entries).length,0);
  assert.throws(()=>context._treasuryParseAssignments([assignmentHeaders,assignmentRow,assignmentRow],entries),/invalide/);
  assert.throws(()=>context._treasuryParseAssignments([assignmentHeaders,assignmentRow],[]),/invalide/,
    'An assignment without its source opening cannot silently produce a total');
  context.TREASURY_LEDGER_STATE.assignments=[];
  assert.match(rendered,/Pool commun disponible/);
  assert.match(rendered,/Consommé/);
  assert.match(rendered,/Date réelle/);
  assert.match(rendered,/<details class="treasury-card" style="margin-bottom:12px" ontoggle="TREASURY_LEDGER_STATE.envelopesOpen=this.open"><summary[^>]*>Suivi des enveloppes/,
    'Monthly envelope tracking is independently collapsible');
  assert.match(rendered,/<details class="treasury-card" style="margin-top:12px" ontoggle="TREASURY_LEDGER_STATE.journalOpen=this.open"><summary[^>]*>Journal du mois/,
    'The monthly ledger is independently collapsible');
  assert.doesNotMatch(rendered,/<details class="treasury-card"[^>]* open>/,
    'The detailed treasury sections start collapsed');
  assert.doesNotMatch(rendered,/Épargnes réservées au Fondateur/,'RGA must not see the founder-only savings section');
  assert.match(rendered,/Enregistrer une dépense réelle/,'RGA can access operational expense entry');
  context.S={user:'fondateur'};
  const founderRender=context._treasuryRender();
  assert.match(founderRender,/Budgétisation/);
  assert.match(founderRender,/value="utilities">Factures eau et électricité/);
  assert.match(founderRender,/value="transport">Transport/);
  assert.match(founderRender,/Épargnes réservées au Fondateur/);
  assert.match(founderRender,/Consommé au démarrage/);
  context.TREASURY_LEDGER_STATE.envelopesOpen=true;
  const expandedEnvelopes=context._treasuryRender();
  assert.ok(expandedEnvelopes.includes('TREASURY_LEDGER_STATE.envelopesOpen=this.open" open>'));
  assert.ok(!expandedEnvelopes.includes('TREASURY_LEDGER_STATE.journalOpen=this.open" open>'),
    'Envelope and journal disclosures keep independent state');
  const sale=(date,amount,mode)=>[date,'B01','','','',amount,'','',mode,'','',
    date==='30/11/2026'?'2026-11-01#1':'2026-12-01#1'];
  const salesRows=[sale('30/11/2026',900000,'CASH'),sale('01/12/2026',200000,'CASH'),
    sale('17/12/2026',40000,'MOBILE_MONEY'),sale('17/12/2026',90000,'CREDIT'),sale('19/12/2026',50000,'CASH')];
  let flow=context._treasuryCycleBalance(entries,salesRows,'2026-12-01','2026-12-18',[]);
  assert.equal(flow.sales,240000,'Only current-cycle cash and mobile sales are receipts');
  assert.equal(flow.expenses,110000,'Only dated actual expenses are deducted, not allocations or opening consumption');
  assert.equal(flow.balance,130000);
  context.TREASURY_LEDGER_STATE.salesRows=salesRows;
  assert.equal(context._treasuryPeriodSnapshot('2026-12-01','2026-12-18').value.balance,130000,
    'Closed cycles use the same dated movements as treasury');
  assert.equal(context._treasuryPeriodSnapshot('2026-12-01','2026-12-18').opening,10000,
    'Undated monthly opening consumption is exposed separately, not added to the balance');
  assert.match(context._treasuryPeriodSnapshot('2026-12-18','2026-12-01').error,/Dates du cycle/,
    'An invalid closed-cycle range must not appear as zero');
  const dashboard=context._treasuryDashboardCard();
  assert.match(dashboard,/130000 FCFA/,'Dashboard shows the same cycle balance');
  assert.match(context._treasuryRender(),/130000 FCFA/,'Treasury uses the same cycle balance');
  context.S={user:'rga'};
  assert.match(context._treasuryDashboardCard(),/130000 FCFA/,'RGA can see the shared cycle balance');
  context.S={user:'commerciale'};
  assert.doesNotMatch(context._treasuryDashboardCard(),/130000|Ventes encaissées/,'Commerciale cannot see the financial balance');
  context.S={user:'fondateur'};
  context.TREASURY_LEDGER_STATE.salesRows=[];
  flow=context._treasuryCycleBalance(entries.concat(reversal),salesRows,'2026-12-01','2026-12-18',[]);
  assert.equal(flow.balance,240000,'Reversal restores the cancelled expense once');
  assert.equal(context._treasuryCycleBalance(entries,salesRows,'2026-12-18','2026-12-18',[]).balance,0,
    'A new cycle starts at zero without older movements');
  assert.equal(context._treasuryCycleBalance(entries,[],'2026-12-01','2026-12-18',[]).balance,-110000,
    'A deficit is not clamped to zero');
  assert.throws(()=>context._treasuryCycleBalance(entries,[sale('17/12/2026',100,'')],'2026-12-01','2026-12-18',[]),/Mode de paiement/);
  assert.throws(()=>context._treasuryCycleBalance(entries,null,'2026-12-01','2026-12-18',[]),/non confirmée/);
  assert.throws(()=>context._treasuryCycleBalance(entries,[],'2026-12-01','2026-12-18',null),/Rattachements.*indisponibles/);
  context.TREASURY_LEDGER_STATE.salesConfirmed=false;
  assert.match(context._treasuryRender(),/Lecture des ventes non confirmée/,'Missing sales cannot masquerade as zero');
  assert.match(context._treasuryRender(),/Dépenses enregistrées · cycle<\/div><div[^>]*>110000 FCFA/,
    'Confirmed cycle expenses remain available when sales are unavailable');
  assert.match(context._treasuryDashboardCard(),/Lecture des ventes non confirmée/,'Dashboard also flags missing sales');
  assert.doesNotMatch(context._treasuryDashboardCard(),/0 FCFA/,'An unconfirmed balance is not shown as zero');
  const acrossMonths=[
    event('prior-allocation','allocation','2026-11-01','salaries',50000),
    event('before-cycle','expense','2026-11-10','salaries',5000),
    event('prior-expense','expense','2026-11-20','salaries',20000),
    ...entries,
    event('future-expense','expense','2026-12-19','salaries',5000)
  ];
  context.CYCLE.dateDebut='2026-11-15';
  context.TREASURY_LEDGER_STATE.events=acrossMonths;
  assert.match(context._treasuryRender(),/Dépenses enregistrées · cycle<\/div><div[^>]*>130000 FCFA/,
    'Cycle expenses include prior months but exclude payments before the cycle and after today');
  context.TREASURY_LEDGER_STATE.month='2026-11';
  assert.match(context._treasuryRender(),/Dépenses enregistrées · cycle<\/div><div[^>]*>130000 FCFA/,
    'Changing the selected budget month does not change the cycle total');
  context.TREASURY_LEDGER_STATE.month='2026-12';
  context.TREASURY_LEDGER_STATE.events=acrossMonths.concat(reversal);
  assert.match(context._treasuryRender(),/Dépenses enregistrées · cycle<\/div><div[^>]*>20000 FCFA/,
    'Cancelled expenses do not count in the cycle total');
  context.CYCLE.dateDebut='';
  assert.match(context._treasuryRender(),/Dépenses enregistrées · cycle<\/div><div[^>]*>—<\/div>[^]*?Dates du cycle/,
    'An invalid start date does not produce a false zero');
  context.CYCLE.dateDebut='2026-12-01';
  const boundary=event('historical-expense-001','expense','2026-12-18','food',5000);
  context.TREASURY_LEDGER_STATE.events=[boundary];
  context.TREASURY_LEDGER_STATE.assignments=[];
  let actions=context._treasuryHistoricalExpenseActions('2026-11-15','2026-12-18',1);
  assert.ok(actions.includes("_treasurySetOpeningCycle(['"+boundary.id+"'],'assign','2026-11-15',1)"));
  assert.match(actions,/Elle ne concerne pas ce cycle/);
  context.TREASURY_LEDGER_STATE.assignments=[{openingId:boundary.id,cycleStart:'2026-11-15',cycleNumber:1,excluded:true}];
  assert.match(context._treasuryHistoricalExpenseActions('2026-11-15','2026-12-18',1),/Annuler l’exclusion/);
  context.S={user:'rga'};
  assert.equal(context._treasuryHistoricalExpenseActions('2026-11-15','2026-12-18',1),'');
  context.S={user:'fondateur'};
  const previousDocument=context.document,previousWindow=context.window,previousAppend=context._treasuryAppend;
  var reversalInput=null;
  context.document={getElementById:()=>({value:'Correction de saisie'})};
  context.window={confirm:()=>true};
  context._treasuryAppend=input=>{reversalInput=input;return Promise.resolve({ok:true});};
  context.TREASURY_LEDGER_STATE={events:[entries[3]],cancelId:entries[3].id,cancelKind:'expense'};
  context._treasuryConfirmReversal();
  assert.equal(reversalInput.date,entries[3].date,'The UI submits a reversal with the source entry date');
  context.document=previousDocument;context.window=previousWindow;context._treasuryAppend=previousAppend;
  context.S=prior.S;context.todayISO=prior.todayISO;
  context.BoanTreasuryLedger=prior.BoanTreasuryLedger;
  context.TREASURY_LEDGER_STATE=prior.TREASURY_LEDGER_STATE;
  context.fmt=prior.fmt;
  context.MOCK=prior.MOCK;
  context.CYCLE=prior.CYCLE;
  await checkTreasurySavingsUI();
  await checkTreasuryCycleLoading();
  await checkTreasuryAssignmentRetry();
  await checkTreasuryPendingRetry();
}

async function checkTreasuryPendingRetry() {
  const keys=['S','SID','BoanTreasuryLedger','TREASURY_LEDGER_STATE','r','sheetsProxy','localStorage','fmt','ONLINE'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const storage=new Map(),rows=[],calls=[];
  let loseResponse=true,failRead=false;
  const input={id:'expense-fixture-000001',kind:'expense',date:'2026-12-18',month:'2026-12',category:'food',amount:12000,label:'Aliment'};
  try {
    Object.assign(context,{
      S:{user:'rga'},SID:{fondateur:'F'},BoanTreasuryLedger:treasuryLedger,ONLINE:false,
      TREASURY_LEDGER_STATE:{loaded:false,loading:false,busy:false,events:[]},r:()=>{},fmt:value=>String(value),
      localStorage:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
      sheetsProxy:async(action,sid,range,values,extra)=>{
        if(action==='readTreasury') return failRead?{ok:false,error:'Lecture indisponible'}:{ok:true,values:rows};
        const event=extra.events[0]; calls.push({...event});
        if(!rows.some(row=>row[0]===event.id)) rows.push([event.id,event.kind,event.date,'2026-12-18T12:00:00.000Z',
          'rga',event.month,event.category,event.amount,event.label,'','']);
        if(loseResponse){loseResponse=false;throw new Error('Réponse perdue');}
        return {ok:true,duplicate:true};
      }
    });
    assert.equal((await context._treasuryAppend(input)).ok,false);
    assert.equal(storage.size,0,'Offline financial entries do not create pending operations');
    context.ONLINE=true;
    assert.equal((await context._treasuryAppend(input)).ok,false);
    assert.equal(rows.length,1,'A lost response may follow a committed write');
    const pendingBefore=Array.from(storage.values())[0];
    context.ONLINE=false;
    assert.equal((await context._treasuryRetryPending()).ok,false);
    assert.equal(Array.from(storage.values())[0],pendingBefore,'Offline retry preserves the uncertain operation');
    context.ONLINE=true;
    assert.match(context._treasuryRender(),/Écriture à vérifier sur ce téléphone/);
    assert.equal((await context._treasuryAppend({...input,id:'other-fixture-00000001'})).ok,false,
      'A new operation cannot replace an uncertain one');
    assert.equal(calls.length,1);
    context.TREASURY_LEDGER_STATE={loaded:false,loading:false,busy:false,events:[]};
    failRead=true;
    assert.equal((await context._treasuryRetryPending()).ok,false,'An unsuccessful reread leaves the original operation pending');
    assert.equal(storage.size,1);
    failRead=false;
    assert.equal((await context._treasuryRetryPending()).ok,true);
    assert.equal(storage.size,0);
    assert.deepEqual(calls.map(call=>call.id),[input.id,input.id,input.id],'Retries keep the original identifier');
    assert.equal(rows.length,1,'The ledger contains one expense after repeated attempts');
    assert.equal(context.TREASURY_LEDGER_STATE.events.length,1);

    context.sheetsProxy=async()=>({ok:false,status:409,error:'Budget insuffisant'});
    assert.equal((await context._treasuryAppend({...input,id:'rejected-fixture-000001'})).ok,false);
    assert.equal(storage.size,0,'A first explicit refusal can be corrected');
    let first=true;
    context.sheetsProxy=async()=>{
      if(first){first=false;throw new Error('Résultat incertain');}
      return {ok:false,status:409,error:'Opération en cours'};
    };
    assert.equal((await context._treasuryAppend({...input,id:'uncertain-fixture-0001'})).ok,false);
    assert.equal((await context._treasuryRetryPending()).ok,false);
    assert.equal(storage.size,1,'A later refusal cannot erase a previously uncertain request');
    storage.clear();
    let finish;
    context.sheetsProxy=()=>new Promise(resolve=>{finish=resolve;});
    const switching=context._treasuryAppend({...input,id:'switch-fixture-00000001'});
    context.S={user:'fondateur'};
    context._treasurySavePending({input:{...input,id:'founder-fixture-000001'},uncertain:true});
    finish({ok:false,status:409,error:'Refus'});
    assert.equal((await switching).ok,false);
    assert.equal(storage.size,2,'A role change must not remove either role’s pending operation');
    assert.equal(context._treasuryReadPending('rga').input.id,'switch-fixture-00000001',
      'The founder can verify the RGA pending write stored on the same device');
    context.S={user:'rga'};
    storage.clear();
    let sent=false;
    context.localStorage.setItem=()=>{throw new Error('Stockage indisponible');};
    context.sheetsProxy=async()=>{sent=true;return {ok:true};};
    assert.equal((await context._treasuryAppend({...input,id:'storage-fixture-000001'})).ok,false);
    assert.equal(sent,false,'Never send if the operation cannot first be kept locally');
  } finally { keys.forEach(key=>{context[key]=saved[key];}); }
}

async function checkTreasuryAssignmentRetry() {
  const keys=['S','SID','CYCLE','window','ONLINE','localStorage','navigator','BoanTreasuryLedger','TREASURY_LEDGER_STATE','r','sheetsProxy','_loadTreasuryLedger'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const requests=[], storage=new Map([['legacy-financial-queue','do-not-touch']]);
  const header=['ID','Action','ID ouverture','Début cycle','Numéro cycle','Saisi le'];
  const rows=[header];
  const treasury=[['opening-fixture-000001','opening','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','2026-12','food',100,'Ouverture'],
    ['opening-fixture-000002','opening','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','2026-12','veterinary',50,'Soins']];
  const rejections=[409,400];
  let invalidRead=true,partialRead=true;
  try {
    Object.assign(context,{
      S:{user:'fondateur',sessionToken:'fixture'},SID:{fondateur:'F'},CYCLE:{dateDebut:'2026-12-01',numCycle:1},ONLINE:true,
      window:{confirm:()=>true},BoanTreasuryLedger:treasuryLedger,
      localStorage:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
      navigator:{locks:{request:async(name,options,work)=>work({name})}},
      TREASURY_LEDGER_STATE:{loaded:true,loading:false,busy:false,error:'',warning:''},r:()=>{},
      sheetsProxy:async(action,sid,range,values,extra)=>{
        if(action==='appendTreasuryAssignments') {
          requests.push(JSON.parse(JSON.stringify(extra.events)));
          if(requests.length===1) {
            extra.events.forEach(event=>rows.push([event.id,event.action,event.openingId,event.cycleStart,event.cycleNumber,'2026-12-18T12:00:00.000Z']));
            throw new Error('Réponse perdue après écriture');
          }
          if(rejections.length) return {ok:false,status:rejections.shift(),error:'Conflit'};
          return {ok:true,duplicate:true};
        }
        if(action==='readTreasuryAssignments') return {ok:true,values:invalidRead?[header,['bad']]:partialRead?rows.slice(0,2):rows};
        if(action==='readTreasury') return {ok:true,values:treasury};
        throw new Error('Action inattendue '+action);
      },
      _loadTreasuryLedger:async()=>{
        context.TREASURY_LEDGER_STATE.loaded=true;
        context.TREASURY_LEDGER_STATE.assignments=[{openingId:'opening-fixture-000001',cycleStart:'2026-12-01',cycleNumber:1}];
      }
    });
    const opening=['opening-fixture-000001','opening-fixture-000002'];
    assert.equal((await context._treasurySetOpeningCycle(opening,'assign')).ok,false);
    const pendingKey=context._treasuryDurableKey('assignment'),original=storage.get(pendingKey);
    context.TREASURY_LEDGER_STATE={loaded:false,loading:false,busy:false,error:'',warning:''};
    assert.match(context._treasuryRender(),/Rattachement à vérifier/,'The stored operation is visible after reload even without a loaded journal');
    assert.equal((await context._treasurySetOpeningCycle(opening,'revoke')).ok,false,
      'A different request cannot replace an uncertain pending assignment');
    assert.equal(storage.get(pendingKey),original);
    assert.equal((await context._treasuryRetryAssignment()).ok,false,'A 409 after a lost response must retain the operation');
    assert.equal(storage.get(pendingKey),original);
    assert.equal((await context._treasuryRetryAssignment()).ok,false,'A 400 after a lost response must retain the operation');
    assert.equal(storage.get(pendingKey),original);
    assert.equal((await context._treasuryRetryAssignment()).ok,false,'An invalid journal must not confirm the operation');
    assert.equal(storage.get(pendingKey),original);
    invalidRead=false;
    assert.equal((await context._treasuryRetryAssignment()).ok,false,'A partial read cannot confirm a multi-event operation');
    assert.equal(storage.get(pendingKey),original);
    partialRead=false;
    assert.equal((await context._treasuryRetryAssignment()).ok,true);
    assert.equal(storage.has(pendingKey),false);
    requests.forEach(request=>assert.deepEqual(request,requests[0],'Every retry keeps the original identifiers and data'));
    assert.equal(rows.length,3,'Previously committed assignments are not duplicated');
    assert.equal(storage.get('legacy-financial-queue'),'do-not-touch');

    const oldMemory={key:JSON.stringify(['assign',opening,'2026-12-01',1]),
      events:opening.map((id,index)=>({id:'old-memory-event-0000'+index,action:'assign',openingId:id,cycleStart:'2026-12-01',cycleNumber:1}))};
    context.TREASURY_LEDGER_STATE.assignmentPending=oldMemory;
    let restored;
    context.sheetsProxy=async(action,sid,range,input,extra)=>{restored=extra.events;return {ok:false,status:409};};
    assert.equal((await context._treasurySetOpeningCycle(opening,'assign')).ok,false);
    assert.deepEqual(JSON.parse(JSON.stringify(restored)),oldMemory.events,'An older in-memory assignment keeps its identifiers');
    assert.deepEqual(JSON.parse(storage.get(pendingKey)).events,oldMemory.events,'An older in-memory assignment is made durable before retry');
    storage.delete(pendingKey);
    context.TREASURY_LEDGER_STATE.assignmentPending=null;

    let locked=false,release,secondRan=false;
    context.navigator={locks:{request:async(name,options,work)=>{
      if(locked) return work(null);
      locked=true;
      try { return await work({name}); } finally { locked=false; }
    }}};
    const active=context._treasuryWithLock('assignment',()=>{
      context.TREASURY_LEDGER_STATE.busy=true;
      return new Promise(resolve=>{release=resolve;});
    });
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal((await context._treasuryWithLock('savings',()=>{secondRan=true;})).ok,false);
    assert.equal(secondRan,false,'Assignments and savings share a cross-tab exclusion lock');
    assert.equal(context.TREASURY_LEDGER_STATE.busy,true,'A competing tab cannot clear an active operation’s busy state');
    release({ok:true});
    await active;
    context.TREASURY_LEDGER_STATE.busy=false;

    let sent=false;
    context.localStorage.setItem=()=>{throw new Error('Stockage indisponible');};
    context.sheetsProxy=async()=>{sent=true;return {ok:true};};
    assert.equal((await context._treasurySetOpeningCycle(opening,'assign')).ok,false);
    assert.equal(sent,false,'Storage failure must prevent sending');
    context.localStorage.setItem=()=>{};
    assert.equal((await context._treasurySetOpeningCycle(opening,'assign')).ok,false);
    assert.equal(sent,false,'A silently dropped storage write must prevent sending');
    context.localStorage.setItem=(key,value)=>storage.set(key,value);
    storage.set(pendingKey,'{broken');
    assert.equal((await context._treasurySetOpeningCycle(opening,'assign')).ok,false);
    assert.equal(storage.get(pendingKey),'{broken','Malformed local operations are never overwritten');
    assert.equal(sent,false);
  } finally { keys.forEach(key=>{context[key]=saved[key];}); }
}

async function checkTreasuryCycleLoading() {
  const keys=['S','SID','CYCLE','fmt','todayISO','BoanTreasuryLedger','TREASURY_LEDGER_STATE','r','sheetsProxy','_readCommercialHistory','localStorage'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    let confirmed=false;
    const storage=new Map();
    const rows=[['allocation-test-000001','allocation','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','2026-12','food',100000,'Budget']];
    Object.assign(context,{
      S:{user:'rga',sessionToken:'fixture'},SID:{fondateur:'F'},CYCLE:{dateDebut:'2026-12-01',numCycle:1},
      fmt:value=>String(Math.round(Number(value)||0)),todayISO:()=> '2026-12-18',
      BoanTreasuryLedger:treasuryLedger,r:()=>{},
      TREASURY_LEDGER_STATE:{loaded:false,loading:false,busy:false,error:'',warning:'',events:[],assignments:[],savings:[],month:''},
      localStorage:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
      sheetsProxy:async(action,sid,range,input,extra)=>{
        if(action==='readTreasuryAssignments') return {ok:true,values:[['ID','Action','ID ouverture','Début cycle','Numéro cycle','Saisi le']]};
        if(action==='readCycleOpening') return {ok:true,openings:[]};
        if(action==='readCycleTreasury') return {ok:true,events:[]};
        if(action==='readTreasury') return {ok:true,values:rows};
        if(action==='appendTreasuryEvents') {
          const event=extra.events[0];
          rows.push([event.id,event.kind,event.date,'2026-12-18T12:00:00.000Z','rga',event.month,event.category,event.amount,event.label]);
        }
        return {ok:true};
      },
      _readCommercialHistory:async()=>confirmed
        ?{confirmed:true,rows:[['18/12/2026','B01','','','',50000,'','','CASH','','','2026-12-01#1']]}
        :{confirmed:false,rows:null,error:'Ventes indisponibles'}
    });
    const pendingAssignment={key:'uncertain',events:[]};
    context.TREASURY_LEDGER_STATE.assignmentPending=pendingAssignment;
    await context._loadTreasuryLedger(true);
    const state=context.TREASURY_LEDGER_STATE;
    assert.equal(state.loaded,true,'The budget remains usable when sales are unavailable');
    assert.equal(state.assignmentPending,pendingAssignment,'Refreshing a ledger must not discard an uncertain assignment');
    assert.equal(state.salesConfirmed,false);
    assert.match(state.salesError,/Ventes indisponibles/);
    assert.match(context._treasuryDashboardCard(),/Ventes indisponibles/);
    confirmed=true;
    await context._loadTreasuryLedger(true);
    assert.equal(context._treasuryCycleBalance(state.events,state.salesRows,'2026-12-01','2026-12-18',[]).balance,50000);
    await context._treasuryAppend({id:'expense-test-00000001',kind:'expense',date:'2026-12-18',
      month:'2026-12',category:'food',amount:12000,label:'Aliment'});
    assert.equal(context._treasuryCycleBalance(state.events,state.salesRows,'2026-12-01','2026-12-18',[]).balance,38000,
      'A confirmed new expense immediately changes the cycle balance');
    assert.match(context._treasuryDashboardCard(),/38000 FCFA/,'Dashboard updates with the confirmed expense');
    let rendered=context._treasuryRender();
    assert.match(rendered,/Dépenses enregistrées · cycle<\/div><div[^>]*>12000 FCFA/);
    assert.match(rendered,/Ventes encaissées − dépenses du cycle[\s\S]*?38000 FCFA/);
    context.sheetsProxy=async(action)=>action==='readTreasury'?{ok:false,error:'Journal indisponible'}:{ok:true};
    await context._loadTreasuryLedger(true);
    rendered=context._treasuryRender();
    assert.match(rendered,/Journal indisponible/);
    assert.doesNotMatch(rendered,/Dépenses enregistrées|38000 FCFA|0 FCFA/,
      'A failed read must not display stale or invented totals');
    let resolveRead;
    context.sheetsProxy=(action)=>action==='readTreasury'?new Promise(resolve=>{resolveRead=resolve;}):Promise.resolve(action==='readTreasuryAssignments'?{ok:true,values:[['ID','Action','ID ouverture','Début cycle','Numéro cycle','Saisi le']]}:action==='readCycleOpening'?{ok:true,openings:[]}:action==='readCycleTreasury'?{ok:true,events:[]}:{ok:true});
    const loading=context._loadTreasuryLedger(true);
    await Promise.resolve();
    rendered=context._treasuryRender();
    assert.match(rendered,/Chargement du journal financier/);
    assert.doesNotMatch(rendered,/Dépenses enregistrées|38000 FCFA|0 FCFA/,
      'The totals are not confirmed during refresh');
    resolveRead({ok:true,values:[
      ['allocation-test-000001','allocation','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','2026-12','food',100000,'Budget'],
      ['expense-other-00000001','expense','2026-12-18','2026-12-18T12:00:00.000Z','rga','2026-12','food',20000,'Aliment']
    ]});
    await loading;
    rendered=context._treasuryRender();
    assert.match(rendered,/Dépenses enregistrées · cycle<\/div><div[^>]*>20000 FCFA/);
    assert.match(rendered,/Ventes encaissées − dépenses du cycle[\s\S]*?30000 FCFA/,
      'Refreshing reads expenses recorded on another device');
    state.cycleOpenings=[{date:'2026-12-01',number:1,available:500,
      envelopes:{salaries:0,security:0,food:100,veterinary:0,wifi:0,utilities:0,transport:0}}];
    state.events.push({id:'cycle-expense-00000001',kind:'expense',date:'2026-12-18',enteredAt:'2026-12-18T12:00:00.000Z',
      role:'rga',month:'2026-12',category:'food',amount:120,label:'Aliment réel',reason:'',linkedId:'',cycle:'2026-12-01#1'});
    rendered=context._treasuryRender();
    assert.match(rendered,/Solde disponible déclaré : 500 FCFA/);
    assert.match(rendered,/Non affecté : 400 FCFA/);
    assert.match(rendered,/sans addition aux anciens mouvements/);
    assert.match(rendered,/Dépenses enregistrées · cycle<\/div><div[^>]*>120 FCFA/,
      'A new cycle must ignore legacy test expenses in the same month');
    assert.match(rendered,/Ventes encaissées − dépenses du cycle[\s\S]*?49880 FCFA/);
    let remoteEvent=null,attempts=0;
    context.sheetsProxy=async(action,sid,range,input,extra)=>{
      if(action==='appendCycleTreasuryEvents') {
        attempts++;
        const sent=extra.events[0];
        assert.equal(sent.cycle,'2026-12-01#1');
        if(!remoteEvent) {
          remoteEvent={...sent,enteredAt:'2026-12-18T12:00:00.000Z',role:'rga',reason:'',linkedId:''};
          throw new Error('Réponse perdue');
        }
        assert.equal(sent.id,remoteEvent.id);
        return {ok:true,duplicate:true};
      }
      if(action==='readCycleTreasury') return {ok:true,events:[state.events.find(event=>event.cycle),remoteEvent]};
      throw new Error('Action inattendue '+action);
    };
    const newExpense={id:'cycle-expense-retry-001',kind:'expense',date:'2026-12-18',
      month:'2026-12',category:'food',amount:30,label:'Nouvel aliment'};
    assert.equal((await context._treasuryAppend(newExpense)).ok,false);
    assert.equal((await context._treasuryRetryPending()).ok,true);
    assert.equal(attempts,2,'A lost acknowledgement retries the same cycle operation');
    assert.equal(state.events.filter(event=>event.id===newExpense.id).length,1);
    assert.equal(context._treasuryCycleExpenses(state.events,'2026-12-01','2026-12-18',[],1),150);
  } finally { keys.forEach(key=>{context[key]=saved[key];}); }
}

async function checkTreasurySavingsUI() {
  const keys=['S','SID','ONLINE','localStorage','navigator','todayISO','BoanTreasuryLedger','TREASURY_LEDGER_STATE','document','r','sheetsProxy','fetch','MOCK','fmt'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const fields={
    'treasury-savings-kind':{value:'consume'},
    'treasury-savings-category':{value:'next_cycle'},
    'treasury-savings-amount':{value:'50000'},
    'treasury-savings-label':{value:'Paiement'}
  };
  const opening=['savings-opening-00000001','opening','2026-12-01','2026-12-01T12:00:00.000Z','fondateur','next_cycle',200000,'Initial'];
  let rows=[opening],calls=[],appendAttempts=0,failRead=true;
  const storage=new Map([['legacy-financial-queue','do-not-touch']]);
  try {
    Object.assign(context,{
      S:{user:'fondateur',sessionToken:'fixture'},SID:{fondateur:'F'},ONLINE:true,todayISO:()=> '2026-12-18',
      BoanTreasuryLedger:treasuryLedger,fmt:value=>String(Math.round(Number(value)||0)),
      localStorage:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
      navigator:{locks:{request:async(name,options,work)=>work({name})}},
      MOCK:{treso:250000,tresoSource:'sim'},
      TREASURY_LEDGER_STATE:{loaded:true,busy:false,error:'',warning:'',events:[],assignments:[],savings:treasuryLedger.savingsFromRows(rows),month:'2026-12',openSection:'savings',salesConfirmed:true,salesRows:[]},
      document:{getElementById:id=>fields[id]},
      r:()=>{},
      sheetsProxy:async(action,sid,range,input)=>{
        calls.push({action,input});
        if(action==='appendFounderSavings'){
          if(!rows.some(row=>row[0]===input.id)) rows.push([input.id,input.kind,input.date,'2026-12-18T12:00:00.000Z','fondateur',input.category,input.amount,input.label]);
          appendAttempts++;
          if(appendAttempts===1) throw new Error('Réponse perdue après écriture');
          if(appendAttempts===2) return {ok:false,status:409,error:'Conflit'};
          return {ok:true};
        }
        if(failRead){failRead=false;return {ok:false,error:'Lecture indisponible'};}
        return {ok:true,values:rows};
      }
    });
    let state=context.TREASURY_LEDGER_STATE;
    let result=await context._treasurySavingsAction();
    assert.equal(result.ok,false,'An unconfirmed reread must not report success');
    assert.match(state.error,/Réponse perdue/);
    assert.match(context._treasuryRender(),/role="alert"[^>]*>Réponse perdue/,'The error is visible beside the form');
    assert.equal(state.savingsDraft.amount,'50000','The failed form retains its input');
    const pendingKey=context._treasuryDurableKey('savings'),original=storage.get(pendingKey);
    state=context.TREASURY_LEDGER_STATE={...state,loaded:false,busy:false,savingsPending:null};
    assert.match(context._treasuryRender(),/Mouvement d’épargne à vérifier/,'The saved movement is visible after reload');
    state.loaded=true;
    fields['treasury-savings-amount'].value='40000';
    assert.equal((await context._treasurySavingsAction()).ok,false,'An uncertain write cannot be replaced with a different movement');
    assert.equal(state.savingsDraft.amount,'50000','The original uncertain submission is restored for retry');
    assert.equal(calls.length,1);
    fields['treasury-savings-amount'].value='50000';
    result=await context._treasuryRetrySavings();
    assert.equal(result.ok,false,'A 409 after a lost response must not erase the pending operation');
    assert.equal(storage.get(pendingKey),original);
    result=await context._treasuryRetrySavings();
    assert.equal(result.ok,false,'A failed reread does not confirm the movement');
    assert.equal(storage.get(pendingKey),original);
    rows[1][6]=49999;
    result=await context._treasuryRetrySavings();
    assert.equal(result.ok,false,'Matching id with conflicting data is not a confirmation');
    assert.equal(storage.get(pendingKey),original);
    rows[1][6]=50000;
    result=await context._treasuryRetrySavings();
    assert.equal(result.ok,true);
    calls.filter(call=>call.action==='appendFounderSavings').forEach(call=>
      assert.deepEqual(call.input,calls[0].input,'Retry keeps the original identifier and all movement data'));
    assert.equal(rows.length,2,'Retry must not duplicate a previously written movement');
    assert.equal(storage.has(pendingKey),false);
    assert.equal(storage.get('legacy-financial-queue'),'do-not-touch');
    assert.equal(treasuryLedger.savingsBalances(state.savings).next_cycle.balance,150000);
    assert.match(context._treasuryRender(),/Mouvement enregistré et solde actualisé/);
    assert.match(context._treasuryRender(),/Ventes encaissées − dépenses du cycle/);
    assert.doesNotMatch(context._treasuryRender(),/Départ à zéro · ventes cash/,'The balance card does not show the long explanation');

    const oldMemory={id:'old-savings-memory-00001',kind:'consume',date:'2026-12-17',category:'next_cycle',amount:50000,label:'Paiement'};
    state.savingsPending=oldMemory;
    let restored;
    context.sheetsProxy=async(action,sid,range,input)=>{restored=input;return {ok:false,status:409};};
    assert.equal((await context._treasurySavingsAction()).ok,false);
    assert.deepEqual(JSON.parse(JSON.stringify(restored)),oldMemory,'An older in-memory savings movement keeps its identifier');
    assert.deepEqual(JSON.parse(storage.get(pendingKey)).input,oldMemory,'An older in-memory movement is made durable before retry');
    storage.delete(pendingKey);
    state.savingsPending=null;

    fields['treasury-savings-amount'].value='300000';
    context.sheetsProxy=async()=>({ok:false,status:409,error:'Solde d’épargne insuffisant'});
    result=await context._treasurySavingsAction();
    assert.equal(result.ok,false);
    assert.ok(state.savingsPending,'A rejection does not establish that an earlier attempt failed');
    assert.ok(storage.has(pendingKey),'A rejected movement is preserved until confirmed');
    assert.equal(state.savingsDraft.amount,'300000');
    assert.match(context._treasuryRender(),/Solde d’épargne insuffisant/);
    const rejected=storage.get(pendingKey);
    context.sheetsProxy=async()=>({ok:false,status:400,error:'Requête refusée'});
    assert.equal((await context._treasuryRetrySavings()).ok,false);
    assert.equal(storage.get(pendingKey),rejected,'A 400 never deletes a previously uncertain request');
    state.busy=true;
    assert.equal((await context._treasurySavingsAction()).ok,false,'A second click cannot start an additional write');
    state.busy=false;
    let finish;
    context.sheetsProxy=()=>new Promise(resolve=>{finish=resolve;});
    const session=context.S;
    const switching=context._treasuryRetrySavings();
    await new Promise(resolve=>setImmediate(resolve));
    context.S={user:'fondateur',sessionToken:'other'};
    context.SID.fondateur='OTHER';
    const otherKey=context._treasuryDurableKey('savings');
    storage.set(otherKey,'another-operation');
    context.TREASURY_LEDGER_STATE={loaded:false,busy:false,error:''};
    finish({ok:true});
    assert.equal((await switching).ok,false);
    assert.equal(storage.get(pendingKey),rejected,'Changing session cannot clear the original request');
    assert.equal(storage.get(otherKey),'another-operation','Changing session cannot clear another workbook');
    context.S=session;context.SID.fondateur='F';state.busy=false;context.TREASURY_LEDGER_STATE=state;
    let sentWithoutLock=false;
    context.navigator={};
    context.sheetsProxy=async()=>{sentWithoutLock=true;return {ok:true};};
    assert.equal((await context._treasuryRetrySavings()).ok,false);
    assert.equal(sentWithoutLock,false,'Browsers without cross-tab locks must fail closed');
    assert.equal(storage.get(pendingKey),rejected);
    context.S={sessionToken:'fixture'};
    context.fetch=async()=>({status:409,json:async()=>({error:'Solde insuffisant'})});
    const proxyResult=await actualSheetsProxy('appendFounderSavings','F','Epargne_Fondateur!A:I',{});
    assert.equal(proxyResult.status,409,'Explicit server rejections remain distinguishable from uncertain network failures');
    const cycleResult=await actualSheetsProxy('appendCycleTreasuryEvents','F','Tresorerie_Operations!A:L',null,{events:[]});
    assert.equal(cycleResult.status,409,'A rejected cycle budget operation is not mistaken for an uncertain write');
  } finally {
    keys.forEach(key=>{context[key]=saved[key];});
  }
}

async function checkFinancialLock() {
  let owner=null,releaseOperation;
  const store={
    reserve:async function(key,record){
      if(owner) return {state:'conflict'};
      owner=JSON.stringify(record);
      return {state:'reserved',value:owner};
    },
    release:async function(key,value){
      if(owner!==value) return false;
      owner=null;
      return true;
    }
  };
  let started;
  const startedPromise=new Promise(resolve=>{started=resolve;});
  const gate=new Promise(resolve=>{releaseOperation=resolve;});
  const first=runLocked({store,key:'treasury',record:{eventId:'first'},ttlSeconds:60},async function(){
    started();
    await gate;
    return {ok:true};
  });
  await startedPromise;
  let secondRan=false;
  const second=await runLocked({store,key:'treasury',record:{eventId:'second'},ttlSeconds:60},async function(){
    secondRan=true;
    return {ok:true};
  });
  assert.equal(second.ok,false,'A second financial write cannot enter while the first holds the lock');
  assert.equal(second.status,409);
  assert.equal(secondRan,false);
  releaseOperation();
  assert.deepEqual(await first,{ok:true});
  assert.equal(owner,null,'The distributed lock is released after the operation');
  const releaseFailure=await runLocked({store:{reserve:async()=>({state:'reserved',value:'held'}),release:async()=>false},
    key:'treasury',record:{eventId:'release-failure'}},async()=>({ok:true}));
  assert.equal(releaseFailure.ok,true);
  assert.match(releaseFailure.warning,/verrou expirera/,'A confirmed write with a stuck lease is surfaced as a warning');
  const unavailable=await runLocked({store:{reserve:async()=>{throw new Error('unavailable');},release:async()=>true},
    key:'treasury',record:{eventId:'unavailable'}},async()=>({ok:true}));
  assert.equal(unavailable.ok,false);
  assert.equal(unavailable.status,503,'An unavailable lock fails closed without writing');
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
  const sidebar=vm.createContext({
    LIVE:{loaded:true,pesees:[],_prixConfirmed:false,prixHistory:[]},
    CYCLE:{dateDebut:'2026-10-01',peseeFreq:30},
    normalizeCycleDate:context.normalizeCycleDate,
    _peseeDateValue:context._peseeDateValue,
    _gmqSummary:context._gmqSummary,
    _dashboardDaysSince:()=>0,
    _sidebarPeseeStatus:context._sidebarPeseeStatus,
    todayISO:()=> '2026-10-27',
    _treasuryCycleSnapshot:()=>({error:'Journal indisponible'}),
    _treasuryMoney:value=>value+' FCFA',
    _escHtml:value=>String(value).replace(/</g,'&lt;')
  });
  for(const name of ['_sidebarGmq','_sidebarFinanceRows','_sidebarWeighing','_sidebarMarketPrice']) {
    const start=html.indexOf('function '+name+'(');
    let source='',script;
    for(const line of html.slice(start).split('\n')) {
      source+=line+'\n';
      try { script=new vm.Script(source); break; } catch {}
    }
    assert.ok(script,name+' must parse');
    script.runInContext(sidebar);
  }
  assert.equal(sidebar._sidebarGmq(),'—');
  sidebar.LIVE.pesees=[{date:'01/10/2026',gmqDays:10,gain:0}];
  assert.equal(sidebar._sidebarGmq(),'0 kg/j','A measured zero gain is not missing');
  sidebar.LIVE.pesees=[{date:'30/09/2026',gmqDays:10,gain:5}];
  assert.equal(sidebar._sidebarGmq(),'—','A previous-cycle gain is excluded');
  assert.match(sidebar._sidebarFinanceRows(),/Journal indisponible/);
  sidebar._treasuryCycleSnapshot=()=>({value:{sales:0,expenses:0,balance:0}});
  assert.match(sidebar._sidebarFinanceRows(),/0 FCFA/,'A confirmed zero remains visible');
  assert.equal(sidebar._sidebarWeighing(),'il y a 0j ✓','A weighing today is not treated as missing');
  sidebar.LIVE.prixHistory=[{date:'01/12/2025',moy:900,foi:'A'},{date:'01/01/2026',moy:1000,foi:'B'}];
  assert.equal(sidebar._sidebarMarketPrice(),null,'Unconfirmed prices are not presented as current');
  sidebar.LIVE._prixConfirmed=true;
  assert.equal(sidebar._sidebarMarketPrice().price,1000,'The latest price survives a cycle change');
  Object.assign(sidebar,{
    S:{user:'fondateur'},SB:{tab:'today'},USERS:{fondateur:{name:'Direction'},rga:{name:'RGA — Gestion Admin'},commerciale:{name:'Commerciale'}},
    document:{body:{classList:{contains:()=>false}}},calcSemaine:()=>1,_sbAnimClass:()=>'',ONLINE:true,LIGHT_MODE:false,
    HISTORY:[],MOCK:{betes:0},today:()=> '27/10/2026',_nowDakar:()=>({year:2026,month:10,day:27}),
    _feedActiveHeads:()=>sidebar.MOCK.betes,_dashboardGmqStatus:()=>({available:false}),_pendingDeathIdsForHerd:()=>[],
    _sopCurrentStatus:()=>null,_sopStatusLabel:()=> 'À vérifier',bilanDejaFaitCetteSemaine:()=>false,
    calcStockLocal:()=>0,_hasStockData:()=>false,_sidebarStockStatus:()=> 'inconnu',
    _getVenteCnaasPendingTasks:()=>[],fmt:value=>String(value),isoToFr:context.isoToFr,
    _findContactByType:()=>null,_rgaQuickContactsHtml:()=>'<div>Contacts rapides simulés</div>'
  });
  const sidebarStart=html.indexOf('function buildSidebar(){');
  const sidebarEnd=html.indexOf('function animateCounters()',sidebarStart);
  new vm.Script(context._themeToggleButton.toString()).runInContext(sidebar);
  new vm.Script(html.slice(sidebarStart,sidebarEnd)).runInContext(sidebar);
  const founder=sidebar.buildSidebar();
  assert.match(founder, /class="manager-theme-toggle" aria-label="Passer au thème clair"/);
  sidebar.LIGHT_MODE=true;
  assert.match(sidebar.buildSidebar(), /class="manager-theme-toggle" aria-label="Passer au thème sombre"/);
  sidebar.LIGHT_MODE=false;
  for(const sub of ['fiche','sop','bilan','stock']) {
    assert.ok(founder.includes('onclick="chTab(\'saisie\');chSub(\''+sub+'\');closeSB()"'),
      'Founder shortcut '+sub+' must be a valid HTML attribute');
  }
  sidebar.SB.tab='cycle';
  assert.doesNotMatch(sidebar.buildSidebar(),/1.?450.?000|ROI projeté/,'Cycle view must not invent capital or ROI');
  sidebar.S.user='rga'; sidebar.SB.tab='today'; sidebar.LIVE._salesError='non confirmé';
  assert.match(sidebar.buildSidebar(),/Ventes CNAAS[\s\S]*à vérifier/,'Unconfirmed CNAAS status is not shown as clear');
  assert.match(sidebar.buildSidebar(),/Contacts rapides simulés/,'The RGA can reach quick contacts from the sidebar');
  assert.doesNotMatch(sidebar.buildSidebar(),/>Semaine<\/button>|>Mois<\/button>/,'RGA does not offer duplicated periods');
  sidebar.S.user='commerciale'; sidebar.SB.tab='today';
  assert.match(sidebar.buildSidebar(),/Prix ratio/);
  assert.doesNotMatch(sidebar.buildSidebar(),/Commission estimée/);
  assert.doesNotMatch(sidebar.buildSidebar(),/Contacts rapides simulés/,'Other roles do not get the RGA control');
  Object.assign(sidebar,{
    S:{user:'gerant'},SB:{tab:'month'},USERS:{...sidebar.USERS,gerant:{name:'Gérant'}},
    CYCLE:{dateDebut:'2026-10-01',nbBetes:3,dureeMois:8,gmqCible:1,gmqWarn:0.8,peseeFreq:30},
    LIVE:{loaded:true,beteIds:['A','B','C'],deceased:['C'],sold:[],incidents:[],
      pesees:[{id:'A',date:'05/10/2026',gmqDays:10,gain:10,gmq:1},{id:'B',date:'30/09/2026',gmqDays:10,gain:10,gmq:1},
        {id:'C',date:'07/10/2026',gmqDays:10,gain:10,gmq:1}]},
    MOCK:{betes:2,gmq:1},HISTORY:[],STOCK_MVTS:[],_feedActiveHeads:()=>2,_feedPlanForDate:()=>({totalPerHead:0.5}),
    calcStockLocal:()=>0,_hasStockData:()=>false,_stockScoreContribution:()=>0,_dashboardGmqContribution:()=>25,
    _dashboardGmqStatus:()=>({available:true,cyclePesees:sidebar.LIVE.pesees}),_gmqLabel:()=> 'GMQ moyen',_pendingDeathIdsForHerd:()=>[]
  });
  const monthly=sidebar.buildSidebar();
  assert.match(monthly,/Pesées ce mois<\/span><span class="sb-val kval-warn">1 \/ 2 bêtes/,
    'Monthly weighing counts only current-cycle readings for active animals and shares the effective herd denominator');
  assert.match(monthly,/Non pesées : B/,'The monthly sidebar names an active animal without a current-cycle weighing');
  const quick=vm.createContext({S:{user:'rga'},LIVE:{loaded:true,source:'live',_readWarnings:[],contactsRefs:[
    {type:'VETERINAIRE',actif:'OUI',name:'Dr <Test>',tel1:'invalide',tel2:'77 123 45 67'},
    {type:'CNAAS',actif:'NON',tel1:'77 111 22 33'},
    {type:'GENDARMERIE',actif:'OUI',tel1:'17'}
  ]}});
  for (const name of ['_escHtml','_parcoursPhone','_parseContactTs','_rgaDialNumber','_rgaQuickContactsHtml','_openRgaContactSettings']) {
    new vm.Script(context[name].toString()).runInContext(quick);
  }
  const quickHtml=quick._rgaQuickContactsHtml();
  assert.match(quickHtml,/href="tel:\+221771234567"/,'Use a valid secondary phone when the primary is invalid');
  assert.match(quickHtml,/href="tel:17"/,'Configured short emergency numbers remain dialable');
  assert.match(quickHtml,/Dr &lt;Test&gt;/,'Contact names are escaped');
  assert.doesNotMatch(quickHtml,/221771112233/,'Inactive contacts must not be callable');
  assert.match(quickHtml,/CNAAS<small>Numéro indisponible/);
  assert.equal(quick._rgaDialNumber('javascript:17'),'');
  assert.equal(quick._rgaDialNumber('+33 1 23 45 67 89'),'+33123456789');
  const navigation=[];
  quick.chTab=value=>navigation.push(value);quick.chSub=value=>navigation.push(value);quick.closeSB=()=>navigation.push('close');
  quick._openRgaContactSettings();
  assert.deepEqual(navigation,['livrables','contacts','close']);
  quick.LIVE._readWarnings=['Contacts_Refs!A4:N500'];
  assert.match(quick._rgaQuickContactsHtml(),/vérifie qu’ils sont à jour/,'Cached contacts must be identified');
  quick.S.user='fondateur';
  assert.equal(quick._rgaQuickContactsHtml(),'','Quick call data is restricted to the RGA view');
  quick._openRgaContactSettings();
  assert.equal(navigation.length,3,'Other roles cannot use the RGA quick navigation');
  const cards=vm.createContext({
    S:{user:'rga',sub:'contacts'},LIVE:{},_isContactEditable:()=>true,_ensureContactDraft:()=>({tel1:'77 123 45 67'}),
    _findContactByType:type=>type==='VETERINAIRE'?{name:'Dr Test',actif:'OUI'}:null,
    _isContactSectionOpen:type=>type==='VETERINAIRE',_contactReferenceLabel:()=> 'Référence',
    _contactTypeLabel:type=>type,_escHtml:quick._escHtml,_commercialHistoryNotice:()=> ''
  });
  new vm.Script(context._subtabIcon.toString()).runInContext(cards);
  new vm.Script(context.viewLiv.toString()).runInContext(cards);
  const cardsHtml=cards.viewLiv();
  assert.match(cardsHtml,/aria-expanded="true" aria-controls="contact-section-VETERINAIRE"/);
  assert.match(cardsHtml,/id="contact-section-CNAAS" class="contact-body" hidden/);
  assert.match(cardsHtml,/<label for="contact-VETERINAIRE-tel1">Téléphone principal<\/label>/);
  assert.match(cardsHtml,/id="contact-VETERINAIRE-tel1" type="tel"[^>]*value="77 123 45 67"/);
  assert.match(cardsHtml,/_saveContactType\('VETERINAIRE'\)/);
  assert.equal(context._weighingBannerText(999,0,7),'','A new cycle does not show a fictitious 999-day delay');
  assert.equal(context._weighingBannerText(999,7,7),'','The first weighing is not overdue on its due day');
  assert.match(context._weighingBannerText(999,8,7),/Aucune pesée enregistrée/);
  assert.equal(context._weighingBannerText(999,null,7),'','An unknown cycle start cannot prove a delay');
  assert.match(context._weighingBannerText(8,20,7),/Dernière pesée il y a 8 jours/);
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

function checkKpiFinalProjection() {
  const kpi=vm.createContext({
    S:{user:'fondateur',sub:'kpi'},
    CYCLE:{dateDebut:'2026-01-01',dureeMois:3,nbBetes:3,poidsDepart:270,poidsCible:400,gmqCible:1,objectifPrix:2000,commission:2,
      betes:[{id:'A',poidsEntree:270},{id:'B',poidsEntree:250},{id:'C',poidsEntree:260}]},
    LIVE:{loaded:true,beteIds:['A','B'],sold:['C'],deceased:[],prix:[],
      ventes:[{id:'C',total:640000,poids:320}],
      pesees:[{id:'A',date:'11/01/2026',poids:300,gain:20,gmqDays:10}]},
    MOCK:{betes:2,gmq:2,treso:800000},
    todayISO:()=> '2026-01-21',
    _pendingDeathIdsForHerd:()=>[],
    _feedActiveHeads:()=>kpi.MOCK.betes,
    _dashboardGmqStatus:()=>({available:!!(kpi.LIVE.loaded&&(kpi.LIVE.pesees||[]).some(p=>(parseFloat(p.gmqDays)||0)>0&&isFinite(parseFloat(p.gain))))}),
    calcStockLocal:()=>2,
    calcSemaine:()=>4,
    _gmqLabel:()=> 'GMQ moyen',
    _calcDepSim:()=>({total:1500000,manualFeedUnpricedKg:0}),
    _commercialHistoryNotice:()=> '',
    fmt:value=>String(Math.round(Number(value)))
  });
  for (const name of ['normalizeCycleDate','_gmqSummary','_kpiFinalProjection','_kpiRevenueProjection','_subtabIcon','viewLiv']) {
    const start=html.indexOf('function '+name+'(');
    assert.ok(start>=0,name+' must exist');
    let source='';
    for (const line of html.slice(start).split('\n')) {
      source+=line+'\n';
      try { new vm.Script(source).runInContext(kpi); break; } catch {}
    }
  }
  const projected=kpi._kpiFinalProjection(kpi.CYCLE,kpi.LIVE,2,'2026-01-21',[]);
  assert.equal(projected.daysRemaining,70,'Remaining duration uses actual days, not the current numbered week');
  assert.equal(projected.currentWeight,305,'Latest weighing and individual entry weights anchor the current estimate');
  assert.equal(projected.finalWeight,445);
  assert.equal(projected.activeGain,370);
  const rendered=kpi.viewLiv();
  assert.match(rendered,/class="livrable-view livrable-view-kpi"/,'KPI content shares the livrable design wrapper');
  assert.match(rendered,/class="livrable-section-head"/,'KPI header uses the shared livrable section heading');
  assert.match(rendered,/200% de l.obj\./,'The label shows the actual percentage rather than the bar limit');
  assert.match(rendered,/~445 kg\/bête/);
  assert.match(rendered,/2420000 FCFA/,'Revenue includes the recorded sale exactly once');
  assert.match(rendered,/2400000 FCFA/,'The objective retains the full initial herd');
  assert.match(rendered,/3601 F\/kg/,'Cost per kilogram uses projected charges, commission and all gains');
  assert.match(rendered,/290533 FCFA/,'Margin uses projected costs rather than capital and divides by sold plus active animals');
  assert.match(rendered,/70 jours restants/);
  kpi.CYCLE.commission=0;
  assert.match(kpi.viewLiv(),/306667 FCFA/,'An explicit zero commission is respected');
  kpi.CYCLE.commission=2;
  const withoutInitial={...kpi.CYCLE,poidsDepart:0,betes:[{id:'A',poidsEntree:0}]};
  const measuredWithoutInitial=kpi._kpiFinalProjection(withoutInitial,kpi.LIVE,1,'2026-01-21',[]);
  assert.equal(measuredWithoutInitial.finalWeight,460,'A known weighing still permits a revenue projection without an entry weight');
  assert.equal(measuredWithoutInitial.activeGain,null,'Weight gain remains unknown without the entry weight');
  const stable=kpi._kpiFinalProjection(kpi.CYCLE,{...kpi.LIVE,pesees:[{id:'A',date:'11/01/2026',poids:270,gain:0,gmqDays:10}]},2,'2026-01-21',[]);
  assert.equal(stable.gmq,0,'A measured zero GMQ is not confused with missing data');
  assert.equal(stable.finalWeight,260);
  kpi.LIVE.pesees=[];
  assert.match(kpi.viewLiv(),/Projection indisponible/,'Missing weight intervals cannot produce a fabricated projection');
  kpi.LIVE.pesees=[{id:'A',date:'11/01/2026',poids:250,gain:-20,gmqDays:10}];
  const declining=kpi._kpiFinalProjection(kpi.CYCLE,kpi.LIVE,2,'2026-01-21',[]);
  assert.equal(declining.gmq,-2,'Measured weight loss is not replaced with a positive default');
  assert.equal(declining.finalWeight,80);
  kpi.LIVE.pesees=[{id:'A',date:'11/01/2026',poids:300,gain:20,gmqDays:10}];
  kpi.LIVE._salesError='Ventes indisponibles';
  assert.match(kpi.viewLiv(),/Projection indisponible/,'Unconfirmed sales cannot produce a complete revenue projection');
  delete kpi.LIVE._salesError;
  kpi.LIVE.ventes.push({...kpi.LIVE.ventes[0]});
  assert.match(kpi.viewLiv(),/Projection indisponible/,'Duplicate sale rows cannot double-count revenue');
  kpi.LIVE.ventes=[];
  assert.match(kpi.viewLiv(),/Projection indisponible/,'A sold animal without its recorded revenue prevents a complete projection');
  kpi.MOCK.betes=0;
  kpi.LIVE.sold=['A','B','C'];
  kpi.LIVE.ventes=[{id:'A',total:100000,poids:300},{id:'B',total:200000,poids:300},{id:'C',total:300000,poids:320}];
  kpi.LIVE.pesees=[];
  const soldOut=kpi.viewLiv();
  assert.match(soldOut,/Aucune bête active/);
  assert.match(soldOut,/600000 FCFA/,'A fully sold herd retains its actual total without requiring a GMQ');
  const overdue=kpi._kpiFinalProjection(kpi.CYCLE,{...kpi.LIVE,pesees:[{id:'A',date:'11/01/2026',poids:300,gain:20,gmqDays:10}],sold:['C']},2,'2026-05-01',[]);
  assert.equal(overdue.daysRemaining,0);
  assert.equal(overdue.overdue,true);
  Object.assign(kpi,{SID:{fondateur:'test'},LIGHT_MODE:false,isoToFr:context.isoToFr,TREASURY_LEDGER_STATE:{loaded:true}});
  kpi.S.sub='cycles';
  kpi.LIVE._histCycles=[];
  const cycleView=kpi.viewLiv();
  assert.match(cycleView,/class="livrable-view livrable-view-cycles"/,'Other livrable subtabs retain the same content wrapper');
  assert.match(cycleView,/>0\/3<\/div><div[^>]*>Bêtes actives/,'A fully sold herd remains zero in cycle history');
  kpi.LIVE.loaded=false;
  assert.match(kpi.viewLiv(),/>—\/3<\/div><div[^>]*>Bêtes actives/,'Unloaded head count is not presented as confirmed');
  kpi.STOCK_MVTS=[];
  kpi.S.sub='betes';
  const animalView=kpi.viewLiv();
  assert.match(animalView,/class="livrable-section-head"/,'Bêtes header uses the shared livrable section heading');
  assert.match(animalView,/<button type="button" class="livrable-animal-tab on" aria-pressed="true"/,
    'Animal selection uses a keyboard-accessible, visually consistent control');
  kpi.S.sub='incidents';
  kpi.LIVE.loaded=true;
  kpi.LIVE.incidents=[];
  const incidentView=kpi.viewLiv();
  assert.match(incidentView,/class="livrable-view livrable-view-incidents"/);
  assert.match(incidentView,/class="livrable-section-head"/,'Incidents header uses the shared livrable section heading');
  assert.match(incidentView,/class="livrable-live-badge"/,'Incidents use the shared live-status badge');
}

checkKpiFinalProjection();

function checkCommercialDecisionViews() {
  const commercial=vm.createContext({
    S:{user:'commerciale',sub:'reco'},
    CYCLE:{dateDebut:'2026-01-01',dureeMois:3,nbBetes:2,poidsDepart:270,poidsVenteMin:330,
      betes:[{id:'A',poidsEntree:270},{id:'B',poidsEntree:270}]},
    LIVE:{loaded:true,beteIds:['A','B'],sold:['B'],deceased:[],_prixConfirmed:true,
      prixHistory:[
        {date:'01/01/2026',foi:'Thiès',moy:1900},
        {date:'12/01/2026',foi:'Dakar',moy:3000},
        {date:'10/01/2026',foi:'Thiès',moy:2000},
        {date:'22/01/2026',foi:'Thiès',moy:9000},
        {date:'31/02/2026',foi:'Thiès',moy:8000}
      ],
      pesees:[{id:'A',date:'15/01/2026',poids:310,gain:0,gmqDays:10},
        {id:'B',date:'20/01/2026',poids:500},{id:'A',date:'10/01/2026',poids:290}]},
    todayISO:()=> '2026-01-21',
    _pendingDeathIdsForHerd:()=>[],
    _sopActiveBeteIds:()=>['A'],
    _initMarketFormDates:()=>{},
    _commercialHistoryNotice:()=> '',
    fmt:value=>String(Math.round(Number(value)))
  });
  for (const name of ['normalizeCycleDate','isoToFr','_escHtml','_gmqSummary','_kpiFinalProjection',
    '_validCalendarDay','_commercialMarketObservations','_commercialMarketSummary','_commercialMarketCard',
    '_commercialRecommendations','_subtabIcon','viewMarche']) {
    const start=html.indexOf('function '+name+'(');
    assert.ok(start>=0,name+' must exist');
    let source='';
    for (const line of html.slice(start).split('\n')) {
      source+=line+'\n';
      try { new vm.Script(source).runInContext(commercial); break; } catch {}
    }
  }
  let summary=commercial._commercialMarketSummary();
  assert.equal(summary.latest.market,'Dakar','The most recent dated observation is used, not a future or malformed one');
  assert.equal(summary.previous,null,'Observations from different markets cannot imply a trend');
  let rendered=commercial.viewMarche();
  assert.match(rendered,/Dernière pesée : <strong>310 kg<\/strong>/,'The latest actual weighing is used even if rows are unordered');
  assert.doesNotMatch(rendered,/500 kg|VENDRE MAINTENANT|Bénéfice estimé/);
  commercial.LIVE.prixHistory.push({date:'20/01/2026',foi:'Thiès',moy:2100});
  summary=commercial._commercialMarketSummary();
  assert.equal(summary.previous.price,2000,'A comparable prior observation uses the same market and price category');
  commercial.LIVE._prixConfirmed=false;
  assert.equal(commercial._commercialMarketSummary(),null);
  assert.match(commercial.viewMarche(),/non confirmé ou indisponible/);
  commercial.LIVE._prixConfirmed=true;
  commercial.S.sub='comm';
  rendered=commercial.viewMarche();
  assert.match(rendered,/Bêtes actives identifiées<\/span><span[^>]*>1 têtes/);
  assert.match(rendered,/GMQ observé<\/span><span[^>]*>0 kg\/j/,'Measured zero GMQ is not replaced with one');
  assert.match(rendered,/70 jours/);
  assert.doesNotMatch(rendered,/vente rentable|Seuil de rentabilité/);
  commercial._sopActiveBeteIds=()=>[];
  rendered=commercial.viewMarche();
  assert.match(rendered,/Bêtes actives identifiées<\/span><span[^>]*>0 têtes/,'Zero active animals never becomes a demo herd');
  commercial.LIVE.loaded=false;
  assert.match(commercial.viewMarche(),/Bêtes actives identifiées<\/span><span[^>]*>Indisponible/);
}
checkCommercialDecisionViews();

async function checkMarketObservationLoading() {
  const market=vm.createContext({
    S:{user:'fondateur'},SID:{fondateur:'F'},CYCLE:{dateDebut:'2026-01-01'},
    LIVE:{},_lastPrixLoad:0,lsSet:()=>{},r:()=>{},setStatusMsg:()=>{},
    sheetsProxy:async()=>({ok:true,values:[
      ['21/01/2026','',1800,1900,2000],
      ['31/02/2026','Thiès',1800,1900,2000],
      ['20/01/2026','Dakar',1800,1900,2000]
    ]})
  });
  for (const name of ['normalizeCycleDate','isoToFr','_validCalendarDay','_marketCyclePrices','loadPrix']) {
    const start=html.indexOf('function '+name+'(');
    assert.ok(start>=0,name+' must exist');
    let source='';
    for (const line of html.slice(start).split('\n')) {
      source+=line+'\n';
      try { new vm.Script(source).runInContext(market); break; } catch {}
    }
  }
  assert.equal((await market.loadPrix(true)).ok,true);
  assert.equal(market.LIVE._prixInvalid,2,'Invalid dates and missing markets are reported rather than invented');
  assert.equal(market.LIVE.prixHistory.length,1);
  assert.equal(market.LIVE.prixHistory[0].foi,'Dakar');
}

function checkSopViewStates() {
  const sop=vm.createContext({
    S:{user:'fondateur',sub:'protocole',fs:{sopStep:-1}},
    CYCLE:{dateDebut:'2026-01-01',betes:[{id:'A'}]},
    LIVE:{loaded:true,beteIds:['A'],deceased:[],sold:[]},
    HISTORY:[],
    todayISO:()=> '2026-03-01',_nowDakar:()=>({year:2026,month:3,day:1}),
    _pendingDeathIdsForHerd:()=>[],
    _getSopProtocol:()=>[{id:'event',j:1,type:'sante',label:'Soin <test>',note:'À confirmer',ico:'+'}],
    _sopDoneBeteIds:()=>[],
    formProgress:()=>'',countFilled:()=>0,calBadge:()=>'',_sopCurrentStatus:()=>null,
    _sopStatusLabel:()=>'',fl:()=>'',yn:()=>'',msgHtml:()=>'',r:()=>{}
  });
  for (const name of ['normalizeCycleDate','parseISO','_escHtml','_sopActiveBeteIds','_subtabIcon','getSaisieSubtabs','_parcoursArchiveHtml','viewSaisie','_sopValider']) {
    const start=html.indexOf('function '+name+'(');
    assert.ok(start>=0,name+' must exist');
    let source='';
    for (const line of html.slice(start).split('\n')) {
      source+=line+'\n';
      try { new vm.Script(source).runInContext(sop); break; } catch {}
    }
  }
  let rendered=sop.viewSaisie();
  assert.match(rendered,/Soin &lt;test&gt;/);
  assert.match(rendered,/Enregistrer l’acte effectué en retard \(58 j\)/);
  assert.doesNotMatch(rendered,/class="al al-o">Calendrier indicatif/);
  assert.match(rendered,/<details class="weighing-details"[^>]*><summary>Informations sur le protocole<\/summary>/);
  assert.doesNotMatch(rendered,/ne comptera pas|Délai expiré/);
  sop._sopValider(0,'event');
  assert.equal(sop.S._sopInlineId,'event','A late completed act can be recorded');
  assert.equal(sop.S._sopInlineData.res,'','A cure is never invented');
  sop._sopValider(0,'stale-id');
  assert.match(sop.S.msg,/protocole a changé/);
  sop.CYCLE.betes=[];sop.LIVE.beteIds=[];sop.CYCLE.nbBetes=4;
  assert.match(sop.viewSaisie(),/Aucune bête active identifiée/,'A count alone cannot invent animal IDs');
  sop.S.sub='sop';sop.S.fs={sopStep:4,sopStepId:'deleted'};
  rendered=sop.viewSaisie();
  assert.equal(sop.S.fs.sopStep,-1,'A deleted selected step cannot crash the checklist');
  assert.match(sop.S.msg,/protocole a changé/);
  Object.assign(sop,{
    MOCK:{betes:2,gmq:0},calcSemaine:()=>3,calcStockLocal:()=>2,_hasStockData:()=>true,_feedActiveHeads:()=>2,
    _feedStockSource:()=>[],_feedStockStatus:()=>({heads:2,unknownTypes:['Ripas'],limit:null}),
    _feedNextPurchaseText:context._feedNextPurchaseText,
    _stockCoverageStatus:context._stockCoverageStatus,_dashboardGmqStatus:()=>({available:false}),
    fl:(label,field)=>label+field,today:()=> '01/03/2026',
    navigator:{share:data=>{sop.shared=data.text;return Promise.resolve();}}
  });
  sop.S={user:'fondateur',sub:'bilan',fb:{sem:'',nb:'',nou:'',stk:'',inc:'',poi:'',msg:''}};
  sop.LIVE.pesees=[];
  rendered=sop.viewSaisie();
  assert.match(rendered,/Stock alim\. \(semaines\)/,'Founder can open the balance form and edit stock');
  const share=rendered.match(/onclick="(\(function\(\)\{[^"]+\}\)\(\))"[^>]*>Partager le bilan/);
  assert.ok(share,'The balance share action is present');
  new vm.Script(share[1]).runInContext(sop);
  assert.match(sop.shared,/GMQ : Indisponible/,'The balance share action runs and does not invent a GMQ');
  sop._dashboardGmqStatus=()=>({available:true});
  new vm.Script(share[1]).runInContext(sop);
  assert.match(sop.shared,/GMQ : 0 kg\/j/,'A measured zero GMQ remains shareable');
  sop.S={user:'gerant',sub:'bilan',fb:{sem:'',nb:'',nou:'',stk:'9',inc:'',poi:'',msg:''}};
  rendered=sop.viewSaisie();
  assert.match(rendered,/Stock estimé \(lecture seule\) : 2 sem\./,'Manager sees estimated stock read-only');
  assert.doesNotMatch(rendered,/Stock alim\. \(semaines\)/);
  sop._hasStockData=()=>false;
  assert.match(sop.viewSaisie(),/Couverture indisponible/,'Manager sees an explicit warning when stock is unknown');
}
checkSopViewStates();

function checkDashboardStockSummary() {
  assert.equal(context._stockScoreContribution(null,true),0,'Unknown coverage earns no stock score');
  assert.equal(context._stockScoreContribution(4,true),30);
  assert.equal(context._stockScoreContribution(2,true),15);
  assert.equal(context._stockScoreContribution(1,true),5);
  assert.equal(context._stockScoreContribution(4,false),0,'Missing stock data earns no stock score');
  assert.equal(context._dashboardGmqContribution(false,0,1),25,'No GMQ data contributes the same neutral score on all surfaces');
  assert.equal(context._dashboardGmqContribution(true,0,1),0,'A measured zero GMQ is not treated as missing');
  assert.equal(context._dashboardGmqContribution(true,1,1),50);
  context._stockPageType='';
  context.todayISO=()=> '2026-10-27';
  context.CYCLE={stockLines:[]};
  context.STOCK_MVTS=[];
  context._feedMovementSummary=()=>({ajouts:{Ripas:20,'Maïs pilé':30}});
  context._feedPlanForDate=()=>({perHead:{Ripas:2,'Maïs pilé':1}});
  const summary=context._dashboardStockSummary({heads:3,items:[
    {type:'Ripas',kg:94,consumed:6,received:20,inventoryKg:100,inventoryDate:'2026-10-27',days:15,runout:'2026-11-12',inPlan:true},
    {type:'Maïs pilé',kg:47,consumed:3,received:30,inventoryKg:50,inventoryDate:'2026-10-27',days:15,runout:'2026-11-12',inPlan:true}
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
  const panel=context._dashboardStockPanel({heads:3,items:[
    {type:'Ripas',kg:94.2,consumed:6.5,inventoryKg:100.5,inventoryDate:'2026-10-27',days:15,inPlan:true},
    {type:'<Son>',kg:25.7,consumed:0,inventoryKg:null,inventoryDate:null,days:null,inPlan:false}
  ]});
  assert.match(panel,/Stock restant<\/span><strong>119.9 kg/);
  assert.match(panel,/Prévu par jour<\/span><strong>6 kg\/j/);
  assert.match(panel,/Consommé<\/span><strong>6.5 kg/);
  assert.match(panel,/Ration actuelle · 15 j/);
  assert.match(panel,/100.5 kg · 27\/10\/2026/);
  assert.match(panel,/depuis inventaire/);
  assert.match(panel,/Hors ration/);
  assert.match(panel,/&lt;Son&gt;/);
  assert.doesNotMatch(panel,/<Son>/);
  assert.equal((panel.match(/class="stock-page-dot"/g)||[]).length,2,'Each food has a navigation dot');
  assert.match(panel,/aria-label="Afficher &lt;Son&gt; \(2 sur 2\)"/);
  assert.equal((panel.match(/aria-current="true"/g)||[]).length,1);
  context._stockPageType='<Son>';
  const selected=context._dashboardStockPanel({heads:3,items:[
    {type:'Ripas',kg:94.2,consumed:6.5,inventoryKg:100.5,inventoryDate:'2026-10-27',days:15,inPlan:true},
    {type:'<Son>',kg:25.7,consumed:0,inventoryKg:null,inventoryDate:null,days:null,inPlan:false}
  ]});
  assert.match(selected,/aria-label="Afficher &lt;Son&gt; \(2 sur 2\)" aria-controls="stock-overview-list" aria-current="true"/);
  assert.match(context._dashboardStockPanel({heads:0,items:[]}),/Aucun aliment à afficher/);
  const noHeads=context._dashboardStockPanel({heads:0,items:[
    {type:'Ripas',kg:10,consumed:0,inventoryKg:null,inventoryDate:null,days:null,inPlan:false,planned:true}
  ]});
  assert.match(noHeads,/Ration actuelle · Indisponible/);
  assert.doesNotMatch(noHeads,/Hors ration/,'A planned feed is not off-ration merely because there are no active heads');
  const missingSource=context._dashboardStockPanel({heads:3,items:[
    {type:'Ripas',kg:12,consumed:6,inventoryKg:null,inventoryDate:null,days:2,inPlan:true,stockKnown:true},
    {type:'Maïs pilé',kg:0,consumed:3,inventoryKg:null,inventoryDate:null,days:null,inPlan:true,stockKnown:false}
  ]});
  assert.match(missingSource,/Stock restant<\/span><strong>Indisponible/);
  assert.match(missingSource,/stock à renseigner/);
  assert.match(missingSource,/Ration actuelle · Indisponible/);
  const horizon=context._dashboardStockPanel({heads:3,items:[
    {type:'Ripas',kg:3000,consumed:0,inventoryKg:null,inventoryDate:null,days:365,inPlan:true}
  ]});
  assert.match(horizon,/Ration actuelle · 500 j/,'Current-rate coverage is not capped at the simulation horizon');
  assert.match(horizon,/Prévision selon le plan : ≥ 365 j/,'The one-year simulation horizon is a lower bound');
  const single=context._dashboardStockPanel({heads:3,items:[
    {type:'Ripas',kg:74,consumed:6,inventoryKg:null,inventoryDate:null,days:15,inPlan:true}
  ]});
  assert.doesNotMatch(single,/stock-page-dot/,'A single item needs no pagination');
  assert.doesNotMatch(single,/stock-overview-totals/,'A single ingredient does not repeat identical totals');
  const dots=[0,1].map(()=>({current:false,setAttribute(){this.current=true;},removeAttribute(){this.current=false;}}));
  const slides=['Ripas','Maïs pilé'].map(type=>({getAttribute:()=>type}));
  const list={isConnected:true,clientWidth:300,scrollLeft:300,children:slides,style:{},
    parentElement:{querySelectorAll:()=>dots},scrollTo(options){this.scrollLeft=options.left;}};
  context._stockPageSync(list);
  assert.equal(context._stockPageType,'Maïs pilé');
  assert.deepEqual(dots.map(dot=>dot.current),[false,true]);
  list.scrollLeft=0;
  const previousDocument=context.document;
  context.document={querySelector:()=>list};
  context._stockPageRestore();
  assert.equal(list.scrollLeft,300,'The selected food survives a dashboard rerender');
  context._stockPageGo({closest:()=>({querySelector:()=>list})},0);
  assert.equal(list.scrollLeft,0,'A dot moves to its corresponding food');
  context._stockPageSync(list);
  assert.equal(context._stockPageType,'Ripas');
  context.document=previousDocument;
}

async function checkKpiPdfUsesDashboardStockRows() {
  const drawn=[];
  const doc={
    internal:{getNumberOfPages:()=>1},
    setFillColor:()=>{},rect:()=>{},roundedRect:()=>{},setTextColor:()=>{},setFontSize:()=>{},setFont:()=>{},
    splitTextToSize:value=>[value],
    text:value=>drawn.push(String(value)),addPage:()=>{},setPage:()=>{},save:()=>{}
  };
  const status={heads:3,weeks:5,limit:{days:15},items:[
    {type:'Ripas',kg:94.2,consumed:6.5,received:20.4,inventoryKg:100.5,inventoryDate:'2026-10-27',days:15,runout:'2026-11-12',inPlan:true},
    {type:'Ruminant',kg:25.7,consumed:5.2,received:30.8,inventoryKg:null,inventoryDate:null,days:null,runout:null,inPlan:false}
  ]};
  context.CYCLE={dateDebut:'2026-10-01',numCycle:7,nbBetes:3,betes:[],race:'Gobra',foirail:'Thies',poidsDepart:270,dureeMois:8,capital:1000000,objectifPrix:2000,gmqCible:1,gmqWarn:0.8,tauxMortMax:3,commission:2,stockLines:[{type:'Ruminant',kg:30.9}]};
  context.MOCK={betes:3,gmq:1.1,treso:800000};
  context.LIVE={loaded:true,pesees:[],sold:[],deceased:[]};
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
  context.S={msg:'',user:'fondateur'};
  context.HISTORY=[{type:'fiche',date:'27/10/2026',time:'09:00',label:'Saisie du jour'}];
  context._treasuryCycleSnapshot=()=>({value:{balance:123456}});
  context._pendingDeathIdsForHerd=()=>[];
  context._kpiFinalProjection=()=>({daysRemaining:12,currentWeight:310,finalWeight:400});
  context.r=()=>{};
  context.window=context;
  context.jspdf={jsPDF:function(){return doc;}};

  const rows=context._dashboardStockSummary(status);
  assert.equal(rows[0].added,20.4);
  assert.equal(rows[1].added,30.8);
  context.exportKpiPDF();
  const pdfText=drawn.join(' | ');
  assert.ok(pdfText.includes('Synthèse du stock'));
  assert.ok(pdfText.includes('123456 FCFA'),'the PDF uses the dashboard cycle flow, not the legacy cash balance');
  assert.ok(!pdfText.includes('800000 FCFA'),'the legacy simulated treasury is not exported');
  assert.ok(pdfText.includes('Aucune pesée exploitable'),'missing GMQ is not reported as a real value');
  assert.ok(pdfText.includes('2400000 FCFA'),'the PDF includes the KPI revenue projection');
  assert.ok(pdfText.includes('Estimations indicatives, non garanties.'));
  assert.ok(pdfText.includes('prévision selon le plan : 15 j'),'PDF distinguishes the planned forecast from the current-rate duration');
  assert.ok(pdfText.includes('Saisie du jour'),'the KPI-page export retains recent activity');
  var kgLabel=value=>String(Math.round((Number(value)||0)*10)/10).replace(/\.0$/,'');
  rows.forEach(function(item){
    var coverage=context._dashboardStockCoverage(item).replace('≥','>=');
    var reference=item.inventoryDate
      ? '100.5 kg · '+context.isoToFr(item.inventoryDate)
      : item.reference==='Stock initial'?'30.9 kg':'Non renseignée';
    [item.type,kgLabel(item.remaining)+' kg',coverage,kgLabel(item.consumed)+' kg',kgLabel(item.perDay)+' kg/j',reference,'+'+kgLabel(item.added)+' kg']
      .forEach(function(value){assert.ok(pdfText.includes(value),'KPI PDF must include Dashboard stock value: '+value);});
  });
  var totalRemaining=rows.reduce(function(sum,item){return sum+(Number(item.remaining)||0);},0);
  var totalConsumed=rows.reduce(function(sum,item){return sum+(Number(item.consumed)||0);},0);
  var totalPerDay=rows.reduce(function(sum,item){return sum+(Number(item.perDay)||0);},0);
  var totalAdded=rows.reduce(function(sum,item){return sum+(Number(item.added)||0);},0);
  ['TOTAL',kgLabel(totalRemaining)+' kg',kgLabel(totalConsumed)+' kg',kgLabel(totalPerDay)+' kg/j','+'+kgLabel(totalAdded)+' kg']
    .forEach(function(value){assert.ok(pdfText.includes(value),'KPI PDF total must match Dashboard stock total: '+value);});
  drawn.length=0;
  context._treasuryCycleSnapshot=()=>({error:'Lecture des ventes non confirmée'});
  context.exportKpiPDF();
  assert.match(drawn.join(' | '),/Lecture des ventes non confirmée/,'an unavailable cycle flow remains explicitly unknown');
  assert.doesNotMatch(drawn.join(' | '),/800000 FCFA/);
  assert.equal(context._dashboardStockCoverage({inPlan:true,stockKnown:false,hasHeads:true,currentDays:null,perDay:4}),'Indisponible');
  assert.equal(context._dashboardStockCoverage({inPlan:true,stockKnown:true,hasHeads:true,currentDays:55,perDay:4}),'55 j');
  assert.equal(context._dashboardStockForecast({days:365}),'≥ 365 j');
  drawn.length=0;
  context.LIVE.loaded=false;
  context.CYCLE.nbBetes=0;
  status.limit=null;
  context.exportKpiPDF();
  const unavailableText=drawn.join(' | ');
  assert.match(unavailableText,/0 têtes/,'a zero initial herd is not replaced by a default');
  assert.match(unavailableText,/Couverture non calculable/);
  assert.doesNotMatch(unavailableText,/1\.1 kg\/j|800000 FCFA/,
    'unconfirmed GMQ and legacy cash are not presented as measured values');

  let page=1, pages=1;
  const boxes=[];
  doc.internal.getNumberOfPages=()=>pages;
  doc.addPage=()=>{page=++pages;};
  doc.setPage=n=>{page=n;};
  doc.roundedRect=(x,y,w,h)=>boxes.push({page,y,h});
  doc.splitTextToSize=value=>String(value).match(/.{1,30}/g)||[''];
  context.CYCLE.race='A'.repeat(5000);
  context.exportKpiPDF();
  assert.ok(pages>1,'long content is paginated');
  assert.ok(boxes.every(box=>box.y>=0&&box.y+box.h<=278),'PDF rows stay inside page bounds');

  let saved=0, shared=null;
  doc.save=()=>{saved++;};
  doc.output=()=> 'pdf';
  context.haptic=()=>{};
  context.confirm=()=>false;
  context.navigator={};
  context.exportPDF();
  assert.equal(saved,1,'the KPI-page button downloads the shared report when native sharing is unavailable');
  context.File=class File { constructor(parts,name,options) { this.name=name; this.type=options.type; } };
  context.navigator={canShare:()=>true,share:data=>{shared=data;return Promise.resolve();}};
  context.exportPDF();
  await Promise.resolve();
  assert.equal(saved,1,'native sharing does not also download the report');
  assert.equal(shared.files[0].name,'BOANR_KPI_2026-10-27.pdf');
  context.navigator.share=()=>Promise.reject(new Error('partage indisponible'));
  context.exportPDF();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(saved,2,'a rejected native share falls back to downloading');
}

function checkGerantKeepsAliments() {
  context.S={user:'gerant'};
  assert.ok(context.getSaisieSubtabs().some(function(tab){return tab[0]==='stock'&&tab[1]==='Ratio';}));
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
  listeners.touchend({touches:[],changedTouches:[{clientX:180,clientY:104}]});
  assert.equal(swipes.length,0,'Horizontal table scrolling must not swipe the app tab');
  const singleStock={overflowX:'auto',scrollWidth:400,clientWidth:400,parentElement:wrap,
    classList:{contains:name=>name==='stock-overview-list'}};
  listeners.touchstart({target:{parentElement:singleStock},touches:[{clientX:300,clientY:100}]});
  listeners.touchend({touches:[],changedTouches:[{clientX:180,clientY:104}]});
  assert.equal(swipes.length,0,'Swiping a single stock card must not change the app tab');
  listeners.touchstart({target:outside,touches:[{clientX:300,clientY:100}]});
  listeners.touchend({touches:[],changedTouches:[{clientX:180,clientY:104}]});
  assert.deepEqual(swipes,[{tab:'saisie',direction:'left'}],'Horizontal swipe outside a scroller must still change tabs');
  listeners.touchstart({target:outside,touches:[{clientX:300,clientY:100}]});
  listeners.touchstart({target:outside,touches:[{clientX:300,clientY:100},{clientX:250,clientY:100}]});
  listeners.touchend({touches:[{clientX:250,clientY:100}],changedTouches:[{clientX:100,clientY:100}]});
  assert.equal(swipes.length,1,'Pinching must not switch tabs');
  context.visualViewport={scale:2};
  listeners.touchstart({target:outside,touches:[{clientX:300,clientY:100}]});
  listeners.touchend({touches:[],changedTouches:[{clientX:100,clientY:100}]});
  assert.equal(swipes.length,1,'Panning a zoomed page must not switch tabs');
  delete context.visualViewport;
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
    projectionModule:require('../api/parcours-projection.cjs'),
    quarantineModule:require('../api/parcours-quarantine.cjs'),
    deathReportModule:deathReportModule,
    columnNumber:letters=>letters.split('').reduce((number,letter)=>number*26+letter.charCodeAt(0)-64,0)
  });
  new vm.Script(sheetsApi.slice(start,end)).runInContext(policy);
  const authorize=(role,sid,range,action,extra)=>policy.authorizeSheetsAccess({role:role},sid,range,action,extra||{});
  assert.equal(authorize('gerant','F','Contacts_Refs!A4:N500','readRgaContact').ok,true);
  assert.equal(authorize('fondateur','F','Contacts_Refs!A4:N500','readRgaContact').ok,true,
    'Founder using the manager view can still access the emergency contact');
  assert.equal(authorize('fondateur','F','Fiche_Quotidienne!A5:Z9999','ensureCycleFicheGrid').ok,true);
  assert.equal(authorize('fondateur','G','Fiche_Quotidienne!A5:Z9999','ensureCycleFicheGrid').ok,true,
    'Founder can prepare the operational fiche grid in both cycle workbooks');
  assert.equal(authorize('rga','F','Fiche_Quotidienne!A5:Z9999','ensureCycleFicheGrid').ok,false);
  assert.equal(authorize('fondateur','G','Fiche_Quotidienne!A4:Z9999','ensureCycleFicheGrid').ok,false);
  assert.equal(authorize('fondateur','C','Fiche_Quotidienne!A5:Z9999','ensureCycleFicheGrid').ok,false);
  assert.equal(authorize('gerant','G','Contacts_Refs!A4:N500','readRgaContact').ok,false);
  assert.equal(authorize('gerant','F','Contacts_Refs!A1:N500','readRgaContact').ok,false);
  assert.equal(authorize('commerciale','F','Contacts_Refs!A4:N500','readRgaContact').ok,false);
  const journalEntry=['fixture_event_123456789','2026-10-01#1','2026-10-02','brouillon','{"answers":{}}'];
  const quarantineEntry={kind:'parcours',id:journalEntry[0],cycle:journalEntry[1],payload:journalEntry};
  assert.equal(authorize('gerant','F','Quarantaine_Parcours!A:D','saveParcoursQuarantine',{values:quarantineEntry}).ok,true);
  const decisionId='decision_fixture_event_other_1234';
  const decisionEntry={kind:'decision',id:decisionId,cycle:journalEntry[1],payload:{
    id:decisionId,cycle:journalEntry[1],day:journalEntry[2],choix:'publiee',
    publiee:journalEntry,copie:['fixture_event_other_1234',...journalEntry.slice(1)]
  }};
  assert.equal(authorize('gerant','F','Quarantaine_Parcours!A:D','saveParcoursQuarantine',{values:decisionEntry}).ok,false);
  assert.equal(authorize('fondateur','F','Quarantaine_Parcours!A:D','saveParcoursQuarantine',{values:decisionEntry}).ok,true);
  assert.equal(authorize('rga','F','Quarantaine_Parcours!A:D','saveParcoursQuarantine',{values:quarantineEntry}).ok,false);
  assert.equal(authorize('gerant','G','Quarantaine_Parcours!A:D','saveParcoursQuarantine',{values:quarantineEntry}).ok,false);
  assert.equal(authorize('gerant','F','Quarantaine_Parcours!A:D','readParcoursQuarantine',{values:0}).ok,false);
  assert.equal(authorize('fondateur','F','Quarantaine_Parcours!A:D','readParcoursQuarantine',{values:0}).ok,true);
  assert.equal(authorize('fondateur','F','Quarantaine_Parcours!A1:D20','read').ok,false);
  assert.equal(authorize('fondateur','F','Quarantaine_Parcours!A1:D20','clear').ok,false);
  assert.equal(authorize('fondateur','F','','batchUpdateValues',{data:[{range:'Quarantaine_Parcours!A1',values:[['x']]}]}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:journalEntry}).ok,true);
  assert.equal(authorize('fondateur','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:journalEntry}).ok,true,
    'The Founder actor switch retains a Founder session when sending manager answers');
  assert.equal(authorize('fondateur','G','Parcours_Gerant!A:E','appendParcoursJournal',{values:journalEntry}).ok,false);
  assert.equal(authorize('rga','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:journalEntry}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:journalUnknown}).ok,true);
  const validCompletion=['fixture_event_complete_123','2026-10-01#1','2026-10-02','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:validCompletion}).ok,true);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[...validCompletion.slice(0,4),JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:2}})]}).ok,false,
    'Sheets authorization must refuse a reward whose points do not match its status');
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[...validCompletion.slice(0,4),JSON.stringify({answers:dailyAnswers,reward:{status:'complete_late',points:2}})]}).ok,true);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[journalUnknown[0],journalUnknown[1],journalUnknown[2],'incertain','{}']}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[journalUnknown[0],journalUnknown[1],journalUnknown[2],'incertain','{"answers":{},"unknownQuestion":"weighing"}']}).ok,false);
  assert.equal(authorize('gerant','G','Parcours_Gerant!A:E','appendParcoursJournal',{values:journalEntry}).ok,false);
  assert.equal(authorize('commerciale','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:journalEntry}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[...journalEntry.slice(0,4),'invalid']}).ok,false);
  assert.equal(authorize('fondateur','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[...journalEntry.slice(0,4),'invalid']}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[journalEntry[0],'2026-02-30#1','2026-03-01','brouillon','{}']}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[journalEntry[0],'0001-01-01#1','2026-03-01','brouillon','{}']}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A:E','appendParcoursJournal',{values:[journalEntry[0],'2026-10-01','2026-10-02','brouillon','{}']}).ok,false);
  assert.equal(authorize('gerant','F','Parcours_Gerant!A1:E50000','read').ok,true);
  assert.equal(authorize('rga','F','Parcours_Gerant!A1:E50000','read').ok,true);
  assert.equal(authorize('commerciale','F','Parcours_Gerant!A1:E50000','read').ok,false);
  assert.equal(authorize('fondateur','F','Parcours_Gerant!A1','write',{values:journalEntry}).ok,false);
  assert.equal(authorize('fondateur','F','Parcours_Gerant!A1:E50000','clear').ok,false);
  assert.equal(authorize('fondateur','F','','batchUpdateValues',{data:[{range:'Parcours_Gerant!A1',values:[journalEntry]}]}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4:H200','read').ok,true);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','13:30','SIM-B01','RÉELLE',290,'','','Simulation','2026-10-01']}).ok,true);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4:H200','write',{values:['bad range']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','','SIM-B01','RÉELLE',290,'','','','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','13:30','SIM-B01','RÉELLE',0,'','','','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','','SIM-B01','ESTIMÉE',290,'',120,'','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A4','write',{values:['09/11/2026','','SIM-B01','INCONNUE',290,150,120,'','2026-10-01']}).ok,false);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A1','write',{values:['Date','Heure','Bete ID','Type','Poids kg','TP cm','LC cm','Observation','Cycle debut']}).ok,true);
  assert.equal(authorize('gerant','F','Pesees_Suivi!A1','write',{values:['arbitrary header']}).ok,false);
  assert.equal(authorize('commerciale','F','Pesees_Suivi!A4:J500','read').ok,true,'Commerciale can read the typed weights needed for shared GMQ');
  for (const role of ['fondateur','gerant','rga','commerciale']) {
    for (const range of ['Pesees_Suivi!A4:I500','Pesees!A4:I200']) {
      const obsoleteRead=authorize(role,'F',range,'read');
      assert.equal(obsoleteRead.ok,false,'An old client cannot read weights without their cycle identity');
      assert.match(obsoleteRead.err,/ancienne.*actualise/i);
    }
  }
  assert.equal(authorize('commerciale','F','Pesees_Suivi!A4','append',{values:['09/11/2026','13:30','SIM-B01','ESTIMÉE',290,150,120,'Simulation','2026-10-01']}).ok,false);
  assert.equal(authorize('commerciale','F','Pesees_Suivi!A4','append',{values:['09/11/2026','13:30','SIM-B01','ESTIMÉE',290,150,120,'Simulation','2026-10-01']}).ok,false);
  assert.equal(authorize('fondateur','F','KPI_Mensuels!A4:K50','read').ok,true);
  assert.equal(authorize('rga','F','Tresorerie!A1:K10000','readTreasury').ok,true,'RGA can read only the dedicated operational treasury ledger');
  assert.equal(authorize('rga','F','Tresorerie!A:K','appendTreasuryEvents',{events:[{}]}).ok,true,'RGA can append through the validated expense action');
  assert.equal(authorize('rga','G','Tresorerie!A:K','appendTreasuryEvents',{events:[{}]}).ok,false,'RGA writes use the canonical Founder ledger only');
  assert.equal(authorize('gerant','F','Tresorerie!A1:K10000','readTreasury').ok,false,'Gérant cannot read financial records');
  assert.equal(authorize('rga','F','Epargne_Fondateur!A1:I10000','readFounderSavings').ok,false,'RGA cannot read founder savings');
  assert.equal(authorize('rga','F','Epargne_Fondateur!A:I','appendFounderSavings',{values:{}}).ok,false,'RGA cannot write founder savings');
  assert.equal(authorize('rga','F','Tresorerie!A2:K2','append',{values:['direct']}).ok,false,'Generic Sheets actions cannot bypass treasury validation');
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
  const eveningInventory=['01/10/2026','Ripas',0,'','','','INVENTAIRE_SOIR'];
  assert.equal(authorize('gerant','G','Stock_Nourriture!A:G','append',{values:eveningInventory}).ok,true);
  assert.equal(authorize('gerant','F','Stock_Nourriture!A:G','append',{values:eveningInventory}).ok,true);
  for (const invalid of [
    [...eveningInventory.slice(0,2),-1,...eveningInventory.slice(3)],
    [...eveningInventory.slice(0,2),'',...eveningInventory.slice(3)],
    ['31/02/2026',...eveningInventory.slice(1)],
    [...eveningInventory.slice(0,6),''],
    [...eveningInventory.slice(0,6),'INVENTAIRE'],
    [...eveningInventory.slice(0,3),500,'','','INVENTAIRE_SOIR']
  ]) assert.equal(authorize('gerant','F','Stock_Nourriture!A:G','append',{values:invalid}).ok,false);
  assert.equal(authorize('gerant','F','Stock_Nourriture!A5:G5','write',{values:eveningInventory}).ok,false,
    'The manager cannot overwrite an existing inventory row');
  assert.equal(authorize('gerant','G','Stock_Nourriture!A5','write',{values:['01/10/2026','Ruminant',5,18,'','NON','CONSOMMATION']}).ok,false,'Gérant cannot add, correct or consume stock');
  assert.equal(authorize('fondateur','F','Stock_Nourriture!A5','write',{values:['01/10/2026','Ruminant',5,18,'','NON','CONSOMMATION']}).ok,true,'Founder retains stock control');
  assert.equal(authorize('gerant','G','Stock_Nourriture!A1','write',{values:['overwrite header']}).ok,false);
  assert.equal(authorize('gerant','G','Stock_Nourriture!A5:G500','write',{values:['bad range']}).ok,false);
  assert.equal(authorize('gerant','G','Incidents!A5:G5','batchUpdateValues',{data:[{range:'Incidents!A5:G5',values:[['01/10/2026','SIM-B01','Fixture','1','','','OUI']]}]}).ok,true);
  assert.equal(authorize('gerant','G','Incidents!A1:G500','batchUpdateValues',{data:[{range:'Incidents!A1:G500',values:[['overwrite headers']]}]}).ok,false);
  const pendingDeath=['01/10/2026','SIM-B01','Décès à confirmer','3','Signalement','','NON'];
  const closedDeath=[...pendingDeath.slice(0,5),'Décès confirmé','OUI'];
  const healthCare=['01/10/2026','SIM-B01','Toux','Soin','','En cours','NON','','','',''];
  const confirmedDeath=[...healthCare.slice(0,6),'OUI','','','',''];
  for (const sid of ['F','G']) {
    assert.equal(authorize('gerant',sid,'Incidents!A5:G5','write',{values:pendingDeath}).ok,true);
    assert.equal(authorize('gerant',sid,'Incidents!A5:G5','write',{values:closedDeath}).ok,false);
    assert.equal(authorize('gerant',sid,'Sante_Mortalite!A5:K5','write',{values:healthCare}).ok,true);
    assert.equal(authorize('gerant',sid,'Sante_Mortalite!A5:K5','write',{values:confirmedDeath}).ok,false);
    assert.equal(authorize('gerant',sid,'Sante_Mortalite!A5:K5','batchUpdateValues',
      {data:[{range:'Sante_Mortalite!A5:K5',values:[confirmedDeath]}]}).ok,false);
    assert.equal(authorize('rga',sid,'Sante_Mortalite!A5:K5','write',{values:confirmedDeath}).ok,true);
  }
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4','write',
    {values:['01/10/2026','DECES','','','','','','',1,'','APPELER FONDATEUR']}).ok,false);
  const dailyFiche=['02/10/2026','4','OUI','OUI','OUI','NON',''];
  assert.equal(authorize('gerant','G','Fiche_Quotidienne!A5:G5','write',{values:dailyFiche}).ok,true,
    'Gérant writes daily data below the row-4 header');
  assert.equal(authorize('gerant','G','Fiche_Quotidienne!A4:G4','write',{values:dailyFiche}).ok,false,
    'Gérant cannot overwrite the row-4 header');
  const sopRow=['01/10/2026','OUI','NON','OUI'];
  assert.equal(authorize('gerant','G','SOP_Check!A4:D4','write',{values:sopRow}).ok,true,'Gérant can write the reduced SOP checklist');
  assert.equal(authorize('gerant','G','SOP_Check!A4:H4','write',{values:sopRow}).ok,false,'SOP writes cannot extend beyond the remaining four columns');
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4','write',{values:['01/10/2026','','',40,'','','','','','','']}).ok,false,'Gérant cannot write a stock KPI');
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4','write',{values:['01/10/2026','','','','','','',9999999,'','','']}).ok,false,'Gérant cannot inject treasury into KPI_Mensuels');
  assert.equal(authorize('gerant','F','KPI_Mensuels!A4','write',{values:['01/10/2026','VENTE_SIM-B01','1','','','','',9999999,'','','Vente']}).ok,false,'Gérant cannot inject a sale/treasury KPI row');
  assert.equal(authorize('gerant','F','KPI_Hebdo!A4','write',{values:['S5','3','','','','OUI','','NON','','SEMAINE OK']}).ok,true,'Gérant may append a weekly operational KPI without editing stock');
  assert.equal(authorize('gerant','F','KPI_Hebdo!A4','write',{values:['S5','3','4','','','OUI','','NON','','SEMAINE OK']}).ok,false,'Gérant cannot edit weekly stock values');
  assert.equal(authorize('gerant','G','Hebdomadaire!A4:H4','append',{values:[['Semaine 5','3','OUI','','NON','270','SEMAINE OK','']]}).ok,true,'Gérant may submit a weekly report with read-only stock blank');
  assert.equal(authorize('gerant','G','Hebdomadaire!A4:H4','append',{values:[['Semaine 5','3','OUI','2.1','NON','270','SEMAINE OK','']]}).ok,false,'Gérant cannot submit a changed stock quantity');
  assert.equal(authorize('fondateur','F','Stock_Nourriture!A5:G500','clear').ok,true);
  assert.equal(authorize('rga','F','SOP_Protocol!A5:G55','clear').ok,false);
  assert.equal(authorize('rga','F','SOP_Protocol!A5:G55','syncSopProjection').ok,true);
  assert.equal(authorize('rga','G','SOP_Protocol!A5:G55','syncSopProjection').ok,false);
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
    ['01/10/2026','SIM-B01','Secret symptom','Secret treatment',50000,'Secret result','OUI','BCS','muqueuse','SOP label','SOP ID','2026-10-01#1']
  ])));
  assert.deepEqual(commercialHealth,[['01/10/2026','SIM-B01','','','','','OUI','','','','','2026-10-01#1']]);
  const commercialTypedWeight=JSON.parse(JSON.stringify(policy.projectReadValues('commerciale','Pesees_Suivi',[
    ['09/11/2026','','SIM-B01','ESTIMÉE',290,150,120,'Private observation','2026-10-01','2026-10-01#1']
  ])));
  assert.deepEqual(commercialTypedWeight,[['09/11/2026','','SIM-B01','ESTIMÉE',290,'','','','2026-10-01','2026-10-01#1']],'Commerciale GMQ projection omits private details but retains the cycle identity');
  const gerantSales=JSON.parse(JSON.stringify(policy.projectReadValues('gerant','Ventes_Betes',[
    ['01/10/2026','SIM-B01','Gobra',390,2100,819000,'Buyer name','+221700000000']
  ])));
  assert.deepEqual(gerantSales,[['01/10/2026','SIM-B01']]);
}

async function checkCycleFicheGridHelper() {
  const start=sheetsApi.indexOf('function ensureCycleFicheGrid(');
  const end=sheetsApi.indexOf('async function ensureConfigCycleSheet(',start);
  assert.ok(start>=0&&end>start,'Cycle fiche grid helper must exist');
  const calls=[];
  const context=vm.createContext({
    encodeURIComponent:encodeURIComponent,
    fetch:async function(url,options){
      calls.push({url:url,options:options});
      if(calls.length===1) {
        return {
          ok:true,
          json:async function(){
            return {sheets:[{properties:{sheetId:42,title:'Fiche_Quotidienne',gridProperties:{rowCount:1000,columnCount:7}}}]};
          }
        };
      }
      return {ok:true,json:async function(){return {};}};
    }
  });
  new vm.Script(sheetsApi.slice(start,end)).runInContext(context);
  const result=await context.ensureCycleFicheGrid('fiche-grid-test',{Authorization:'Bearer test'});
  assert.equal(result.ok,true);
  assert.equal(result.changed,true);
  assert.equal(calls.length,2,'A short grid must be extended with one Sheets batchUpdate');
  const body=JSON.parse(calls[1].options.body);
  assert.deepEqual(JSON.parse(JSON.stringify(body.requests)),[{
    updateSheetProperties:{
      properties:{sheetId:42,gridProperties:{columnCount:26,rowCount:9999}},
      fields:'gridProperties.columnCount,gridProperties.rowCount'
    }
  }]);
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
  const crypto=require('node:crypto');
  const keyPair=crypto.generateKeyPairSync('rsa',{modulusLength:2048,
    privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const cycle=Array(19).fill('');cycle[0]='01/10/2026';cycle[18]='1';
  const sales=[
    ['16/12/2026','SIM-B01','Bovin','300','1000','300000','Acheteur vérifié','','CASH','DIRECT',''],
    ['17/12/2026','SIM-B02','Bovin','280','900','252000','Second acheteur','','CASH','DIRECT',''],
    ['18/12/2026','SIM-B03','Bovin','260','800','208000','Troisième acheteur','','CASH','DIRECT',''],
    ['19/12/2026','SIM-B04','Bovin','260','800','208000','Quatrième acheteur','','CASH','DIRECT',''],
    ['20/12/2026','SIM-B05','Bovin','260','800','208000','Cinquième acheteur','','CASH','DIRECT',''],
    ['30/09/2026','OLD-B01','Bovin','260','800','208000','Ancien acheteur','','CASH','DIRECT','']
  ];
  sales.slice(0,5).forEach(row=>row.push('2026-10-01#1'));
  const redis=new Map(),expires=new Map(),sent=[];
  let now=0;
  let sendBehavior='success';
  let malformedSalesColumnResponse=false;
  const source=notifyApi.replace(/^import .*;\r?\n/gm,'')
    .replace(/import \{[\s\S]*?\} from '\.\/\_notify\.js';\r?\n/,'')
    .replace('export default async function handler','async function notifyHandler')
    +'\nglobalThis.notifyHandler=notifyHandler;';
  const context=vm.createContext({
    Buffer:Buffer,
    createHash:crypto.createHash,
    createHmac:crypto.createHmac,
    createSign:crypto.createSign,
    timingSafeEqual:crypto.timingSafeEqual,
    idempotencyModule:{createIdempotencyStore:createIdempotencyStore},
    commercialHistory:require('../api/commercial-history.cjs'),
    projectionModule:require('../api/parcours-projection.cjs'),
    process:{env:{SESSION_SECRET:secret,SA_PRIVATE_KEY:keyPair.privateKey,SA_CLIENT_EMAIL:'fixture@example.invalid',
      SID_FONDATEUR:'SIM_F',UPSTASH_REDIS_REST_URL:'https://redis.example.invalid',
      UPSTASH_REDIS_REST_TOKEN:'fixture-token'}},
    fetch:async function(url,options) {
      if (url==='https://oauth2.googleapis.com/token') {
        return {ok:true,json:async()=>({access_token:'fixture-google-token',expires_in:3600})};
      }
      if (url.indexOf('sheets.googleapis.com')>=0) {
        if (url.indexOf('/values/Ventes_Betes!L1:L3')>=0) return {ok:true,json:async()=>({
          range:'Ventes_Betes!L1:L3',values:malformedSalesColumnResponse?{}:[]
        })};
        return {ok:true,json:async()=>({values:url.indexOf('/values/Ventes_Betes!')>=0?sales:[cycle]})};
      }
      if (url.indexOf('redis.example.invalid')>=0) {
        const command=JSON.parse(options.body),key=command[1];
        const expireKey=target=>{
          if (expires.has(target)&&expires.get(target)<=now) {redis.delete(target);expires.delete(target);}
        };
        if (command[0]==='SET') {
          expireKey(key);
          if (command.indexOf('NX')>=0&&redis.has(key)) return {ok:true,json:async()=>({result:null})};
          redis.set(key,command[2]);
          const index=command.indexOf('EX');
          if (index>=0) expires.set(key,now+Number(command[index+1])*1000);
          else expires.delete(key);
          return {ok:true,json:async()=>({result:'OK'})};
        }
        if (command[0]==='GET') {expireKey(key);return {ok:true,json:async()=>({result:redis.get(key)||null})};}
        if (command[0]==='EVAL') {
          const target=command[3];
          expireKey(target);
          const matches=redis.get(target)===command[4];
          if (matches) {
            if (command[1].indexOf("'DEL'")>=0) redis.delete(target);
            else redis.set(target,command[5]);
            expires.delete(target);
          }
          return {ok:true,json:async()=>({result:matches?1:0})};
        }
      }
      throw new Error('Unexpected notification request: '+url);
    },
    isSendGridConfigured:()=>true,
    resolveNotificationRecipients:()=>['fixture@example.invalid'],
    sendSendGridMail:async(message)=>{
      sent.push(message);
      const behavior=sendBehavior;sendBehavior='success';
      if (behavior==='failure') return {ok:false,providerStatus:400};
      if (behavior==='server-error') return {ok:false,providerStatus:500};
      if (behavior==='timeout') return {ok:false,providerStatus:408};
      if (behavior==='uncertain') throw new Error('Simulated timeout');
      return {ok:true,providerStatus:202};
    }
  });
  installSecurityHelpers(context);
  new vm.Script(source).runInContext(context);
  async function call(role,eventType='vente_bete',saleOverrides={}) {
    const payload=JSON.stringify({login:role,role,exp:Date.now()+3600000});
    const token=Buffer.from(payload).toString('base64')+'.'+require('node:crypto').createHmac('sha256',secret).update(payload).digest('hex');
    let status=0,body=null;
    const response={setHeader:()=>{},status(code){status=code;return this;},json(value){body=value;return this;},end(){return this;}};
    const salePayload=Object.assign({id:'SIM-B01',dateVente:'16/12/2026',cycleDebut:'2026-10-01',
      cycleNumber:1,total:1,acheteur:'Donnée falsifiée'},saleOverrides);
    await context.notifyHandler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':token},
      body:{eventType,payload:salePayload}},response);
    return {status,body};
  }
  assert.equal((await call('gerant')).status,403,'Gérant cannot trigger the sale notification endpoint');
  assert.equal((await call('rga')).status,403,'RGA cannot trigger the sale notification endpoint');
  malformedSalesColumnResponse=true;
  assert.equal((await call('fallou')).status,503,'Malformed column metadata must not permit a notification');
  assert.equal(sent.length,0);
  malformedSalesColumnResponse=false;
  const first=await call('fallou');
  assert.equal(first.status,200,'Commerciale can trigger the notification for a verified sale');
  assert.equal(sent.length,1);
  assert.match(sent[0].text,/Acheteur vérifié/,'Notification content comes from the verified Sheets row');
  assert.doesNotMatch(sent[0].text,/Donnée falsifiée/);
  assert.match(sent[0].text,/300.?000/);
  const duplicate=await call('fondateur');
  assert.equal(duplicate.status,200,'A repeated verified sale is acknowledged after the first send');
  assert.equal(duplicate.body.duplicate,true);
  assert.equal(sent.length,1,'A repeated sale does not send a duplicate notification');
  assert.equal((await call('fondateur','vente_bete',{id:'UNKNOWN'})).status,409,
    'A sale absent from Sheets cannot trigger a notification');
  assert.equal((await call('fondateur','vente_bete',{dateVente:'15/12/2026'})).status,409,
    'A sale date must match the verified Sheets row');
  assert.equal((await call('fondateur','vente_bete',{cycleNumber:2})).status,409,
    'A notification cannot claim a different cycle');
  assert.equal((await call('fondateur','vente_bete',{id:'OLD-B01',dateVente:'30/09/2026'})).status,409,
    'A historical sale cannot be attributed to the current cycle');
  sales.push(['21/12/2026','LEGACY','Bovin',300,1000,300000,'Acheteur','','CASH','DIRECT','']);
  assert.equal((await call('fondateur','vente_bete',{id:'LEGACY',dateVente:'21/12/2026'})).status,409,
    'An unscoped legacy sale cannot trigger a notification for an assumed cycle');
  sendBehavior='failure';
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B02',dateVente:'17/12/2026'})).status,502,
    'A confirmed provider rejection remains an error');
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B02',dateVente:'17/12/2026'})).status,200,
    'A confirmed provider rejection releases the reservation for a retry');
  sendBehavior='uncertain';
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B03',dateVente:'18/12/2026'})).status,502,
    'An uncertain provider result is not reported as success');
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B03',dateVente:'18/12/2026'})).status,409,
    'An uncertain provider result stays reserved to prevent a duplicate send');
  now+=601000;
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B03',dateVente:'18/12/2026'})).status,409,
    'Uncertain delivery remains blocked after the former ten-minute reservation TTL');
  sendBehavior='server-error';
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B04',dateVente:'19/12/2026'})).status,502,
    'A provider server error is reported as an uncertain delivery');
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B04',dateVente:'19/12/2026'})).status,409,
    'A provider server error cannot trigger an automatic duplicate send');
  sendBehavior='timeout';
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B05',dateVente:'20/12/2026'})).status,502);
  assert.equal((await call('fondateur','vente_bete',{id:'SIM-B05',dateVente:'20/12/2026'})).status,409,
    'An HTTP 408 remains reserved because delivery is uncertain');
  assert.equal((await call('fondateur','arbitrary_event')).status,403,'Unknown events are denied');
}

async function checkCronQuerySecretRejected() {
  const source=cronApi.replace(/^import .*;\r?\n/gm,'')
    .replace(/import \{[\s\S]*?\} from '\.\/\_notify\.js';\r?\n/,'')
    .replace('export default async function handler','async function cronHandler')
    +'\nglobalThis.cronHandler=cronHandler;';
  const context=vm.createContext({Buffer:Buffer,timingSafeEqual:require('node:crypto').timingSafeEqual,
    process:{env:{CRON_SECRET:'test-cron-secret-with-at-least-32-characters'}},
    projectionModule:{normalizeSheetDay}});
  installSecurityHelpers(context);
  new vm.Script(source).runInContext(context);
  const reminderJob=context.runCnaasReminderJob;
  const actualCnaasRowCount=context.readCnaasRowCount;
  const actualCnaasRead=context.readSheetRows;
  let status=0;
  const response={setHeader:()=>{},status(code){status=code;return this;},json(){return this;},end(){return this;}};
  await context.cronHandler({method:'GET',headers:{},query:{secret:context.process.env.CRON_SECRET}},response);
  assert.equal(status,401,'Cron secrets supplied in URLs must not authorize requests');
  let body;
  response.json=function(value){body=value;return this;};
  const authorized={method:'GET',headers:{authorization:'Bearer '+context.process.env.CRON_SECRET}};
  context.runCnaasReminderJob=async()=>({ok:false,reason:'google_token_unavailable'});
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'A failed cron job must reach monitoring as an HTTP error');
  assert.equal(body.ok,false);
  assert.equal(body.job.reason,'google_token_unavailable');
  context.runCnaasReminderJob=async()=>({ok:true,sent:false,overdueCount:0});
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.ok,true,'A completed job remains successful');
  context.runCnaasReminderJob=async()=>{throw new Error('Failure');};
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'An exception must also be reported as a failure');
  context.fetch=async()=>({ok:false,json:async()=>({})});
  await assert.rejects(context.readSheetRows('SIM','Ventes_CNAAS!A4:I500','token'),/Sheets read error/,
    'An HTTP error with an empty body is not an empty task list');
  context.fetch=async()=>({ok:true,json:async()=>({})});
  await assert.rejects(context.readSheetRows('SIM','Ventes_CNAAS!A4:I500','token'),/Sheets read error/,
    'A malformed successful response is not an empty task list');
  context.fetch=async()=>({ok:true,json:async()=>({range:'Other!A4:I500',values:[]})});
  await assert.rejects(context.readSheetRows('SIM','Ventes_CNAAS!A4:I500','token'),/Sheets read error/,
    'A response for another sheet is not a valid CNAAS read');
  context.fetch=async()=>({ok:true,json:async()=>({range:'Ventes_CNAAS!A4:I10',values:[]})});
  await assert.rejects(context.readSheetRows('SIM','Ventes_CNAAS!A4:I500','token'),/Sheets read error/,
    'A response for a truncated range is not a complete CNAAS read');
  context.fetch=async()=>({ok:true,json:async()=>({range:'Ventes_CNAAS!A4:I500',values:['invalid']})});
  await assert.rejects(context.readSheetRows('SIM','Ventes_CNAAS!A4:I500','token'),/Sheets read error/,
    'Malformed rows are rejected');
  context.fetch=async()=>({ok:true,json:async()=>({range:'Ventes_CNAAS!A4:I4',values:[[],[]]})});
  await assert.rejects(context.readSheetRows('SIM','Ventes_CNAAS!A4:I4','token'),/Sheets read error/,
    'Values cannot extend beyond the confirmed range');
  context.fetch=async()=>({ok:true,json:async()=>({range:'Ventes_CNAAS!A4:I4',values:[Array(10).fill('x')]})});
  await assert.rejects(context.readSheetRows('SIM','Ventes_CNAAS!A4:I4','token'),/Sheets read error/,
    'Values cannot extend beyond the nine requested columns');
  context.fetch=async()=>({ok:true,json:async()=>({range:"'Ventes_CNAAS'!A4:I500"})});
  assert.equal((await context.readSheetRows('SIM','Ventes_CNAAS!A4:I500','token')).length,0,
    'A valid empty Sheets response remains empty');

  context.runCnaasReminderJob=reminderJob;
  const NativeDate=Date;
  let frozen=NativeDate.parse('2026-12-21T23:59:59Z');
  context.Date=class extends NativeDate {
    constructor(...args){super(...(args.length?args:[frozen]));}
    static now(){return frozen;}
  };
  assert.equal(context.rowToTask(['21/12/2026','SIM'],4).ageHours,23);
  frozen=NativeDate.parse('2026-12-22T00:00:00Z');
  assert.equal(context.rowToTask(['21/12/2026','SIM'],4).ageHours,24,
    'The existing reminder threshold counts from midnight UTC, not the actual sale time');
  delete context.Date;
  context.process.env.SID_FONDATEUR='SIM_F';
  context.readCnaasRowCount=async()=>1000;
  context.getGoogleToken=async()=>null;
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'An unavailable Google token fails the actual reminder job');
  assert.equal(body.job.reason,'google_token_unavailable');
  context.getGoogleToken=async()=>'SIM_TOKEN';
  context.readSheetRows=async()=>{throw new Error('Simulated Sheets outage');};
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'A Sheets outage fails the actual reminder job');
  context.readSheetRows=async()=>[['01/01/2020','SIM01','','',100,'PENDING','','','2019-01-01']];
  context.resolveNotificationRecipients=()=>['simulation@example.invalid'];
  context.isSendGridConfigured=()=>true;
  context.sendSendGridMail=async()=>({ok:false,error:'Simulated mail failure'});
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'A failed reminder delivery reaches monitoring');
  assert.equal(body.job.overdueCount,1);
  context.sendSendGridMail=async()=>({ok:true,providerStatus:202});
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.sent,true,'A successfully delivered reminder remains successful');
  let digest;
  context.sendSendGridMail=async mail=>{digest=mail;return {ok:true,providerStatus:202};};
  context.readSheetRows=async()=>[
    ['01/01/2020','SIM01','','',100,'PENDING','','','2019-01-01'],
    ['31/02/2020','SIM02','','',100,'PENDING','','','2019-01-01'],
    ['','SIM03','','',100,'PENDING','','','2019-01-01'],
    ['date inconnue','SIM04','','',100,'DONE']
  ];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.overdueCount,1,'Unknown dates are not counted as overdue');
  assert.equal(body.job.invalidDateCount,2,'Only pending tasks with invalid dates require verification');
  assert.equal(body.job.warning,'invalid_pending_dates');
  assert.match(digest.text,/Dates de vente à vérifier \(retard inconnu\) : 2/);
  assert.match(digest.text,/Ligne 5 \| SIM02/);
  assert.match(digest.text,/Ligne 6 \| SIM03/);
  assert.doesNotMatch(digest.text,/SIM04/);
  assert.match(digest.subject,/2 date\(s\) à vérifier/);
  context.resolveNotificationRecipients=()=>[];
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'Invalid dates must not be silently ignored when there is no alert recipient');
  assert.equal(body.job.reason,'invalid_dates_no_recipients');
  context.resolveNotificationRecipients=()=>['simulation@example.invalid'];
  context.isSendGridConfigured=()=>false;
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'Invalid dates must not be silently ignored when sending is unavailable');
  assert.equal(body.job.reason,'invalid_dates_sendgrid_not_configured');
  context.isSendGridConfigured=()=>true;
  context.readSheetRows=async()=>[['31/02/2020','SIM<02>','','',100,'PENDING','','','2019-01-01']];
  await context.cronHandler(authorized,response);
  assert.equal(status,200,'Invalid dates alone still trigger a verification message');
  assert.equal(body.job.overdueCount,0);
  assert.match(digest.html,/SIM&lt;02&gt;/,'Verification details are escaped in HTML');
  context.sendSendGridMail=async()=>({ok:false,error:'Simulated mail failure'});
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'An undelivered verification message is an error');
  assert.equal(body.job.invalidDateCount,1);
  context.sendSendGridMail=async mail=>{digest=mail;return {ok:true,providerStatus:202};};
  context.readSheetRows=async()=>[['2020-02-29','SIM01','','',100,'PENDING','','','2019-01-01']];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.overdueCount,1,'Valid ISO leap days remain supported');
  assert.equal(body.job.invalidDateCount,0);
  context.readSheetRows=async()=>[
    ['01/01/2020','SIM01','','',100,'PENDING'],
    ['31/02/2020','SIM<02>','','',100,'PENDING','','','<cycle invalide>'],
    ['01/01/2020','SIM03','','',100,'PENDING','','','2019-01-01'],
    ['01/01/2020','SIM-DONE','','',100,'DONE']
  ];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.invalidCycleDateCount,2,'Only pending tasks with an absent or invalid cycle date are flagged');
  assert.equal(body.job.invalidDateCount,1,'Sale and cycle date warnings can coexist');
  assert.equal(body.job.overdueCount,2,'A missing cycle date does not suppress a valid overdue reminder');
  assert.deepEqual(JSON.parse(JSON.stringify(body.job.warnings)),['invalid_pending_dates','invalid_cycle_dates']);
  assert.match(digest.text,/Dates de début de cycle à vérifier : 2/);
  assert.match(digest.text,/Ligne 4 \| SIM01 \| \(date absente\)/);
  assert.match(digest.html,/&lt;cycle invalide&gt;/);
  assert.match(digest.html,/minuit UTC/);
  assert.doesNotMatch(digest.text,/SIM-DONE/);
  const todayUtc=new Date().toISOString().slice(0,10);
  context.readSheetRows=async()=>[[todayUtc,'SIM-CYCLE-ONLY','','',100,'PENDING']];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.sent,true,'An invalid cycle date alone triggers a verification message');
  assert.equal(body.job.overdueCount,0);
  assert.equal(body.job.warning,'invalid_cycle_dates');
  assert.deepEqual(JSON.parse(JSON.stringify(body.job.warnings)),['invalid_cycle_dates']);
  context.resolveNotificationRecipients=()=>[];
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'Missing cycle dates must be visible when no recipient is configured');
  assert.equal(body.job.invalidCycleDateCount,1);
  context.resolveNotificationRecipients=()=>['simulation@example.invalid'];
  context.isSendGridConfigured=()=>false;
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'Missing cycle dates must be visible when SendGrid is unavailable');
  context.isSendGridConfigured=()=>true;
  context.sendSendGridMail=async()=>({ok:false,error:'Simulated mail failure'});
  await context.cronHandler(authorized,response);
  assert.equal(status,500);
  assert.equal(body.job.invalidCycleDateCount,1);
  context.sendSendGridMail=async mail=>{digest=mail;return {ok:true,providerStatus:202};};
  context.readSheetRows=async()=>Array.from({length:26},(_,index)=>['01/01/2020','CYCLE-'+index,'','',100,'PENDING']);
  await context.cronHandler(authorized,response);
  assert.equal(body.job.invalidCycleDateCount,26);
  assert.match(digest.html,/\+1 autres éléments/,'The cycle-date warning indicates omitted rows');
  const futureDay=new Date(Date.now()+48*3600000);
  const futureDate=String(futureDay.getUTCDate()).padStart(2,'0')+'/'+String(futureDay.getUTCMonth()+1).padStart(2,'0')+'/'+futureDay.getUTCFullYear();
  context.readSheetRows=async()=>[
    [futureDate,'SIM-FUTURE','','',100,'PENDING','','',futureDate],
    ['2020-02-29','SIM-OLD','','',100,'PENDING','','','2021-01-01']
  ];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.futureDateCount,1,'Future pending dates require verification');
  assert.equal(body.job.outOfCycleDateCount,1,'Dates before their declared cycle require verification');
  assert.deepEqual(JSON.parse(JSON.stringify(body.job.warnings)),
    ['future_pending_dates','out_of_cycle_pending_dates']);
  assert.match(digest.text,/Dates futures ou hors cycle à vérifier : 2/);
  const nextCycleDay=new Date(Date.now()+72*3600000).toISOString().slice(0,10);
  context.readSheetRows=async()=>[[futureDate,'SIM-BOTH','','',100,'PENDING','','',nextCycleDay]];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.futureDateCount,1);
  assert.equal(body.job.outOfCycleDateCount,1);
  assert.match(digest.subject,/1 date\(s\) hors calendrier/);
  assert.match(digest.text,/Dates futures ou hors cycle à vérifier : 1/);
  assert.match(digest.text,/future, hors cycle/);
  context.readSheetRows=async()=>Array.from({length:26},(_,index)=>
    ['01/01/2020','SIM-'+String(index).padStart(2,'0'),'','',100,'PENDING','','','2019-01-01']);
  await context.cronHandler(authorized,response);
  assert.equal(body.job.overdueCount,26);
  assert.match(digest.text,/\+1 vente\(s\) en retard à consulter dans Ventes_CNAAS/);
  assert.match(digest.html,/\+1 vente\(s\) en retard à consulter dans Ventes_CNAAS/);
  assert.doesNotMatch(digest.html,/SIM-25/,'The digest keeps its existing 25-row limit');
  context.readSheetRows=async()=>[
    [], ['01/01/2020','','','','','PENDING'], ['01/01/2020','   ','','','','DONE'],
    ['01/01/2020','SIM01','','',100,'PENDING','','','2019-01-01'],
    ['31/02/2020','SIM02','','',100,'PENDING','','','2019-01-01'],
    ['','',null]
  ];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.overdueCount,1,'Incomplete rows are not presented as overdue sales');
  assert.equal(body.job.invalidDateCount,1);
  assert.equal(body.job.missingIdCount,2,'Only non-empty rows without an ID require verification');
  assert.deepEqual(JSON.parse(JSON.stringify(body.job.warnings)),['invalid_pending_dates','missing_task_ids']);
  assert.match(digest.text,/Lignes CNAAS à vérifier \(identifiant absent\) : 2/);
  assert.match(digest.text,/Ligne 5/);
  assert.match(digest.html,/Ligne 6/);
  assert.match(digest.subject,/2 ligne\(s\) sans identifiant/);
  context.readSheetRows=async()=>[['01/01/2020','','','','','PENDING']];
  context.resolveNotificationRecipients=()=>[];
  await context.cronHandler(authorized,response);
  assert.equal(status,500);
  assert.equal(body.job.reason,'missing_ids_no_recipients');
  context.resolveNotificationRecipients=()=>['simulation@example.invalid'];
  context.isSendGridConfigured=()=>false;
  await context.cronHandler(authorized,response);
  assert.equal(status,500);
  assert.equal(body.job.reason,'missing_ids_sendgrid_not_configured');
  context.isSendGridConfigured=()=>true;
  await context.cronHandler(authorized,response);
  assert.equal(status,200,'A missing ID alone triggers a verification message');
  assert.equal(body.job.warning,'missing_task_ids');
  assert.equal(body.job.missingIdCount,1);
  context.sendSendGridMail=async()=>({ok:false,error:'Simulated mail failure'});
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'A failed missing-ID warning is reported');
  assert.equal(body.job.missingIdCount,1);
  context.sendSendGridMail=async mail=>{digest=mail;return {ok:true,providerStatus:202};};
  context.readSheetRows=async()=>Array.from({length:26},()=>['01/01/2020','','','','','PENDING']);
  await context.cronHandler(authorized,response);
  assert.equal(body.job.missingIdCount,26);
  assert.match(digest.html,/\+1 autres lignes/,'The email signals missing-ID rows beyond the 25-row detail limit');
  context.readSheetRows=async()=>[[],['','',null]];
  await context.cronHandler(authorized,response);
  assert.equal(body.job.sent,false,'Blank rows do not trigger a verification message');
  context.readSheetRows=async()=>[['01/01/2020','SIM01','','',100,'DONE']];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.overdueCount,0,'Completed tasks do not trigger a reminder');
  context.readSheetRows=async()=>[['01/01/2020','SIM01','','',100,'PENDING','','','2019-01-01']];
  context.resolveNotificationRecipients=()=>[];
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.reason,'no_recipients','Missing recipients are reported as simulation, not delivery');
  assert.equal(body.job.simulated,true);
  context.resolveNotificationRecipients=()=>['simulation@example.invalid'];
  context.isSendGridConfigured=()=>false;
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.reason,'sendgrid_not_configured');
  assert.equal(body.job.simulated,true,'An unconfigured provider does not claim delivery');
  context.isSendGridConfigured=()=>true;
  context.readCnaasRowCount=actualCnaasRowCount;
  context.readSheetRows=actualCnaasRead;
  const beyond500=Array.from({length:498},()=>[]);
  beyond500[496]=['01/01/2020','ROW-500','','',100,'PENDING','','','2019-01-01'];
  beyond500[497]=['01/01/2020','ROW-501','','',100,'PENDING','','','2019-01-01'];
  const requested=[];
  context.fetch=async url=>{
    requested.push(String(url));
    if (String(url).includes('/values/')) {
      return {ok:true,json:async()=>({range:"'Ventes_CNAAS'!A4:I502",values:beyond500})};
    }
    return {ok:true,json:async()=>({sheets:[{properties:{title:'Ventes_CNAAS',gridProperties:{rowCount:502,columnCount:9}}}]})};
  };
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.overdueCount,2,'Both rows 500 and 501 are included');
  assert.match(digest.text,/ROW-500/);
  assert.match(digest.text,/ROW-501/);
  assert.ok(requested.some(url=>url.includes('Ventes_CNAAS!A4:I502')),'The read uses the verified grid size');
  let metadataCalls=0,deliveryAttempted=false;
  context.sendSendGridMail=async()=>{deliveryAttempted=true;return {ok:true,providerStatus:202};};
  context.fetch=async url=>{
    if (String(url).includes('/values/')) return {ok:true,json:async()=>({range:'Ventes_CNAAS!A4:I502',values:beyond500})};
    metadataCalls++;
    return {ok:true,json:async()=>({sheets:[{properties:{title:'Ventes_CNAAS',
      gridProperties:{rowCount:metadataCalls===1?502:503,columnCount:9}}}]})};
  };
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'A grid size change during reading must not produce an incomplete digest');
  assert.equal(deliveryAttempted,false);
  context.fetch=async url=>String(url).includes('/values/')
    ?{ok:true,json:async()=>({range:'Ventes_CNAAS!A4:I500',values:[]})}
    :{ok:true,json:async()=>({sheets:[{properties:{title:'Ventes_CNAAS',gridProperties:{rowCount:502,columnCount:9}}}]})};
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'A truncated Sheets range is never treated as a complete read');
  for (const metadata of [
    {},{sheets:[]},{sheets:[{properties:{title:'Ventes_CNAAS',gridProperties:{rowCount:502,columnCount:8}}}]},
    {sheets:[{properties:{title:'Ventes_CNAAS',gridProperties:{rowCount:'502',columnCount:9}}}]}
  ]) {
    context.fetch=async()=>({ok:true,json:async()=>metadata});
    await context.cronHandler(authorized,response);
    assert.equal(status,500,'Unreadable or invalid grid metadata fails the job');
  }
  context.fetch=async()=>({ok:false,json:async()=>({})});
  await context.cronHandler(authorized,response);
  assert.equal(status,500,'An unavailable metadata endpoint fails the job');
  let valueReads=0;
  context.fetch=async url=>{
    if (String(url).includes('/values/')) valueReads++;
    return {ok:true,json:async()=>({sheets:[{properties:{title:'Ventes_CNAAS',gridProperties:{rowCount:3,columnCount:9}}}]})};
  };
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.pendingCount,0);
  assert.equal(valueReads,0,'A confirmed grid without data rows needs no values request');
  context.process.env.SID_FONDATEUR='';
  await context.cronHandler(authorized,response);
  assert.equal(status,200);
  assert.equal(body.job.reason,'sid_fondateur_missing','Missing workbook is explicitly reported as skipped');
  assert.equal(body.job.skipped,true);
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
      SID_GERANT: 'SIM-MANAGER',
      SID_RGA: 'SIM-RGA',
      SID_FALLOU: 'SIM-COMMERCIAL',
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
  const failedWithoutRedis=await login('fondateur','wrong-password');
  assert.equal(failedWithoutRedis.status,401,'Failed credentials remain rate-limit compatible without Redis');
  for (const [name,password,role,sids] of [
    ['fondateur','founder-password','fondateur',{fondateur:'SIM-FOUNDER',gerant:'SIM-MANAGER'}],
    ['gerant','gerant-password','gerant',{fondateur:'SIM-FOUNDER',gerant:'SIM-MANAGER'}],
    ['rga','rga-password','rga',{fondateur:'SIM-FOUNDER',gerant:'SIM-MANAGER'}],
    ['fallou','commercial-password','commerciale',{fondateur:'SIM-FOUNDER'}],
    ['commerciale','commercial-password','commerciale',{fondateur:'SIM-FOUNDER'}]
  ]) {
    const result=await login(name,password);
    assert.equal(result.status,200,name+' must be able to log in');
    assert.equal(result.body.user.role,role);
    assert.deepEqual(JSON.parse(JSON.stringify(result.body.sid)),sids,name+' receives only the necessary workbook IDs');
  }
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
    'Private result', 'OUI', 'Private BCS', 'Private mucosa', 'Private SOP', 'Private ID','2026-10-01#1']];
  let healthMarker=[['BOAN_CYCLE_ID']];
  let googleRead = { ok:true, json:async () => ({ values:sheetRows }) };
  const sheetsContext = vm.createContext({
    Buffer: Buffer,
    setTimeout:callback=>callback(),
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
      SID_FALLOU: 'SIM-COMMERCIAL',
      UPSTASH_REDIS_REST_URL:'https://redis.example.invalid',
      UPSTASH_REDIS_REST_TOKEN:'SIM-REDIS-TOKEN'
    } },
    idempotencyModule:{createIdempotencyStore:createIdempotencyStore},
    quarantineModule:require('../api/parcours-quarantine.cjs'),
    deathReportModule:deathReportModule,
    financialLockModule:require('../api/financial-lock.cjs'),
    randomUUID:require('node:crypto').randomUUID,
    projectionModule:{parseEntry:projectParcoursEntry,parsePendingDeathEntry:projectPendingDeathEntry,expectedCycleTotal:expectedParcoursCycleTotal,
      normalizeSheetDay:require('../api/parcours-projection.cjs').normalizeSheetDay,noHerdExemptRanges:require('../api/parcours-projection.cjs').noHerdExemptRanges,
      scoreActivationDay:gerantParcours.scoreActivationDay},
    sheetWriterModule:{writeProjections:writeParcoursProjections},
    tableRowWriteModule:require('../api/table-row-write.cjs'),
    commercialHistory:require('../api/commercial-history.cjs'),
    cycleSales:require('../services/cycle-sales.js'),
    fetch: async (url) => String(url).includes('oauth2.googleapis.com')
      ? { json: async () => ({ access_token: 'SIM-TOKEN', expires_in: 3600 }) }
      : String(url).includes('Sante_Mortalite!L1:L4')
        ? {ok:true,json:async()=>({range:'Sante_Mortalite!L1:L4',values:healthMarker})}
        : googleRead
  });
  installSecurityHelpers(sheetsContext);
  new vm.Script(source).runInContext(sheetsContext);
  const savedRedisUrl=sheetsContext.process.env.UPSTASH_REDIS_REST_URL;
  const savedRedisToken=sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN;
  sheetsContext.process.env.UPSTASH_REDIS_REST_URL='';
  sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN='';
  let unprotectedWrite=false;
  const missingLock=await sheetsContext.withFinancialLock('SIM-FOUNDER','Tresorerie',async function(){
    unprotectedWrite=true;
    return {ok:true};
  });
  assert.equal(missingLock.ok,false,'Financial writes must fail closed when Upstash is not configured');
  assert.equal(missingLock.status,503);
  assert.equal(unprotectedWrite,false);
  const savedFetch=sheetsContext.fetch;
  const redisCalls=[];
  sheetsContext.process.env.KV_REST_API_URL='https://vercel-redis.example.invalid';
  sheetsContext.process.env.KV_REST_API_TOKEN='SIM-VERCEL-REDIS-TOKEN';
  sheetsContext.fetch=async function(url,options){
    redisCalls.push({url,authorization:options.headers.Authorization});
    const command=JSON.parse(options.body);
    assert.ok(command[0]==='SET'||command[0]==='EVAL','Only acquire/release commands are expected');
    return {ok:true,json:async()=>({result:command[0]==='SET'?'OK':1})};
  };
  const marketplaceLock=await sheetsContext.withFinancialLock('SIM-FOUNDER','Tresorerie',async()=>({ok:true}));
  assert.equal(marketplaceLock.ok,true,'Vercel Marketplace variables must configure the financial lock');
  assert.equal(redisCalls.length,2);
  assert.ok(redisCalls.every(call=>call.url==='https://vercel-redis.example.invalid'
    &&call.authorization==='Bearer SIM-VERCEL-REDIS-TOKEN'));
  sheetsContext.process.env.UPSTASH_REDIS_REST_URL=savedRedisUrl;
  const partialLock=await sheetsContext.withFinancialLock('SIM-FOUNDER','Tresorerie',async()=>{
    assert.fail('An incomplete direct configuration must not borrow a Marketplace token');
  });
  assert.equal(partialLock.status,503);
  sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN=savedRedisToken;
  redisCalls.length=0;
  assert.equal((await sheetsContext.withFinancialLock('SIM-FOUNDER','Tresorerie',async()=>({ok:true}))).ok,true);
  assert.equal(redisCalls.length,2);
  assert.ok(redisCalls.every(call=>call.url===savedRedisUrl&&call.authorization==='Bearer '+savedRedisToken),
    'Direct Upstash configuration takes precedence over Marketplace variables');
  delete sheetsContext.process.env.KV_REST_API_URL;
  delete sheetsContext.process.env.KV_REST_API_TOKEN;
  sheetsContext.fetch=savedFetch;
  sheetsContext.process.env.UPSTASH_REDIS_REST_URL=savedRedisUrl;
  sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN=savedRedisToken;
  let status = 0;
  let body = null;
  const response = {
    setHeader: () => {},
    status: function(code) { status = code; return this; },
    json: function(value) { body = value; return this; }
  };
  const request = {
    method: 'POST',
    headers: {
      origin: 'https://boan-app-9u5e.vercel.app',
      'x-session-token': sessionToken
    },
    body: {
      action: 'read',
      sid: 'SIM-FOUNDER',
      range: 'Sante_Mortalite!A5:L200'
    }
  };
  await sheetsContext.sheetsHandler(request, response);
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(body.values)), [
    ['2026-10-01', 'SIM-B01', '', '', '', '', 'OUI', '', '', '', '', '2026-10-01#1']
  ]);
  healthMarker=[];
  await sheetsContext.sheetsHandler(request,response);
  assert.equal(status,409,'Cycle metadata without a reserved column is never trusted');
  healthMarker=[['Unrelated column']];
  await sheetsContext.sheetsHandler(request,response);
  assert.equal(status,409,'An incompatible health header blocks the read');
  healthMarker=[['BOAN_CYCLE_ID'],[],['=""']];
  await sheetsContext.sheetsHandler(request,response);
  assert.equal(status,409,'A formula in the reserved header area blocks the read');
  healthMarker=[['BOAN_CYCLE_ID']];
  googleRead = { ok:true, json:async () => ({range:'Sante_Mortalite!A5:L200'}) };
  await sheetsContext.sheetsHandler(request, response);
  assert.equal(status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(body.values)),[],'A confirmed empty table remains empty');
  for (const invalid of [{},{range:'Incidents!A5:G200'},{range:'Sante_Mortalite!A6:L200'},
    {values:{}},{values:[null]},{majorDimension:'COLUMNS',values:[['OUI']]}]) {
    googleRead={ok:true,json:async()=>invalid};
    await sheetsContext.sheetsHandler(request,response);
    assert.equal(status,502,'An invalid health read cannot be mistaken for an empty table');
  }
  googleRead = { ok:false, json:async () => ({error:{message:'Simulated Google failure'}}) };
  await sheetsContext.sheetsHandler(request, response);
  assert.equal(status,502);
  assert.equal(body.ok,false,'A failed Google read must not be reported as a confirmed empty table');
  assert.equal(body.error,'Lecture Google Sheets impossible');
  googleRead = { ok:true, json:async () => ({error:{message:'Simulated Google error body'}}) };
  await sheetsContext.sheetsHandler(request, response);
  assert.equal(status,502,'An error body must fail even if the HTTP status is successful');

  const firstGerantPayload=JSON.stringify({login:'gerant',role:'gerant',exp:Date.now()+3600000});
  const firstGerantToken=Buffer.from(firstGerantPayload).toString('base64')+'.'
    +require('node:crypto').createHmac('sha256',secret).update(firstGerantPayload).digest('hex');
  let journalCreated=false,autocreatedRows=[],journalAdds=0;
  const journalRedis=new Map();
  sheetsContext.fetch=async(url,options)=>{
    const text=String(url);
    if(text.includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'SIM-TOKEN',expires_in:3600})};
    if(text.includes('redis.example.invalid')) {
      const command=JSON.parse(options.body),key=command[1];
      let value=null;
      if(command[0]==='SET') {if(!journalRedis.has(key)){journalRedis.set(key,command[2]);value='OK';}}
      else if(command[0]==='EVAL') {
        const target=command[3];value=0;
        if(journalRedis.get(target)===command[4]) {
          if(command[1].includes("'DEL'"))journalRedis.delete(target);
          else journalRedis.set(target,command[5]);
          value=1;
        }
      }
      return {ok:true,json:async()=>({result:value})};
    }
    if(text.includes('/values/Config_Cycle!A1:S1')) return {ok:true,json:async()=>({values:[['2026-10-01']]})};
    if(text.includes('/spreadsheets/SIM-FOUNDER?fields=')) return {ok:true,json:async()=>({sheets:journalCreated?[{properties:{title:'Parcours_Gerant'}}]:[]})};
    if(text.includes('/values/Parcours_Gerant!A1:E50000')) {
      if(!journalCreated) return {ok:false,json:async()=>({error:{message:"Unable to parse range: 'Parcours_Gerant'!A1:E50000"}})};
      return {ok:true,json:async()=>({values:autocreatedRows.slice()})};
    }
    if(text.includes(':batchUpdate')) {journalCreated=true;journalAdds++;return {ok:true,json:async()=>({})};}
    if(text.includes(':append?')) {const row=JSON.parse(options.body).values[0];autocreatedRows.push(row);return {ok:true,json:async()=>({updates:{updatedRows:1}})};}
    return {ok:false,json:async()=>({error:{message:'Unexpected simulated request'}})};
  };
  status=0;body=null;
  await sheetsContext.sheetsHandler({...request,headers:{...request.headers,'x-session-token':firstGerantToken},body:{action:'read',sid:'SIM-FOUNDER',range:'Parcours_Gerant!A1:E50000'}},response);
  assert.equal(status,200,JSON.stringify(body));
  assert.deepEqual(JSON.parse(JSON.stringify(body.values)),[],'A missing journal is created as an empty sheet without a header row');
  assert.equal(journalAdds,1);
  const firstDraft=['fixture_autocreated_journal_01','2026-10-01#1','2026-10-02','brouillon','{"answers":{}}'];
  status=0;body=null;
  await sheetsContext.sheetsHandler({...request,headers:{...request.headers,'x-session-token':firstGerantToken},body:{action:'appendParcoursJournal',sid:'SIM-FOUNDER',range:'Parcours_Gerant!A:E',values:firstDraft}},response);
  assert.equal(status,200,JSON.stringify(body));
  assert.equal(autocreatedRows.length,1,'The first draft can be written after automatic journal creation');
  const currentCopy={kind:'parcours',id:firstDraft[0],cycle:firstDraft[1],payload:firstDraft};
  const quarantineRequest={...request,headers:{...request.headers,'x-session-token':firstGerantToken},
    body:{action:'saveParcoursQuarantine',sid:'SIM-FOUNDER',range:'Quarantaine_Parcours!A:D',values:currentCopy}};
  await sheetsContext.sheetsHandler(quarantineRequest,response);
  assert.equal(status,409,'An active-cycle report cannot be mislabeled as old');
  const previousDraft=['fixture_old_quarantine_01','2026-09-01#1','2026-09-02','brouillon','{"answers":{}}'];
  sheetsContext.process.env.UPSTASH_REDIS_REST_URL='';
  sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN='';
  await sheetsContext.sheetsHandler({...quarantineRequest,body:{...quarantineRequest.body,values:{
    kind:'parcours',id:previousDraft[0],cycle:previousDraft[1],payload:previousDraft
  }}},response);
  assert.equal(status,503,'Missing protection refuses quarantine writes');
  assert.equal(journalAdds,1,'A failed quarantine copy cannot create a sheet');
  sheetsContext.process.env.UPSTASH_REDIS_REST_URL=savedRedisUrl;
  sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN=savedRedisToken;
  await sheetsContext.sheetsHandler({...quarantineRequest,body:{action:'readParcoursQuarantine',sid:'SIM-FOUNDER',range:'Quarantaine_Parcours!A:D',values:0}},response);
  assert.equal(status,403,'The manager cannot read quarantined records');
  const beforeDeniedCreate=journalAdds;
  status=0;body=null;
  await sheetsContext.sheetsHandler({...request,headers:{...request.headers,'x-session-token':sessionToken},body:{action:'read',sid:'SIM-FOUNDER',range:'Parcours_Gerant!A1:E50000'}},response);
  assert.equal(status,403);
  assert.equal(journalAdds,beforeDeniedCreate,'A role without journal access cannot trigger sheet creation');

  const gerantPayload=JSON.stringify({login:'gerant',role:'gerant',exp:Date.now()+3600000});
  const gerantToken=Buffer.from(gerantPayload).toString('base64')+'.'
    +require('node:crypto').createHmac('sha256',secret).update(gerantPayload).digest('hex');
  let incidentExisting=['01/10/2026','SIM01','Décès à confirmer','3','Signalement','','NON'];
  let incidentReadFailure=false,incidentReadResult,incidentWrites=0,incidentReads=0;
  sheetsContext.fetch=async(url,options)=>{
    if (String(url).includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'SIM-TOKEN',expires_in:3600})};
    if (String(url).includes('redis.example.invalid')) {
      const command=JSON.parse(options.body);
      return {ok:true,json:async()=>({result:command[0]==='GET'?null:command[0]==='SET'?'OK':1})};
    }
    if (!options.method||options.method==='GET') {
      incidentReads++;
      return incidentReadFailure?{ok:false,json:async()=>({error:{message:'unavailable'}})}
        :{ok:true,json:async()=>incidentReadResult||({
          range:String(url).match(/values\/(Incidents!A\d+:G\d+)\?/)[1],
          ...(incidentExisting?{values:[incidentExisting]}:{})
        })};
    }
    incidentWrites++;
    return {ok:true,json:async()=>({updatedRows:1})};
  };
  const normalIncident=['01/10/2026','SIM01','Autre','1','Modification','','OUI'];
  const managerWrite={method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':gerantToken},
    body:{action:'write',sid:'SIM-FOUNDER',range:'Incidents!A5:G5',values:normalIncident}};
  await sheetsContext.sheetsHandler(managerWrite,response);
  assert.equal(status,403,'Changing the incident type must not bypass the death decision restriction');
  assert.equal(incidentWrites,0);
  const batchWrite={...managerWrite,body:{action:'batchUpdateValues',sid:'SIM-FOUNDER',data:[{range:'Incidents!A5:G5',values:[normalIncident]}]}};
  await sheetsContext.sheetsHandler(batchWrite,response);
  assert.equal(status,403,'Batch writes must not overwrite an existing death report');
  assert.equal(incidentWrites,0);
  await sheetsContext.sheetsHandler({...batchWrite,body:{...batchWrite.body,data:[
    {range:'Incidents!A5:G5',values:[normalIncident]},{range:'Incidents!A6:G6',values:[normalIncident]}]}},response);
  assert.equal(status,403,'A protected incident blocks the entire batch');
  assert.equal(incidentWrites,0);
  const rgaPayload=JSON.stringify({login:'rga',role:'rga',exp:Date.now()+3600000});
  const rgaToken=Buffer.from(rgaPayload).toString('base64')+'.'
    +require('node:crypto').createHmac('sha256',secret).update(rgaPayload).digest('hex');
  const beforeRgaReads=incidentReads;
  await sheetsContext.sheetsHandler({...managerWrite,headers:{...managerWrite.headers,'x-session-token':rgaToken},
    body:{...managerWrite.body,values:['01/10/2026','SIM01','Décès à confirmer','3','Signalement','','OUI']}},response);
  assert.equal(status,403,'The RGA must use the dedicated protected decision action');
  assert.equal(incidentReads,beforeRgaReads+1,'The protected guard checks the existing incident before rejecting a generic write');
  assert.equal(incidentWrites,0);
  incidentWrites=0;
  incidentReadFailure=true;
  await sheetsContext.sheetsHandler(managerWrite,response);
  assert.equal(status,502,'An unavailable incident cannot be treated as an empty row');
  assert.equal(incidentWrites,0);
  incidentReadFailure=false;
  for (const invalid of [{},{range:'Incidents!A5:G5',values:{}},{range:'Incidents!A6:G6'},
    {range:'Incidents!A5:G5',majorDimension:'COLUMNS',values:[['Décès à confirmer']]}]) {
    incidentReadResult=invalid;
    await sheetsContext.sheetsHandler(managerWrite,response);
    assert.equal(status,502,'A malformed or mismatched read must not be treated as an empty row');
    assert.equal(incidentWrites,0);
  }
  incidentReadResult=null;incidentExisting=['01/10/2026','SIM01','Autre','1','Incident','','NON'];
  await sheetsContext.sheetsHandler(managerWrite,response);
  assert.equal(status,200,'Ordinary incident updates remain available: '+JSON.stringify(body));
  assert.equal(incidentWrites,1);
  incidentExisting=null;
  await sheetsContext.sheetsHandler({...managerWrite,body:{...managerWrite.body,values:['01/10/2026','SIM02','Décès à confirmer','3','Signalement','','NON']}},response);
  assert.equal(status,403,'A new death report must use the dedicated protected report action');
  assert.equal(incidentWrites,1);
  incidentExisting=normalIncident;
  const beforeDuplicateReads=incidentReads;
  await sheetsContext.sheetsHandler({...batchWrite,body:{...batchWrite.body,data:[
    {range:'Incidents!A5:G5',values:[normalIncident]},{range:'Incidents!A5:G5',values:[normalIncident]}]}},response);
  assert.equal(status,400,'A batch cannot write the same incident row twice');
  assert.equal(incidentReads,beforeDuplicateReads+4,'Existing-row and protected-incident checks run before duplicate ranges are rejected');
  assert.equal(incidentWrites,1);
  const typedRequest={...request,headers:{...request.headers,'x-session-token':gerantToken},
    body:{action:'read',sid:'SIM-FOUNDER',range:'Pesees_Suivi!A4:J500'}};
  sheetsContext.fetch=async()=>({ok:false,json:async()=>({error:{message:"Unable to parse range: 'Pesees_Suivi'!A4:I500"}})});
  await sheetsContext.sheetsHandler(typedRequest,response);
  assert.equal(status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(body.values)),[],'An as-yet uncreated typed-weighing sheet is empty');
  sheetsContext.fetch=async()=>({ok:false,json:async()=>({error:{message:'Access denied'}})});
  await sheetsContext.sheetsHandler(typedRequest,response);
  assert.equal(status,502,'An unrelated Google error must not be reported as an empty sheet');
  sheetsContext.fetch=async()=>({ok:true,json:async()=>({values:[
    ['secret','VETERINAIRE','','Private Vet','','+221770000000','','','private@example.invalid'],
    ['old','RGA','','Ancien','','+221771111111','','','','','','OUI','','01/10/2026 10:00'],
    ['new','RGA','','Responsable','','+221772222222','','+221783333333','secret@example.invalid','','private note','OUI','','02/10/2026 10:00'],
    ['disabled','RGA','','Inactif','','+221774444444','','','','','','NON','','03/10/2026 10:00']
  ]})});
  await sheetsContext.sheetsHandler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':gerantToken},
    body:{action:'readRgaContact',sid:'SIM-FOUNDER',range:'Contacts_Refs!A4:N500'}},response);
  assert.equal(status,200);
  assert.deepEqual(JSON.parse(JSON.stringify(body.contact)),{name:'Responsable',phone:'+221772222222',whatsapp:'+221783333333'},
    'Gérant receives only the latest active RGA contact and no other contact details');
  const contactPayload=JSON.stringify({login:'rga',role:'rga',exp:Date.now()+3600000});
  const contactToken=Buffer.from(contactPayload).toString('base64')+'.'
    +require('node:crypto').createHmac('sha256',secret).update(contactPayload).digest('hex');
  const contactRow=['fixture_contact_phone_001','RGA','','Responsable','','00221 77 123 45 67','','00221781234567','','','','OUI','rga','17/12/2026 20:00'];
  let storedContact;
  const contactRedis=new Map();
  sheetsContext.fetch=async(url,options)=>{
    if(String(url).includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'SIM-TOKEN',expires_in:3600})};
    if(String(url).includes('redis.example.invalid')) {
      const command=JSON.parse(options.body),key=command[1];
      let result=null;
      if(command[0]==='SET') {
        if(command.indexOf('NX')<0||!contactRedis.has(key)) {contactRedis.set(key,command[2]);result='OK';}
      } else if(command[0]==='GET') result=contactRedis.get(key)||null;
      else if(command[0]==='EVAL') {
        const target=command[3];
        if(contactRedis.get(target)===command[4]) {
          if(command[1].indexOf("'DEL'")>=0) contactRedis.delete(target);
          else contactRedis.set(target,command[5]);
          result=1;
        } else result=0;
      }
      return {ok:true,json:async()=>({result:result})};
    }
    assert.ok(String(url).includes('/values/Contacts_Refs!')||String(url).includes('/values/Contacts_Refs%21'));
    if(options.method==='POST'||options.method==='PUT') {
      assert.ok(String(url).includes('valueInputOption=RAW'),
        'Contact writes must preserve international prefixes as text instead of formulas or numbers');
      storedContact=JSON.parse(options.body).values[0];
      assert.deepEqual(storedContact,contactRow);
      return {ok:true,json:async()=>({updatedRows:1,updates:{updatedRows:1}})};
    }
    const requestedRange=decodeURIComponent(String(url).match(/values\/([^?]+)/)[1]);
    return {ok:true,json:async()=>({range:requestedRange,majorDimension:'ROWS',values:storedContact?[storedContact]:[]})};
  };
  for(const action of ['appendTableRow','write']) {
    await sheetsContext.sheetsHandler({...request,headers:{...request.headers,'x-session-token':contactToken},
      body:{action,sid:'SIM-FOUNDER',range:action==='appendTableRow'?'Contacts_Refs!A:N':'Contacts_Refs!A4',
        values:contactRow,operationId:'fixture_contact_phone_001'}},response);
    assert.equal(status,200,JSON.stringify(body));
    assert.equal(body.ok,true,JSON.stringify(body));
  }
  await sheetsContext.sheetsHandler({...request,headers:{...request.headers,'x-session-token':gerantToken},
    body:{action:'readRgaContact',sid:'SIM-FOUNDER',range:'Contacts_Refs!A4:N500'}},response);
  assert.equal(status,200);
  assert.equal(body.contact.phone,contactRow[5],'The emergency reader receives the stored text without losing leading zeros');
  assert.equal(context._parcoursPhone(body.contact.phone),'221771234567');
  assert.equal(context._parcoursPhone(body.contact.whatsapp),'221781234567');
  const appended=[],journalRows=[],projectedRows=[],projectedSheetRows={},managerSheetRows={};
  let quarantineRows=[];
  let failNextJournalAppend=false,failNextFichePut='',failNextWeeklyUpdate='',failManagerRead=false,scoreDatesTyped=false,simulateLegacyScore=false;
  let failFounderIncidentPut='',managerCycleRow=null,cycleReadFailure=false,managerCycleFailures=0,managerCycleStatus=503;
  const redisValues=new Map();
  const scoreCycleRow=Array(19).fill('');
  scoreCycleRow[0]='2026-10-01';scoreCycleRow[1]='1';scoreCycleRow[13]=JSON.stringify([{id:'SIM01'}]);scoreCycleRow[18]='1';
  projectedSheetRows.Incidents=[['14/12/2026','SIM01','Décès à confirmer','3','Signalement fictif',
    'Décès non confirmé le 15/12/2026 par le Fondateur; bête réintégrée','OUI','2026-12-13#1']];
  const scoreSourceReads=[],scoreTypedReadUrls=[];
  const incidentMarkers={founder:'',manager:''};
  sheetsContext.fetch=async (url,options)=>{
    const manager=String(url).includes('/spreadsheets/SIM-GERANT/');
    const activeRows=manager?managerSheetRows:projectedSheetRows;
    const markerKey=manager?'manager':'founder';
    if(String(url).includes('?fields=sheets.properties(sheetId,title)')) return {ok:true,json:async()=>({sheets:[
      {properties:{sheetId:1,title:quarantineRows.length?'Quarantaine_Parcours':'Config_Cycle'}}
    ]})};
    if(String(url).includes('?fields=sheets(properties(')) return {ok:true,json:async()=>({sheets:[
      {properties:{sheetId:1,title:'Incidents',gridProperties:{rowCount:1000,columnCount:8}}}
    ]})};
    if (manager && failManagerRead) {failManagerRead=false;return {ok:false,json:async()=>({error:{message:'Simulated manager read failure'}})};}
    if(String(url).includes('redis.example.invalid')) {
      const command=JSON.parse(options.body),name=command[0];
      let result=null;
      if(name==='SET') {if(command.indexOf('NX')<0||!redisValues.has(command[1])){redisValues.set(command[1],command[2]);result='OK';}}
      else if(name==='GET') result=redisValues.get(command[1])||null;
      else if(name==='EVAL') {
        const key=command[3],previous=command[4];
        if(redisValues.get(key)===previous) {
          if(command[1].indexOf("'DEL'")>=0) redisValues.delete(key);
          else redisValues.set(key,command[5]);
          result=1;
        }
      }
      return {ok:true,json:async()=>({result:result})};
    }
    if(String(url).endsWith('/values:batchUpdate')) {
      const updates=JSON.parse(options.body).data;
      assert.equal(updates.length,2);
      if (failNextWeeklyUpdate==='before') {failNextWeeklyUpdate='';return {ok:false,json:async()=>({error:{message:'Simulated failure'}})};}
      for (const update of updates) {
        const match=/^Hebdomadaire!([BE])(\d+):[CH]\2$/.exec(update.range);
        assert.ok(match,'Only the authorized weekly answer columns may be updated');
        const row=activeRows.Hebdomadaire[Number(match[2])-4];
        const start=match[1]==='B'?1:4;
        update.values[0].forEach((value,index)=>{row[start+index]=value;});
      }
      if (failNextWeeklyUpdate==='after') {failNextWeeklyUpdate='';throw new Error('Simulated lost response');}
      return {ok:true,json:async()=>({responses:[{updatedRows:1},{updatedRows:1}]})};
    }
    var match=String(url).match(/\/values\/([^?]+)/);
    var range=match?decodeURIComponent(match[1]):'';
    if(range==='Quarantaine_Parcours!A1:D1000') return {ok:true,json:async()=>({range,values:quarantineRows})};
    scoreSourceReads.push(range);
    if(scoreDatesTyped && ['Config_Cycle!A1:S1','Incidents!A5:H200','Sante_Mortalite!A5:L200'].includes(range)) scoreTypedReadUrls.push(String(url));
    if(range==='Parcours_Gerant!A1:E50000') return {ok:true,json:async()=>({values:journalRows.slice()})};
    const formattedDates=String(url).includes('dateTimeRenderOption=FORMATTED_STRING');
    if(range==='Config_Cycle!A1:S1') {
      if(manager && managerCycleFailures>0) {
        managerCycleFailures--;
        return {ok:false,status:managerCycleStatus,json:async()=>({error:{message:'Private simulated error'}})};
      }
      if(cycleReadFailure) return {ok:false,json:async()=>({error:{message:'Simulated cycle read failure'}})};
      const row=(manager&&managerCycleRow?managerCycleRow:scoreCycleRow).slice();
      if(scoreDatesTyped&&(!formattedDates||simulateLegacyScore)) row[0]=46376;
      return {ok:true,json:async()=>({values:[row]})};
    }
    if(range==='Incidents!H1'&&options&&options.method==='PUT') {
      incidentMarkers[markerKey]=JSON.parse(options.body).values[0][0];
      return {ok:true,json:async()=>({updatedRows:1})};
    }
    if(range==='Incidents!H1:H4') return {ok:true,json:async()=>({range:range,values:[['BOAN_CYCLE_ID']]})};
    if(range==='Incidents!H1:H1000') {
      const values=[[incidentMarkers[markerKey]],[],[],[]].concat((activeRows.Incidents||[]).map(row=>row&&row[7]?[row[7]]:[]));
      return {ok:true,json:async()=>({range:range,values:values})};
    }
    if(range==='Incidents!A5:H200') {
      const rows=activeRows.Incidents||[];
      if(scoreDatesTyped&&!formattedDates) return {ok:true,json:async()=>({values:rows.map(row=>[46376,...row.slice(1)])})};
      return {ok:true,json:async()=>({values:rows})};
    }
    if(range==='Sante_Mortalite!L1:L4') return {ok:true,json:async()=>({range:range,values:[['BOAN_CYCLE_ID']]})};
    if(range==='Sante_Mortalite!A5:L200') {
      return {ok:true,json:async()=>({values:[]})};
    }
    if(range==='Ventes_Betes!L1:L3') return {ok:true,json:async()=>({range:range,values:[]})};
    if(range==='Ventes_Betes!A4:L') return {ok:true,json:async()=>({values:[]})};
    var sheet=range.split('!')[0];
    if(options && options.method==='PUT') {
      const match=/^(Fiche_Quotidienne|Hebdomadaire|SOP_Check|Incidents|Stock_Nourriture)!A(\d+):[DGH]\2$/.exec(range);
      if (!match) throw new Error('Unexpected simulated overwrite: '+range);
      if (sheet==='Fiche_Quotidienne'&&failNextFichePut==='before') {failNextFichePut='';return {ok:false,json:async()=>({error:{message:'Simulated failure'}})};}
      if (!manager&&sheet==='Incidents'&&failFounderIncidentPut==='before') {
        failFounderIncidentPut='';return {ok:false,json:async()=>({error:{message:'Simulated Founder incident failure'}})};
      }
      const row=JSON.parse(options.body).values[0];
      activeRows[sheet]=activeRows[sheet]||[];
      activeRows[sheet][Number(match[2])-(['Fiche_Quotidienne','Incidents','Stock_Nourriture'].includes(sheet)?5:4)]=row;
      projectedRows.push({sheet:sheet,row:row,manager:manager,range:range});
      if (sheet==='Fiche_Quotidienne'&&failNextFichePut==='after') {failNextFichePut='';throw new Error('Simulated lost response');}
      if (!manager&&sheet==='Incidents'&&failFounderIncidentPut==='after') {
        failFounderIncidentPut='';throw new Error('Simulated lost Founder incident response');
      }
      return {ok:true,json:async()=>({updatedRows:1})};
    }
    if(String(url).includes(':append?')) {
      var row=JSON.parse(options.body).values[0];
      if(sheet==='Parcours_Gerant' && failNextJournalAppend) {
        failNextJournalAppend=false;
        return {ok:false,json:async()=>({error:{message:'Simulated journal failure'}})};
      }
      if(sheet==='Parcours_Gerant') {appended.push(row);journalRows.push(row);}
      else {projectedRows.push({sheet:sheet,row:row,manager:manager});activeRows[sheet]=activeRows[sheet]||[];activeRows[sheet].push(row);}
      return {ok:true,json:async()=>({updates:{updatedRows:1}})};
    }
    return {ok:true,json:async()=>({values:activeRows[sheet]||[]})};
  };
  const founderPayload=JSON.stringify({login:'fondateur',role:'fondateur',exp:Date.now()+3600000});
  const founderToken=Buffer.from(founderPayload).toString('base64')+'.'
    +require('node:crypto').createHmac('sha256',secret).update(founderPayload).digest('hex');
  async function sendJournal(entry,token,reviewedCopies) {
    const result={};
    const res={setHeader:()=>{},status:function(code){result.status=code;return this;},json:function(value){result.body=value;return this;}};
    await sheetsContext.sheetsHandler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':token||gerantToken},
      body:{action:'appendParcoursJournal',sid:'SIM-FOUNDER',range:'Parcours_Gerant!A:E',values:entry,reviewedCopies}},res);
    return result;
  }
  async function sendInventory(values,sid) {
    const result={};
    const res={setHeader:()=>{},status:function(code){result.status=code;return this;},json:function(value){result.body=value;return this;}};
    await sheetsContext.sheetsHandler({method:'POST',headers:{origin:'https://boan-app-9u5e.vercel.app','x-session-token':gerantToken},
      body:{action:'append',sid:sid||'SIM-FOUNDER',range:'Stock_Nourriture!A:G',values:values}},res);
    return result;
  }
  const inventoryRow=['01/10/2026','Ripas',0,'','','','INVENTAIRE_SOIR'];
  assert.equal((await sendInventory(inventoryRow)).status,200);
  assert.equal((await sendInventory(inventoryRow)).status,200);
  assert.equal(projectedSheetRows.Stock_Nourriture.length,1,'An inventory retry must not duplicate the spreadsheet row');
  assert.equal((await sendInventory(['01/10/2026','Koray',12,'','','','INVENTAIRE_SOIR'])).status,200,
    'Different foods have separate same-day inventory identities');
  assert.equal((await sendInventory([...inventoryRow.slice(0,2),1,...inventoryRow.slice(3)])).status,409,
    'A differing same-day inventory is refused instead of silently overwriting the first count');
  assert.equal(projectedSheetRows.Stock_Nourriture[0][2],0);
  const simultaneousEntries=[
    ['fixture_event_phone_A_01','2026-10-01#1','2026-10-02','brouillon','{"answer":"=raw"}'],
    ['fixture_event_phone_B_01','2026-10-01#1','2026-10-02','brouillon','{"answer":"NON"}']
  ];
  const parallel=await Promise.all(simultaneousEntries.map(entry=>sendJournal(entry)));
  assert.equal(parallel.filter(result=>result.status===200&&result.body.ok).length,1,
    'Only one concurrent cycle writer may hold the shared lock');
  const retriedIndex=parallel.findIndex(result=>result.status!==200);
  assert.equal(parallel[retriedIndex].status,409,'A concurrent writer receives a retryable conflict');
  assert.equal((await sendJournal(simultaneousEntries[retriedIndex])).status,200,
    'The rejected event can be safely retried after the cycle lock is released');
  assert.equal(appended.length,2,'Each simultaneous event must use an append request');
  assert.equal(new Set(appended.map(row=>row[0])).size,2);
  const sameDraft=['fixture_event_phone_retry_01','2026-10-01#1','2026-10-02','brouillon','{"answer":"OUI"}'];
  assert.equal((await sendJournal(sameDraft)).status,200);
  assert.equal((await sendJournal(sameDraft)).body.duplicate,true,'Retrying the same event cannot append a duplicate row');
  const completeA=['fixture_event_complete_phone_A','2026-10-01#1','2026-10-03','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  const completeB=['fixture_event_complete_phone_B','2026-10-01#1','2026-10-03','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(completeA)).status,200);
  const correctionCopy=['fixture_corrected_copy_001',completeA[1],completeA[2],'brouillon','{"answers":{"water":"NON"}}'];
  const correctionDecisionId='decision_fixture_corrected_001';
  const correctionDecision={id:correctionDecisionId,cycle:completeA[1],day:completeA[2],choix:'copie',publiee:completeA,copie:correctionCopy};
  const correctionId='correction_'+correctionDecisionId;
  const correction={id:correctionId,cycle:completeA[1],day:completeA[2],decisionId:correctionDecisionId,publiee:completeA,copie:correctionCopy};
  quarantineRows=[['decision:'+correctionDecisionId,'decision',completeA[1],JSON.stringify(correctionDecision)],
    ['correction:'+correctionId,'correction',completeA[1],JSON.stringify(correction)]];
  const originalCount=projectedSheetRows.Fiche_Quotidienne[0][1],beforeProjectionRetry=projectedRows.length;
  projectedSheetRows.Fiche_Quotidienne[0][1]='9';
  const correctedRetry=await sendJournal(completeA);
  assert.equal(correctedRetry.status,200,'A retry acknowledges an already manually corrected report');
  assert.equal(correctedRetry.body.manualCorrection,true);
  assert.equal(projectedRows.length,beforeProjectionRetry,'A retry cannot overwrite manual corrections');
  assert.equal(projectedSheetRows.Fiche_Quotidienne[0][1],'9');
  projectedSheetRows.Fiche_Quotidienne[0][1]=originalCount;
  quarantineRows=[];
  const draftDay='2026-10-10';
  const selectedPublished=['fixture_end_to_end_draft_01',completeA[1],draftDay,'brouillon',
    JSON.stringify({answers:{...dailyAnswers,water:'NON'}})];
  const firstCopy=[...selectedPublished.slice(0,4),JSON.stringify({answers:{...dailyAnswers,water:'NON_VERIFIE'}})];
  const firstChoiceId='decision_fixture_full_first_01';
  const firstChoice={id:firstChoiceId,cycle:completeA[1],day:draftDay,choix:'publiee',publiee:selectedPublished,copie:firstCopy};
  const selectedCopy=['fixture_selected_other_01',completeA[1],draftDay,'brouillon',JSON.stringify({answers:dailyAnswers})];
  const selectedChoiceId='decision_fixture_full_draft_01';
  const selectedChoice={id:selectedChoiceId,cycle:completeA[1],day:draftDay,choix:'copie',publiee:selectedPublished,copie:selectedCopy};
  const selectedCorrectionId='correction_'+selectedChoiceId;
  const selectedCorrection={id:selectedCorrectionId,cycle:completeA[1],day:draftDay,decisionId:selectedChoiceId,
    publiee:selectedPublished,copie:selectedCopy};
  quarantineRows=[['decision:'+firstChoiceId,'decision',completeA[1],JSON.stringify(firstChoice)],
    ['decision:'+selectedChoiceId,'decision',completeA[1],JSON.stringify(selectedChoice)],
    ['correction:'+selectedCorrectionId,'correction',completeA[1],JSON.stringify(selectedCorrection)]];
  const journalLength=journalRows.length,appendedLength=appended.length,projectedLength=projectedRows.length;
  journalRows.push(selectedPublished);
  const selectedContinuation=['fixture_full_draft_next_01',completeA[1],draftDay,'brouillon',
    JSON.stringify({answers:dailyAnswers,_review:{parent:selectedPublished[0],decisions:[firstChoiceId,selectedChoiceId].sort()}})];
  assert.equal((await sendJournal(selectedContinuation,null,[firstCopy,selectedCopy])).status,200,
    'A manager can continue a selected and confirmed unlinked draft');
  const selectedFinish=['fixture_full_draft_finish_1',completeA[1],draftDay,'termine',
    JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4},sopDue:false,
      _review:{parent:selectedContinuation[0],decisions:[firstChoiceId,selectedChoiceId].sort()}})];
  assert.equal((await sendJournal(selectedFinish,null,[firstCopy,selectedCopy])).status,200,
    'The manager can explicitly finish the chosen copy and project it normally');
  assert.ok(projectedSheetRows.Fiche_Quotidienne.some(row=>row[0]==='10/10/2026'));
  journalRows.splice(journalLength);appended.splice(appendedLength);projectedRows.splice(projectedLength);
  projectedSheetRows.Fiche_Quotidienne=projectedSheetRows.Fiche_Quotidienne.filter(row=>row[0]!=='10/10/2026');
  managerSheetRows.Fiche_Quotidienne=managerSheetRows.Fiche_Quotidienne.filter(row=>row[0]!=='10/10/2026');
  quarantineRows=[];
  assert.equal((await sendJournal(completeB)).status,409,'A second finish after the first is visible must be rejected');
  const lateDraft=['fixture_late_draft_phone_01','2026-10-01#1','2026-10-03','brouillon','{"answers":{"water":"NON"}}'];
  assert.equal((await sendJournal(lateDraft)).status,409,'A late draft cannot create a new shared conflict after completion');
  assert.ok(!journalRows.some(row=>row[0]===lateDraft[0]),'The late answer remains on the phone');
  assert.equal(projectedSheetRows.Fiche_Quotidienne.length,1,'One completed day projects one existing fiche row');
  assert.equal(projectedRows.filter(item=>item.sheet==='Fiche_Quotidienne').length,2);
  assert.ok(projectedRows.filter(item=>item.sheet==='Fiche_Quotidienne').every(item=>item.range==='Fiche_Quotidienne!A5:G5'),
    'Both workbooks must receive the report inside their operational table, not a Google-detected append location');
  assert.deepEqual(managerSheetRows.Fiche_Quotidienne,projectedSheetRows.Fiche_Quotidienne,'The manager workbook receives the same daily report');
  scoreCycleRow[0]='2026-12-15';scoreCycleRow[18]='2';
  const founderDraft=['fixture_founder_manager_draft','2026-12-15#2','2026-12-15','brouillon',JSON.stringify({answers:dailyAnswers})];
  assert.equal((await sendJournal(founderDraft,founderToken)).status,200,'A Founder session can send a manager draft');
  assert.equal((await sendJournal(founderDraft,founderToken)).body.duplicate,true,'A retry of the queued draft is idempotent');
  const founderFinish=['fixture_founder_manager_finish','2026-12-15#2','2026-12-15','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(founderFinish,founderToken)).status,200,'A Founder session can finish the manager questionnaire');
  assert.ok(projectedRows.some(item=>item.sheet==='Fiche_Quotidienne'&&item.manager&&item.row[0]==='15/12/2026'));
  assert.ok(projectedRows.some(item=>item.sheet==='Fiche_Quotidienne'&&!item.manager&&item.row[0]==='15/12/2026'));
  scoreCycleRow[0]='2026-10-01';scoreCycleRow[18]='1';
  const mirrorRetry=['fixture_manager_retry_01','2026-10-01#1','2026-10-14','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  failManagerRead=true;
  const mirrorFailure=await sendJournal(mirrorRetry);
  assert.equal(mirrorFailure.status,502);
  assert.match(mirrorFailure.body.error,/Cycle impossible à vérifier/);
  assert.ok(!journalRows.some(row=>row[0]===mirrorRetry[0]),'A failed manager projection cannot finalize the journal');
  assert.ok(!projectedSheetRows.Fiche_Quotidienne.some(row=>row[0]==='14/10/2026'),'The founder projection waits for the manager projection');
  assert.equal((await sendJournal(mirrorRetry)).status,200,'A retry completes the missing manager projection');
  assert.equal(projectedSheetRows.Fiche_Quotidienne.filter(row=>row[0]==='14/10/2026').length,1);
  assert.equal(managerSheetRows.Fiche_Quotidienne.filter(row=>row[0]==='14/10/2026').length,1);
  const transientDraft=['fixture_transient_cycle_read','2026-10-01#1','2026-10-15','brouillon',JSON.stringify({answers:dailyAnswers})];
  managerCycleFailures=1;
  assert.equal((await sendJournal(transientDraft)).status,200,'A temporary cycle read failure is retried before sending');
  const persistentDraft=['fixture_persistent_cycle_read','2026-10-01#1','2026-10-16','brouillon',JSON.stringify({answers:dailyAnswers})];
  const savedConsole=sheetsContext.console,cycleLogs=[];
  sheetsContext.console={error:(...args)=>cycleLogs.push(args)};
  managerCycleFailures=2;
  assert.equal((await sendJournal(persistentDraft)).status,502,'Persistent read failures still fail closed');
  assert.ok(!journalRows.some(row=>row[0]===persistentDraft[0]),'A failed cycle verification cannot write the journal');
  managerCycleStatus=403;managerCycleFailures=2;
  assert.equal((await sendJournal(persistentDraft)).status,502);
  assert.equal(managerCycleFailures,1,'Permission failures must not be retried');
  assert.ok(cycleLogs.some(args=>args[1]&&args[1].classeur==='gerant'&&args[1].status===403),
    'Operators can distinguish workbook and HTTP failure');
  assert.doesNotMatch(JSON.stringify(cycleLogs),/Private simulated error|SIM-GERANT|SIM-FOUNDER/,
    'Diagnostics must not contain Google error text or workbook IDs');
  if (savedConsole===undefined) delete sheetsContext.console;
  else sheetsContext.console=savedConsole;
  managerCycleFailures=0;managerCycleStatus=503;
  const founderRow=['06/10/2026','1','NON','OUI','OUI','NON',''];
  projectedSheetRows.Fiche_Quotidienne.push(founderRow);
  const conflictEvent=['fixture_conflicting_fiche_01','2026-10-01#1','2026-10-06','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(conflictEvent)).status,200,'The manager replaces the founder’s same-day fiche');
  assert.deepEqual(projectedSheetRows.Fiche_Quotidienne.filter(row=>row[0]==='06/10/2026'),[gerantParcours.dailyFicheRow('2026-10-06',dailyAnswers)]);
  assert.equal((await sendJournal(conflictEvent)).status,200,'Retrying the completed replacement succeeds');
  for (const [day,failure] of [['10','before'],['11','after']]) {
    projectedSheetRows.Fiche_Quotidienne.push([day+'/10/2026','1','NON','OUI','OUI','NON','']);
    const event=['fixture_fiche_failure_'+day,'2026-10-01#1','2026-10-'+day,'termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
    failNextFichePut=failure;
    assert.equal((await sendJournal(event)).status,502,'An unconfirmed replacement must not finalize the journal');
    assert.ok(!journalRows.some(row=>row[0]===event[0]));
    assert.equal((await sendJournal(event)).status,200,'Retry must handle both failed and response-lost replacements');
    assert.deepEqual(projectedSheetRows.Fiche_Quotidienne.filter(row=>row[0]===day+'/10/2026'),[gerantParcours.dailyFicheRow('2026-10-'+day,dailyAnswers)]);
  }
  let overwriteAttempted=false;
  const deniedReplacement=await writeParcoursProjections({
    sid:'SIM-FOUNDER',cycle:'2026-10-01#1',replaceDailyFiche:true,
    projections:[{sheet:'Fiche_Quotidienne',key:'2026-10-12',values:gerantParcours.dailyFicheRow('2026-10-12',dailyAnswers)}],
    authorize:(range,values,action)=>({ok:action!=='write'}),
    fetch:async(url,options)=>{
      if (options.method==='PUT') overwriteAttempted=true;
      return {ok:true,json:async()=>({values:[['12/10/2026','1','NON','OUI','OUI','NON','']]})};
    }
  });
  assert.equal(deniedReplacement.status,403,'The targeted replacement requires write permission');
  assert.equal(overwriteAttempted,false);
  let weeklyWriteAttempted=false;
  const deniedWeekly=await writeParcoursProjections({
    sid:'SIM-FOUNDER',cycle:'2026-10-01#1',mergeWeeklyFiche:true,
    projections:[{sheet:'Hebdomadaire',key:'Semaine 2',values:['Semaine 2','2','OUI','','NON','OUI','','']}],
    authorize:(range,values,action)=>({ok:action!=='write'}),
    fetch:async(url,options)=>{
      if (options.method==='POST') weeklyWriteAttempted=true;
      return {ok:true,json:async()=>({values:[['Semaine 2','1','NON','8','NON','NON','ALERTE','']]})};
    }
  });
  assert.equal(deniedWeekly.status,403,'The weekly merge requires write permission');
  assert.equal(weeklyWriteAttempted,false);
  projectedSheetRows.Fiche_Quotidienne.push(['08/10/2026','1','NON','OUI','OUI','NON',''],['08/10/2026','2','NON','OUI','OUI','NON','']);
  const duplicateEvent=['fixture_duplicate_fiche_001','2026-10-01#1','2026-10-08','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(duplicateEvent)).status,409,'Ambiguous same-day duplicates must not be overwritten');
  assert.ok(!journalRows.some(row=>row[0]===duplicateEvent[0]),'A failed projection must not appear as a completed journal event');
  const retryEvent=['fixture_retry_journal_01','2026-10-01#1','2026-10-07','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  failNextJournalAppend=true;
  assert.equal((await sendJournal(retryEvent)).status,502);
  assert.ok(!journalRows.some(row=>row[0]===retryEvent[0]));
  assert.equal(projectedSheetRows.Fiche_Quotidienne.filter(row=>row[0]==='07/10/2026').length,1);
  assert.equal((await sendJournal(retryEvent)).status,200);
  assert.equal(projectedSheetRows.Fiche_Quotidienne.filter(row=>row[0]==='07/10/2026').length,1,'Retrying a failed journal append must not duplicate the fiche');
  const weeklyFinal=['fixture_event_weekly_projection_01','2026-10-01#1','2026-10-09','termine',JSON.stringify({answers:{...dailyAnswers,
    weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'OUI'},reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(weeklyFinal)).status,200);
  assert.equal(projectedSheetRows.Hebdomadaire.length,1);
  const weeklyConflictAnswers={...dailyAnswers,weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'OUI'};
  const weeklyConflictRow=gerantParcours.weeklyFicheRow('2026-10-16',weeklyConflictAnswers,'2026-10-01');
  projectedSheetRows.Hebdomadaire.push([weeklyConflictRow[0],'1','NON','8','NON','NON','ALERTE','Saisie direction']);
  const weeklyConflict=['fixture_event_weekly_conflict_01','2026-10-01#1','2026-10-16','termine',JSON.stringify({answers:weeklyConflictAnswers,reward:{status:'complete',points:4}})];
  failNextWeeklyUpdate='after';
  assert.equal((await sendJournal(weeklyConflict)).status,502,'An unconfirmed weekly update must not finalize the journal');
  assert.ok(!journalRows.some(row=>row[0]===weeklyConflict[0]));
  assert.equal((await sendJournal(weeklyConflict)).status,200,'A retry recognizes the already updated report');
  assert.deepEqual(projectedSheetRows.Hebdomadaire.filter(row=>row[0]===weeklyConflictRow[0]),[
    [weeklyConflictRow[0],weeklyConflictRow[1],'OUI','8','NON','OUI','SEMAINE OK','']
  ],'The manager updates the weekly answers without changing founder stock');
  const urgentAnswers={...dailyAnswers,weeklyFeed:'OUI',weeklyIncidents:'OUI',weeklyIncidentDescription:'Problème fictif',weeklyWeight:'OUI'};
  const urgentRow=gerantParcours.weeklyFicheRow('2026-10-23',urgentAnswers,'2026-10-01');
  projectedSheetRows.Hebdomadaire.push([urgentRow[0],'1','NON','1','NON','NON','SEMAINE OK','Note direction']);
  const urgentEvent=['fixture_event_weekly_urgent_01','2026-10-01#1','2026-10-23','termine',JSON.stringify({answers:urgentAnswers,reward:{status:'complete',points:4}})];
  failNextWeeklyUpdate='before';
  assert.equal((await sendJournal(urgentEvent)).status,502);
  assert.equal((await sendJournal(urgentEvent)).status,200,'A failed weekly update can be retried');
  const urgentStored=projectedSheetRows.Hebdomadaire.find(row=>row[0]===urgentRow[0]);
  assert.equal(urgentStored[3],'1','The founder stock must remain unchanged');
  assert.equal(urgentStored[6],'APPELER DIRECTION','The warning must reflect the manager incident and preserved stock');
  const duplicateWeek=gerantParcours.weeklyFicheRow('2026-10-30',weeklyConflictAnswers,'2026-10-01')[0];
  projectedSheetRows.Hebdomadaire.push([duplicateWeek,'1','OUI','2','NON','OUI','',''],[duplicateWeek,'1','OUI','3','NON','OUI','','']);
  const duplicateWeekEvent=['fixture_event_weekly_duplicate_01','2026-10-01#1','2026-10-30','termine',JSON.stringify({answers:weeklyConflictAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(duplicateWeekEvent)).status,409,'Ambiguous weekly rows must not be overwritten');
  assert.ok(!journalRows.some(row=>row[0]===duplicateWeekEvent[0]));
  projectedSheetRows.Hebdomadaire=projectedSheetRows.Hebdomadaire.filter(row=>row[0]!==duplicateWeek);
  const monthlyFinal=['fixture_event_monthly_projection_01','2026-04-01#1','2026-05-01','termine',JSON.stringify({answers:{...dailyAnswers,
    weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'OUI',facility_waterers:'OUI',facility_equipment:'OUI',
    facility_health:'OUI'},sopDue:true,reward:{status:'complete',points:4}})];
  scoreCycleRow[0]='2026-04-01';
  assert.equal((await sendJournal(monthlyFinal)).status,200);
  assert.equal(projectedSheetRows.SOP_Check.length,1);
  scoreCycleRow[0]='2026-12-13';
  const scoreSeed=['fixture_score_seed_00001','2026-12-13#1','2026-12-13','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(scoreSeed)).status,200);
  const scoreLate=['fixture_score_late_00001','2026-12-13#1','2026-12-15','termine',JSON.stringify({answers:dailyAnswers,
    reward:{status:'complete_late',points:2,cycleTotal:6,scoreExemptRanges:[{start:'2026-12-14',end:'2026-12-14'}]}})];
  const scoreLateResult=await sendJournal(scoreLate);
  assert.equal(scoreLateResult.status,200,'A late completion stores the server-recomputed cumulative total: '+JSON.stringify(scoreLateResult));
  const scoreWithExemption=['fixture_score_exempt_0001','2026-12-13#1','2026-12-16','termine',JSON.stringify({answers:dailyAnswers,
    reward:{status:'complete',points:4,cycleTotal:10,scoreExemptRanges:[{start:'2026-12-14',end:'2026-12-14'}]}})];
  const scoreExemptResult=await sendJournal(scoreWithExemption);
  assert.equal(scoreExemptResult.status,200,JSON.stringify({result:scoreExemptResult,reads:scoreSourceReads}));
  const malformedExemption=['fixture_score_bad_range_01','2026-12-13#1','2026-12-17','termine',JSON.stringify({answers:dailyAnswers,
    reward:{status:'complete',points:4,cycleTotal:14,scoreExemptRanges:[{start:'2026-12-18',end:'2026-12-19'}]}})];
  assert.equal((await sendJournal(malformedExemption)).status,400,'Exemption dates cannot extend beyond the event date');
  const forgedExemption=['fixture_score_forged_range_1','2026-12-13#1','2026-12-17','termine',JSON.stringify({answers:dailyAnswers,
    reward:{status:'complete',points:4,cycleTotal:10,scoreExemptRanges:[{start:'2026-12-15',end:'2026-12-15'}]}})];
  assert.equal((await sendJournal(forgedExemption)).status,409,'The client cannot choose a different exemption range than the canonical sheets support');
  const scoreBeforeInvalid=journalRows.length;
  const forgedScore=['fixture_score_forged_0001','2026-12-13#1','2026-12-16','termine',JSON.stringify({answers:dailyAnswers,
    reward:{status:'complete',points:4,cycleTotal:9}})];
  assert.equal((await sendJournal(forgedScore)).status,409,'A total that does not match the journal is rejected');
  assert.equal(journalRows.length,scoreBeforeInvalid,'A forged cumulative total is not appended');
  scoreCycleRow[0]='2026-12-20';scoreCycleRow[18]='2';scoreDatesTyped=true;
  const typedCycleFinish=['fixture_typed_cycle_finish_01','2026-12-20#2','2026-12-20','termine',JSON.stringify({answers:dailyAnswers,
    reward:{status:'complete',points:4,cycleTotal:4,scoreExemptRanges:[]}})];
  const queuedState={};
  const queuedStorage={getItem:key=>Object.prototype.hasOwnProperty.call(queuedState,key)?queuedState[key]:null,
    setItem:(key,value)=>{queuedState[key]=value;}};
  const pendingCompletion=gerantParcours.createQueue(queuedStorage,async entry=>(await sendJournal(entry,founderToken)).body);
  pendingCompletion.enqueue(typedCycleFinish);
  simulateLegacyScore=true;
  const rejectedCompletion=await pendingCompletion.flush('2026-12-20#2');
  assert.match(rejectedCompletion.error,/Cycle illisible/);
  assert.equal(pendingCompletion.read().length,1,'The rejected completion remains in the real local queue');
  assert.ok(!journalRows.some(row=>row[0]===typedCycleFinish[0]));
  simulateLegacyScore=false;scoreTypedReadUrls.length=0;
  const retriedCompletion=await pendingCompletion.flush('2026-12-20#2');
  assert.equal(retriedCompletion.sent,1,'A formatted Sheets cycle date must allow the queued completion to be retried');
  assert.equal(pendingCompletion.read().length,0);
  assert.deepEqual(pendingCompletion.events()[0],typedCycleFinish,'The original answers remain unchanged after retry');
  assert.equal(scoreTypedReadUrls.length,5);
  assert.ok(scoreTypedReadUrls.every(url=>url.includes('dateTimeRenderOption=FORMATTED_STRING')),
    'Cycle, incident and health dates must be read as formatted strings');
  assert.equal((await sendJournal(typedCycleFinish,founderToken)).body.duplicate,true,'Retrying the completed event stays idempotent');
  const differentCycle=['fixture_wrong_cycle_finish_01','2026-12-20#3','2026-12-20','termine',typedCycleFinish[4]];
  assert.equal((await sendJournal(differentCycle,founderToken)).status,409,'A genuinely different cycle must remain blocked');
  scoreCycleRow[0]='2026-12-13';scoreCycleRow[18]='1';scoreDatesTyped=false;
  projectedSheetRows.Incidents=[];
  scoreCycleRow[0]='2026-10-01';
  const incidentFinal=['fixture_event_incident_projection_01','2026-10-01#1','2026-10-04','termine',JSON.stringify({answers:{...dailyAnswers,
    incident:'OUI',incidentType:'sante',incidentId:'SIM01',incidentSeverity:'2',incidentDescription:'Bête blessée'},reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(incidentFinal)).status,200);
  assert.equal(projectedSheetRows.Incidents.length,1);
  projectedSheetRows.Incidents[0][5]='Soigné';
  projectedSheetRows.Incidents[0][6]='OUI';
  const closedIncidentRetry=await sendJournal(incidentFinal);
  assert.equal(closedIncidentRetry.status,200,'Retrying a closed incident must acknowledge its original projection: '+JSON.stringify({closedIncidentRetry,managerIncidents:managerSheetRows.Incidents}));
  assert.equal(projectedSheetRows.Incidents.length,1,'Retrying must not duplicate a closed incident');
  assert.equal(projectedSheetRows.Incidents[0][6],'OUI','Retrying must not reopen an incident');
  projectedSheetRows.Incidents[0][4]='Description modifiée';
  assert.equal((await sendJournal(incidentFinal)).status,409,'A different incident must still be rejected');
  projectedSheetRows.Incidents[0][4]='Bête blessée';
  const pendingDeathAnswers={...dailyAnswers,incident:'OUI',incidentType:'deces',incidentId:'SIM02',incidentSeverity:'3',incidentDescription:'Bête morte'};
  const pendingDeathDraft=['fixture_pending_death_projection_01','2026-10-01#1','2026-10-05','brouillon',JSON.stringify({answers:pendingDeathAnswers})];
  const deathStorage={};
  const deathQueue=gerantParcours.createQueue({getItem:key=>deathStorage[key]||null,setItem:(key,value)=>{deathStorage[key]=value;}},
    async entry=>(await sendJournal(entry)).body);
  deathQueue.enqueue(pendingDeathDraft);
  const beforeDeathWrites=projectedRows.length,beforeDeathJournal=journalRows.length;
  scoreCycleRow[0]='2026-12-13';
  const staleDraft=['fixture_stale_non_death_01','2026-10-01#1','2026-10-05','brouillon','{"answers":{"water":"OUI"}}'];
  assert.equal((await sendJournal(staleDraft)).status,409,'An ordinary draft from an old cycle must remain local');
  const staleFinish=['fixture_stale_finished_01','2026-10-01#1','2026-10-05','termine',JSON.stringify({answers:dailyAnswers})];
  assert.equal((await sendJournal(staleFinish)).status,409,'An old completed fiche must not be projected into the current cycle');
  assert.equal(projectedRows.length,beforeDeathWrites);
  assert.equal(journalRows.length,beforeDeathJournal);
  assert.match((await deathQueue.flush(pendingDeathDraft[1])).error,/cycle a changé/i);
  assert.equal(deathQueue.read().length,1,'A report from an old cycle stays on the phone');
  assert.equal(projectedRows.length,beforeDeathWrites,'An old report is not projected into a new cycle');
  assert.equal(journalRows.length,beforeDeathJournal,'An old report is not marked synchronized');
  scoreCycleRow[0]='2026-10-01';managerCycleRow=scoreCycleRow.slice();managerCycleRow[18]='2';
  assert.match((await deathQueue.flush(pendingDeathDraft[1])).error,/classeur/i,'Divergent workbook cycles block the report');
  assert.equal(projectedRows.length,beforeDeathWrites);
  managerCycleRow[0]='date illisible';
  assert.match((await deathQueue.flush(pendingDeathDraft[1])).error,/cycle illisible/i);
  assert.equal(projectedRows.length,beforeDeathWrites);
  managerCycleRow=null;cycleReadFailure=true;
  assert.match((await deathQueue.flush(pendingDeathDraft[1])).error,/impossible à vérifier/i);
  assert.equal(projectedRows.length,beforeDeathWrites);
  cycleReadFailure=false;
  assert.equal((await deathQueue.flush(pendingDeathDraft[1])).sent,1,'A matching cycle allows the original declaration to be sent');
  assert.equal(deathQueue.read().length,0);
  assert.equal(projectedSheetRows.Incidents.length,2);
  assert.deepEqual(projectedSheetRows.Incidents[1],['05/10/2026','SIM02','Décès à confirmer','3','Bête morte','','NON','2026-10-01#1']);
  const finalDeath=['fixture_pending_death_finish_01','2026-10-01#1','2026-10-05','termine',JSON.stringify({answers:pendingDeathAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(finalDeath)).status,200,'Completing the day acknowledges the pending-death projection');
  assert.equal(projectedSheetRows.Incidents.length,2,'A death declared in a draft is not duplicated on finalization');
  scoreCycleRow[0]='2026-10-01';
  for (const [day,failure] of [['18','before'],['19','after']]) {
    const entry=['fixture_partial_incident_'+day,'2026-10-01#1','2026-10-'+day,'termine',JSON.stringify({answers:{...dailyAnswers,
      incident:'OUI',incidentType:'eau',incidentId:'__tous__',incidentSeverity:'2',incidentDescription:'Abreuvoir vide'},
      reward:{status:'complete',points:4}})];
    const local={};
    const queue=gerantParcours.createQueue({getItem:key=>local[key]||null,setItem:(key,value)=>{local[key]=value;}},
      async event=>(await sendJournal(event)).body);
    queue.enqueue(entry);
    failFounderIncidentPut=failure;
    const failed=await queue.flush(entry[1]);
    assert.match(failed.error,/Classeur Fondateur/);
    assert.equal(queue.read().length,1,'A missing Founder confirmation must keep the original questionnaire queued');
    assert.ok(!journalRows.some(row=>row[0]===entry[0]),'No completed journal event before both workbooks confirm');
    assert.equal(managerSheetRows.Incidents.filter(row=>row[0]===day+'/10/2026').length,1);
    assert.equal((await queue.flush(entry[1])).sent,1,'Retry the unchanged report after a partial two-workbook transfer');
    assert.equal(queue.read().length,0);
    for (const rows of [managerSheetRows,projectedSheetRows]) {
      assert.deepEqual(rows.Incidents.filter(row=>row[0]===day+'/10/2026'),[
        [day+'/10/2026','','Eau','2','Abreuvoir vide','','NON','2026-10-01#1']
      ],'The incident must reach both workbooks once, with the expected columns');
      assert.deepEqual(rows.Fiche_Quotidienne.filter(row=>row[0]===day+'/10/2026'),[
        gerantParcours.dailyFicheRow(entry[2],JSON.parse(entry[4]).answers)
      ],'The complete daily fiche must also reach both workbooks once');
    }
  }
  Array.from(redisValues.keys()).filter(key=>key.indexOf(':day:')>=0).forEach(key=>redisValues.delete(key));
  const afterLockExpiry=['fixture_event_complete_phone_C','2026-10-01#1','2026-10-03','termine',JSON.stringify({answers:dailyAnswers,reward:{status:'complete',points:4}})];
  assert.equal((await sendJournal(afterLockExpiry)).status,409,'An existing terminal journal event still blocks a second finish after lock expiry');
  const uncertainDay=['fixture_event_uncertain_01','2026-10-01#1','2026-10-30','incertain','{"answers":{},"unknownQuestion":"morning"}'];
  assert.equal((await sendJournal(uncertainDay)).status,200);
  assert.equal((await sendJournal(uncertainDay)).body.duplicate,true,'An acknowledged uncertain report can be retried');
  assert.equal((await sendJournal(['fixture_after_uncertain_01','2026-10-01#1','2026-10-30','brouillon','{"answers":{}}'])).status,409,
    'A draft cannot be appended after an uncertain report');
  sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN='';
  const beforeUnavailableLock=journalRows.length;
  assert.equal((await sendJournal(['fixture_event_phone_A_02','2026-10-01#1','2026-10-02','brouillon','{}'])).status,503,
    'All questionnaire writes require the shared cycle protection');
  assert.equal(journalRows.length,beforeUnavailableLock,'An unprotected event must not be written');
  sheetsContext.process.env.UPSTASH_REDIS_REST_TOKEN=savedRedisToken;
  sheetsContext.fetch=async(url,options)=>{
    if(String(url).includes('redis.example.invalid')) {
      const command=JSON.parse(options.body),name=command[0];
      let result=null;
      if(name==='SET') {if(command.indexOf('NX')<0||!redisValues.has(command[1])){redisValues.set(command[1],command[2]);result='OK';}}
      else if(name==='GET') result=redisValues.get(command[1])||null;
      else if(name==='EVAL') {
        const key=command[3],previous=command[4];
        if(redisValues.get(key)===previous) {
          if(command[1].indexOf("'DEL'")>=0) redisValues.delete(key);
          else redisValues.set(key,command[5]);
          result=1;
        }
      }
      return {ok:true,json:async()=>({result:result})};
    }
    return {ok:true,json:async()=>({})};
  };
  assert.equal((await sendJournal(['fixture_event_phone_A_03','2026-10-01#1','2026-10-02','brouillon','{}'])).status,502,'An unconfirmed append must not report success');
}

async function checkOfflineCycleReplay() {
  let raw='{invalid',dropWrites=false,storageUnavailable=false,replayCount=0;
  const statuses=[],badge={style:{},textContent:'',title:''};
  const guarded=vm.createContext({
    S:{user:'fondateur',sessionToken:'SIM'},ONLINE:true,_offlineWriteFlushRunning:false,_offlineWritesReadFailed:false,
    OFFLINE_WRITES_ERROR:'File locale inaccessible ou invalide',
    LIVE:{source:'live',_readWarnings:[]},_LIVE_LOADING:false,
    localStorage:{
      getItem:()=>{if (storageUnavailable) throw new Error('storage unavailable');return raw;},
      setItem:(key,value)=>{if (!dropWrites) raw=value;}
    },
    _offlineCycleScoped:()=>false,console:{error:()=>{}},
    sheetsProxy:async()=>({ok:true,row:5}),_clearSheetReadCache:()=>{},
    _cycleSetupPending:()=>false,setStatusMsg:message=>statuses.push(message),r:()=>{},
    _treasuryReadPending:()=>null,_treasuryDurableRead:()=>null,TREASURY_LEDGER_STATE:{busy:false,assignmentPending:null},
    document:{querySelector:()=>badge},
    _replayOfflineWrite:async()=>{replayCount++;raw='[]';return {ok:true};}
  });
  for (const name of ['_offlineWrites','_offlineWritesForMutation','_persistOfflineWrites','_enqueueOfflineWrite',
    '_removeOfflineWrite','_sendOfflineTableWrite','_flushOfflineWrites','_updateSyncStatusUI',
    '_parcoursHasPendingSourceWrites','_parcoursMethodPending','loadLiveData','saveCycle']) {
    let source='';
    for (const line of html.slice(html.indexOf('function '+name+'(')).split('\n')) {
      source+=line+'\n';
      try {new vm.Script(source).runInContext(guarded);break;} catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
  }
  assert.equal(guarded._enqueueOfflineWrite('F','Incidents!A:G',['x'],null),null);
  assert.equal(raw,'{invalid','A corrupt queue must not be overwritten');
  assert.equal(guarded._removeOfflineWrite('one'),false);
  assert.equal(raw,'{invalid');
  for (const invalid of ['{invalid','{}','[{}]','[{"id":"one","sid":"F","range":"Incidents!A:G"}]']) {
    raw=invalid;
    assert.equal(guarded._offlineWrites(),null,'Malformed queue is unknown, not empty');
    assert.equal(guarded._parcoursHasPendingSourceWrites(),true,'Unverifiable source writes prevent confirmation');
    assert.equal(guarded._parcoursMethodPending(),true,'Unverifiable configuration is not confirmed');
    assert.equal((await guarded._flushOfflineWrites()).ok,false);
    assert.equal((await guarded.loadLiveData()).ok,false);
    guarded._updateSyncStatusUI();
    assert.match(badge.title,/File locale inaccessible ou invalide/);
    assert.equal(raw,invalid,'Reading and failed synchronization preserve the original bytes');
  }
  assert.equal(replayCount,0,'An unreadable queue is never replayed');
  guarded.saveCycle();
  assert.match(guarded.S.msg,/File locale inaccessible ou invalide/,'A cycle transition is blocked when the queue cannot be checked');
  let independentFlushes=0;
  guarded.S.user='gerant';
  guarded._parcoursQuarantineSync=()=>{};
  guarded._parcoursDeathReportFlush=()=>{independentFlushes++;};
  assert.equal((await guarded._flushOfflineWrites()).ok,false);
  assert.equal(independentFlushes,1,'The independent death-report queue remains eligible for synchronization');
  guarded.S.user='fondateur';
  storageUnavailable=true;
  assert.equal(guarded._offlineWrites(),null,'Storage access errors are not an empty queue');
  assert.equal((await guarded._flushOfflineWrites()).ok,false);
  storageUnavailable=false;
  raw=null;
  assert.equal(guarded._offlineWrites().length,0,'An absent queue is empty');
  raw=JSON.stringify([{id:'one',sid:'F',range:'Incidents!A:G',vals:['x']}]);
  assert.equal(guarded._offlineWrites().length,1,'A valid queue remains readable after recovery');
  const pendingRaw=raw;
  guarded.saveCycle();
  assert.match(guarded.S.msg,/saisies sont en attente/i,'A new cycle must wait for this device’s queued writes');
  assert.equal(raw,pendingRaw,'Blocking a transition must not discard queued writes');
  raw='[]';
  guarded._treasuryReadPending=()=>({input:{id:'pending'},uncertain:true});
  guarded.saveCycle();
  assert.match(guarded.S.msg,/trésorerie.*vérifier/i,'An uncertain financial operation blocks a new transition');
  guarded._treasuryReadPending=role=>role==='rga'?{input:{id:'pending'},uncertain:true}:null;
  guarded.saveCycle();
  assert.match(guarded.S.msg,/trésorerie.*vérifier/i,'A pending RGA financial operation on the same device blocks a founder transition');
  guarded._treasuryReadPending=()=>{throw new Error('inaccessible');};
  guarded.saveCycle();
  assert.match(guarded.S.msg,/Impossible de vérifier les opérations de trésorerie/i);
  guarded._treasuryReadPending=()=>null;
  guarded._treasuryDurableRead=kind=>kind==='assignment'?{events:[{}]}:null;
  guarded.saveCycle();
  assert.match(guarded.S.msg,/trésorerie.*vérifier/i,'A persisted assignment blocks a new transition after reload');
  guarded._treasuryDurableRead=kind=>kind==='savings'?{input:{}}:null;
  guarded.saveCycle();
  assert.match(guarded.S.msg,/trésorerie.*vérifier/i,'A persisted savings movement blocks a new transition after reload');
  guarded._treasuryDurableRead=()=>null;
  guarded.TREASURY_LEDGER_STATE.busy=true;
  guarded.saveCycle();
  assert.match(guarded.S.msg,/trésorerie.*cours/i,'An in-flight financial operation blocks a new transition');
  guarded.TREASURY_LEDGER_STATE.busy=false;
  guarded.TREASURY_LEDGER_STATE.savingsPending={id:'pending'};
  guarded.saveCycle();
  assert.match(guarded.S.msg,/trésorerie.*vérifier/i,'An uncertain savings operation blocks a new transition');
  guarded.TREASURY_LEDGER_STATE.savingsPending=null;
  guarded.MODAL={open:true,cycleEffectsAccepted:false};
  guarded.saveCycle();
  assert.match(guarded.S.msg,/confirme avoir compris les données/i,'A new transition requires explicit review');
  raw=pendingRaw;
  guarded.CYCLE={initialized:true,dateDebut:'2026-10-01'};
  guarded.MODAL={open:true};
  guarded._cycleClosureData=()=>({});
  guarded._cycleClosureValidationError=()=>'Clôture à vérifier';
  guarded.saveCycle(true);
  assert.equal(guarded.S._clotureError,'Clôture à vérifier','An already-started transition is not blocked by the initial queue check');
  assert.equal((await guarded._flushOfflineWrites()).sent,1,'The recovered queue can be replayed');
  assert.equal(replayCount,1);
  guarded.LIVE.source='live';
  guarded._updateSyncStatusUI();
  assert.match(badge.title,/synced/);
  const remainingEntry={id:'two',sid:'F',range:'Incidents!A:G',vals:['y']};
  raw=JSON.stringify([{id:'one',sid:'F',range:'Incidents!A:G',vals:['x']},remainingEntry]);
  guarded._replayOfflineWrite=async item=>{
    if (item.id==='one') {raw=JSON.stringify([remainingEntry]);return {ok:true};}
    return {ok:false,err:'Panne simulée'};
  };
  assert.equal((await guarded._flushOfflineWrites()).sent,1);
  assert.match(statuses[statuses.length-1],/^err:1 saisie\(s\) toujours en attente/,
    'A partial replay does not mask the remaining unsynchronized entry');
  replayCount=0;
  raw=JSON.stringify([{id:'one',sid:'F',range:'Incidents!A:G',vals:['x']},remainingEntry]);
  guarded._replayOfflineWrite=async()=>{replayCount++;raw='{interrupted';return {ok:true};};
  const interrupted=await guarded._flushOfflineWrites();
  assert.equal(interrupted.ok,false,'A queue becoming unreadable stops the remaining replay');
  assert.equal(interrupted.sent,1);
  assert.equal(replayCount,1);
  assert.equal(raw,'{interrupted');
  assert.ok(statuses.some(message=>message.includes('File locale inaccessible ou invalide')));
  const app={innerHTML:''};
  const render=vm.createContext({
    S:{page:'app'},SB:{open:false},MODAL:{open:false},CONFIRM:{open:false},
    _renderInProgress:false,_renderQueued:false,_setBodyScrollLock:()=>{},_stockPageRestore:()=>{},
    _offlineWrites:()=>guarded._offlineWrites(),OFFLINE_WRITES_ERROR:guarded.OFFLINE_WRITES_ERROR,
    document:{activeElement:null,getElementById:()=>app},pageApp:()=>'<main>Application</main>'
  });
  let renderSource='';
  for (const line of html.slice(html.indexOf('function _renderNow(')).split('\n')) {
    renderSource+=line+'\n';
    try {new vm.Script(renderSource).runInContext(render);break;} catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  render._renderNow();
  assert.match(app.innerHTML,/role="alert"/,'An unreadable queue is visible in the application');
  assert.match(app.innerHTML,/<main>Application<\/main>/,'The warning does not hide the rest of the application');
  raw='[]';
  render.S.msg='err:'+guarded.OFFLINE_WRITES_ERROR;
  render._renderNow();
  assert.doesNotMatch(app.innerHTML,/role="alert"/,'The warning disappears after the queue is readable');
  assert.equal(render.S.msg,'','The resolved storage error does not remain as a stale status');

  const focusedCalendarInput={tagName:'INPUT',value:'Réunion en cours',selectionStart:5,selectionEnd:5,
    focus:()=>{focusedCalendarInput.focused=true;},setSelectionRange:(start,end)=>{focusedCalendarInput.selection=[start,end];}};
  const oldCalendar={contains:element=>element===focusedCalendarInput};
  let currentCalendar=oldCalendar;
  const newCalendar={parentNode:{replaceChild:(existing,replacement)=>{
    assert.equal(existing,oldCalendar);
    assert.equal(replacement,newCalendar);
    currentCalendar=existing;
  }}};
  Object.defineProperty(app,'innerHTML',{configurable:true,set:()=>{currentCalendar=newCalendar;}});
  render.S.tab='calendrier';
  render.document.activeElement=focusedCalendarInput;
  render.document.getElementById=id=>id==='app'?app:id==='calendar-content'?currentCalendar:null;
  render._renderNow();
  assert.equal(currentCalendar,oldCalendar,'A page refresh keeps the live calendar DOM');
  assert.equal(focusedCalendarInput.value,'Réunion en cours','An unfinished calendar draft is preserved');
  assert.equal(focusedCalendarInput.focused,true,'The calendar input regains focus');
  assert.deepEqual(focusedCalendarInput.selection,[5,5]);

  for (const kind of ['weighing','care']) for (const outcome of ['resolved','rejected','draft-failure']) {
    let readable=true,finish,reject,draft;
    const form=kind==='weighing'
      ?{stage:2,pending:false,method:'balance',id:'B01',date:'2026-10-03',time:'10:00',weight:'300'}
      :{pending:false,id:'B01',eventId:'care1',date:'2026-10-03',description:'Soin'};
    const screen={context:'fixture',day:'2026-10-03',weighingMethod:'balance',step:0,answers:{},animals:['B01'],
      weighingInput:kind==='weighing'?form:null,careInput:kind==='care'?form:null};
    const inFlight=vm.createContext({
      GERANT_PARCOURS_SCREEN:screen,GERANT_PARCOURS_GROUP_JOB:null,CYCLE:{dateDebut:'2026-10-01'},SID:{fondateur:'F',gerant:'G'},
      S:{},lsSet:(key,value)=>{if(outcome==='draft-failure') return false;draft=value;return true;},
      lsGet:()=>draft,
      OFFLINE_WRITES_ERROR:guarded.OFFLINE_WRITES_ERROR,
      BoanGerantParcours:{questionsForDay:()=>[kind==='weighing'
        ?{key:'weighing',animalId:'B01'}:{key:'protocol',animalId:'B01',eventId:'care1',eventLabel:'Soin'}]},
      _parcoursScreenCurrent:()=>true,_offlineWrites:()=>readable?[]:null,
      _balanceWeighingValidationError:()=>'',_typedWeighingDateError:()=>'',
      normalizeCycleDate:value=>value,isoToFr:value=>value,r:()=>{},
      _appendTypedWeighingRow:()=>new Promise((resolve,fail)=>{finish=resolve;reject=fail;}),
      _parcoursAppendCareRow:()=>new Promise((resolve,fail)=>{finish=resolve;reject=fail;})
    });
    const method=kind==='weighing'?'_parcoursScreenSaveWeighing':'_parcoursScreenSaveCare';
    for (const name of ['_parcoursInputDraftKey','_parcoursGroupKey','_parcoursPersistInput','_parcoursRestoreInput','_parcoursMarkInputUncertain',method]) {
      new vm.Script(context[name].toString()).runInContext(inFlight);
    }
    const saving=inFlight[method]();
    assert.equal(screen.busy,true);
    readable=false;
    if (outcome==='rejected') reject(new Error('simulated lost response')); else finish({ok:true});
    assert.equal((await saving).ok,false);
    assert.equal(screen.busy,false,'An unreadable queue does not leave the form permanently busy');
    assert.equal(form.pending,true,'An uncertain in-flight write cannot be resubmitted as new');
    assert.match(form.error,/Envoi à vérifier/);
    if (outcome==='draft-failure') {
      assert.match(form.error,/Garde cette page ouverte/,'An unsaved uncertainty marker requires keeping the page open');
    } else {
      assert.equal(draft.needsReview,true,'The uncertainty marker is persisted separately from the unreadable queue');
      const restored={context:'fixture',day:screen.day,weighingMethod:'balance',step:0,answers:{},animals:['B01']};
      inFlight._parcoursRestoreInput(restored);
      const restoredForm=kind==='weighing'?restored.weighingInput:restored.careInput;
      assert.equal(restoredForm.pending,true,'Reopening preserves the block against a duplicate submission');
      assert.match(restoredForm.error,/direction/);
      const savedDraft=draft;
      const other={context:'fixture',day:screen.day,weighingMethod:'balance',step:0,answers:{},animals:['B01'],
        weighingInput:kind==='weighing'?{...form,pending:false,needsReview:false}:null,
        careInput:kind==='care'?{...form,pending:false,needsReview:false}:null};
      assert.equal(inFlight._parcoursPersistInput(other,kind),false,'Another draft cannot overwrite an unresolved marker');
      assert.equal(draft,savedDraft);
      inFlight.GERANT_PARCOURS_SCREEN=other;readable=true;
      assert.equal((await inFlight[method]()).ok,false,'An unresolved marker blocks another submission');
      assert.match((kind==='weighing'?other.weighingInput:other.careInput).error,/direction/);
    }
  }
  raw=JSON.stringify([{id:'one',sid:'F',range:'Incidents!A:G',vals:['x']}]);
  dropWrites=true;
  const removal=await guarded._sendOfflineTableWrite({id:'one',sid:'F',range:'Incidents!A:G',vals:['x']});
  assert.equal(removal.ok,false,'An unconfirmed local removal must not report complete synchronization');
  assert.equal(removal.requiresReview,true);
  assert.match(removal.error,/confirmée dans Sheets/);
  assert.equal(JSON.parse(raw).length,1);
  const queue=[],calls=[];
  let remoteCycle='2026-10-01',mirrorCycle='2026-10-01',remoteRow=['03/10/2026','SIM01','Autre'];
  const sandbox=vm.createContext({
    CYCLE:{initialized:true,dateDebut:'2026-10-01',numCycle:1},
    SID:{fondateur:'F',gerant:'G'},BoanGerantParcours:gerantParcours,
    TABLE_RANGES:{Incidents:{start:5,end:200}},
    normalizeCycleDate:value=>value||'',_cycleSetupPending:()=>false,
    _offlineWrites:()=>queue,_offlineWritesForMutation:()=>queue,_persistOfflineWrites:()=>true,
    _removeOfflineWrite:id=>{const index=queue.findIndex(item=>item.id===id);if(index>=0)queue.splice(index,1);return true;},
    _clearSheetReadCache:()=>{},_columnName:()=> 'C',
    _rowMatchesWrite:(row,values)=>JSON.stringify(row)===JSON.stringify(values),
    _rowIsEmpty:row=>!row||row.length===0,
    _firstUnreservedTableRow:()=>{throw new Error('an uncertain target must not be reallocated');},
    _sendOfflineTableWrite:async item=>{
      calls.push({action:'appendTableRow',sid:item.sid,range:item.range,values:item.vals,targetLine:item.targetLine});
      if (remoteRow&&remoteRow.length&&JSON.stringify(remoteRow)!==JSON.stringify(item.vals)) {
        return {ok:false,requiresReview:true,error:'Ligne réservée à vérifier'};
      }
      if (!remoteRow||!remoteRow.length) remoteRow=item.vals;
      const index=queue.findIndex(saved=>saved.id===item.id);
      if(index>=0)queue.splice(index,1);
      return {ok:true,duplicate:JSON.stringify(remoteRow)===JSON.stringify(item.vals)};
    },
    readSheet:async(sid)=>{const date=sid==='F'?remoteCycle:mirrorCycle;return date?[[date]]:null;},
    sheetsProxy:async(action,sid,range,values)=>{
      calls.push({action,sid,range,values});
      return action==='read'?{ok:true,values:[remoteRow]}:{ok:true};
    },
    console:console
  });
  new vm.Script([
    context._offlineCycleScoped.toString(),context._offlineCycleKey.toString(),
    context._enqueueOfflineWrite.toString(),actualReplayOfflineWrite.toString()
  ].join('\n')).runInContext(sandbox);
  const values=['03/10/2026','SIM01','Autre'];
  const item=sandbox._enqueueOfflineWrite('F','Incidents!A:G',values,5);
  assert.equal(item.cycle,'2026-10-01#1','A new offline event retains its cycle identity');
  const old={...item,id:'legacy',cycle:undefined};
  assert.equal((await sandbox._replayOfflineWrite(old)).quarantined,true,'Legacy entries without a cycle stay local');
  sandbox.CYCLE.numCycle=2;
  assert.equal((await sandbox._replayOfflineWrite(item)).quarantined,true,'A same-day cycle change prevents replay');
  sandbox.CYCLE.numCycle=1;
  mirrorCycle='2026-11-01';
  assert.equal((await sandbox._replayOfflineWrite(item)).quarantined,true,'Different workbook cycles prevent replay');
  mirrorCycle=null;
  assert.equal((await sandbox._replayOfflineWrite(item)).quarantined,true,'An unreadable workbook cycle prevents replay');
  assert.equal(calls.length,0,'No incident reads or writes occur when cycle validation fails');
  mirrorCycle=remoteCycle;
  const normalRead=sandbox.readSheet;
  sandbox.readSheet=async sid=>{sandbox.SID.gerant='OTHER';return normalRead(sid);};
  assert.equal((await sandbox._replayOfflineWrite(item)).quarantined,true,'A changed workbook while reading prevents replay');
  sandbox.SID.gerant='G';sandbox.readSheet=normalRead;
  remoteRow=['03/10/2026','SIM02','Autre'];
  const conflict=await sandbox._replayOfflineWrite(item);
  assert.equal(conflict.ok,false);
  assert.match(conflict.err,/à vérifier/,'A changed target needs manual review');
  assert.equal(calls.filter(call=>call.action==='appendTableRow').length,1,'A stale local target is checked by the server before writing');
  remoteRow=[];
  assert.equal((await sandbox._replayOfflineWrite(item)).ok,true,
    'A checkpointed operation can safely write its still-empty reserved row');
  assert.equal(calls.filter(call=>call.action==='appendTableRow').length,2);
  remoteRow=values;
  assert.equal((await sandbox._replayOfflineWrite(item)).ok,true,'The same row confirms an earlier successful write');
  assert.equal(calls.filter(call=>call.action==='appendTableRow').length,3);
  calls.length=0;
  sandbox._firstUnreservedTableRow=()=>6;
  const unsent=sandbox._enqueueOfflineWrite('F','Incidents!A:G',values,null);
  assert.equal((await sandbox._replayOfflineWrite(unsent)).ok,true,'A write with no previous target can be allocated');
  assert.equal(calls.filter(call=>call.action==='appendTableRow').length,1);
}

async function checkQuarantineUi() {
  const keys=['S','SID','CYCLE','ONLINE','localStorage','BoanGerantParcours','GERANT_QUARANTINE',
    'FONDATEUR_QUARANTINE','sheetsProxy','_cycleSetupPending','r'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const data=new Map(),copies=[];
  let failing=false;
  const storage={getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,value)};
  const cycle='2026-11-01#2';
  const oldAnswers={headcount:'4',morning:'OUI',incident:'NON',incidentDescription:'<img src=x>'};
  const old=['fixture_old_journal_001','2026-10-01#1','2026-10-04','termine',
    JSON.stringify({answers:JSON.stringify(oldAnswers),sopDue:true,reward:{status:'complete',points:4}})];
  const active=['fixture_new_journal_001',cycle,'2026-11-02','brouillon','{"answers":{}}'];
  const journal=gerantParcours.createQueue(storage,async()=>({ok:true}),'SIM_F');
  journal.enqueue(old);journal.enqueue(active);
  const death=gerantParcours.createDeathReportQueue(storage,async()=>({ok:false}),'SIM_F');
  death.enqueue({id:'fixture_old_death_0001',cycle:'2026-10-01#1',day:'2026-10-04',animalId:'SIM01',
    description:'Signalement fictif',health:{treatment:'',cost:'',result:'',bodyCondition:'',mucosa:'',sopLabel:'',sopId:''}});
  const generic={id:'legacy-local',sid:'SIM_F',range:'Incidents!A:G',vals:['04/10/2026','SIM01']};
  data.set('boanr_offline_writes',JSON.stringify([generic,{...generic,id:'current-local',cycle:cycle}]));
  try {
    Object.assign(context,{S:{user:'gerant',sessionToken:'SIM'},SID:{fondateur:'SIM_F',gerant:'SIM_G'},
      CYCLE:{initialized:true,dateDebut:'2026-11-01',numCycle:2},ONLINE:true,localStorage:storage,
      BoanGerantParcours:gerantParcours,GERANT_QUARANTINE:{running:null,sent:{},error:''},FONDATEUR_QUARANTINE:null,
      _cycleSetupPending:()=>false,r:()=>{},
      sheetsProxy:async(action,sid,range,value)=>{
        assert.equal(sid,'SIM_F');
        if (action==='saveParcoursQuarantine') {
          if (failing) return {ok:false,error:'Panne simulée'};
          assert.equal(require('../api/parcours-quarantine.cjs').validate(value,['SIM_F','SIM_G']),true);
          copies.push(JSON.parse(JSON.stringify(value)));
          return {ok:true,confirmed:true};
        }
        assert.equal(action,'readParcoursQuarantine');
        return {ok:true,records:copies,nextOffset:null};
      }});
    const result=await context._parcoursQuarantineSync();
    assert.equal(result.sent,3,'Only the three old or cycle-unknown events are copied');
    assert.deepEqual(copies.map(item=>item.kind).sort(),['deces','ecriture','parcours']);
    assert.equal(journal.read().length,2,'Copying never removes the original pending answers');
    assert.equal(death.read().pending.length,1);
    assert.equal(JSON.parse(data.get('boanr_offline_writes')).length,2);
    assert.equal((await context._parcoursQuarantineSync()).sent,0,'A confirmed copy is not resent continuously');
    context.S.user='fondateur';
    context._parcoursQuarantineHtml();
    await Promise.resolve();
    const html=context._parcoursQuarantineHtml();
    assert.match(html,/Copies à vérifier/);
    assert.match(html,/Copies non intégrées aux fiches/,
      'The review notice appears when quarantined copies are present');
    assert.match(html,/Parcours du 04\/10\/2026/,'Legacy journal rows show a readable date and status');
    assert.match(html,/Bêtes comptées/,'Nested serialized answers are rendered as labeled fields');
    assert.match(html,/Contrôle SOP exigible/);
    assert.match(html,/4 points/);
    assert.match(html,/&lt;img src=x&gt;/,'Quarantined descriptions are escaped in the founder view');
    assert.doesNotMatch(html,/&quot;answers&quot;/,'The raw serialized answers are not shown to the founder');
    assert.doesNotMatch(html,/<img src=x>/);
    context.FONDATEUR_QUARANTINE.records=[];
    assert.doesNotMatch(context._parcoursQuarantineHtml(),/Copies non intégrées aux fiches/,
      'The review notice is hidden when there are no quarantined copies');
    context.S.user='gerant';failing=true;
    journal.enqueue(['fixture_another_old_01','2026-10-01#1','2026-10-05','brouillon','{"answers":{}}']);
    assert.equal((await context._parcoursQuarantineSync()).ok,false);
    assert.match(context.GERANT_QUARANTINE.error,/Panne simulée/);
    assert.equal(journal.read().length,3,'A failed copy never removes local answers');

    journal.enqueue(['fixture_another_old_02','2026-10-01#1','2026-10-06','brouillon','{"answers":{}}']);
    let resolveCopy,requests=0;
    context.sheetsProxy=()=>{requests++;return new Promise(resolve=>{resolveCopy=resolve;});};
    const pending=context._parcoursQuarantineSync();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(requests,1);
    context.S.sessionToken='NEW_SESSION';
    resolveCopy({ok:true,confirmed:true});
    assert.equal((await pending).ok,false,'A session change stops subsequent copies');
    assert.equal(requests,1);
    assert.equal(journal.read().length,4,'The interrupted copy retains all local answers');

    context.S.user='fondateur';
    let resolvePage;
    context.sheetsProxy=()=>new Promise(resolve=>{resolvePage=resolve;});
    context._parcoursQuarantinePage(0);
    const stalePage=context.FONDATEUR_QUARANTINE;
    context.S.sessionToken='ANOTHER_SESSION';
    resolvePage({ok:true,records:[{kind:'deces',cycle:'old',payload:{description:'ancien'}}],nextOffset:null});
    await Promise.resolve();
    assert.equal(stalePage.loading,true,'A late response cannot populate the previous session');
  } finally {keys.forEach(key=>{context[key]=saved[key];});}
}

async function checkConflictCopySend() {
  const keys=['S','SID','ONLINE','GERANT_PARCOURS_SCREEN','_parcoursScreenCurrent','_parcoursController',
    '_offlineCycleKey','_cycleSetupPending','sheetsProxy','r'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const rows=[['fixture_copy_conflict_01','2026-10-01#1','2026-10-02','brouillon','{"answers":{"water":"NON"}}']];
  const original=JSON.stringify(rows),screen={cycle:rows[0][1],day:rows[0][2],conflict:true};
  let calls=0;
  try {
    Object.assign(context,{S:{user:'gerant',sessionToken:'SIM'},SID:{fondateur:'F'},ONLINE:true,
      GERANT_PARCOURS_SCREEN:screen,_parcoursScreenCurrent:()=>true,
      _parcoursController:()=>({conflictCopies:()=>rows}),_offlineCycleKey:()=>screen.cycle,
      _cycleSetupPending:()=>false,r:()=>{},sheetsProxy:async(action,sid,range,value)=>{
        calls++;assert.equal(action,'saveParcoursQuarantine');assert.equal(value.kind,'conflit');
        return {ok:true,confirmed:true};
      }});
    assert.equal((await context._parcoursSendConflictCopies()).ok,true);
    assert.match(screen._conflictMessage,/transmises/);
    assert.equal(JSON.stringify(rows),original,'Sending copies preserves local events');
    context.ONLINE=false;
    assert.equal((await context._parcoursSendConflictCopies()).ok,false);
    assert.match(screen._conflictMessage,/Connecte-toi/);
    assert.equal(calls,1);
    context.ONLINE=true;
    context._parcoursController=()=>({conflictCopies:()=>[]});
    assert.equal((await context._parcoursSendConflictCopies()).ok,false);
    assert.match(screen._conflictMessage,/Aucune copie/);
    context._parcoursController=()=>({conflictCopies:()=>rows});
    context.sheetsProxy=async()=>({ok:false,error:'Panne <test>'});
    assert.equal((await context._parcoursSendConflictCopies()).ok,false);
    assert.match(screen._conflictMessage,/Panne <test>/);
    let finish;
    context.sheetsProxy=()=>new Promise(resolve=>{finish=resolve;});
    const request=context._parcoursSendConflictCopies();
    await new Promise(resolve=>setImmediate(resolve));
    context.S.sessionToken='NEW';
    finish({ok:true,confirmed:true});
    assert.equal((await request).ok,false,'A changed session cannot confirm the transfer');
    assert.equal(JSON.stringify(rows),original);
  } finally {Object.assign(context,previous);}
}

async function checkStandaloneDeathScreen() {
  await checkOfflineCycleReplay();
  await checkQuarantineUi();
  await checkConflictCopySend();
  const keys=['S','SID','CYCLE','LIVE','MOCK','BoanGerantParcours','GERANT_PARCOURS_ENABLED','GERANT_PARCOURS_SCREEN',
    'GERANT_DEATH_REPORT_UI','GERANT_LOCAL_DEATH_CACHE','GERANT_LOCAL_DEATH_ERROR','GERANT_STANDALONE_DEATH_PENDING',
    'localStorage','window','_parcoursController','_parcoursEmergencyOpen','_parcoursDeathReportFlush','sheetsProxy',
    '_offlineCycleKey','_cycleSetupPending','ONLINE','todayISO','r'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const data=new Map();
  let emergencyCalls=0,sequence=0,failWrites=false,loseQueueAck=false,throwQueueRead=false;
  const storage={getItem:key=>{
      if (throwQueueRead&&key==='boanr_death_reports_v1_SIM_F') {throwQueueRead=false;throw new Error('local acknowledgement lost');}
      return data.has(key)?data.get(key):null;
    },
    setItem:(key,value)=>{
      if(failWrites)throw new Error('quota');
      data.set(key,value);
      if(loseQueueAck&&key==='boanr_death_reports_v1_SIM_F'){loseQueueAck=false;throwQueueRead=true;}
    },
    removeItem:key=>data.delete(key)};
  const controller=gerantParcours.createController({storage,namespace:'SIM_F',
    createId:()=>`fixture_daily_${String(++sequence).padStart(10,'0')}`,
    append:async()=>({ok:true}),readRemote:async()=>({ok:false})});
  try {
    Object.assign(context,{S:{user:'gerant',sessionToken:'SIM',fsa:{date:'2026-10-04',id:'SIM01',
      sym:'Symptôme fictif',tra:'Soin fictif',cout:'1000',res:'En cours',bcs:'3',muq:'rose',sopLabel:'Acte',sopId:'SOP1'}},
      SID:{fondateur:'SIM_F'},CYCLE:{initialized:true,dateDebut:'2026-10-01',numCycle:1,nbBetes:2,
        betes:[{id:'SIM01'},{id:'SIM02'}]},LIVE:{loaded:true,beteIds:['SIM01','SIM02'],deceased:[],sold:[],incidents:[]},
      MOCK:{betes:2},BoanGerantParcours:gerantParcours,GERANT_PARCOURS_ENABLED:true,GERANT_PARCOURS_SCREEN:null,
      GERANT_DEATH_REPORT_UI:{open:false,form:null,error:'',saved:false,busy:false,transmitted:false},
      GERANT_LOCAL_DEATH_CACHE:{controller:null,raw:null,cycle:'',reports:[]},GERANT_LOCAL_DEATH_ERROR:'',
      localStorage:storage,window:{crypto:{getRandomValues:bytes=>{bytes.fill(++sequence);return bytes;}}},
      _parcoursController:()=>controller,_parcoursEmergencyOpen:()=>{emergencyCalls++;},
      _offlineCycleKey:()=>`2026-10-01#${context.CYCLE.numCycle}`,_cycleSetupPending:()=>false,ONLINE:true,
      sheetsProxy:async()=>({ok:false,error:'Panne simulée'}),todayISO:()=> '2026-10-04',r:()=>{}});
    const daily=gerantParcours.createQueue(storage,async()=>({ok:true}),'SIM_F');
    daily.enqueue(['fixture_day_finished_01','2026-10-01#1','2026-10-04','termine','{"answers":{"water":"OUI"}}']);
    const dailyBefore=JSON.stringify(daily.events());
    context._deathReportOpen(true);
    assert.equal(context.GERANT_DEATH_REPORT_UI.form.description,'Symptôme fictif');
    assert.doesNotMatch(context._deathReportHtml(),/>Contacter la RGA<\/button>/,
      'The death report form does not duplicate the emergency RGA contact action');
    const id=context.GERANT_DEATH_REPORT_UI.form.id;
    context._deathReportInput('description','<img src=x>');
    assert.ok(context._deathReportHtml().includes('&lt;img src=x&gt;'),'User-entered descriptions are escaped');
    context.GERANT_DEATH_REPORT_UI.open=false;
    context._deathReportOpen(false);
    assert.equal(context.GERANT_DEATH_REPORT_UI.form.id,id,'A reopened draft retains its identity');
    assert.equal(context.GERANT_DEATH_REPORT_UI.form.description,'<img src=x>');
    const draftBefore=data.get('boanr_death_report_draft_v1_SIM_F');
    context.ONLINE=false;
    assert.equal((await context._deathReportSave()).ok,false);
    assert.equal(data.get('boanr_death_report_draft_v1_SIM_F'),draftBefore,'Offline refusal preserves death draft');
    assert.equal(data.has('boanr_death_reports_v1_SIM_F'),false,'Offline report is not queued');
    context.ONLINE=true;
    const firstSave=await context._deathReportSave();
    assert.equal(firstSave.pending,true,JSON.stringify(firstSave));
    const state=gerantParcours.createDeathReportQueue(storage,async()=>({ok:false}),'SIM_F').read();
    assert.equal(state.pending[0],id);
    assert.equal(state.events[0].health.treatment,'Soin fictif');
    assert.equal(state.events[0].health.cost,'1000');
    assert.equal(state.events[0].health.sopId,'SOP1');
    assert.equal(JSON.stringify(daily.events()),dailyBefore,'A completed questionnaire is not changed');
    assert.deepEqual(Array.from(context._pendingDeathIdsForHerd()),['SIM01']);
    assert.equal(emergencyCalls,1,'The manager is offered the RGA contact after local saving');
    assert.match(context._deathReportHtml(),/Non transmis/,'Local storage must not be presented as a transmitted report');
    const sentQueue=gerantParcours.createDeathReportQueue(storage,async()=>({ok:true,confirmed:true}),'SIM_F');
    await sentQueue.flush('2026-10-01#1');
    assert.deepEqual(Array.from(context._pendingDeathIdsForHerd()),['SIM01'],
      'An acknowledged send stays suspended until the RGA decision is visible locally');
    const sentReport=sentQueue.read().events[0];
    context.LIVE.incidents=[{date:'04/10/2026',id:'SIM01',type:'Décès à confirmer',grav:'3',
      desc:sentReport.description,act:'Décès non confirmé le 05/10/2026 par la RGA; Signalement autonome '+sentReport.id,clos:'OUI'}];
    assert.deepEqual(Array.from(context._pendingDeathIdsForHerd()),[],
      'A matching synchronized RGA refusal restores the animal');
    context.GERANT_DEATH_REPORT_UI.open=false;
    context._deathReportOpen(false);
    context._deathReportInput('animalId','SIM02');
    context._deathReportInput('description','Deuxième déclaration');
    const retryId=context.GERANT_DEATH_REPORT_UI.form.id;
    loseQueueAck=true;
    assert.equal((await context._deathReportSave()).ok,false,'An uncertain local acknowledgement is not reported as saved');
    assert.match(context._deathReportHtml(),/<option value="SIM02" selected>/,
      'A saved animal remains selected when its local acknowledgement is lost');
    assert.equal((await context._deathReportSave()).pending,true,'An identical local retry must resume despite the animal suspension');
    const retried=gerantParcours.createDeathReportQueue(storage,async()=>({ok:false}),'SIM_F').read();
    assert.equal(retried.events.filter(item=>item.id===retryId).length,1,'The retry retains one event with the same ID');
    context.GERANT_DEATH_REPORT_UI.open=false;
    context._deathReportOpen(false);
    context.CYCLE.numCycle=2;
    assert.equal((await context._deathReportSave()).ok,false,'A cycle change blocks the saved draft');
    assert.equal(gerantParcours.createDeathReportQueue(storage,async()=>({ok:false}),'SIM_F').read().events.length,2);
    context.CYCLE.numCycle=1;
    data.set('boanr_death_report_draft_v1_SIM_F','invalid json');
    context._deathReportOpen(false);
    assert.equal(context.GERANT_DEATH_REPORT_UI.draftBlocked,true,'A corrupt draft is not replaced');
    assert.equal(data.get('boanr_death_report_draft_v1_SIM_F'),'invalid json');
    data.delete('boanr_death_report_draft_v1_SIM_F');
    failWrites=true;
    context._deathReportOpen(false);
    assert.equal(context.GERANT_DEATH_REPORT_UI.draftBlocked,true,'A storage failure blocks reporting instead of claiming success');
  } finally {keys.forEach(key=>{context[key]=saved[key];});}
}

async function checkGerantParcoursQueue() {
  const saved={};
  const storage={getItem:key=>Object.prototype.hasOwnProperty.call(saved,key)?saved[key]:null,setItem:(key,value)=>{saved[key]=value;}};
  const sent=[];
  let online=false;
  const queue=gerantParcours.createQueue(storage,async entry=>{
    if (!online) return {ok:false,error:'offline'};
    sent.push(entry);
    return {ok:true};
  });
  queue.enqueue(journalDraft);
  queue.enqueue(journalDraft);
  queue.enqueue(journalSecond);
  assert.equal(queue.read().length,2,'A retry cannot add the same local event twice');
  assert.throws(()=>queue.enqueue([...journalDraft.slice(0,4),'{}']),/déjà utilisé/);
  assert.equal((await queue.flush()).pending,2);
  assert.equal(queue.read().length,2,'Offline responses must remain durable');
  online=true;
  const flushA=queue.flush();
  const flushB=queue.flush();
  assert.equal(flushA,flushB,'Concurrent flushes in one device share the same operation');
  assert.equal((await flushA).sent,2);
  assert.equal(queue.read().length,0);
  assert.equal(queue.events().length,2,'Confirmed responses remain available locally after the queue is drained');
  queue.enqueue(journalDraft);
  assert.equal(queue.read().length,0,'An already confirmed event must not be queued again');
  assert.equal(sent.length,2);
  assert.deepEqual(sent.map(entry=>entry[0]),[journalDraft[0],journalSecond[0]]);
  assert.throws(()=>queue.enqueue([]),/invalide/);
  const remote=[];
  let lostResponse=true;
  const retrySaved={};
  const retryStorage={getItem:key=>Object.prototype.hasOwnProperty.call(retrySaved,key)?retrySaved[key]:null,setItem:(key,value)=>{retrySaved[key]=value;}};
  const retry=gerantParcours.createQueue(retryStorage,async entry=>{
    remote.push(entry);
    if (lostResponse) { lostResponse=false; throw new Error('response lost'); }
    return {ok:true};
  });
  retry.enqueue(journalDraft);
  assert.ok((await retry.flush()).error);
  assert.equal(retry.read().length,1,'An unconfirmed append must remain queued');
  assert.equal((await retry.flush()).sent,1);
  assert.equal(gerantParcours.readJournal(remote).duplicates,1,'A lost acknowledgement must not duplicate the reconstructed answer');
  assert.equal(retry.events().length,1,'The confirmed retry remains available for an offline restart');
  const scopedSaved={};
  const scopedStorage={getItem:key=>Object.prototype.hasOwnProperty.call(scopedSaved,key)?scopedSaved[key]:null,setItem:(key,value)=>{scopedSaved[key]=value;}};
  const scopedSent=[];
  const scoped=gerantParcours.createQueue(scopedStorage,async entry=>{scopedSent.push(entry);return{ok:true};});
  scoped.enqueue(journalDraft);
  scoped.enqueue(['fixture_event_cycle_two_1','2026-10-01#2','2026-10-02','brouillon','{}']);
  const scopedResult=await scoped.flush('2026-10-01#2');
  assert.equal(scopedResult.sent,1);
  assert.equal(scopedResult.blocked,1,'Pending old-cycle data must not be sent as part of the current cycle');
  assert.equal(scoped.read()[0][0],journalDraft[0]);
  assert.equal(scopedSent[0][1],'2026-10-01#2');
  const firstWorkbook=gerantParcours.createQueue(storage,async()=>({ok:true}),'FOUNDER_A');
  const secondWorkbook=gerantParcours.createQueue(storage,async()=>({ok:true}),'FOUNDER_B');
  firstWorkbook.enqueue(journalDraft);
  assert.equal(firstWorkbook.read().length,1);
  assert.equal(secondWorkbook.read().length,0,'Drafts from another workbook must not be sent to this workbook');
  assert.throws(()=>gerantParcours.createQueue(storage,async()=>({ok:true}),'bad namespace'),TypeError);
  const corrupt={getItem:()=>'{',setItem:()=>{throw new Error('must not erase');}};
  assert.throws(()=>gerantParcours.createQueue(corrupt,async()=>({ok:true})).read(),SyntaxError);
  const contradictory={getItem:()=>JSON.stringify([journalDraft,[...journalDraft.slice(0,4),'{}']]),setItem:()=>{throw new Error('must not erase');}};
  assert.throws(()=>gerantParcours.createQueue(contradictory,async()=>({ok:true})).read(),/contradictoires/);
  const full={getItem:()=>null,setItem:()=>{throw new Error('quota');}};
  assert.throws(()=>gerantParcours.createQueue(full,async()=>({ok:true})).enqueue(journalDraft),/quota/);

  const report={id:'fixture_death_report_01',cycle:'2026-10-01#2',day:'2026-10-03',animalId:'SIM01',
    description:'Problème observé',health:{treatment:'Soin donné',cost:'1000',result:'En cours',
      bodyCondition:'3',mucosa:'rose',sopLabel:'',sopId:''}};
  const reportSaved={};
  const reportStorage={getItem:key=>Object.prototype.hasOwnProperty.call(reportSaved,key)?reportSaved[key]:null,
    setItem:(key,value)=>{reportSaved[key]=value;}};
  const daily=gerantParcours.createQueue(reportStorage,async()=>({ok:true}),'FOUNDER_A');
  daily.enqueue(['fixture_finished_day_01','2026-10-01#2','2026-10-03','termine','{"answers":{"water":"OUI"}}']);
  const beforeDaily=JSON.stringify(daily.events());
  let reportOnline=false,loseReportResponse=true;
  const confirmed=new Map(),attempted=[];
  const reports=gerantParcours.createDeathReportQueue(reportStorage,async event=>{
    attempted.push(event.id);
    if (!reportOnline) return {ok:false,error:'offline'};
    confirmed.set(event.id,event);
    if (loseReportResponse) {loseReportResponse=false;throw new Error('response lost');}
    return {ok:true,confirmed:true};
  },'FOUNDER_A');
  reports.enqueue(report);
  reports.enqueue(report);
  assert.equal(reports.read().pending.length,1);
  assert.equal(JSON.stringify(daily.events()),beforeDaily,'Standalone reports never replace the daily questionnaire');
  assert.throws(()=>reports.enqueue({...report,description:'Different'}),/déjà utilisé/);
  assert.equal((await reports.flush(report.cycle)).error,'offline');
  reportOnline=true;
  assert.match((await reports.flush(report.cycle)).error,/response lost/);
  assert.equal(reports.read().pending.length,1,'An uncertain response retains the original event');
  assert.equal((await reports.flush(report.cycle)).sent,1);
  assert.equal(confirmed.size,1,'Retries use the same event identity');
  assert.ok(attempted.every(id=>id===report.id));
  reports.enqueue({...report,id:'fixture_old_cycle_report_01',cycle:'2026-10-01#1'});
  const differentCycle=await reports.flush(report.cycle);
  assert.equal(differentCycle.blocked,1,'Old-cycle reports remain local instead of entering the current cycle');
  assert.equal(reports.read().events.length,2,'Confirmed and quarantined reports survive a restart');
  assert.deepEqual(gerantParcours.createDeathReportQueue(reportStorage,async()=>({ok:true}),'FOUNDER_A').read().events[0],report,
    'The animal, description and health details survive a restart unchanged');
  assert.equal(gerantParcours.createDeathReportQueue(reportStorage,async()=>({ok:true}),'FOUNDER_B').read().events.length,0);
  assert.throws(()=>reports.enqueue({...report,id:'fixture_invalid_report_01',animalId:'__tous__'}),/invalide/);
  assert.throws(()=>reports.enqueue({...report,id:'fixture_invalid_report_02',day:'2026-09-30'}),/antérieur/);
  const broken=gerantParcours.createDeathReportQueue({getItem:()=>'{',setItem:()=>{throw new Error('must not erase');}},
    async()=>({ok:true}),'FOUNDER_A');
  assert.throws(()=>broken.read(),SyntaxError);
  assert.throws(()=>gerantParcours.createDeathReportQueue(full,async()=>({ok:true}),'FOUNDER_A').enqueue(report),/quota/);
  const retryState={};
  let failLocalConfirmation=false;
  const localFailureQueue=gerantParcours.createDeathReportQueue({
    getItem:key=>Object.prototype.hasOwnProperty.call(retryState,key)?retryState[key]:null,
    setItem:(key,value)=>{if(failLocalConfirmation)throw new Error('local confirmation unavailable');retryState[key]=value;}
  },async event=>{confirmed.set(event.id,event);return {ok:true,confirmed:true};},'FOUNDER_C');
  localFailureQueue.enqueue(report);
  failLocalConfirmation=true;
  assert.match((await localFailureQueue.flush(report.cycle)).error,/local confirmation unavailable/);
  assert.equal(localFailureQueue.read().pending.length,1,'A failed local confirmation retains the event');
  failLocalConfirmation=false;
  assert.equal((await localFailureQueue.flush(report.cycle)).sent,1);
  assert.equal(confirmed.size,1,'An acknowledgement retry keeps the original event identity');
  const unconfirmed=gerantParcours.createDeathReportQueue(reportStorage,async()=>({ok:true,pending:true}),'FOUNDER_D');
  unconfirmed.enqueue(report);
  assert.equal((await unconfirmed.flush(report.cycle)).error,'Envoi à vérifier');
  assert.equal(unconfirmed.read().pending.length,1,'A success-shaped pending response is not a confirmed report');
}

async function checkGerantParcoursController() {
  await checkParcoursConflictDecision();
  function storage() {
    const saved={};
    return {getItem:key=>Object.prototype.hasOwnProperty.call(saved,key)?saved[key]:null,setItem:(key,value)=>{saved[key]=value;}};
  }
  let online=false,remote=[];
  const deviceStorage=storage();
  let count=0;
  function makeController() {
    return gerantParcours.createController({storage:deviceStorage,createId:()=>('fixture_controller_'+(++count)).padEnd(24,'0'),
      append:async row=>{if(!online)return{ok:false};remote.push(row);return{ok:true};},
      readRemote:async()=>online?{ok:true,values:remote.slice()}:{ok:false}});
  }
  const first=makeController();
  assert.throws(()=>first.conflictCopies('2026-10-01#1','2026-10-02'),/Journal partagé non vérifié/);
  first.saveDraft('2026-10-01#1','2026-10-02',{water:'OUI'});
  let loaded=await first.load();
  assert.equal(loaded.confirmed,false);
  assert.equal(loaded.pending,1);
  assert.equal(loaded.journal.days['2026-10-01#1|2026-10-02'].payload.answers.water,'OUI');
  const uncertain=first.saveUnknown('2026-10-01#1','2026-10-01',{headcount:'2'},'morning');
  assert.equal(uncertain[3],'incertain');
  assert.throws(()=>first.saveUnknown('2026-10-01#1','2026-10-01',{},'weighing'),TypeError);
  const unknownWeight=gerantParcours.readJournal([['fixture_weight_unknown_01','2026-10-01#1','2026-10-02','incertain','{"answers":{},"unknownQuestion":"weighing","unknownAnimal":"SIM01"}']]);
  assert.equal(unknownWeight.days['2026-10-01#1|2026-10-02'].payload.unknownAnimal,'SIM01');
  assert.equal((await first.load()).journal.days['2026-10-01#1|2026-10-01'].payload.unknownQuestion,'morning');
  online=true;
  assert.equal((await first.flush('2026-10-01#1')).sent,2);
  assert.equal((await first.load()).confirmed,true);
  first.saveDraft('2026-10-01#1','2026-10-03',{water:'OUI'});
  const localDraft=first.loadLocal();
  assert.equal(localDraft.confirmed,false,'A local snapshot is not a fresh remote confirmation');
  assert.equal(localDraft.pending,1);
  assert.equal(localDraft.journal.days['2026-10-01#1|2026-10-03'].payload.answers.water,'OUI');
  assert.equal(localDraft.journal.days['2026-10-01#1|2026-10-01'].status,'incertain','The last shared snapshot remains visible');
  const pendingRemoteRead=await first.load();
  assert.equal(pendingRemoteRead.pendingEvents.length,1);
  assert.equal(pendingRemoteRead.pendingEvents[0][2],'2026-10-03','A successful read retains the date of each pending event');
  assert.equal((await first.flush('2026-10-01#1')).sent,1);
  await first.load();
  const confirmedRemote=remote.slice();
  remote=[];
  loaded=await first.load();
  assert.equal(loaded.confirmed,false,'A shared read missing an acknowledged local response is not confirmed');
  assert.equal(loaded.journal.days['2026-10-01#1|2026-10-02'].payload.answers.water,'OUI',
    'An acknowledged response remains visible if a shared read temporarily omits it');
  remote=confirmedRemote;
  online=false;
  loaded=await makeController().load();
  assert.equal(loaded.confirmed,false);
  assert.equal(loaded.pending,0);
  assert.equal(loaded.journal.days['2026-10-01#1|2026-10-02'].payload.answers.water,'OUI',
    'A synced answer remains available when the same device restarts offline');
  online=true;
  remote.push(['fixture_other_final_00001','2026-10-01#1','2026-10-02','termine','{"answers":{"water":"NON"}}']);
  first.saveDraft('2026-10-01#1','2026-10-02',{water:'OUI'});
  loaded=await first.load();
  assert.equal(loaded.journal.days['2026-10-01#1|2026-10-02'].payload.answers.water,'NON');
  assert.equal(loaded.journal.conflicts[0].reason,'completed');
  const conflictCopies=first.conflictCopies('2026-10-01#1','2026-10-02');
  assert.equal(conflictCopies.length,1);
  assert.equal(JSON.parse(conflictCopies[0][4]).answers.water,'OUI','Only the conflicting local version is copied');
  assert.equal(first.conflictCopies('2026-10-01#1','2026-10-03').length,0,'Other days are not transmitted');
  const finished=await first.saveFinished('2026-10-01#1','2026-10-03',dailyAnswers,{animals:['SIM01','SIM02','SIM03']},false);
  assert.equal(finished.ok,true);
  assert.equal(finished.row[3],'termine');
  assert.deepEqual(JSON.parse(finished.row[4]).reward,{status:'complete',points:4});
  assert.equal((await first.flush('2026-10-01#1')).sent,2);
  const duplicateFinish=await first.saveFinished('2026-10-01#1','2026-10-03',dailyAnswers,{animals:['SIM01','SIM02','SIM03']},false);
  assert.equal(duplicateFinish.ok,true);
  assert.equal(duplicateFinish.existing,true,'A completed day must not award points twice');
  const incompleteFinish=await first.saveFinished('2026-10-01#1','2026-10-04',{...dailyAnswers,water:'NON_VERIFIE'},
    {animals:['SIM01','SIM02','SIM03']},false);
  assert.equal(incompleteFinish.ok,false,'An unverified answer cannot be finalized');
  remote=[['bad']];
  loaded=await first.load();
  assert.equal(loaded.confirmed,false,'A malformed shared journal cannot be presented as confirmed');
  assert.ok(loaded.error);
}

async function checkParcoursConflictDecision() {
  const saved={},cycle='2026-10-01#1',day='2026-10-02';
  const storage={getItem:key=>Object.prototype.hasOwnProperty.call(saved,key)?saved[key]:null,
    setItem:(key,value)=>{saved[key]=value;}};
  const published=['fixture_review_published_1',cycle,day,'termine','{"answers":{"water":"OUI"}}'];
  let remote=[published],choices=[],online=true,decisionOnline=true,sequence=0;
  const sent=[];
  const controller=gerantParcours.createController({storage,namespace:'REVIEW',
    createId:()=>('fixture_review_local_'+(++sequence)).padEnd(24,'0'),
    readRemote:async()=>online?{ok:true,values:remote.slice()}:{ok:false,error:'Hors ligne'},
    readDecisions:async copies=>decisionOnline?{ok:true,decisions:choices.filter(choice=>
      copies.some(copy=>JSON.stringify(copy)===JSON.stringify(choice.copie)))}:{ok:false,error:'Décisions indisponibles'},
    append:async row=>{sent.push(row);remote.push(row);return {ok:true};}});
  const copy=controller.saveDraft(cycle,day,{water:'NON',incident:'OUI',incidentType:'deces',incidentId:'SIM01',incidentDescription:'Vérifier'});
  const choice={id:'decision_local_fixture_01',cycle,day,choix:'publiee',publiee:published,copie:copy};
  assert.equal((await controller.load()).journal.conflicts.length,1);
  assert.equal((await controller.flush(cycle)).sent,0,'An undecided conflicting event is never appended');
  choices=[choice];
  let loaded=await controller.load();
  assert.equal(loaded.journal.conflicts.length,0,'The exact approved conflict is removed from the manager view');
  assert.equal(loaded.pending,0);
  assert.equal(loaded.safetyJournal.conflicts.length,1,'The safety journal retains the incident');
  assert.equal(controller.loadLocal().pendingEvents.length,1,'The original remains in local storage');
  assert.equal((await controller.flush(cycle)).sent,0,'An approved discarded copy is not appended');
  const next=controller.saveDraft(cycle,'2026-10-03',{water:'OUI'});
  assert.equal((await controller.flush(cycle)).sent,1,'An unrelated new day can synchronize');
  assert.deepEqual(sent,[next]);
  assert.equal(controller.loadLocal().pendingEvents.length,1,'The reviewed original is still preserved');
  const second=controller.saveDraft(cycle,day,{water:'NON_VERIFIE'});
  loaded=await controller.load();
  assert.equal(loaded.journal.conflicts.length,1,'A newly arrived conflicting copy remains blocked');
  assert.equal(loaded.journal.conflicts[0].row[0],second[0]);
  assert.equal((await controller.flush(cycle)).sent,0);
  choices=[{...choice,choix:'copie'}];
  assert.equal((await controller.load()).journal.conflicts.length,2,'Choosing the copy requires manual correction');
  choices=[choice];
  remote=[[...published.slice(0,4),'{"answers":{"water":"NON"}}'],next];
  assert.equal((await controller.load()).journal.conflicts.length,2,'A changed published version invalidates the decision');
  remote=[published,next];
  decisionOnline=false;
  loaded=await controller.load();
  assert.equal(loaded.confirmed,false);
  assert.equal(loaded.journal.conflicts.length,2,'A failed decision lookup never clears a conflict');
  decisionOnline=true;online=false;
  loaded=await controller.load();
  assert.equal(loaded.journal.conflicts.length,2,'A lost connection restores the last unresolved conflicts');
  assert.equal((await controller.flush(cycle)).sent,0);

  const sharedOne=['fixture_same_shared_id_01',cycle,day,'brouillon','{ "answers": {"water":"NON"} }'];
  const sharedTwo=['fixture_same_shared_id_01',cycle,day,'brouillon','{"answers":{"water":"NON"}}'];
  const sharedChoice={id:'decision_shared_fixture_01',cycle,day,choix:'publiee',publiee:published,copie:sharedOne};
  const sharedController=gerantParcours.createController({storage:{getItem:()=>null,setItem:()=>{}},
    createId:()=> 'fixture_unused_id_12345',append:async()=>({ok:true}),
    readRemote:async()=>({ok:true,values:[published,sharedOne,sharedTwo]}),
    readDecisions:async()=>({ok:true,decisions:[sharedChoice]})});
  const shared=await sharedController.load();
  assert.equal(shared.journal.conflicts.length,1,'A decision cannot hide a different raw copy with the same id');
  assert.equal(shared.journal.conflicts[0].row[4],sharedTwo[4]);

  const newStore=new Map(),newStorage={getItem:key=>newStore.has(key)?newStore.get(key):null,
    setItem:(key,value)=>newStore.set(key,value)};
  const draft=['fixture_review_draft_001',cycle,day,'brouillon','{"answers":{"water":"OUI"}}'];
  const duplicate=[...draft.slice(0,4),'{"answers":{"water":"NON"}}'];
  const draftQueue=gerantParcours.createQueue(newStorage,async()=>({ok:true}),'DRAFT');
  draftQueue.enqueue(duplicate);
  let reviewSent=null,draftSequence=0;
  const sharedDraft=[draft];
  const firstDraftChoice={id:'decision_draft_fixture_01',cycle,day,choix:'publiee',publiee:draft,copie:duplicate};
  let draftChoices=[firstDraftChoice];
  const draftController=gerantParcours.createController({storage:newStorage,namespace:'DRAFT',
    createId:()=>('fixture_new_draft_'+(++draftSequence)).padEnd(24,'0'),readRemote:async()=>({ok:true,values:sharedDraft.slice()}),
    readDecisions:async copies=>({ok:true,decisions:draftChoices.filter(choice=>
      copies.some(copy=>JSON.stringify(copy)===JSON.stringify(choice.copie)))}),
    append:async(row,reviewed)=>{reviewSent=reviewed;sharedDraft.push(row);return {ok:true};}});
  const unrelated=['fixture_unlinked_local_01',cycle,day,'brouillon','{"answers":{"water":"NON_VERIFIE"}}'];
  draftQueue.enqueue(unrelated);
  const unlinked=await draftController.load();
  assert.equal(unlinked.journal.conflicts.length,1,'An unrelated local draft remains blocked after a decision');
  assert.deepEqual(draftController.conflictCopies(cycle,day),[unrelated],'The manager can transmit the unrelated draft');
  assert.equal((await draftController.flush(cycle)).sent,0,'The unrelated draft is never silently sent');
  const unrelatedChoice={id:'decision_unlinked_fixture_1',cycle,day,choix:'publiee',publiee:draft,copie:unrelated};
  draftChoices=[unrelatedChoice];
  assert.notEqual((await draftController.load()).journal.conflicts.length,0,'An unlinked choice cannot bypass the original decision');
  const localFinal=['fixture_unshared_finish_01',cycle,day,'termine','{"answers":{}}'];
  const localAfter=['fixture_unshared_after_001',cycle,day,'brouillon','{"answers":{}}'];
  const localAfterChoice={id:'decision_unshared_after_01',cycle,day,choix:'publiee',publiee:draft,copie:localAfter};
  assert.equal(gerantParcours.verifiedConflictChoices(gerantParcours.readJournal([draft]),
    gerantParcours.readJournal([draft,localFinal,localAfter]),[localAfterChoice],[localFinal,localAfter]).length,0,
    'A conflict caused only by a local final event is not a shared conflict anchor');
  draftChoices=[firstDraftChoice,unrelatedChoice];
  assert.equal((await draftController.load()).journal.conflicts.length,0,'An exact choice releases the previously unlinked draft');
  assert.deepEqual(draftQueue.read(),[duplicate,unrelated],'Both original local answers remain stored');
  draftController.saveDraft(cycle,day,{water:'OUI'});
  assert.equal((await draftController.flush(cycle)).sent,1);
  assert.deepEqual(reviewSent,[duplicate,unrelated],'The server receives both reviewed copies to recheck under the cycle lock');
  assert.equal((await draftController.load()).journal.conflicts.length,0,'The decision follows its validated continuation');
  const continuedDraft=draftController.saveDraft(cycle,day,{water:'NON'});
  assert.equal(JSON.parse(continuedDraft[4])._review.parent,sharedDraft[1][0]);
  assert.equal((await draftController.flush(cycle)).sent,1,'Further answers remain synchronizable');
  const completed=await draftController.saveFinished(cycle,day,fridayAnswers,{animals:['SIM01','SIM02','SIM03']},false);
  assert.equal(completed.ok,true,JSON.stringify(completed));
  assert.equal(JSON.parse(completed.row[4])._review.parent,continuedDraft[0]);
  assert.equal((await draftController.flush(cycle)).sent,1);
  assert.equal((await draftController.load()).journal.conflicts.length,0,'Finishing retains the reviewed decision');

  let finishOld;
  let reads=0;
  const racing=gerantParcours.createController({storage:{getItem:()=>null,setItem:()=>{}},
    createId:()=> 'fixture_unused_id_12345',append:async()=>({ok:true}),
    readRemote:()=>++reads===1?new Promise(resolve=>{finishOld=resolve;}):Promise.resolve({ok:false,error:'Hors ligne'}),
    readDecisions:async()=>({ok:true,decisions:[sharedChoice]})});
  const oldLoad=racing.load();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await racing.load()).confirmed,false);
  finishOld({ok:true,values:[published,sharedOne]});
  assert.equal((await oldLoad).confirmed,false,'A late response cannot restore an obsolete decision');
}

async function checkParcoursIdempotencyStore() {
  const values=new Map();
  const fetchFake=async(url,request)=>{
    const command=JSON.parse(request.body), name=command[0];
    let result=null;
    if (name==='SET') {
      const key=command[1], value=command[2];
      if (command.indexOf('NX')<0||!values.has(key)) {values.set(key,value);result='OK';}
    } else if (name==='GET') result=values.get(command[1])||null;
    else if (name==='EVAL') {
      const key=command[3], previous=command[4];
      if (values.get(key)===previous) {
        if (command[1].indexOf("'DEL'")>=0) values.delete(key);
        else values.set(key,command[5]);
        result=1;
      } else result=0;
    }
    return {ok:true,json:async()=>({result:result})};
  };
  assert.throws(()=>createIdempotencyStore({url:'',token:'SIM',fetch:fetchFake}),/indisponible/);
  const store=createIdempotencyStore({url:'https://redis.example.invalid',token:'SIM',fetch:fetchFake});
  const key='boanr:parcours:SIM:2026-10-01#1:2026-10-02';
  const record={status:'pending',eventId:'event_fixture_0001',row:'daily-row'};
  const concurrent=await Promise.all([store.reserve(key,record,0),store.reserve(key,record,0)]);
  assert.equal(concurrent.filter(item=>item.state==='reserved').length,1,'Only one concurrent request reserves a day');
  assert.equal(concurrent.filter(item=>item.state==='pending').length,1,'The identical request sees the in-flight reservation');
  const reservation=concurrent.filter(item=>item.state==='reserved')[0];
  assert.equal(await store.complete(key,reservation.value,{eventId:record.eventId,row:record.row}),true);
  assert.equal((await store.reserve(key,record,0)).state,'complete','Retrying a confirmed finish is idempotent');
  assert.equal((await store.reserve(key,{status:'pending',eventId:'event_fixture_other',row:'different-row'},0)).state,'conflict');
  assert.equal(await store.release(key,reservation.value),false,'A completed reservation cannot be released by a stale owner');
  const second=await store.reserve('fixture-quarantine-lock',record,0);
  const checkpoint=await store.replace('fixture-quarantine-lock',second.value,{...record,target:7});
  assert.ok(checkpoint,'The lock owner can persist a target before writing');
  assert.equal((await store.reserve('fixture-quarantine-lock',record,0)).state,'pending');
  assert.equal(await store.replace('fixture-quarantine-lock',second.value,{...record,target:8}),null,'A stale owner cannot change the target');
  assert.equal(await store.release('fixture-quarantine-lock',checkpoint),true);
}

async function checkParcoursSheetWriter() {
  const redis=new Map(),sheets={Fiche_Quotidienne:[]},calls=[],reservationCommands=[];
  let loseProjectionAck=true;
  const fetchFake=async(url,request)=>{
    if(String(url).includes('redis.example.invalid')) {
      const command=JSON.parse(request.body),name=command[0];
      let result=null;
      if(name==='SET') {reservationCommands.push(command);if(command.indexOf('NX')<0||!redis.has(command[1])){redis.set(command[1],command[2]);result='OK';}}
      else if(name==='GET') result=redis.get(command[1])||null;
      else if(name==='EVAL') {
        const key=command[3],previous=command[4];
        if(key.indexOf(':projection:')>=0&&loseProjectionAck) {
          loseProjectionAck=false;
        } else if(redis.get(key)===previous) {
          if(command[1].indexOf("'DEL'")>=0) redis.delete(key);
          else redis.set(key,command[5]);
          result=1;
        }
      }
      return {ok:true,json:async()=>({result:result})};
    }
    const raw=decodeURIComponent(String(url).match(/\/values\/([^?]+)/)[1]);
    const bang=raw.indexOf('!'),sheet=raw.slice(0,bang),range=raw.slice(bang+1);
    if(request.method==='PUT') {
      calls.push({sheet:sheet,range:range});
      sheets[sheet]=sheets[sheet]||[];
      const rowNumber=Number(/^A(\d+):/.exec(range)[1]);
      sheets[sheet][rowNumber-(['Fiche_Quotidienne','Incidents'].includes(sheet)?5:4)]=JSON.parse(request.body).values[0];
      return {ok:true,json:async()=>({updatedRows:1})};
    }
    return {ok:true,json:async()=>({values:sheets[sheet]||[]})};
  };
  const idempotency=createIdempotencyStore({url:'https://redis.example.invalid',token:'SIM',fetch:fetchFake});
  const projection={sheet:'Fiche_Quotidienne',range:'Fiche_Quotidienne!A:G',key:'2026-10-03',values:['03/10/2026','3','OUI','OUI','OUI','NON','']};
  const options={sid:'SIM-FOUNDER',cycle:'2026-10-01#1',projections:[projection],fetch:fetchFake,idempotency,headers:{},authorize:()=>({ok:true}),
    prepareIncidentStorage:async()=>({ok:true})};
  assert.equal((await writeParcoursProjections(options)).status,503,'An ambiguous Redis acknowledgement stays pending');
  assert.ok(reservationCommands.every(command=>!command.includes('EX')),'An ambiguous projection must not become eligible for an automatic duplicate write after a timeout');
  assert.deepEqual(sheets.Fiche_Quotidienne,[projection.values]);
  const recovered=await writeParcoursProjections(options);
  assert.equal(recovered.ok,true,JSON.stringify(recovered));
  assert.equal(sheets.Fiche_Quotidienne.length,1,'An exact retry cannot append a duplicate row');
  assert.equal((await writeParcoursProjections(options)).ok,true,'After completing the pending retry, future delivery is acknowledged');
  const conflicting={...projection,values:['03/10/2026','2','NON','OUI','OUI','NON','']};
  assert.equal((await writeParcoursProjections({...options,projections:[conflicting]})).status,409,'A different same-day row is refused');
  assert.equal(calls.length,1);
  const singleDevice={...projection,key:'2026-10-04',values:['04/10/2026','3','OUI','OUI','OUI','NON','']};
  const singleOptions={...options,idempotency:null,projections:[singleDevice]};
  assert.equal((await writeParcoursProjections(singleOptions)).ok,true,'A single-device workflow needs no Redis');
  assert.equal((await writeParcoursProjections(singleOptions)).ok,true,'An existing identical row can be retried');
  assert.equal(calls.length,2,'A retry must not append a second identical row');
  assert.equal((await writeParcoursProjections({...singleOptions,projections:[{...singleDevice,values:['04/10/2026','2','NON','OUI','OUI','NON','']}]})).status,409);
  const fullIncidentRows=Array.from({length:196},(_,index)=>['01/10/2026','SIM'+index,'Autre','1','Incident','','NON','2026-10-01#1']);
  const incidentProjection={sheet:'Incidents',range:'Incidents!A:G',key:'new',values:['03/10/2026','SIM-NEW','Autre','1','Incident','','NON']};
  let fullWrites=0;
  const fullOptions={...singleOptions,projections:[incidentProjection],fetch:async(url,request)=>{
    if (request.method==='PUT'||request.method==='POST') {fullWrites++;throw new Error('Full table must not be written');}
    return {ok:true,json:async()=>({values:fullIncidentRows})};
  }};
  assert.equal((await writeParcoursProjections(fullOptions)).status,409,'A full incident table must reject a new row');
  assert.equal(fullWrites,0);
  assert.equal((await writeParcoursProjections({...fullOptions,projections:[{...incidentProjection,values:fullIncidentRows[195].slice(0,7)}]})).ok,true,
    'An existing row can still be acknowledged when the table is full');
  const deathProjection={...incidentProjection,key:'death',values:['03/10/2026','SIM01','Décès à confirmer','3','Signalement','','NON']};
  for (const invalid of [{},{range:'Incidents!A6:G200'},{values:{}},{values:[null]},
    {majorDimension:'COLUMNS',values:[['Décès à confirmer']]},{values:[['','','','','','','','',1]]}]) {
    let writes=0;
    const result=await writeParcoursProjections({...singleOptions,projections:[deathProjection],fetch:async(url,request)=>{
      if(request.method==='PUT') {writes++;return {ok:true,json:async()=>({updatedRows:1})};}
      return {ok:true,json:async()=>invalid};
    }});
    assert.equal(result.status,502,'An invalid incident response must not be interpreted as an empty table');
    assert.equal(writes,0,'A malformed read cannot overwrite an existing report');
  }
  let duplicateWrites=0;
  const duplicateDeath=await writeParcoursProjections({...singleOptions,projections:[deathProjection],fetch:async(url,request)=>{
    if(request.method==='PUT') {duplicateWrites++;return {ok:true,json:async()=>({updatedRows:1})};}
    return {ok:true,json:async()=>({values:[deathProjection.values.concat('2026-10-01#1'),deathProjection.values.concat('2026-10-01#1')]})};
  }});
  assert.equal(duplicateDeath.status,409,'Duplicate death reports require review instead of acknowledging the first');
  assert.equal(duplicateWrites,0);
  let emptyWrites=0;
  const emptyDeath=await writeParcoursProjections({...singleOptions,projections:[deathProjection],fetch:async(url,request)=>{
    if(request.method==='PUT') {emptyWrites++;return {ok:true,json:async()=>({updatedRows:1})};}
    return {ok:true,json:async()=>({range:'Incidents!A5:H200',majorDimension:'ROWS'})};
  }});
  assert.equal(emptyDeath.ok,true,'A valid Google response without values represents an empty table');
  assert.equal(emptyWrites,1);
  const priorIncident=incidentProjection.values.concat('2026-10-01#1');
  const sameDayRows=[priorIncident.slice()];
  const sameDayResult=await writeParcoursProjections({...singleOptions,cycle:'2026-10-01#2',projections:[incidentProjection],
    fetch:async(url,request)=>{
      if(request.method==='PUT') {
        sameDayRows.push(JSON.parse(request.body).values[0]);
        return {ok:true,json:async()=>({updatedRows:1})};
      }
      return {ok:true,json:async()=>({values:sameDayRows})};
    }});
  assert.equal(sameDayResult.ok,true,'An identical incident from another same-day cycle is not reused');
  assert.deepEqual(sameDayRows,[priorIncident,incidentProjection.values.concat('2026-10-01#2')]);
  let ambiguousWrites=0;
  const ambiguousIncident=await writeParcoursProjections({...singleOptions,cycle:'2026-10-01#2',projections:[incidentProjection],
    fetch:async(url,request)=>{
      if(request.method==='PUT') ambiguousWrites++;
      return {ok:true,json:async()=>({values:[incidentProjection.values]})};
    }});
  assert.equal(ambiguousIncident.status,409,'An identical incident without cycle identity requires review');
  assert.equal(ambiguousWrites,0);
  for (const [sheet,start,lastColumn] of [['Fiche_Quotidienne',5,'G'],['Incidents',5,'H'],['Hebdomadaire',4,'H'],['SOP_Check',4,'D']]) {
    const values=sheet==='Hebdomadaire'?['Semaine 3','3','OUI','','NON','OUI','','']
      :sheet==='Incidents'?incidentProjection.values
      :sheet==='SOP_Check'?['03/10/2026','OUI','NON','OUI']:projection.values;
    const rows=[['Autre ligne'],['','Note existante'],[],['Autre ligne conservée']];
    const before=JSON.stringify(rows);
    const writes=[];
    const result=await writeParcoursProjections({...singleOptions,projections:[{sheet,key:'fixture',values}],
      fetch:async(url,request)=>{
        if(request.method!=='PUT') {
          assert.ok(url.includes('dateTimeRenderOption=FORMATTED_STRING'),'Read typed Sheets dates as text');
          return {ok:true,json:async()=>({values:rows})};
        }
        assert.ok(!url.includes(':append'),'Template data outside the table must not choose the destination');
        writes.push({range:decodeURIComponent(url.split('/values/')[1].split('?')[0]),values:JSON.parse(request.body).values});
        return {ok:true,json:async()=>({updatedRows:1})};
      }});
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.deepEqual(writes,[{range:sheet+'!A'+(start+2)+':'+lastColumn+(start+2),values:[sheet==='Incidents'?values.concat('2026-10-01#1'):values]}],
      'Use the first fully empty row; preserve partial rows and later entries');
    assert.equal(JSON.stringify(rows),before);
  }
  for (const sheet of ['Fiche_Quotidienne','Incidents','SOP_Check']) {
    const values=sheet==='Incidents'?incidentProjection.values
      :sheet==='SOP_Check'?['03/10/2026','OUI','NON','OUI']:projection.values;
    const existing=['2026-10-03',...values.slice(1),...(sheet==='Incidents'?['2026-10-01#1']:[])];
    let written=0;
    const result=await writeParcoursProjections({...singleOptions,projections:[{sheet,key:'typed-date',values}],
      fetch:async(url,request)=>{
        if(request.method==='PUT'||request.method==='POST') {written++;return {ok:true,json:async()=>({updatedRows:1})};}
        return {ok:true,json:async()=>({values:[[url.includes('dateTimeRenderOption=FORMATTED_STRING')?existing[0]:46298,...existing.slice(1)]]})};
      }});
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal(written,0,'A typed date formatted as ISO must match the existing report without duplicating it');
  }
  let forbiddenWrite=false;
  const deniedInsert=await writeParcoursProjections({...singleOptions,
    authorize:(range,values,action)=>({ok:action!=='write'}),
    fetch:async(url,request)=>{
      if(request.method==='PUT') forbiddenWrite=true;
      return {ok:true,json:async()=>({values:[]})};
    }});
  assert.equal(deniedInsert.status,403,'Allocating an empty row also requires targeted write permission');
  assert.equal(forbiddenWrite,false);
}

async function checkGerantParcoursAdapter() {
  {
    const data=new Map(),storage={getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,value)};
    let online=true,releaseRead;
    const controller=gerantParcours.createController({storage,namespace:'RACE',createId:()=> 'fixture_finish_race_01',
      isOnline:()=>online,append:async()=>({ok:true}),
      readRemote:()=>new Promise(resolve=>{releaseRead=resolve;})});
    const answers={headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'};
    const finish=controller.saveFinished('2026-10-01#1','2026-10-03',answers,
      {animals:['SIM01'],dueWeighings:[],dueProtocols:[],sopDue:false},false);
    await new Promise(resolve=>setImmediate(resolve));
    online=false;
    releaseRead({ok:true,values:[]});
    assert.equal((await finish).ok,false,'Disconnection during finalization does not enqueue a new event');
    assert.equal(data.size,0);
    assert.throws(()=>controller.saveDraft('2026-10-01#1','2026-10-03',answers),/Connexion requise/);
  }
  const previous={enabled:context.GERANT_PARCOURS_ENABLED,state:context.GERANT_PARCOURS,user:context.S,sid:context.SID,
    cycle:context.CYCLE,online:context.ONLINE,storage:context.localStorage,window:context.window,
    service:context.BoanGerantParcours,proxy:context.sheetsProxy,today:context.todayISO};
  const saved={},remote=[],calls=[];
  let sequence=0;
  try {
    context.GERANT_PARCOURS_ENABLED=false;
    context.GERANT_PARCOURS={controller:null,sid:''};
    context.S={user:'gerant',sessionToken:'SIM'};
    context.SID={fondateur:'F'};
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1};
    context.todayISO=()=> '2026-10-02';
    context.ONLINE=false;
    context.localStorage={getItem:key=>Object.prototype.hasOwnProperty.call(saved,key)?saved[key]:null,setItem:(key,value)=>{saved[key]=value;}};
    context.window={crypto:{getRandomValues:bytes=>{bytes.fill(++sequence);return bytes;}}};
    context.BoanGerantParcours=gerantParcours;
    context.sheetsProxy=async(action,sid,range,values)=>{
      calls.push({action,sid,range});
      if(action==='appendParcoursJournal'){remote.push(values);return{ok:true};}
      if(action==='read')return{ok:true,values:remote.slice()};
      return{ok:false,error:'unsupported'};
    };
    assert.equal((await context._parcoursSaveDraft('2026-10-02',{water:'OUI'})).ok,false);
    assert.equal(calls.length,0,'Disabled feature must not access the proxy');
    assert.equal(Object.keys(saved).length,0,'Disabled feature must not write local data');
    context.GERANT_PARCOURS_ENABLED=true;
    const savedOffline=await context._parcoursSaveDraft('2026-10-02',{water:'OUI'});
    assert.equal(savedOffline.ok,false);
    assert.equal(Object.keys(saved).length,0,'Offline answers must not create queued events');
    assert.equal(calls.length,0,'Offline draft must not call the proxy');
    const legacy=gerantParcours.createQueue(context.localStorage,async()=>({ok:true}),'F');
    legacy.enqueue(['legacy_event_00001','2026-10-01#1','2026-10-02','brouillon',JSON.stringify({answers:{water:'OUI'}})]);
    const beforeRecovery=saved.boanr_parcours_queue_v1_F;
    assert.equal((await context._parcoursSaveUnknown('2026-10-01',{},'water')).ok,false);
    assert.equal(saved.boanr_parcours_queue_v1_F,beforeRecovery,'Offline refusal preserves legacy queue');
    context.ONLINE=true;
    assert.equal((await context._parcoursFlush()).sent,1);
    const read=await context._parcoursRead();
    assert.equal(read.data.confirmed,true);
    assert.equal(read.data.pending,0);
    assert.equal(read.data.journal.days['2026-10-01#1|2026-10-02'].payload.answers.water,'OUI');
    assert.equal(calls[0].action,'read','A fresh journal is checked before sending queued answers');
    assert.equal(calls[1].action,'appendParcoursJournal');
    assert.equal(calls[1].sid,'F');
    const callsBeforeDraft=calls.length;
    const savedOnline=await context._parcoursSaveDraft('2026-10-02',{water:'NON'});
    assert.equal(savedOnline.ok,true);
    assert.equal(savedOnline.data.journal.days['2026-10-01#1|2026-10-02'].payload.answers.water,'NON');
    assert.equal(savedOnline.data.pending,1);
    assert.equal(calls.length,callsBeforeDraft,'Saving an answer must not wait for a network read');
    assert.equal((await context._parcoursSaveDraft('2026-10-03',{water:'OUI'})).ok,false,'Future dates are refused');
    const previousController=context._parcoursController();
    context.S.sessionToken='NEW_SESSION';
    assert.notEqual(context._parcoursController(),previousController,'Decision state cannot cross manager sessions');
    assert.equal(context._parcoursController().loadLocal().pending,1,'Changing session preserves locally queued answers');
    context.S.user='rga';
    assert.equal((await context._parcoursSaveDraft('2026-10-02',{water:'NON'})).ok,false,'Only the Gérant can create drafts');
  } finally {
    context.GERANT_PARCOURS_ENABLED=previous.enabled;context.GERANT_PARCOURS=previous.state;context.S=previous.user;
    context.SID=previous.sid;context.CYCLE=previous.cycle;context.ONLINE=previous.online;context.localStorage=previous.storage;
    context.window=previous.window;context.BoanGerantParcours=previous.service;context.sheetsProxy=previous.proxy;context.todayISO=previous.today;
  }
}

async function checkAutomaticParcoursFinish() {
  const keys=['GERANT_PARCOURS_SCREEN','ONLINE','BoanGerantParcours','_parcoursScreenCurrent',
    '_parcoursScreenRebase','_parcoursSaveDraft','_parcoursSaveFinished','_parcoursScoreSnapshot',
    '_parcoursFlush','_parcoursRead','r'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const cycle='2026-10-01#1',day='2026-10-03';
  const answers={headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'};
  const screen={cycle,day,requestedDay:day,animals:['SIM01'],answers:{},weighings:[],protocols:[],sopDue:false,
    step:0,revision:0,loading:false,busy:false,syncing:false,finished:false,conflict:false,pending:0,confirmed:true};
  const oldPending=['fixture_old_pending_0001','2026-09-01#1','2026-09-02','brouillon','{"answers":{}}'];
  let local,remote,finishes=0,failSync=false,hasOldPending=false;
  function data(entry,pending,confirmed) {
    const pendingEvents=hasOldPending?[oldPending]:[];
    if (pending) pendingEvents.push([entry.id,cycle,day,entry.status,JSON.stringify(entry.payload)]);
    return {journal:{days:{[cycle+'|'+day]:entry},conflicts:[]},pending:pendingEvents.length,pendingEvents,confirmed};
  }
  try {
    Object.assign(context,{GERANT_PARCOURS_SCREEN:screen,ONLINE:true,BoanGerantParcours:gerantParcours,
      _parcoursScreenCurrent:item=>item===screen,_parcoursScreenRebase:()=>true,r:()=>{},
      _parcoursScoreSnapshot:()=>({points:4,scoreExemptRanges:[]}),
      _parcoursSaveDraft:async(currentDay,submitted)=>{
        local={id:'fixture_auto_draft_00001',cycle,day:currentDay,status:'brouillon',payload:{answers:submitted}};
        return {ok:true,data:data(local,1,false)};
      },
      _parcoursSaveFinished:async(currentDay,submitted)=>{
        finishes++;
        local={id:'fixture_auto_finished_001',cycle,day:currentDay,status:'termine',
          payload:{answers:submitted,reward:{status:'complete',points:4}}};
        return {ok:true,data:data(local,1,false)};
      },
      _parcoursFlush:async()=>{
        if (failSync) return {error:'Réseau indisponible',pending:1};
        remote=local;
        return {sent:1,pending:0};
      },
      _parcoursRead:async()=>({ok:true,data:data(remote,0,true)})
    });
    await context._parcoursScreenSave(screen,answers);
    await new Promise(resolve=>setImmediate(resolve));
    if (screen.syncPromise) await screen.syncPromise;
    assert.equal(finishes,1,'A complete, synchronized draft is finalized automatically');
    assert.equal(screen.finished,true);
    assert.equal(screen.confirmed,true,'The final event is also synchronized');
    assert.equal(screen.pending,0);

    Object.assign(screen,{answers:{},finished:false,confirmed:true,pending:0,revision:0,step:0,syncing:false});
    failSync=true;
    await context._parcoursScreenSave(screen,answers);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(finishes,1,'A failed synchronization cannot finalize the draft');
    assert.equal(screen.finished,false);
    assert.match(screen.syncError,/Réseau indisponible/);

    failSync=false;
    await context._parcoursScreenSync(screen);
    await new Promise(resolve=>setImmediate(resolve));
    if (screen.syncPromise) await screen.syncPromise;
    assert.equal(finishes,2,'Retrying a successful synchronization finalizes the saved draft');

    Object.assign(screen,{answers:{},finished:false,confirmed:true,pending:0,dayPending:0,revision:0,step:0,syncing:false});
    hasOldPending=true;
    await context._parcoursScreenSave(screen,answers);
    await new Promise(resolve=>setImmediate(resolve));
    if (screen.syncPromise) await screen.syncPromise;
    assert.equal(finishes,3,'An older cycle pending on the phone does not prevent validation of today’s synced report');
    assert.equal(screen.dayPending,0);
    assert.equal(screen.pending,1,'The unrelated pending event is still retained');

    Object.assign(screen,{answers:{...answers,water:'NON_VERIFIE'},finished:false,confirmed:true,pending:0,step:7});
    context._parcoursScreenAutoFinish(screen);
    assert.equal(finishes,3,'An unverified answer cannot be finalized');
    screen.answers=answers;screen.step=0;
    context._parcoursScreenAutoFinish(screen);
    assert.equal(finishes,3,'The report is not finalized while an earlier answer is being reviewed');
    screen.step=7;screen.conflict=true;
    context._parcoursScreenAutoFinish(screen);
    assert.equal(finishes,3,'An unresolved conflict cannot be finalized');
    screen.conflict=false;context.ONLINE=false;
    context._parcoursScreenAutoFinish(screen);
    assert.equal(finishes,3,'An offline report stays saved instead of being automatically finalized');
  } finally { Object.assign(context,previous); }
}

async function checkGerantParcoursScreen() {
  await checkAutomaticParcoursFinish();
  const previous={enabled:context.GERANT_PARCOURS_ENABLED,controller:context.GERANT_PARCOURS,screen:context.GERANT_PARCOURS_SCREEN,
    user:context.S,sid:context.SID,cycle:context.CYCLE,live:context.LIVE,online:context.ONLINE,storage:context.localStorage,
    window:context.window,service:context.BoanGerantParcours,proxy:context.sheetsProxy,today:context.todayISO,render:context.r,
    light:context.LIGHT_MODE,document:context.document,lsSet:context.lsSet,emergency:context.GERANT_PARCOURS_EMERGENCY,rga:context.GERANT_PARCOURS_RGA,
    saveFinished:context._parcoursSaveFinished,scoreStart:context.GERANT_PARCOURS_SCORE_START};
  const saved={},remote=[];
  let sequence=0;
  try {
    context.GERANT_PARCOURS_ENABLED=false;
    context.GERANT_PARCOURS={controller:null,sid:''};
    context.GERANT_PARCOURS_SCREEN=null;
    context.S={page:'app',user:'gerant',sessionToken:'SIM'};
    context.SID={fondateur:'F'};
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1};
    context.GERANT_PARCOURS_SCORE_START='2026-10-01';
    context.LIVE={loaded:true,beteIds:['SIM01','SIM02','SIM03']};
    context.todayISO=()=> '2026-10-02';
    context.ONLINE=false;
    context.localStorage={getItem:key=>Object.prototype.hasOwnProperty.call(saved,key)?saved[key]:null,setItem:(key,value)=>{saved[key]=value;}};
    context.window={crypto:{getRandomValues:bytes=>{bytes.fill(++sequence);return bytes;}}};
    context.BoanGerantParcours=gerantParcours;
    context.sheetsProxy=async(action,sid,range,values)=>{
      if(action==='read') return {ok:true,values:remote.slice()};
      if(action==='readParcoursDecisions') return {ok:true,decisions:[]};
      if(action==='appendParcoursJournal') {remote.push(values);return {ok:true};}
      return {ok:false,error:'unsupported'};
    };
    context.r=()=>{};
    assert.equal((await context._parcoursScreenOpen('2026-10-02')).ok,false);
    assert.equal(Object.keys(saved).length,0,'Disabled screen cannot persist answers');
    context.GERANT_PARCOURS_ENABLED=true;
    const firstOpen=await context._parcoursScreenOpen('2026-10-02');
    assert.equal(firstOpen.ok,true,JSON.stringify(firstOpen));
    assert.equal((await context._parcoursScreenAnswer('headcount','2')).ok,false,'Offline answers are refused');
    assert.equal(Object.keys(saved).length,0,'No new answer is queued offline');
    gerantParcours.createQueue(context.localStorage,async()=>({ok:true}),'F')
      .enqueue(['legacy_screen_00001','2026-10-01#1','2026-10-02','brouillon',JSON.stringify({answers:{headcount:'2'}})]);
    assert.equal((await context._parcoursScreenOpen('2026-10-02')).ok,true);
    assert.equal(context.GERANT_PARCOURS_SCREEN.step,1);
    assert.equal(context.GERANT_PARCOURS_SCREEN.pending,1);
    context.LIGHT_MODE=false;
    context.GERANT_PARCOURS_EMERGENCY=true;
    context.GERANT_PARCOURS_RGA={sid:'F',loading:false,contact:null,cached:false,error:''};
    context.document={body:{classList:{toggle:(name,value)=>{saved.appliedTheme=value;}}}};
    context.lsSet=(key,value)=>{saved[key]=value;};
    assert.ok(context._parcoursScreenPage().includes('class="hdr hdr-gerant"'),'The manager header must use its safe-area layout');
    assert.ok(context._parcoursScreenPage().includes('aria-label="Passer au thème clair"'));
    assert.match(context._parcoursScreenPage(), /class="manager-theme-toggle"[\s\S]*<span>Clair<\/span><\/button>/);
    context.S.authRole='gerant';
    context.S.tab='dashboard';
    assert.doesNotMatch(context._parcoursScreenPage(), /Mes invitations/, 'The guided flow does not display an invitations button');
    assert.match(context._parcoursScreenPage(), /Urgence RGA/, 'Removing the button preserves the emergency screen');
    context.S.tab='calendrier';
    assert.match(context._parcoursScreenPage(), /id="calendar-content"/, 'The invitation view mounts the calendar');
    assert.match(context._parcoursScreenPage(), /Retour au suivi/);
    context.S.tab='dashboard';
    context.toggleLight();
    assert.equal(saved.light_mode,true,'The existing theme preference must be persisted');
    assert.equal(saved.appliedTheme,true);
    assert.ok(context._parcoursScreenPage().includes('aria-label="Passer au thème sombre"'));
    assert.match(context._parcoursScreenPage(), /class="manager-theme-toggle"[\s\S]*<span>Sombre<\/span><\/button>/);
    assert.equal(context.GERANT_PARCOURS_SCREEN.answers.headcount,'2','Changing theme must keep the draft');
    context.toggleLight();
    assert.equal(saved.light_mode,false);
    context.GERANT_PARCOURS_EMERGENCY=false;
    assert.equal((await context._parcoursScreenAnswer('morning','invalid')).ok,false);
    assert.equal((await context._parcoursScreenOpen('2026-10-02')).ok,true);
    assert.equal(context.GERANT_PARCOURS_SCREEN.answers.headcount,'2','Reopening resumes from locally saved answers');
    assert.equal(context.GERANT_PARCOURS_SCREEN.step,1);
    const savedScreen=context.GERANT_PARCOURS_SCREEN;
    const originalSave=context._parcoursSaveDraft;
    try {
      context.ONLINE=false;
      savedScreen.answers={headcount:'2',morning:'NON',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON',weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'NON'};
      savedScreen.step=gerantParcours.questionsForDay(savedScreen.answers,savedScreen.animals,savedScreen.day).length;
      context._parcoursSaveDraft=async(day,answers)=>({ok:true,data:{journal:{days:{[savedScreen.cycle+'|'+day]:{status:'brouillon',payload:{answers:answers}}},conflicts:[]},pending:1,confirmed:false}});
      assert.equal((await context._parcoursScreenResolve('evening','done')).ok,false,'Only an outstanding task may be resolved');
      assert.equal((await context._parcoursScreenResolve('morning','invalid')).ok,false);
      assert.equal((await context._parcoursScreenResolve('morning','third_party')).ok,true);
      assert.equal(savedScreen.answers.resolutions.morning,'third_party');
      assert.equal(savedScreen.finished,false,'Resolving a daily task does not complete the entire questionnaire');
    } finally {
      context._parcoursSaveDraft=originalSave;
      assert.equal((await context._parcoursScreenOpen('2026-10-02')).ok,true);
    }
    context.ONLINE=true;
    assert.equal((await context._parcoursScreenSync(context.GERANT_PARCOURS_SCREEN)).sent,1);
    assert.equal(remote.length,1,'A reconnect sends the saved answer to the simulated shared journal');
    assert.equal(context.GERANT_PARCOURS_SCREEN.pending,0);
    assert.equal(context.GERANT_PARCOURS_SCREEN.confirmed,true);
    context.GERANT_PARCOURS_SCREEN.busy=true;
    assert.equal((await context._parcoursScreenAnswer('morning','OUI')).ok,false,'A second tap cannot race an ongoing save');
    context.GERANT_PARCOURS_SCREEN.busy=false;
    context.S.user='rga';
    assert.equal((await context._parcoursScreenAnswer('morning','OUI')).ok,false);
    context.S.user='gerant';
    context.ONLINE=true;
    remote.push(['fixture_other_final_00001','2026-10-01#1','2026-10-02','termine','{"answers":{"headcount":"3","morning":"NON"}}']);
    assert.equal((await context._parcoursScreenAnswer('morning','OUI')).ok,true);
    await context.GERANT_PARCOURS_SCREEN.syncPromise;
    assert.equal(context.GERANT_PARCOURS_SCREEN.finished,true,'A shared completed report wins over the new local draft');
    assert.equal(context.GERANT_PARCOURS_SCREEN.conflict,true);
    assert.equal(context.GERANT_PARCOURS_SCREEN.answers.morning,'NON');
    const savedService=context.BoanGerantParcours;
    context.BoanGerantParcours=Object.assign({},gerantParcours,{questionnaireDay:()=> '2026-10-02'});
    assert.match(context._parcoursScreenPage(),/Vérifier la décision de la direction/);
    context.GERANT_PARCOURS_SCREEN.manualCorrection=true;
    assert.match(context._parcoursScreenPage(),/Une correction manuelle est nécessaire/);
    context.GERANT_PARCOURS_SCREEN.conflict=false;
    context.GERANT_PARCOURS_SCREEN.manualConfirmed=true;
    assert.match(context._parcoursScreenPage(),/La direction a confirmé une correction manuelle/);
    assert.match(context._parcoursScreenPage(),/fiche publiée reste la référence pour les points/);
    context.GERANT_PARCOURS_SCREEN.conflict=true;
    context.GERANT_PARCOURS_SCREEN.manualConfirmed=false;
    const copiedPublished=['fixture_ui_published_draft',context.GERANT_PARCOURS_SCREEN.cycle,'2026-10-02','brouillon',
      JSON.stringify({answers:{headcount:'2',water:'NON'}})];
    const copiedSelected=[...copiedPublished.slice(0,4),JSON.stringify({answers:fridayAnswers})];
    const copiedChoice={id:'decision_ui_selected_copy',cycle:copiedPublished[1],day:copiedPublished[2],choix:'copie',
      correctionManuelle:true,publiee:copiedPublished,copie:copiedSelected};
    context._parcoursScreenApply(context.GERANT_PARCOURS_SCREEN,{
      journal:gerantParcours.readJournal([copiedPublished]),reviewed:[copiedSelected],reviewedChoices:[copiedChoice],
      manualReview:[],confirmed:true,pending:0
    });
    assert.deepEqual(JSON.parse(JSON.stringify(context.GERANT_PARCOURS_SCREEN.answers)),fridayAnswers,
      'The selected copy is prefilled without requiring the manager to retype it');
    assert.equal(context.GERANT_PARCOURS_SCREEN.copyReviewNeeded,true);
    assert.match(context._parcoursScreenPage(),/J’ai vérifié mes réponses/);
    assert.match(context._parcoursScreenPage(),/Modifier une réponse/);
    assert.equal((await context._parcoursScreenFinish()).ok,false,'The manager must review the selected answers before finishing');
    const reviewQuestions=gerantParcours.questionsForDay(context.GERANT_PARCOURS_SCREEN.answers,context.GERANT_PARCOURS_SCREEN.animals,
      '2026-10-02',context.GERANT_PARCOURS_SCREEN.weighings,context.GERANT_PARCOURS_SCREEN.protocols,context.GERANT_PARCOURS_SCREEN.sopDue);
    const waterIndex=reviewQuestions.findIndex(question=>question.key==='water');
    context._parcoursEditReviewCopy(waterIndex);
    assert.equal(context.GERANT_PARCOURS_SCREEN.step,waterIndex,'The manager can select a particular answer to change');
    context._parcoursReviewCurrentAnswers();
    context._parcoursAcceptReviewCopy();
    assert.equal(context.GERANT_PARCOURS_SCREEN.copyReviewNeeded,false);
    assert.equal(JSON.parse(copiedPublished[4]).answers.water,'NON','The published draft is not overwritten by prefill');
    context.BoanGerantParcours=savedService;
    context.GERANT_PARCOURS_SCREEN.conflict=true;
    assert.equal((await context._parcoursScreenAnswer('afternoon','OUI')).ok,false,'Conflicts prevent further answers');
    context.GERANT_PARCOURS_SCREEN.conflict=false;
    context.GERANT_PARCOURS_SCREEN.finished=false;
    context.LIVE.beteIds=['SIM01'];
    assert.equal((await context._parcoursScreenAnswer('afternoon','OUI')).ok,false,'A changed herd invalidates the displayed screen');
  } finally {
    context.GERANT_PARCOURS_ENABLED=previous.enabled;context.GERANT_PARCOURS=previous.controller;context.GERANT_PARCOURS_SCREEN=previous.screen;
    context.S=previous.user;context.SID=previous.sid;context.CYCLE=previous.cycle;context.LIVE=previous.live;context.ONLINE=previous.online;
    context.localStorage=previous.storage;context.window=previous.window;context.BoanGerantParcours=previous.service;
    context.sheetsProxy=previous.proxy;context.todayISO=previous.today;context.r=previous.render;
    context.LIGHT_MODE=previous.light;context.document=previous.document;context.lsSet=previous.lsSet;context.GERANT_PARCOURS_EMERGENCY=previous.emergency;context.GERANT_PARCOURS_RGA=previous.rga;
    context._parcoursSaveFinished=previous.saveFinished;context.GERANT_PARCOURS_SCORE_START=previous.scoreStart;
  }
}

async function checkGerantRgaContact() {
  const previous={user:context.S,sid:context.SID,online:context.ONLINE,rga:context.GERANT_PARCOURS_RGA,
    emergency:context.GERANT_PARCOURS_EMERGENCY,read:context.lsGet,write:context.lsSet,proxy:context.sheetsProxy,render:context.r,light:context.LIGHT_MODE,
    today:context.today};
  const cache={};
  try {
    context.S={user:'gerant',sessionToken:'SIM'};
    context.today=()=> '17/12/2026';
    const contactRow=context._contactToRowVals({type:'RGA',tel1:'+221 77 123 45 67',tel2:'00221701234567',whatsapp:'+221781234567'});
    assert.deepEqual(Array.from(contactRow.slice(5,8)),['00221771234567','00221701234567','00221781234567'],
      'Contact serialization converts +221 to 00221 for phone and WhatsApp without duplicating an existing prefix');
    const localContact=context._contactToRowVals({type:'RGA',tel1:'77 123 45 67',tel2:'70 123 45 67',whatsapp:'78 123 45 67'});
    assert.deepEqual(Array.from(localContact.slice(5,8)),['00221771234567','00221701234567','00221781234567'],
      'Local Senegalese contact numbers receive the full 00221 prefix for all three phone fields');
    assert.equal(context._contactPhoneForSheet('221771234567'),'00221771234567',
      'An international number without a plus is not prefixed with a second country code');
    assert.equal(context._contactToRowVals({type:'RGA'}).slice(5,8).join(''),'','Missing contact numbers stay empty');
    context.SID={fondateur:'F'};
    context.ONLINE=true;
    context.LIGHT_MODE=false;
    context.lsGet=key=>cache[key]||null;
    context.lsSet=(key,value)=>{cache[key]=value;};
    context.r=()=>{};
    let finish;
    context.sheetsProxy=(action,sid,range)=>{
      assert.equal(action,'readRgaContact');
      assert.equal(sid,'F');
      assert.equal(range,'Contacts_Refs!A4:N500','Emergency contact comes from the Founder livrables');
      return new Promise(resolve=>{finish=resolve;});
    };
    assert.equal(context._parcoursPhone('77 123 45 67'),'221771234567');
    assert.equal(context._parcoursPhone('+221 78 123 45 67'),'221781234567');
    assert.equal(context._parcoursPhone('javascript:alert(1)'),'');
    context._parcoursEmergencyOpen();
    assert.equal(context.GERANT_PARCOURS_RGA.loading,true);
    assert.ok(context._parcoursScreenPage().includes('Recherche du numéro dans les livrables'));
    assert.ok(!context._parcoursScreenPage().includes('href="tel:'),'No call is offered before a number is available');
    finish({ok:true,contact:{name:'RGA fictive',phone:'77 123 45 67',whatsapp:'+221 78 123 45 67'}});
    await Promise.resolve();
    const page=context._parcoursScreenPage();
    assert.ok(page.includes('href="tel:+221771234567"'));
    assert.ok(page.includes('href="https://wa.me/221781234567"'));
    assert.ok(page.includes('Appeler par téléphone') && page.includes('Appeler via WhatsApp'));
    assert.equal((page.match(/href="https:\/\/wa\.me\/221781234567"/g)||[]).length,1,
      'A single WhatsApp link opens the RGA conversation for calls or messages');
    assert.ok(page.includes('visible qu’après synchronisation'),'Offline reports must not be presented as delivered');
    assert.ok(page.includes('Dans WhatsApp, touche le téléphone pour appeler'),
      'WhatsApp opens the contact, not an automatic call');
    assert.ok(page.includes('Retour au parcours'));
    assert.match(page,/<button type="button" class="btn-sec" onclick="GERANT_PARCOURS_EMERGENCY=false;_deathReportOpen\(false\)">Signaler un décès<\/button>/,
      'The standalone death report is launched from the RGA emergency screen');
    context.GERANT_PARCOURS_RGA.contact={name:'<RGA>',phone:'77 123 45 67',whatsapp:''};
    assert.ok(context._parcoursScreenPage().includes('href="https://wa.me/221771234567"'),
      'Without a separate WhatsApp number, the validated phone number is used');
    assert.ok(context._parcoursScreenPage().includes('&lt;RGA&gt;'),'Contact names remain escaped');
    context.GERANT_PARCOURS_RGA.contact={phone:'javascript:alert(1)',whatsapp:'+221781234567'};
    assert.ok(!context._parcoursScreenPage().includes('href="tel:'));
    assert.ok(context._parcoursScreenPage().includes('Appel classique indisponible'));
    context.GERANT_PARCOURS_RGA.contact={phone:'invalid',whatsapp:'invalid'};
    const invalid=context._parcoursScreenPage();
    assert.ok(!invalid.includes('href="tel:') && !invalid.includes('https://wa.me/'));
    assert.ok(invalid.includes('Numéro RGA indisponible') && invalid.includes('Actualiser le contact'));
    context.ONLINE=false;
    context._parcoursEmergencyOpen();
    assert.equal(context.GERANT_PARCOURS_RGA.cached,true);
    assert.ok(context._parcoursScreenPage().includes('Numéro enregistré sur ce téléphone'));
    assert.ok(context._parcoursScreenPage().includes('Connexion indisponible'),
      'Offline status is visible even when a cached number is usable');
    assert.ok(context._parcoursScreenPage().includes('href="tel:+221771234567"'));
    context.ONLINE=true;
    context._parcoursEmergencyOpen();
    finish({ok:false});
    await Promise.resolve();
    assert.ok(context._parcoursScreenPage().includes('Contact RGA indisponible'));
    assert.ok(context._parcoursScreenPage().includes('Actualiser le contact'),'A failed read offers an explicit retry');
    context._parcoursEmergencyOpen();
    finish({ok:true,contact:null});
    await Promise.resolve();
    assert.equal(cache.parcours_rga_F,null,'A removed contact clears the cached number');
    assert.ok(!context._parcoursScreenPage().includes('href="tel:'));
    context._parcoursEmergencyOpen();
    const staleFinish=finish;
    context._parcoursEmergencyOpen();
    finish({ok:true,contact:{name:'Contact actualisé',phone:'772222222'}});
    await Promise.resolve();
    staleFinish({ok:true,contact:{name:'Contact périmé',phone:'771111111'}});
    await Promise.resolve();
    assert.ok(context._parcoursScreenPage().includes('Contact actualisé'));
    assert.ok(!context._parcoursScreenPage().includes('Contact périmé'),
      'An earlier request cannot overwrite a more recently refreshed emergency contact');
    context._parcoursEmergencyOpen();
    context.SID.fondateur='OTHER';
    finish({ok:true,contact:{name:'Ancien contact',phone:'771111111'}});
    await Promise.resolve();
    assert.ok(!context._parcoursScreenPage().includes('Ancien contact'),'A late response cannot expose a previous workbook contact');
    context.SID.fondateur='F';
    context.sheetsProxy=async()=>{throw new Error('Simulated network failure');};
    context._parcoursEmergencyOpen();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(context.GERANT_PARCOURS_RGA.loading,false);
    assert.ok(context._parcoursScreenPage().includes('Contact RGA indisponible'),
      'A rejected network request is reported explicitly instead of leaving the loading state');
  } finally {
    context.S=previous.user;context.SID=previous.sid;context.ONLINE=previous.online;context.GERANT_PARCOURS_RGA=previous.rga;
    context.GERANT_PARCOURS_EMERGENCY=previous.emergency;context.lsGet=previous.read;context.lsSet=previous.write;
    context.sheetsProxy=previous.proxy;context.r=previous.render;context.LIGHT_MODE=previous.light;
    context.today=previous.today;
  }
}

async function checkGerantFacilityEmergency() {
  const previous={screen:context.GERANT_PARCOURS_SCREEN,current:context._parcoursScreenCurrent,save:context._parcoursSaveDraft,
    emergency:context._parcoursEmergencyOpen,service:context.BoanGerantParcours,online:context.ONLINE,render:context.r};
  let emergencyCount=0;
  try {
    context._parcoursScreenCurrent=screen=>context.GERANT_PARCOURS_SCREEN===screen;
    context._parcoursEmergencyOpen=()=>{emergencyCount++;};
    context.BoanGerantParcours=gerantParcours;
    context.ONLINE=true;
    context.r=()=>{};
    function setup() {
      const answers={headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON',
        weeklyFeed:'OUI',weeklyIncidents:'NON',weeklyWeight:'NON',facility_equipment:'NON'};
      const questions=gerantParcours.questionsForDay(answers,['SIM01'],'2026-05-01',[],[],true);
      context.GERANT_PARCOURS_SCREEN={day:'2026-05-01',cycle:'2026-04-01#1',animals:['SIM01'],answers:answers,sopDue:true,
        step:questions.findIndex(question=>question.key==='facility_equipment_severity'),loading:false,busy:false,finished:false,conflict:false,revision:0};
    }
    context._parcoursSaveDraft=async(day,answers)=>({ok:true,data:{journal:{days:{['2026-04-01#1|'+day]:{status:'brouillon',payload:{answers:answers}}},conflicts:[]},pending:1,confirmed:false}});
    setup();
    assert.equal((await context._parcoursScreenAnswer('facility_equipment_severity','3')).ok,true);
    assert.equal(emergencyCount,1,'Urgent facility damage must offer the RGA contact');
    setup();
    assert.equal((await context._parcoursScreenAnswer('facility_equipment_severity','2')).ok,true);
    assert.equal(emergencyCount,1,'Non-urgent damage must not automatically open the emergency contact');
    setup();
    context._parcoursSaveDraft=async()=>({ok:false,error:'storage unavailable'});
    assert.equal((await context._parcoursScreenAnswer('facility_equipment_severity','3')).ok,false);
    assert.equal(emergencyCount,2,'A storage failure must not block emergency contact');
    const incidentAnswers={headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'OUI'};
    const incidentQuestions=gerantParcours.questionsForDay(incidentAnswers,['SIM01'],'2026-05-01',[],[],true);
    context.GERANT_PARCOURS_SCREEN={day:'2026-05-01',cycle:'2026-04-01#1',animals:['SIM01'],answers:incidentAnswers,sopDue:true,
      step:incidentQuestions.findIndex(question=>question.key==='incidentType'),loading:false,busy:false,finished:false,conflict:false,revision:0};
    assert.equal((await context._parcoursScreenAnswer('incidentType','deces')).ok,false);
    assert.equal(emergencyCount,3,'A reported death must offer emergency contact even if local storage fails');
    context.ONLINE=false;
    assert.equal((await context._parcoursScreenAnswer('incidentType','deces')).ok,false);
    assert.equal(emergencyCount,4,'A disconnected manager can still access emergency contact');
  } finally {
    context.GERANT_PARCOURS_SCREEN=previous.screen;context._parcoursScreenCurrent=previous.current;context._parcoursSaveDraft=previous.save;
    context._parcoursEmergencyOpen=previous.emergency;context.BoanGerantParcours=previous.service;context.ONLINE=previous.online;context.r=previous.render;
  }
  await checkGerantGuidedWeighing();
  await checkGerantGuidedCare();
  await checkGerantGroupedCare();
  await checkGerantTextDraft();
  await checkOfflineDeathDuringSave();
  await checkInterruptedSheetWrite();
  await checkParcoursDeathDecision();
  await checkIncidentClosure();
  await checkParcoursWeighingSetup();
  checkParcoursCycleScore();
  await checkParcoursArchiveCycleScore();
}

async function checkOfflineDeathDuringSave() {
  const keys=['S','SID','CYCLE','LIVE','MOCK','BoanGerantParcours','GERANT_PARCOURS_ENABLED','GERANT_PARCOURS_SCREEN',
    'GERANT_LOCAL_DEATH_CACHE','GERANT_LOCAL_DEATH_ERROR','localStorage','_parcoursController','todayISO','ONLINE','r'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const data=new Map(),storage={getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,value)};
  const controller=gerantParcours.createController({storage,namespace:'SIM_F',createId:()=> 'fixture_offline_death_0001',
    append:async()=>({ok:true}),readRemote:async()=>({ok:false})});
  try {
    Object.assign(context,{S:{user:'gerant',sessionToken:'SIM'},SID:{fondateur:'SIM_F'},
      CYCLE:{initialized:true,dateDebut:'2026-10-01',numCycle:1,nbBetes:2,betes:[{id:'SIM01'},{id:'SIM02'}]},
      LIVE:{loaded:false,incidents:[],deceased:[],sold:[],beteIds:[]},MOCK:{betes:2},
      BoanGerantParcours:gerantParcours,GERANT_PARCOURS_ENABLED:true,GERANT_PARCOURS_SCREEN:null,
      GERANT_LOCAL_DEATH_CACHE:{controller:null,raw:null,cycle:'',reports:[]},GERANT_LOCAL_DEATH_ERROR:'',
      localStorage:storage,_parcoursController:()=>controller,todayISO:()=> '2026-10-03',ONLINE:true,r:()=>{}});
    const info=context._parcoursScreenContext('2026-10-03');
    const screen={context:info.key,cycle:info.cycle,day:info.day,requestedDay:info.day,animals:info.animals,
      lastDeathPending:info.lastDeathPending,weighings:info.weighings,protocols:info.protocols,sopDue:info.sopDue,
      weighingMethod:info.weighingMethod,answers:{},step:0,busy:false,finished:false,conflict:false,revision:0};
    context.GERANT_PARCOURS_SCREEN=screen;
    const answer={incident:'OUI',incidentType:'deces',incidentId:'SIM01',incidentDescription:'Déclaration fictive',incidentSeverity:'3'};
    assert.equal((await context._parcoursScreenSave(screen,answer)).ok,true,'Saving a death report must not invalidate its own screen');
    assert.deepEqual(Array.from(screen.animals),['SIM02'],'The screen is rebased after the durable local save');
    assert.equal(screen.answers.incidentId,'SIM01');
  } finally {keys.forEach(key=>{context[key]=saved[key];});}
}

async function checkInterruptedSheetWrite() {
  const previous={online:context.ONLINE,ranges:context.TABLE_RANGES,ready:context._sessionReady,proxy:context.sheetsProxy,
    allocate:context._firstUnreservedTableRow,enqueue:context._enqueueOfflineWrite,user:context.S};
  const queue=[];
  try {
    context.ONLINE=true;
    context.S={user:'gerant',sessionToken:'SIM'};
    context.TABLE_RANGES={Sante_Mortalite:{start:5,end:200}};
    context._sessionReady=async()=>true;
    context._firstUnreservedTableRow=()=>5;
    context._enqueueOfflineWrite=(sid,range,vals,targetLine)=>{
      const item={id:'SIM-'+(queue.length+1),sid,range,vals,targetLine};queue.push(item);return item;
    };
    context.sheetsProxy=async action=>{
      if (action==='read') return {ok:true,values:[]};
      throw new Error('Connexion interrompue');
    };
    const result=await actualAppendRow('SIM-F','Sante_Mortalite!A:K',['03/10/2026','SIM01']);
    assert.equal(result.pending,true,'An interrupted write remains pending');
    assert.equal(result.pendingId,'SIM-1');
    assert.equal(queue.length,1,'An interrupted write must not enqueue the same record twice');
    assert.equal(queue[0].targetLine,null,'The server, not the client, owns the shared row reservation');
    context.ONLINE=false;
    assert.equal((await actualAppendRow('SIM-F','Sante_Mortalite!A:K',['04/10/2026','SIM02'])).ok,false);
    assert.equal(queue.length,1,'Offline refusal preserves the uncertain write without adding another');
    context.ONLINE=true;
    context.sheetsProxy=async()=>({ok:false,error:'network unavailable'});
    assert.equal((await actualAppendRow('SIM-F','Sante_Mortalite!A:K',['04/10/2026','SIM02'])).ok,false);
    assert.equal(queue.length,1,'Failed preflight does not create an unattempted write');
    context.sheetsProxy=async()=>{context.ONLINE=false;return {ok:true,values:[]};};
    assert.equal((await actualAppendRow('SIM-F','Sante_Mortalite!A:K',['04/10/2026','SIM02'])).ok,false);
    assert.equal(queue.length,1,'Connection lost during preflight does not enqueue a new write');
  } finally {
    context.ONLINE=previous.online;context.TABLE_RANGES=previous.ranges;context._sessionReady=previous.ready;
    context.sheetsProxy=previous.proxy;context._firstUnreservedTableRow=previous.allocate;context._enqueueOfflineWrite=previous.enqueue;
    context.S=previous.user;
  }
}

async function checkParcoursDeathDecision() {
  const previous={state:context.S,live:context.LIVE,sid:context.SID,read:context.readSheet,append:context.appendRow,
    write:context.sheetsProxyWriteMatrix,ready:context._sessionReady,pending:context._cycleSetupPending,clear:context._clearSheetReadCache,
    load:context.loadLiveData,status:context.setStatusMsg,render:context.r,online:context.ONLINE,offline:context._offlineWrites,
    proxy:context.sheetsProxy,today:context.todayISO,cycle:context.CYCLE,parcours:context.BoanGerantParcours};
  try {
    const incident={date:'03/10/2026',id:'SIM01',type:'Décès à confirmer',grav:'3',desc:'Déclaration fictive',act:'',clos:'NON'};
    const tabs={SIM_F:{Sante_Mortalite:[],Incidents:[[incident.date,incident.id,incident.type,incident.grav,incident.desc,'','NON']]},
      SIM_G:{Sante_Mortalite:[],Incidents:[[incident.date,incident.id,incident.type,incident.grav,incident.desc,'','NON']]}};
    context.S={user:'gerant',sending:false,msg:''};context.LIVE={incidents:[{...incident}],deceased:[]};context.SID={fondateur:'SIM_F',gerant:'SIM_G'};context.ONLINE=true;
    context.BoanGerantParcours=gerantParcours;
    context.CYCLE={dateDebut:'2026-10-01',numCycle:1};
    context._offlineWrites=()=>[];
    context._cycleSetupPending=()=>false;context._sessionReady=async()=>true;context._clearSheetReadCache=()=>{};context.loadLiveData=async()=>{};context.setStatusMsg=message=>{context.S.msg=message;};context.r=()=>{};
    context.readSheet=async(sid,range)=>{
      const sheet=range.split('!')[0];
      if (!tabs[sid]||!tabs[sid][sheet]) return [];
      return tabs[sid][sheet].map(row=>row.slice());
    };
    context.appendRow=async(sid,range,row)=>{tabs[sid][range.split('!')[0]].push(Array.from(row));return {ok:true};};
    let failCloseSid='';
    context.sheetsProxyWriteMatrix=async(sid,range,matrix)=>{
      const match=/^Incidents!A(\d+):G\d+$/.exec(range);assert.ok(match);
      if (sid===failCloseSid) return {ok:false,error:'Simulated closure failure'};
      tabs[sid].Incidents[Number(match[1])-5]=Array.from(matrix[0]);return {ok:true};
    };
    context.sheetsProxy=async(action,sid,range,request)=>{
      assert.equal(action,'decideParcoursDeath');
      assert.equal(sid,'SIM_F');
      assert.equal(range,'Incidents!A:G');
      const sids=['SIM_G','SIM_F'],day=context._frDateLoose(request.date);
      const expectedPrefix=request.confirmed?'Décès confirmé le ':'Décès non confirmé le ';
      for (const target of sids) {
        const matches=tabs[target].Incidents.map((row,index)=>({row,index})).filter(item=>{
          const row=item.row;
          return context._frDateLoose(row[0])===day&&String(row[1])===request.animalId
            &&row[2]==='Décès à confirmer'&&String(row[3])===request.gravity&&String(row[4])===request.description;
        });
        if (matches.length!==1) return {ok:false,error:'Incident absent ou en double'};
        if (matches[0].row[6]==='OUI'
          &&!String(matches[0].row[5]||'').toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
          return {ok:false,error:'Une décision opposée existe'};
        }
        const deaths=tabs[target].Sante_Mortalite.filter(row=>String(row[1])===request.animalId&&row[6]==='OUI'
          &&context.normalizeCycleDate(row[0])>=request.cycle.slice(0,10));
        if (deaths.length&&(!request.confirmed||deaths.length!==1||context._frDateLoose(deaths[0][0])!==day)) {
          return {ok:false,error:'Mortalité existante incompatible'};
        }
      }
      const decisionDate=context.isoToFr(request.decisionDate);
      const marker=/Signalement autonome ([a-zA-Z0-9_-]{16,80})/.exec(String(tabs.SIM_G.Incidents
        .filter(row=>String(row[1])===request.animalId&&context._frDateLoose(row[0])===day)[0][5]||''));
      const actionText=expectedPrefix+decisionDate+' par la RGA'
        +(marker?'; Signalement autonome '+marker[1]:'');
      const deathRow=[day,request.animalId,'Décès confirmé',actionText,'',actionText,'OUI','','','',''];
      if (request.confirmed) for (const target of sids) {
        if (!tabs[target].Sante_Mortalite.some(row=>String(row[1])===request.animalId&&row[6]==='OUI')) {
          tabs[target].Sante_Mortalite.push(deathRow.slice());
        }
      }
      for (const target of sids) {
        if (target===failCloseSid) return {ok:false,error:'Simulated closure failure'};
        const row=tabs[target].Incidents.filter(item=>String(item[1])===request.animalId&&context._frDateLoose(item[0])===day)[0];
        if (row[6]!=='OUI') {row[5]=actionText;row[6]='OUI';}
      }
      return {ok:true,confirmed:true,decision:request.confirmed?'confirmed':'refused'};
    };
    assert.equal((await context.submitParcoursDeathDecision(true)).ok,false,'The manager cannot decide a pending death');
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,0);
    context.S.user='fondateur';
    context.openParcoursDeathDecision(0);
    assert.ok(!context.S._parcoursDeathDecision,'The Founder cannot decide a pending report in this workflow');
    context.S.user='rga';
    context.openParcoursDeathDecision(0);
    assert.match(context._parcoursDeathActionHtml(incident,0),/Confirmer le décès/);
    context.LIVE.incidents[0]={...incident,id:'SIM-OTHER'};
    assert.equal((await context.submitParcoursDeathDecision(true)).ok,false,'A refreshed list must not redirect a decision to another animal');
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,0);
    context.LIVE.incidents[0]={...incident};
    context.openParcoursDeathDecision(0);
    const mirrorIncident=tabs.SIM_G.Incidents.pop();
    assert.equal((await context.submitParcoursDeathDecision(true)).ok,false,'Both incident copies must be available before deciding');
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,0);
    tabs.SIM_G.Incidents.push(mirrorIncident,mirrorIncident.slice());
    assert.equal((await context.submitParcoursDeathDecision(true)).ok,false,'Duplicate incidents require manual verification');
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,0);
    tabs.SIM_G.Incidents.pop();
    context._offlineWrites=()=>[{sid:'SIM_F',range:'Sante_Mortalite!A:K',vals:[incident.date,incident.id,'','','','','OUI']}];
    assert.equal((await context.submitParcoursDeathDecision(false)).ok,false,'A queued confirmation cannot be reversed');
    context._offlineWrites=()=>[];
    const firstDecision=await context.submitParcoursDeathDecision(true);
    assert.equal(firstDecision.ok,true,JSON.stringify(firstDecision));
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,1);
    assert.equal(tabs.SIM_G.Sante_Mortalite.length,1);
    assert.equal(tabs.SIM_F.Sante_Mortalite[0][6],'OUI','An RGA confirmation records mortality');
    assert.match(tabs.SIM_F.Incidents[0][5],/par la RGA/);
    assert.equal(tabs.SIM_F.Incidents[0][6],'OUI');
    assert.match(tabs.SIM_F.Incidents[0][5],/Décès confirmé/);
    let rereads=0;
    context.readSheet=async(sid,range)=>{rereads++;return tabs[sid][range.split('!')[0]].map(row=>row.slice());};
    context._offlineWrites=()=>[{sid:'SIM_F',range:'Sante_Mortalite!A:K',vals:tabs.SIM_F.Sante_Mortalite[0]}];
    const queued=await context._parcoursEnsureConfirmedDeathRow('SIM_F',tabs.SIM_F.Sante_Mortalite[0]);
    assert.equal(queued.pending,true,'A locally queued death is reported as pending on retry');
    assert.equal(rereads,0,'A pending local death is not allocated a second row');

    const rejected={date:'04/10/2026',id:'SIM02',type:'Décès à confirmer',grav:'2',desc:'Signalement non confirmé',act:'',clos:'NON'};
    tabs.SIM_F.Incidents.push([rejected.date,rejected.id,rejected.type,rejected.grav,rejected.desc,'','NON']);
    tabs.SIM_G.Incidents.push([rejected.date,rejected.id,rejected.type,rejected.grav,rejected.desc,'','NON']);
    context.LIVE.incidents.push({...rejected});
    context.openParcoursDeathDecision(1);
    context.todayISO=()=> '2026-10-05';
    failCloseSid='SIM_G';
    assert.equal((await context.submitParcoursDeathDecision(false)).ok,false);
    assert.equal(tabs.SIM_F.Incidents[1][6],'NON','Founder incident remains open if the manager closure fails');
    failCloseSid='SIM_F';
    assert.equal((await context.submitParcoursDeathDecision(false)).ok,false);
    assert.equal(tabs.SIM_G.Incidents[1][6],'OUI');
    assert.equal(tabs.SIM_F.Incidents[1][6],'NON','Founder incident remains retryable after a founder failure');
    context.todayISO=()=> '2026-10-06';
    failCloseSid='';
    assert.equal((await context.submitParcoursDeathDecision(false)).ok,true,'The same decision can be resumed on a later day');
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,1,'Rejecting a declaration must not record a death');
    assert.equal(tabs.SIM_F.Incidents[1][6],'OUI');
    assert.match(tabs.SIM_F.Incidents[1][5],/non confirmé/);
    assert.deepEqual(gerantParcours.pendingDeathAnimalIds(context.LIVE.incidents,[]),[],
      'A rejected and closed declaration restores the animal to active tasks');

    const partial={date:'06/10/2026',id:'SIM03',type:'Décès à confirmer',grav:'3',desc:'Signalement partiel',act:'',clos:'NON'};
    for (const sid of ['SIM_F','SIM_G']) tabs[sid].Incidents.push([partial.date,partial.id,partial.type,partial.grav,partial.desc,'','NON']);
    const partialAction='Décès confirmé le 06/10/2026 par la RGA';
    tabs.SIM_F.Sante_Mortalite.push([partial.date,partial.id,'Décès confirmé',partialAction,'',partialAction,'OUI','','','','']);
    context.LIVE.incidents.push({...partial});
    context.openParcoursDeathDecision(2);
    assert.equal((await context.submitParcoursDeathDecision(false)).ok,false,'A partial confirmation cannot be reversed as a refusal');
    assert.equal(tabs.SIM_F.Incidents[2][6],'NON');
    assert.equal((await context.submitParcoursDeathDecision(true)).ok,true,'The existing confirmation can be resumed');
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,2,'Resuming does not duplicate the founder death row');

    const refused={date:'07/10/2026',id:'SIM04',type:'Décès à confirmer',grav:'3',desc:'Refus partiel',act:'',clos:'NON'};
    for (const sid of ['SIM_F','SIM_G']) tabs[sid].Incidents.push([refused.date,refused.id,refused.type,refused.grav,refused.desc,'','NON']);
    tabs.SIM_G.Incidents[3][5]='Décès non confirmé le 07/10/2026 par la RGA; bête réintégrée';
    tabs.SIM_G.Incidents[3][6]='OUI';
    context.LIVE.incidents.push({...refused});
    context.openParcoursDeathDecision(3);
    assert.equal((await context.submitParcoursDeathDecision(true)).ok,false,'A partial refusal cannot be reversed as a confirmation');
    assert.equal(tabs.SIM_F.Sante_Mortalite.length,2);
    const newCycleAnimal={date:'08/10/2026',id:'SIM05',type:'Décès à confirmer',grav:'3',desc:'Nouvelle déclaration',act:'',clos:'NON'};
    for (const sid of ['SIM_F','SIM_G']) {
      tabs[sid].Incidents.push([newCycleAnimal.date,newCycleAnimal.id,newCycleAnimal.type,newCycleAnimal.grav,newCycleAnimal.desc,'','NON']);
      tabs[sid].Sante_Mortalite.push(['01/09/2026',newCycleAnimal.id,'Ancien cycle','','','','OUI']);
    }
    context.LIVE.incidents.push({...newCycleAnimal});
    context.openParcoursDeathDecision(4);
    assert.equal((await context.submitParcoursDeathDecision(false)).ok,true,'A death from an older cycle does not block a refusal');
  } finally {
    context.S=previous.state;context.LIVE=previous.live;context.SID=previous.sid;context.readSheet=previous.read;context.appendRow=previous.append;context.ONLINE=previous.online;context._offlineWrites=previous.offline;
    context.sheetsProxyWriteMatrix=previous.write;context.sheetsProxy=previous.proxy;context._sessionReady=previous.ready;context._cycleSetupPending=previous.pending;
    context._clearSheetReadCache=previous.clear;context.loadLiveData=previous.load;context.setStatusMsg=previous.status;context.r=previous.render;context.todayISO=previous.today;
    context.CYCLE=previous.cycle;
    context.BoanGerantParcours=previous.parcours;
  }
}

async function checkIncidentClosure() {
  const previous={state:context.S,live:context.LIVE,sid:context.SID,read:context.readSheet,
    write:context.sheetsProxyWriteMatrix,ready:context._sessionReady,pending:context._cycleSetupPending,
    clear:context._clearSheetReadCache,status:context.setStatusMsg,render:context.r};
  try {
    const incident={date:'15/12/2026',id:'',type:'Eau',grav:'2',desc:'Problème fictif',act:'',clos:'NON',cycle:'2026-10-01#1'};
    const row=[incident.date,incident.id,incident.type,incident.grav,incident.desc,'','NON',incident.cycle];
    const unrelated=['14/12/2026','','Autre','1','À conserver','','NON',incident.cycle];
    const tabs={SIM_F:[row.slice()],SIM_G:[unrelated.slice(),row.slice()]};
    let failedRead='',failedWrite='',writes=[];
    context.S={user:'fondateur',sending:false,msg:'',_closeInc:{idx:0,act:'Action fictive'}};
    context.LIVE={incidents:[{...incident}]};context.SID={fondateur:'SIM_F',gerant:'SIM_G'};
    context._cycleSetupPending=()=>false;context._sessionReady=async()=>true;
    context._clearSheetReadCache=()=>{};context.setStatusMsg=message=>{context.S.msg=message;};context.r=()=>{};
    context.readSheet=async(sid,range,opts)=>{
      assert.equal(range,'Incidents!A5:H500');assert.equal(opts.force,true);
      return sid===failedRead?null:tabs[sid].map(item=>item.slice());
    };
    context.sheetsProxyWriteMatrix=async(sid,range,matrix)=>{
      writes.push([sid,range]);
      if (sid===failedWrite) return {ok:false,error:'Écriture refusée'};
      const match=/^Incidents!A(\d+):G\d+$/.exec(range);assert.ok(match);
      const index=Number(match[1])-5;
      tabs[sid][index]=Array.from(matrix[0]).concat(tabs[sid][index].slice(7));return {ok:true};
    };
    assert.equal((await context.submitCloseInc()).partial,false);
    assert.deepEqual(writes,[['SIM_F','Incidents!A5:G5'],['SIM_G','Incidents!A6:G6']]);
    assert.deepEqual(tabs.SIM_G[0],unrelated,'Different mirror row positions must not overwrite another incident');
    assert.equal(tabs.SIM_F[0][6],'OUI');assert.equal(tabs.SIM_G[1][6],'OUI');
    assert.equal(context.LIVE.incidents[0].clos,'OUI');
    writes=[];
    await context._closeIncidentOnSid('SIM_F',incident,'Action fictive');
    assert.equal(writes.length,0,'A confirmed identical closure can be retried safely');

    tabs.SIM_F=[row.slice()];tabs.SIM_G=[unrelated.slice(),row.slice()];
    context.LIVE.incidents=[{...incident}];context.S._closeInc={idx:0,act:'Action fictive'};
    failedRead='SIM_F';writes=[];
    assert.equal((await context.submitCloseInc()).ok,false);
    assert.match(context.S.msg,/Lecture des incidents impossible/);
    assert.equal(writes.length,0,'No mirror may be closed when the canonical source is unreadable');
    assert.equal(context.LIVE.incidents[0].clos,'NON');

    failedRead='';failedWrite='SIM_G';writes=[];
    assert.equal((await context.submitCloseInc()).partial,true);
    assert.match(context.S.msg,/Fondateur.*copie non synchronisée.*Gérant.*Écriture refusée/);
    assert.equal(tabs.SIM_F[0][6],'OUI');assert.equal(tabs.SIM_G[1][6],'NON');
    tabs.SIM_F=[row.slice(),row.slice()];writes=[];
    await assert.rejects(context._closeIncidentOnSid('SIM_F',incident,'Action fictive'),/Plusieurs incidents identiques/);
    assert.equal(writes.length,0,'Ambiguous incidents must never be overwritten');
    tabs.SIM_F=[unrelated.slice()];
    await assert.rejects(context._closeIncidentOnSid('SIM_F',incident,'Action fictive'),/Incident introuvable/);
    tabs.SIM_F=[row.slice()];tabs.SIM_G=[unrelated.slice()];
    context.LIVE.incidents=[{...incident}];context.S._closeInc={idx:0,act:'Action fictive'};
    failedWrite='';writes=[];
    assert.equal((await context.submitCloseInc()).partial,true);
    assert.equal(tabs.SIM_F[0][6],'OUI','A missing manager copy must not prevent closure of the canonical incident');
    assert.match(context.S.msg,/Gérant.*Incident introuvable/);
    assert.deepEqual(tabs.SIM_G[0],unrelated);
  } finally {
    context.S=previous.state;context.LIVE=previous.live;context.SID=previous.sid;context.readSheet=previous.read;
    context.sheetsProxyWriteMatrix=previous.write;context._sessionReady=previous.ready;context._cycleSetupPending=previous.pending;
    context._clearSheetReadCache=previous.clear;context.setStatusMsg=previous.status;context.r=previous.render;
  }
}

async function checkParcoursWeighingSetup() {
  const previous={user:context.S,cycle:context.CYCLE,live:context.LIVE,online:context.ONLINE,screen:context.GERANT_PARCOURS_SCREEN,
    current:context._parcoursScreenCurrent,save:context._parcoursScreenSave,sync:context._syncConfigApp,lsSet:context.lsSet,
    clear:context._clearSheetReadCache,load:context.loadLiveData,status:context.setStatusMsg,monitor:context._parcoursMonitorReload,render:context.r,
    enabled:context.GERANT_PARCOURS_ENABLED,controller:context._parcoursController,service:context.BoanGerantParcours,today:context.todayISO,
    sid:context.SID,read:context.readSheet,write:context.sheetsProxyWriteMatrix,offline:context._offlineWrites,pending:context._cycleSetupPending,
    queue:context._configAppSyncQueue,weighing:context.WEIGHING_UI,currentTime:context._currentDakarTime,storage:context.localStorage};
  try {
    context.S={user:'fondateur',sending:false,sessionToken:'SIM'};context.SID={fondateur:'SIM-F'};
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1,peseeMethode:''};
    context.LIVE={source:'partial',pesees:[],incidents:[],deceased:[],beteIds:['SIM01']};context.ONLINE=true;context.r=()=>{};
    context.lsSet=()=>{};context._clearSheetReadCache=()=>{};context._offlineWrites=()=>[];context._cycleSetupPending=()=>false;
    context._configAppSyncQueue=Promise.resolve();
    context.loadLiveData=async()=>{};context.setStatusMsg=()=>{};context._parcoursMonitorReload=()=>{};
    const cycleRow=Array(19).fill('');cycleRow[0]='2026-10-01';cycleRow[18]=1;
    let rows={'Config_Cycle!A1:S1':[cycleRow],'Config_App!A:B':[['other','"preserved"']],
      'Pesees!A4:J200':[],'Pesees_Suivi!A4:J500':[]};
    let writes=0,failWrite=false;
    context.readSheet=async(sid,range)=>rows[range];
    context.sheetsProxyWriteMatrix=async(sid,range,values)=>{
      writes++;
      if (failWrite) return {ok:false,error:'Simulated failure'};
      const index=Number(/A(\d+)/.exec(range)[1])-1;
      rows['Config_App!A:B'][index]=values[0].slice();
      return {ok:true};
    };
    assert.ok(context._parcoursWeighingMethodHtml().includes('Ruban'),'Founder sees the existing-cycle method choice');
    assert.equal((await context._parcoursSetCurrentWeighingMethod('ruban')).ok,true,'Unrelated partial sources do not block confirmed weighing inputs');
    assert.equal(context.CYCLE.peseeMethode,'ruban','The chosen method applies to the current cycle');
    assert.match(context._parcoursWeighingMethodHtml(),/Méthode enregistrée : <strong>Ruban/);
    assert.match(context._parcoursWeighingMethodHtml(true),/Pesée : <strong>Ruban<\/strong> · enregistrée/,
      'A confirmed method can be summarized without losing its status');
    assert.ok(!context._parcoursWeighingMethodHtml().includes('onclick="_parcoursSetCurrentWeighingMethod'));
    assert.equal((await context._parcoursSetCurrentWeighingMethod('balance')).ok,false,'An existing method cannot be changed');
    assert.equal(writes,1);
    assert.deepEqual(rows['Config_App!A:B'][0],['other','"preserved"'],'Only the method row changes');
    rows['Config_App!A:B']=[['other','"preserved"']];context.CYCLE.peseeMethode='';
    rows['Pesees!A4:J200']=[['02/10/2026','SIM01','','','','','','','','2026-10-01#1']];
    assert.equal((await context._parcoursSetCurrentWeighingMethod('balance')).ok,false,'Existing cycle weighings require Founder review first');
    rows['Pesees!A4:J200']=[];rows['Pesees_Suivi!A4:J500']=null;
    assert.equal((await context._parcoursSetCurrentWeighingMethod('balance')).ok,false,'An unavailable weighing source blocks selection');
    rows['Pesees_Suivi!A4:J500']=[];context._offlineWrites=()=>[{range:'Pesees!A4:I4'}];
    assert.equal((await context._parcoursSetCurrentWeighingMethod('balance')).ok,false,'Pending weighing writes block selection');
    context._offlineWrites=()=>[];failWrite=true;
    assert.equal((await context._parcoursSetCurrentWeighingMethod('balance')).ok,false,'A failed write is not confirmed');
    assert.match(context.S._parcoursMethodError,/non confirmé/i);
    assert.equal(context.CYCLE.peseeMethode,'');
    failWrite=false;
    assert.equal((await context._parcoursSetCurrentWeighingMethod('balance')).ok,true);
    assert.match(context._parcoursWeighingMethodHtml(),/Méthode enregistrée : <strong>Balance/);
    context.LIVE._weighingMethodConfirmed=null;
    assert.match(context._parcoursWeighingMethodHtml(),/Méthode à vérifier/,'A cached method is not presented as confirmed');
    assert.match(context._parcoursWeighingMethodHtml(true),/Méthode à vérifier[\s\S]*>Vérifier<\/button>/,
      'The compact view preserves the verification action');
    assert.equal((await context._parcoursCheckCurrentWeighingMethod()).ok,true,'The saved method can be verified after reload');
    assert.match(context._parcoursWeighingMethodHtml(),/Méthode enregistrée : <strong>Balance/);
    rows['Config_App!A:B']=[['peseeMethode','not-json']];context.CYCLE.peseeMethode='';
    assert.equal((await context._parcoursSetCurrentWeighingMethod('ruban')).ok,false,'An unreadable config is not treated as an empty choice');
    rows['Config_App!A:B']=[];rows['Config_Cycle!A1:S1']=null;
    assert.equal((await context._parcoursSetCurrentWeighingMethod('ruban')).ok,false,'An unavailable cycle cannot be used for selection');
    rows['Config_Cycle!A1:S1']=[cycleRow];
    let releaseCycleRead;
    context.readSheet=(sid,range)=>range==='Config_Cycle!A1:S1'
      ? new Promise(resolve=>{releaseCycleRead=resolve;}) : Promise.resolve(rows[range]);
    const pendingChoice=context._parcoursSetCurrentWeighingMethod('ruban');
    await Promise.resolve();await Promise.resolve();
    assert.match(context._parcoursWeighingMethodHtml(),/en cours/);
    assert.equal((await context._parcoursSetCurrentWeighingMethod('balance')).ok,false,'A second click cannot start another write');
    const writesBeforeCycleChange=writes;
    context.CYCLE.dateDebut='2026-11-01';releaseCycleRead([cycleRow]);
    assert.equal((await pendingChoice).ok,false,'A late response cannot update another cycle');
    assert.equal(writes,writesBeforeCycleChange);
    assert.equal(context.S._parcoursMethodBusy,false);
    context.CYCLE.dateDebut='2026-10-01';context.readSheet=async(sid,range)=>rows[range];
    context.S.user='gerant';
    assert.equal(context._parcoursWeighingMethodHtml(),'','The method control is Founder-only');
    assert.equal((await context._parcoursSetCurrentWeighingMethod('ruban')).ok,false,'The manager cannot set the method');

    context.S.user='gerant';context.LIVE.pesees=[];context.BoanGerantParcours=gerantParcours;
    const answers={headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'};
    const screen={day:'2026-10-03',requestedDay:'2026-10-03',cycle:'2026-10-01#1',animals:['SIM01'],weighings:['SIM01'],protocols:[],
      weighingMethod:'',answers:answers,step:7,loading:false,busy:false,finished:false,conflict:false};
    context.GERANT_PARCOURS_SCREEN=screen;context._parcoursScreenCurrent=()=>true;
    context._parcoursScreenSave=async(target,nextAnswers)=>{target.answers=nextAnswers;target.step=context._parcoursScreenNext(nextAnswers,target.animals,target.day,target.weighings,target.protocols);return {ok:true};};
    const waitResult=await context._parcoursScreenWaitWeighing();
    assert.equal(waitResult.ok,true,JSON.stringify(waitResult));
    assert.equal(screen.answers.weighings[0].value,'NON');
    assert.equal(screen.answers.weighings[0].resolution,'third_party','A missing Founder method is recorded as an external dependency, not a false measurement');

    context.CYCLE.peseeMethode='';
    context.todayISO=()=> '2026-10-03';context._currentDakarTime=()=> '18:30';
    context.WEIGHING_UI={saving:false,tape:{},balance:{}};
    rows['Config_App!A:B']=[['peseeMethode',JSON.stringify({dateDebut:'2026-10-01',numCycle:1,methode:'ruban'})]];
    context.readSheet=async(sid,range)=>rows[range];
    assert.equal((await context._parcoursOpenExtra('pesee')).method,'ruban',
      'Opening an extra weighing reads the current Founder choice instead of keeping a stale screen');
    assert.equal(screen.weighingMethod,'ruban');
    assert.equal(context.WEIGHING_UI.tape.date,'2026-10-03','The selected form is initialized after the asynchronous read');
    assert.match(context._parcoursExtraHtml(screen),/Tour de poitrine/);
    context.CYCLE.peseeMethode='';screen.weighingMethod='';
    rows['Config_App!A:B']=[['peseeMethode',JSON.stringify({dateDebut:'2026-10-01',numCycle:1,methode:'balance'})]];
    assert.equal((await context._parcoursRefreshWeighingMethod(screen)).method,'balance');
    assert.equal(context.WEIGHING_UI.balance.date,'2026-10-03');
    assert.equal(context.WEIGHING_UI.balance.time,'18:30');
    assert.match(context._parcoursExtraHtml(screen),/Poids \(kg\)/);
    context.CYCLE.peseeMethode='';screen.weighingMethod='';rows['Config_App!A:B']=null;
    assert.equal((await context._parcoursRefreshWeighingMethod(screen)).ok,false);
    assert.match(context._parcoursExtraHtml(screen),/indisponible/i,'A failed read is not presented as a missing Founder choice');
    let releaseMethod;
    context.readSheet=(sid,range)=>range==='Config_App!A:B'
      ? new Promise(resolve=>{releaseMethod=resolve;}) : Promise.resolve(rows[range]);
    const lateMethod=context._parcoursRefreshWeighingMethod(screen);
    context.CYCLE.dateDebut='2026-11-01';
    releaseMethod([['peseeMethode',JSON.stringify({dateDebut:'2026-10-01',numCycle:1,methode:'ruban'})]]);
    assert.equal((await lateMethod).stale,true,'A late response cannot apply a previous cycle choice');
    assert.equal(screen.weighingMethod,'');
    context.CYCLE.dateDebut='2026-10-01';

    context.GERANT_PARCOURS_ENABLED=true;context.localStorage={getItem:()=>null};
    context._parcoursController=()=>({loadLocal:()=>({journal:{days:{},conflicts:[]},pendingEvents:[]})});
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1,peseeFreq:30};
    context.LIVE={loaded:true,source:'cache',beteIds:['SIM01'],incidents:[],deceased:[]};
    context.GERANT_PARCOURS_SCREEN={cycle:'2026-10-01#1',day:'2026-10-03',animals:['SIM01'],answers:{
      incident:'OUI',incidentType:'deces',incidentId:'SIM01',incidentDescription:'Signalement fictif',incidentSeverity:'3'
    },weighings:null,protocols:null};
    const pendingInfo=context._parcoursScreenContext('2026-10-03');
    assert.deepEqual(pendingInfo.animals,[],'The last animal is locally excluded as soon as its death is reported, even offline');
    assert.equal(pendingInfo.lastDeathPending,true);
    context._parcoursScreenRebase(context.GERANT_PARCOURS_SCREEN);
    assert.equal(context.GERANT_PARCOURS_SCREEN.lastDeathPending,true);
    assert.deepEqual(context.GERANT_PARCOURS_SCREEN.animals,[]);

    context.GERANT_PARCOURS_SCREEN=null;context.todayISO=()=> '2026-10-03';
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1,betes:[{id:'SIM01'}]};
    context.LIVE={loaded:false,source:'cache',beteIds:[],pesees:[],incidents:[],deceased:[],sold:[]};
    const offlineInfo=context._parcoursScreenContext('2026-10-03');
    assert.deepEqual(offlineInfo.animals,['SIM01'],'An offline restart recovers animals from the saved cycle registry');
    assert.equal(offlineInfo.weighings,null,'Offline mode does not invent weighing due dates');
    assert.equal(offlineInfo.protocols,null,'Offline mode does not invent clinical due dates');
  } finally {
    context.S=previous.user;context.CYCLE=previous.cycle;context.LIVE=previous.live;context.ONLINE=previous.online;context.GERANT_PARCOURS_SCREEN=previous.screen;
    context._parcoursScreenCurrent=previous.current;context._parcoursScreenSave=previous.save;context._syncConfigApp=previous.sync;context.lsSet=previous.lsSet;
    context._clearSheetReadCache=previous.clear;context.loadLiveData=previous.load;context.setStatusMsg=previous.status;context._parcoursMonitorReload=previous.monitor;context.r=previous.render;
    context.GERANT_PARCOURS_ENABLED=previous.enabled;context._parcoursController=previous.controller;context.BoanGerantParcours=previous.service;context.todayISO=previous.today;
    context.localStorage=previous.storage;
    context.SID=previous.sid;context.readSheet=previous.read;context.sheetsProxyWriteMatrix=previous.write;context._offlineWrites=previous.offline;
    context._cycleSetupPending=previous.pending;context._configAppSyncQueue=previous.queue;
    context.WEIGHING_UI=previous.weighing;context._currentDakarTime=previous.currentTime;
  }
}

function checkParcoursCycleScore() {
  const previous={now:context._nowDakar,start:context.GERANT_PARCOURS_SCORE_START,cycle:context.CYCLE,live:context.LIVE,history:context.HISTORY,service:context.BoanGerantParcours};
  try {
    context.BoanGerantParcours=gerantParcours;
    context.GERANT_PARCOURS_SCORE_START='2026-12-13';
    context.CYCLE={dateDebut:'2026-12-01',nbBetes:1,betes:[{id:'SIM01'}]};
    context.LIVE={beteIds:['SIM01'],incidents:[],deceased:[],sold:[],ventes:[]};context.HISTORY=[];
    context._nowDakar=()=>({year:2026,month:12,day:15,hour:1,minute:59,weekday:2});
    const journal={days:{'2026-12-01#1|2026-12-13':{status:'termine',payload:{reward:{status:'complete',points:4}}}}};
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:4,missed:0,complete:1,late:0,exempt:0},'Before 02:00, the open day is not penalized');
    const lateEntry={status:'termine',payload:{reward:{status:'complete_late',points:2}}};
    journal.days['2026-12-01#1|2026-12-14']=lateEntry;
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:6,missed:0,complete:1,late:1,exempt:0},'A late completion counts before 02:00');
    delete journal.days['2026-12-01#1|2026-12-14'];
    context._nowDakar=()=>({year:2026,month:12,day:15,hour:2,minute:0,weekday:2});
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:2,missed:1,complete:1,late:0,exempt:0},'At 02:00 Dakar, the previous incomplete day receives one -2 penalty');
    journal.days['2026-12-01#1|2026-12-15']={status:'termine',payload:{reward:{status:'complete',points:4}}};
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:6,missed:1,complete:2,late:0,exempt:0},'Today’s completed day counts after earlier penalties');
    journal.days['2026-11-01#1|2026-11-02']={status:'termine',payload:{reward:{status:'complete',points:4,cycleTotal:40}}};
    const provisional=context._parcoursScorePanel('2026-12-01#1','2026-12-01',journal,true);
    assert.ok(provisional.includes('6 points') && provisional.includes('Points provisoires'),
      'Pending synchronization keeps the updated score visibly provisional');
    assert.ok(!provisional.includes('Cycles précédents') && !provisional.includes('40 pts'),
      'The score panel displays only the current cycle even when archived scores exist');
    assert.equal(gerantParcours.cycleScoreArchive(journal).find(item=>item.cycle==='2026-11-01#1').points,40,
      'Older cycle scores remain archived without being displayed');
    delete journal.days['2026-11-01#1|2026-11-02'];
    journal.days['2026-12-01#1|2026-12-15']={status:'brouillon',payload:{}};
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:2,missed:1,complete:1,late:0,exempt:0},'An open draft is not penalized');
    journal.days['2026-12-01#1|2026-12-15']={status:'termine',payload:{reward:{status:'complete',points:99}}};
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:2,missed:1,complete:1,late:0,exempt:0},'An invalid reward is not counted');
    delete journal.days['2026-12-01#1|2026-12-15'];
    context.LIVE={beteIds:['SIM01'],incidents:[{id:'SIM01',type:'Décès à confirmer',date:'13/12/2026',clos:'NON'}],deceased:[],sold:[],ventes:[]};
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,true))),
      {points:4,missed:0,complete:1,late:0,exempt:1},'A pending final death exempts days from the last animal becoming pending');
    context.LIVE={beteIds:['SIM01'],incidents:[{id:'SIM01',type:'Décès à confirmer',date:'13/12/2026',act:'Décès non confirmé le 15/12/2026 par le Fondateur; bête réintégrée',clos:'OUI'}],
      deceased:[],sold:[],ventes:[]};
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursNoHerdExemptRanges('2026-12-15'))),
      [{start:'2026-12-13',end:'2026-12-14'}],'A refusal keeps only the historical pending interval exempt');
    context._nowDakar=()=>({year:2026,month:12,day:16,hour:2,minute:0,weekday:3});
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:2,missed:1,complete:1,late:0,exempt:1},'Reintegrating the animal does not turn earlier pending days into penalties');
    context.CYCLE={dateDebut:'2026-12-01',nbBetes:2,betes:[{id:'SIM01'},{id:'SIM02'}]};
    context.LIVE={beteIds:['SIM01','SIM02'],incidents:[{id:'SIM01',type:'Décès à confirmer',date:'13/12/2026',clos:'NON'}],deceased:[],sold:[],ventes:[]};
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursNoHerdExemptRanges('2026-12-15'))),[],
      'One pending death does not suspend tasks while another animal is active');
    context.LIVE.incidents.push({id:'SIM02',type:'Décès à confirmer',date:'14/12/2026',clos:'NON'});
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursNoHerdExemptRanges('2026-12-15'))),
      [{start:'2026-12-14',end:'2026-12-15'}],'The no-herd exemption starts when the last animal becomes pending');
    context.CYCLE={dateDebut:'2026-12-01',nbBetes:1,betes:[{id:'SIM01'}]};
    context.LIVE={beteIds:['SIM01'],incidents:[
      {id:'SIM01',type:'Décès à confirmer',date:'13/12/2026',act:'Décès non confirmé le 15/12/2026 par le Fondateur',clos:'OUI'},
      {id:'SIM01',type:'Décès à confirmer',date:'17/12/2026',act:'',clos:'NON'}
    ],deceased:[],sold:[],ventes:[]};
    const clientRanges=context._parcoursNoHerdExemptRanges('2026-12-18');
    const serverConfig=Array(19).fill('');serverConfig[0]='2026-12-01';serverConfig[1]='1';serverConfig[13]=JSON.stringify([{id:'SIM01'}]);
    const serverRanges=serverNoHerdExemptRanges({cycleStart:'2026-12-01',endDay:'2026-12-18',cycleRow:serverConfig,
      incidentRows:[['13/12/2026','SIM01','Décès à confirmer','3','','Décès non confirmé le 15/12/2026 par le Fondateur; bête réintégrée','OUI','2026-12-01#1'],
        ['17/12/2026','SIM01','Décès à confirmer','3','','','NON','2026-12-01#1']],healthRows:[],saleRows:[]});
    assert.deepEqual(JSON.parse(JSON.stringify(clientRanges)),JSON.parse(JSON.stringify(serverRanges)),
      'Client and server derive the same disjoint exemption ranges for repeated reports of one animal');
    context.CYCLE={dateDebut:'2026-12-01',nbBetes:1,betes:[{id:'SIM01'}]};
    context.LIVE={beteIds:[],incidents:[{id:'SIM01',type:'Décès à confirmer',date:'13/12/2026',act:'Décès confirmé le 15/12/2026 par le Fondateur',clos:'OUI'}],
      deceased:['SIM01'],sold:[],ventes:[]};
    context.HISTORY=[{type:'sante',date:'13/12/2026',id:'SIM01',deceased:'OUI'}];
    assert.deepEqual(JSON.parse(JSON.stringify(context._parcoursScoreThrough('2026-12-01#1','2026-12-01',journal,false))),
      {points:4,missed:0,complete:1,late:0,exempt:2},'A confirmed last death keeps all days without an active herd exempt');
  } finally {
    context._nowDakar=previous.now;context.GERANT_PARCOURS_SCORE_START=previous.start;context.CYCLE=previous.cycle;
    context.LIVE=previous.live;context.HISTORY=previous.history;context.BoanGerantParcours=previous.service;
  }
}

async function checkParcoursArchiveCycleScore() {
  const previous={enabled:context.GERANT_PARCOURS_ENABLED,sid:context.SID,service:context.BoanGerantParcours,
    start:context.GERANT_PARCOURS_SCORE_START,cycle:context.CYCLE,live:context.LIVE,history:context.HISTORY,
    proxy:context.sheetsProxy,today:context.todayISO};
  try {
    context.GERANT_PARCOURS_ENABLED=true;context.SID={fondateur:'SIM_F'};context.BoanGerantParcours=gerantParcours;
    context.GERANT_PARCOURS_SCORE_START='2026-10-01';context.CYCLE={dateDebut:'2026-10-01',numCycle:1,nbBetes:1,betes:[{id:'SIM01'}]};
    context.LIVE={beteIds:['SIM01'],incidents:[],deceased:[],sold:[],ventes:[]};context.HISTORY=[];context.todayISO=()=> '2026-10-04';
    context.sheetsProxy=async(action,sid,range)=>({ok:true,values:[
      ['fixture_archive_day_01','2026-10-01#1','2026-10-01','termine',JSON.stringify({answers:{},reward:{status:'complete',points:4}})],
      ['fixture_archive_day_03','2026-10-01#1','2026-10-03','termine',JSON.stringify({answers:{},reward:{status:'complete_late',points:2}})]
    ]});
    const snapshot={dateDebut:'2026-10-01',dateFin:'2026-10-04',numCycle:1};
    const result=await context._parcoursArchiveCycleScore(snapshot);
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.gerantScore)),
      {through:'2026-10-04',points:2,missed:2,complete:1,late:1,exempt:0},
      'The final archive includes missed days through cycle close, not only the last completed questionnaire');
    context.sheetsProxy=async()=>({ok:false,error:'journal missing'});
    const failed=await context._parcoursArchiveCycleScore({dateDebut:'2026-10-01',dateFin:'2026-10-04',numCycle:1});
    assert.equal(failed.ok,false,'A cycle cannot claim an archived score if its journal cannot be read');
  } finally {
    context.GERANT_PARCOURS_ENABLED=previous.enabled;context.SID=previous.sid;context.BoanGerantParcours=previous.service;
    context.GERANT_PARCOURS_SCORE_START=previous.start;context.CYCLE=previous.cycle;context.LIVE=previous.live;
    context.HISTORY=previous.history;context.sheetsProxy=previous.proxy;context.todayISO=previous.today;
  }
}

async function checkGerantGuidedWeighing() {
  const previous={screen:context.GERANT_PARCOURS_SCREEN,current:context._parcoursScreenCurrent,service:context.BoanGerantParcours,
    cycle:context.CYCLE,save:context._parcoursScreenSave,append:context._appendTypedWeighingRow,load:context.loadPesees,
    balance:context._balanceWeighingValidationError,tape:context._tapeEstimateValidationError,render:context.r,offline:context._offlineWrites,sid:context.SID,
    get:context.lsGet,set:context.lsSet};
  const rows=[];
  const drafts={};
  let reloads=0;
  try {
    context.BoanGerantParcours=gerantParcours;context.CYCLE={dateDebut:'2026-10-01'};context.SID={fondateur:'SIM_F',gerant:'SIM_G'};context.r=()=>{};
    context._parcoursScreenCurrent=screen=>screen===context.GERANT_PARCOURS_SCREEN;
    context.lsGet=key=>drafts[key]||null;context.lsSet=(key,value)=>{if(value===null)delete drafts[key];else drafts[key]=value;return true;};
    context._balanceWeighingValidationError=form=>Number(form.weight)>0&&form.time?'':'Mesure invalide';
    context._tapeEstimateValidationError=form=>Number(form.tp)>=70&&Number(form.length)>=70?'':'Mesure invalide';
    context._appendTypedWeighingRow=async row=>{rows.push(Array.from(row));return {ok:true,pending:false};};
    context._parcoursScreenSave=async(screen,answers)=>{screen.answers=answers;return {ok:true};};
    context.loadPesees=async()=>{reloads++;};
    function setup(method) {
      const screen={day:'2026-10-03',animals:['SIM01'],weighings:['SIM01'],protocols:[],weighingMethod:method,step:7,
        answers:{headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'},
        loading:false,busy:false,finished:false,conflict:false};
      context.GERANT_PARCOURS_SCREEN=screen;
      return screen;
    }
    let screen=setup('');
    assert.equal((await context._parcoursScreenAnswer('weighing','OUI')).ok,false,'No method must not assume balance or tape');
    screen=setup('balance');
    assert.equal((await context._parcoursScreenAnswer('weighing','OUI')).input,true);
    assert.equal((await context._parcoursScreenSaveWeighing()).ok,false,'An empty weight must not create a measurement');
    context._parcoursWeighingNext();
    assert.equal(screen.weighingInput.stage,1,'An empty weight must not advance');
    assert.equal(rows.length,0);
    screen.weighingInput.weight='300';context._parcoursWeighingNext();
    assert.equal(screen.weighingInput.stage,2);
    context._parcoursWeighingBack();
    assert.equal(screen.weighingInput.weight,'300','Going back must preserve the entered weight');
    context._parcoursWeighingNext();screen.weighingInput.time='10:15';
    assert.equal((await context._parcoursScreenSaveWeighing()).ok,true);
    assert.deepEqual(rows[0],['03/10/2026','10:15','SIM01','RÉELLE',300,'','','','2026-10-01']);
    assert.equal(screen.answers.weighings[0].value,'OUI');
    screen=setup('ruban');
    await context._parcoursScreenAnswer('weighing','OUI');
    context._parcoursInputChanged('weighing','tp','160');context._parcoursWeighingNext();
    const restored=setup('ruban');context._parcoursRestoreInput(restored);
    assert.equal(restored.weighingInput.tp,'160','A partially entered tape measure must survive reopening');
    assert.equal(restored.weighingInput.stage,2,'The current tape question is restored after reopening');
    context._parcoursInputChanged('weighing','length','150');
    screen=restored;
    assert.equal((await context._parcoursScreenSaveWeighing()).ok,true);
    assert.deepEqual(rows[1],['03/10/2026','','SIM01','ESTIMÉE',354,160,150,'','2026-10-01']);
    screen=setup('balance');
    await context._parcoursScreenAnswer('weighing','OUI');
    screen.weighingInput.weight='300';context._parcoursWeighingNext();screen.weighingInput.time='10:15';
    context._appendTypedWeighingRow=async()=>({ok:true,pending:true});
    assert.equal((await context._parcoursScreenSaveWeighing()).pending,true);
    assert.equal(screen.weighingInput.pending,true);
    assert.equal(screen.answers.weighings,undefined,'An offline measurement must not be presented as confirmed');
    assert.equal((await context._parcoursScreenSaveWeighing()).ok,false,'A pending measurement must not be queued twice');
    screen=setup('balance');
    await context._parcoursScreenAnswer('weighing','OUI');
    screen.weighingInput.weight='305';context._parcoursWeighingNext();screen.weighingInput.time='10:16';
    context._offlineWrites=()=>[{sid:'SIM_F',range:'Pesees_Suivi!A:I',vals:['03/10/2026','10:15','SIM01','RÉELLE',300,'','','','2026-10-01']}];
    context._appendTypedWeighingRow=async()=>{throw new Error('Pending measurement must not be written again');};
    assert.equal((await context._parcoursScreenSaveWeighing()).pending,true,'A measurement still queued after reopening must not be written again');
    context._offlineWrites=()=>[];
    screen=setup('balance');
    await context._parcoursScreenAnswer('weighing','OUI');
    screen.weighingInput.weight='300';context._parcoursWeighingNext();screen.weighingInput.time='10:15';
    context._appendTypedWeighingRow=async()=>({ok:true,pending:false});
    context._parcoursScreenSave=async()=>({ok:false,error:'Journal indisponible'});
    const previousReloads=reloads;
    assert.equal((await context._parcoursScreenSaveWeighing()).ok,false);
    assert.equal(reloads,previousReloads+1,'A confirmed measurement must be reloaded even when the journal save fails');
    screen=setup('balance');
    await context._parcoursScreenAnswer('weighing','OUI');
    context._parcoursInputChanged('weighing','weight','300');context._parcoursWeighingNext();
    context._parcoursInputChanged('weighing','time','10:15');
    let queued=false;
    context._parcoursScreenCurrent=target=>target===context.GERANT_PARCOURS_SCREEN&&!queued;
    context._appendTypedWeighingRow=async()=>{queued=true;return {ok:true,pending:true};};
    assert.equal((await context._parcoursScreenSaveWeighing()).pending,true);
    assert.equal(screen.busy,false,'A queued weighing must release the busy state after context changes');
    const unavailable=setup('balance');
    unavailable.weighings=null;
    context._parcoursRestoreInput(unavailable);
    assert.equal(drafts['parcours_input_'+unavailable.context].weight,'300',
      'A temporarily unavailable weighing snapshot must not discard the measurement draft');
  } finally {
    context.GERANT_PARCOURS_SCREEN=previous.screen;context._parcoursScreenCurrent=previous.current;context.BoanGerantParcours=previous.service;
    context.CYCLE=previous.cycle;context._parcoursScreenSave=previous.save;context._appendTypedWeighingRow=previous.append;context.loadPesees=previous.load;
    context._balanceWeighingValidationError=previous.balance;context._tapeEstimateValidationError=previous.tape;context.r=previous.render;context._offlineWrites=previous.offline;context.SID=previous.sid;
    context.lsGet=previous.get;context.lsSet=previous.set;
  }
}

async function checkGerantGuidedCare() {
  const previous={screen:context.GERANT_PARCOURS_SCREEN,current:context._parcoursScreenCurrent,service:context.BoanGerantParcours,
    sid:context.SID,save:context._parcoursScreenSave,append:context.appendRow,appendCare:context._parcoursAppendCareRow,load:context.loadLiveData,
    dateError:context._typedWeighingDateError,render:context.r,offline:context._offlineWrites,get:context.lsGet,set:context.lsSet,
    session:context.S,online:context.ONLINE,timer:context.setTimeout,replay:context._replayOfflineWrite};
  const rows=[];
  const drafts={};
  try {
    context.BoanGerantParcours=gerantParcours;context.SID={fondateur:'SIM_F',gerant:'SIM_G'};context.r=()=>{};
    context._parcoursScreenCurrent=screen=>screen===context.GERANT_PARCOURS_SCREEN;
    context.lsGet=key=>drafts[key]||null;context.lsSet=(key,value)=>{if(value===null)delete drafts[key];else drafts[key]=value;return true;};
    context._typedWeighingDateError=()=>'';
    context.appendRow=async(sid,range,row)=>{rows.push({sid,range,row:Array.from(row)});return {ok:true,pending:false};};
    for (const [write,range] of [
      [()=>context._parcoursAppendCareRow(['fixture']),'Sante_Mortalite!A:K'],
      [()=>context._appendTypedWeighingRow(['fixture']),'Pesees_Suivi!A:I']
    ]) {
      let active=0,overlapped=false;
      const calls=[];
      context.appendRow=async(sid,actualRange)=>{
        active++;
        if (active>1) overlapped=true;
        calls.push({sid,range:actualRange});
        await Promise.resolve();
        active--;
        return {ok:true};
      };
      assert.equal((await write()).ok,true);
      assert.equal(overlapped,false,'Mirrored cycle writes must not compete for the same lock');
      assert.equal(calls.length,2);
      assert.ok(calls.every(call=>call.range===range));
    }
    context.S={sessionToken:'SIM'};context.ONLINE=true;context.setTimeout=callback=>callback();
    const queuedBusy={id:'fixture_busy',sid:'SIM_F',range:'Sante_Mortalite!A:K',vals:['fixture']};
    let replayed=0;
    context._offlineWrites=()=>[queuedBusy];
    context._replayOfflineWrite=async item=>{assert.equal(item.id,queuedBusy.id);replayed++;return {ok:true};};
    context.appendRow=async sid=>sid==='SIM_F'
      ?{ok:true,pending:true,pendingId:queuedBusy.id,err:'Un signalement, une décision ou un changement de cycle est en cours'}
      :{ok:true};
    assert.equal((await context._parcoursAppendCareRow(['fixture'])).pending,false);
    assert.equal(replayed,1,'A confirmed lock conflict retries the same queued operation once');
    let afterReviewCalls=0;
    context._replayOfflineWrite=async()=>({ok:false,requiresReview:true,err:'Réponse incertaine'});
    context.appendRow=async()=>{afterReviewCalls++;return {ok:true,pending:true,pendingId:queuedBusy.id,err:'Un signalement, une décision ou un changement de cycle est en cours'};};
    assert.equal((await context._parcoursAppendCareRow(['fixture'])).requiresReview,true);
    assert.equal(afterReviewCalls,1,'An uncertain retry stops the other mirror');
    context._replayOfflineWrite=async item=>{assert.equal(item.id,queuedBusy.id);replayed++;return {ok:true};};
    context.appendRow=async sid=>sid==='SIM_F'
      ?{ok:true,pending:true,pendingId:queuedBusy.id,err:'Connexion indisponible'}
      :{ok:true};
    assert.equal((await context._parcoursAppendCareRow(['fixture'])).pending,true);
    assert.equal(replayed,1,'Other failures remain pending without an unsafe retry');
    context.appendRow=async sid=>sid==='SIM_F'
      ?{ok:true,pending:true,pendingId:queuedBusy.id,requiresReview:true,err:'Un signalement, une décision ou un changement de cycle est en cours'}
      :{ok:true};
    assert.equal((await context._parcoursAppendCareRow(['fixture'])).requiresReview,true);
    assert.equal(replayed,1,'An uncertain write is never retried automatically');
    const callsBeforeSessionChange=[];
    context.appendRow=async sid=>{callsBeforeSessionChange.push(sid);context.S.sessionToken='NEW';return {ok:true};};
    assert.equal((await context._parcoursAppendCareRow(['fixture'])).requiresReview,true);
    assert.deepEqual(callsBeforeSessionChange,['SIM_F'],'A changed session must not send the second copy');
    context.S.sessionToken='SIM';
    context.appendRow=async(sid,range,row)=>{rows.push({sid,range,row:Array.from(row)});return {ok:true,pending:false};};
    context._offlineWrites=previous.offline;
    context._parcoursScreenSave=async(screen,answers)=>{screen.answers=answers;return {ok:true};};
    context.loadLiveData=async()=>{};
    function setup() {
      const screen={day:'2026-10-03',animals:['SIM01'],weighings:[],protocols:[{id:'ACT',label:'Soin prévu',note:'Note indicative',animals:['SIM01']}],step:7,
        answers:{headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'},
        loading:false,busy:false,finished:false,conflict:false};
      context.GERANT_PARCOURS_SCREEN=screen;
      return screen;
    }
    let screen=setup();
    assert.equal((await context._parcoursScreenAnswer('protocol','OUI')).input,true);
    context._parcoursInputChanged('care','description','Soin commencé');
    const restored=setup();context._parcoursRestoreInput(restored);
    assert.equal(restored.careInput.description,'Soin commencé','A partial care description survives reopening');
    screen=restored;
    context._parcoursInputChanged('care','description','');
    assert.equal((await context._parcoursScreenSaveCare()).ok,false,'An empty care description must not create a clinical record');
    assert.equal(rows.length,0);
    screen.careInput.description='Soin réalisé';
    assert.equal((await context._parcoursScreenSaveCare()).ok,true);
    assert.deepEqual(rows.map(item=>item.sid),['SIM_F','SIM_G']);
    assert.equal(rows[0].range,'Sante_Mortalite!A:K');
    assert.deepEqual(rows[0].row,['03/10/2026','SIM01','Soin prévu','Soin réalisé','','','','','','Soin prévu','ACT']);
    assert.ok(!rows[0].row.includes('Note indicative'),'A protocol note must not be recorded as the administered product');
    assert.equal(screen.answers.protocols[0].value,'OUI');
    screen=setup();
    await context._parcoursScreenAnswer('protocol','OUI');
    screen.careInput.description='Soin réalisé';
    context.appendRow=async()=>({ok:true,pending:true});
    assert.equal((await context._parcoursScreenSaveCare()).pending,true);
    assert.equal(screen.answers.protocols,undefined,'An unsynchronized care must not be presented as confirmed');
    assert.equal((await context._parcoursScreenSaveCare()).ok,false,'A pending care must not be queued twice');
    screen=setup();
    await context._parcoursScreenAnswer('protocol','OUI');
    screen.careInput.description='Autre description';
    context._offlineWrites=()=>[{sid:'SIM_G',range:'Sante_Mortalite!A:K',vals:['03/10/2026','SIM01','Soin prévu','Soin réalisé','','','','','','Soin prévu','ACT']}];
    context.appendRow=async()=>{throw new Error('Pending care must not be written again');};
    assert.equal((await context._parcoursScreenSaveCare()).pending,true,'A care still queued after reopening must not be written again');

    context._offlineWrites=()=>[];
    screen=setup();
    await context._parcoursScreenAnswer('protocol','OUI');
    context._parcoursInputChanged('care','description','Soin en attente');
    let queued=false, renders=0;
    context._parcoursScreenCurrent=target=>target===context.GERANT_PARCOURS_SCREEN&&!queued;
    context._parcoursAppendCareRow=async()=>{queued=true;return {ok:true,pending:true};};
    context.r=()=>{renders++;};
    const pendingResult=await context._parcoursScreenSaveCare();
    assert.equal(pendingResult.pending,true,'Queueing a care must not strand the old screen');
    assert.equal(screen.busy,false,'A queued care must release the busy state even when its context changes');
    assert.ok(renders>=2,'The changed context must be rendered so the manager sees the pending state');
    const unavailable=setup();
    unavailable.protocols=null;
    context._parcoursRestoreInput(unavailable);
    assert.equal(drafts['parcours_input_'+unavailable.context].description,'Soin en attente',
      'A temporarily unavailable protocol snapshot must not discard the care draft');

    let releaseFlush,loads=0;
    const retry=vm.createContext({
      GERANT_PARCOURS_RETRYING:false,_LIVE_LOADING:false,S:{user:'gerant'},r:()=>{},
      _flushOfflineWrites:()=>new Promise(resolve=>{releaseFlush=resolve;}),
      loadLiveData:()=>{loads++;return Promise.resolve({ok:true});}
    });
    new vm.Script(context._parcoursRetrySources.toString()).runInContext(retry);
    const retrying=retry._parcoursRetrySources();
    assert.equal((await retry._parcoursRetrySources()).ok,false,'Do not start overlapping retries');
    assert.equal(loads,0,'Wait for pending writes before reading the protocol');
    releaseFlush({sent:1});
    assert.equal((await retrying).ok,true);
    assert.equal(loads,1,'Refresh the protocol after replaying pending writes');
    assert.equal(retry.GERANT_PARCOURS_RETRYING,false);
    retry._flushOfflineWrites=async()=>({ok:false,error:'File inaccessible'});
    assert.equal((await retry._parcoursRetrySources()).ok,false);
    assert.equal(loads,1,'Do not present a refreshed snapshot after a failed replay');
    assert.equal(retry.GERANT_PARCOURS_RETRYING,false);
  } finally {
    context.GERANT_PARCOURS_SCREEN=previous.screen;context._parcoursScreenCurrent=previous.current;context.BoanGerantParcours=previous.service;
    context.SID=previous.sid;context._parcoursScreenSave=previous.save;context.appendRow=previous.append;context._parcoursAppendCareRow=previous.appendCare;context.loadLiveData=previous.load;
    context._typedWeighingDateError=previous.dateError;context.r=previous.render;context._offlineWrites=previous.offline;context.lsGet=previous.get;context.lsSet=previous.set;
    context.S=previous.session;context.ONLINE=previous.online;context.setTimeout=previous.timer;context._replayOfflineWrite=previous.replay;
  }
}

async function checkGerantGroupedCare() {
  const keys=['S','SID','ONLINE','GERANT_PARCOURS_SCREEN','GERANT_PARCOURS_GROUP_JOB','GERANT_PARCOURS_GROUP_NOTICE',
    '_parcoursScreenCurrent','_parcoursScreenSaveCare','_parcoursScreenOpen','_parcoursPersistInput',
    '_parcoursScreenSave','appendRow','loadLiveData','_typedWeighingDateError','_offlineWrites',
    'fetch','sheetsProxy','lsGet','lsSet','document','r','BoanGerantParcours'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const drafts={};
  try {
    Object.assign(context,{
      S:{user:'gerant',sessionToken:'SIM'},SID:{fondateur:'SIM_F',gerant:'SIM_G'},ONLINE:true,
      GERANT_PARCOURS_GROUP_JOB:null,GERANT_PARCOURS_GROUP_NOTICE:'',BoanGerantParcours:gerantParcours,
      document:{getElementById:()=>null},r:()=>{},
      lsGet:key=>drafts[key]||null,lsSet:(key,value)=>{drafts[key]=JSON.parse(JSON.stringify(value));return true;},
      _parcoursScreenCurrent:screen=>screen===context.GERANT_PARCOURS_SCREEN,
      _parcoursPersistInput:()=>true
    });
    function setup() {
      const screen={context:'SIM_F|2026-10-01#1|2026-10-03',cycle:'2026-10-01#1',day:'2026-10-03',requestedDay:'2026-10-03',
        animals:['SIM01','SIM02','SIM03'],weighings:[],sopDue:false,
        protocols:[{id:'ACT',label:'Contrôle',animals:['SIM01','SIM02','SIM03']}],
        answers:{headcount:'3',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'},
        busy:false,loading:false,finished:false,conflict:false,confirmed:true,pending:0};
      screen.step=gerantParcours.questionsForDay(screen.answers,screen.animals,screen.day,[],screen.protocols,false)
        .findIndex(question=>question.key==='protocol');
      context.GERANT_PARCOURS_SCREEN=screen;
      return screen;
    }
    let screen=setup(),saved=[];
    context._parcoursGroupOpen();
    assert.deepEqual(Array.from(screen.careGroup.selected),[],'No animal is selected without confirmation');
    context._parcoursGroupSelectAll();
    context._parcoursGroupSelect(1,false);
    context._parcoursGroupDescription('Contrôle effectué');
    assert.deepEqual(Array.from(screen.careGroup.selected),['SIM01','SIM03']);
    screen.careGroup=null;context._parcoursGroupOpen();
    assert.deepEqual(Array.from(screen.careGroup.selected),['SIM01','SIM03'],'The explicit selection survives reopening');
    assert.equal(screen.careGroup.description,'Contrôle effectué');
    context._parcoursScreenSaveCare=async()=>{
      const active=context.GERANT_PARCOURS_SCREEN,form=active.careInput;
      saved.push({id:form.id,description:form.description});
      active.answers.protocols=(active.answers.protocols||[]).concat([{eventId:form.eventId,animalId:form.id,value:'OUI'}]);
      active.careInput=null;
      return {ok:true};
    };
    context._parcoursScreenOpen=async()=>{
      const current=context.GERANT_PARCOURS_SCREEN;
      context.GERANT_PARCOURS_SCREEN={...current,answers:JSON.parse(JSON.stringify(current.answers)),careGroup:null,careInput:null};
      return {ok:true};
    };
    assert.equal((await context._parcoursGroupSave()).ok,true);
    assert.deepEqual(saved,[{id:'SIM01',description:'Contrôle effectué'},{id:'SIM03',description:'Contrôle effectué'}],
      'Only explicitly selected animals receive the entered observation');
    assert.equal(context.GERANT_PARCOURS_GROUP_JOB,null);
    screen=setup();saved=[];Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupSelectAll();context._parcoursGroupDescription('Contrôle');
    context._parcoursScreenOpen=async()=>{
      const current=context.GERANT_PARCOURS_SCREEN;
      context.GERANT_PARCOURS_SCREEN={...current,protocols:[{id:'ACT',label:'Contrôle modifié',animals:current.animals}],
        answers:JSON.parse(JSON.stringify(current.answers)),careGroup:null,careInput:null};
      return {ok:true};
    };
    assert.equal((await context._parcoursGroupSave()).ok,false);
    assert.deepEqual(saved,[{id:'SIM01',description:'Contrôle'}],
      'A changed task label stops later animal writes');
    assert.equal(context.GERANT_PARCOURS_GROUP_JOB,null);
    context._parcoursScreenOpen=async()=>({ok:true});
    screen=setup();saved=[];Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupSelectAll();context._parcoursGroupDescription('Contrôle');
    context._parcoursScreenSaveCare=async()=>{
      saved.push(context.GERANT_PARCOURS_SCREEN.careInput.id);
      return {ok:true,pending:true};
    };
    assert.equal((await context._parcoursGroupSave()).ok,false);
    assert.deepEqual(saved,['SIM01'],'An unconfirmed write stops the batch before other animals');
    assert.deepEqual(Array.from(drafts[context._parcoursGroupKey(screen,'ACT')].selected),['SIM01','SIM02','SIM03'],
      'Unconfirmed animals remain in the saved selection');
    screen=setup();saved=[];Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupSelectAll();context._parcoursGroupDescription('Contrôle');
    context._parcoursScreenSaveCare=async()=>{
      saved.push(context.GERANT_PARCOURS_SCREEN.careInput.id);
      context.S.sessionToken='NEW';
      return {ok:true};
    };
    assert.equal((await context._parcoursGroupSave()).ok,false);
    assert.deepEqual(saved,['SIM01'],'A session change stops later submissions');
    context.S.sessionToken='SIM';
    screen=setup();Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupSelectAll();context._parcoursGroupDescription('Contrôle effectué');
    const written=[];
    context._parcoursScreenSaveCare=previous._parcoursScreenSaveCare;
    context._parcoursPersistInput=previous._parcoursPersistInput;
    context._offlineWrites=()=>[];
    context._typedWeighingDateError=()=>'';
    context.appendRow=async(sid,range,row)=>{written.push({sid,range,row:Array.from(row)});return {ok:true};};
    context._parcoursScreenSave=async(active,answers)=>{active.answers=answers;return {ok:true};};
    context.loadLiveData=async()=>{};
    context._parcoursScreenOpen=async()=>({ok:true});
    assert.equal((await context._parcoursGroupSave()).ok,true);
    assert.deepEqual(written.map(item=>item.row[1]),['SIM01','SIM01','SIM02','SIM02','SIM03','SIM03']);
    assert.deepEqual(written.map(item=>item.sid),['SIM_F','SIM_G','SIM_F','SIM_G','SIM_F','SIM_G']);
    assert.ok(written.every(item=>item.row[3]==='Contrôle effectué'),
      'Each animal receives the explicitly entered observation in both workbooks');
    screen=setup();written.length=0;Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupSelectAll();context._parcoursGroupDescription('Contrôle effectué');
    context.appendRow=async(sid,range,row)=>{
      written.push({sid,range,row:Array.from(row)});
      return sid==='SIM_G'?{ok:true,pending:true}:{ok:true};
    };
    assert.equal((await context._parcoursGroupSave()).ok,false);
    assert.deepEqual(written.map(item=>item.row[1]),['SIM01','SIM01'],
      'A pending mirror blocks writes for the remaining animals');
    assert.equal(drafts[context._parcoursGroupKey(screen,'ACT')].inFlight.id,'SIM01');
    screen=setup();
    context._parcoursGroupOpen();
    assert.equal((await context._parcoursGroupSave()).requiresReview,true,
      'Reopening after an interrupted write must not send it again');
    screen.careGroup=null;
    screen.careInput={id:'SIM01',eventId:'ACT',date:screen.day,description:'Contrôle effectué'};
    assert.equal((await context._parcoursScreenSaveCare()).requiresReview,true,
      'An individual entry must not bypass an interrupted group write');
    assert.equal(written.length,2);
    screen=setup();written.length=0;Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupSelectAll();context._parcoursGroupDescription('Contrôle effectué');
    context.appendRow=async(sid,range,row)=>{
      written.push({sid,range,row:Array.from(row)});
      return sid==='SIM_G'?{ok:false,requiresReview:true,err:'Réponse incertaine'}:{ok:true};
    };
    assert.equal((await context._parcoursGroupSave()).ok,false);
    assert.equal(drafts['parcours_input_'+screen.context].needsReview,true,
      'An uncertain mirror must be preserved for review rather than submitted again');
    assert.deepEqual(written.map(item=>item.row[1]),['SIM01','SIM01']);
    screen=setup();written.length=0;Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupDescription('Contrôle effectué');
    assert.equal((await context._parcoursGroupSave()).ok,false,'An empty selection does not write');
    assert.equal(written.length,0);
    context._parcoursGroupSelectAll();
    context.ONLINE=false;
    assert.equal((await context._parcoursGroupSave()).ok,false,'Grouped writes require a connection');
    assert.equal(written.length,0);
    context.ONLINE=true;
    context.lsSet=()=>false;
    assert.equal((await context._parcoursGroupSave()).ok,false,'An unpersisted selection does not write');
    assert.equal(written.length,0);
    context.lsSet=(key,value)=>{drafts[key]=JSON.parse(JSON.stringify(value));return true;};
    screen=setup();written.length=0;Object.keys(drafts).forEach(key=>delete drafts[key]);
    context._parcoursGroupOpen();context._parcoursGroupSelectAll();context._parcoursGroupDescription('Contrôle effectué');
    context.appendRow=async(sid,range,row)=>{written.push({sid,range,row:Array.from(row)});return {ok:true};};
    context._parcoursScreenSave=async(active,answers)=>{active.answers=answers;active.confirmed=false;active.pending=1;return {ok:true};};
    assert.equal((await context._parcoursGroupSave()).ok,false,'An unconfirmed journal stops the group');
    assert.equal(written.length,2);
    assert.equal(drafts[context._parcoursGroupKey(screen,'ACT')].inFlight.id,'SIM01');
    const proxyContext=vm.createContext({S:{sessionToken:'SIM'},
      fetch:async()=>({status:409,json:async()=>({ok:false,error:'Écriture incertaine',requiresReview:true})})});
    let proxySource='';
    for (const line of html.slice(html.indexOf('function sheetsProxy(')).split('\n')) {
      proxySource+=line+'\n';
      try {new vm.Script(proxySource).runInContext(proxyContext);break;} catch(error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    const proxyResult=await proxyContext.sheetsProxy('appendTableRow','SIM_F','Sante_Mortalite!A:K',[]);
    assert.equal(proxyResult.requiresReview,true,'The Sheets proxy preserves the review requirement');
    assert.equal(proxyResult.status,409);
    let attempts=0;
    const appendContext=vm.createContext({
      ONLINE:true,S:{sessionToken:'SIM'},TABLE_RANGES:{Sante_Mortalite:{start:5,end:200}},
      _sessionReady:async()=>true,sheetsProxy:async()=>({ok:true}),
      _enqueueOfflineWrite:()=>({id:'SIM_OP'}),
      _sendOfflineTableWrite:async()=>++attempts===1?{ok:false,missingSheet:true,error:'Feuille absente'}
        :{ok:false,requiresReview:true,error:'Écriture incertaine'},
      sheetsProxyBatchUpdateSpreadsheet:async()=>({ok:true}),
      _offlinePendingResult:()=>{throw new Error('Review requirement was lost');}
    });
    let appendSource='';
    for (const line of html.slice(html.indexOf('function appendRow(')).split('\n')) {
      appendSource+=line+'\n';
      try {new vm.Script(appendSource).runInContext(appendContext);break;} catch(error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    const retryResult=await appendContext.appendRow('SIM_F','Sante_Mortalite!A:K',[]);
    assert.equal(retryResult.requiresReview,true,'A missing-sheet retry preserves an uncertain result');
    assert.equal(retryResult.pendingId,'SIM_OP');
  } finally { Object.assign(context,previous); }
}

async function checkGerantTextDraft() {
  const keys=['GERANT_PARCOURS_SCREEN','BoanGerantParcours','S','ONLINE','localStorage','document',
    '_parcoursScreenCurrent','_parcoursScreenSave','_parcoursEmergencyOpen','_parcoursScreenSync','loadLiveData','r'];
  const previous=Object.fromEntries(keys.map(key=>[key,context[key]]));
  const storage=new Map(),status={textContent:''};
  let saveResult={ok:false,error:'Journal indisponible'},saves=0;
  const answers={headcount:'2',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',
    incident:'OUI',incidentType:'sante',incidentAnimal:'SIM01',incidentId:'SIM01',incidentSeverity:'2'};
  function makeScreen() {
    const screen={context:'SIM_F|2026-10-01#1|2026-10-03',day:'2026-10-03',cycle:'2026-10-01#1',
      animals:['SIM01','SIM02'],answers:{...answers},weighings:[],protocols:[],sopDue:false};
    screen.step=gerantParcours.questionsForDay(screen.answers,screen.animals,screen.day,[],[],false)
      .findIndex(question=>question.key==='incidentDescription');
    return screen;
  }
  try {
    Object.assign(context,{
      S:{user:'gerant'},ONLINE:false,BoanGerantParcours:gerantParcours,
      localStorage:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
      document:{getElementById:()=>status},_parcoursScreenCurrent:()=>true,
      _parcoursScreenSave:async(screen,next)=>{saves++;if(saveResult.ok)screen.answers=next;return saveResult;}
    });
    let screen=makeScreen();
    context.GERANT_PARCOURS_SCREEN=screen;
    context._parcoursTextChanged('incidentDescription','Blessure à la patte');
    assert.equal(saves,0,'Typing alone must not send or validate an incident');
    assert.match(status.textContent,/Brouillon gardé/);
    screen=makeScreen();
    context.GERANT_PARCOURS_SCREEN=screen;
    assert.equal(context._parcoursTextDraftValue(screen,'incidentDescription'),'Blessure à la patte',
      'An unfinished incident survives reopening');
    screen.answers.incidentAnimal='SIM02';screen.answers.incidentId='SIM02';
    assert.equal(context._parcoursTextDraftValue(screen,'incidentDescription'),'',
      'A draft for another animal must not be reused');
    screen.answers.incidentAnimal='SIM01';screen.answers.incidentId='SIM01';
    assert.equal((await context._parcoursScreenTextAnswer('incidentDescription','Blessure à la patte')).ok,false);
    assert.equal(storage.size,1,'A failed validation preserves the typed text');
    saveResult={ok:true};
    assert.equal((await context._parcoursScreenTextAnswer('incidentDescription','Blessure à la patte')).ok,true);
    assert.equal(storage.size,0,'A confirmed local answer removes its intermediate draft');
    assert.equal(screen.answers.incidentDescription,'Blessure à la patte');
    let emergencyCount=0;
    context._parcoursEmergencyOpen=()=>{emergencyCount++;};
    screen=makeScreen();screen.answers.incidentType='deces';context.GERANT_PARCOURS_SCREEN=screen;
    saveResult={ok:false,error:'Journal indisponible'};
    assert.equal((await context._parcoursScreenTextAnswer('incidentDescription','Signalement fictif')).ok,false);
    assert.equal(emergencyCount,0,'A failed save is not presented as a completed declaration');
    saveResult={ok:true};
    assert.equal((await context._parcoursScreenTextAnswer('incidentDescription','Signalement fictif')).ok,true);
    assert.equal(emergencyCount,1,'A locally saved death report offers RGA contact even offline');
    let reloads=0;
    context.ONLINE=true;context.r=()=>{};context.loadLiveData=async()=>{reloads++;};
    context._parcoursScreenSync=async()=>({ok:true,pending:1});
    assert.equal((await context._parcoursScreenTextAnswer('incidentDescription','Signalement fictif')).pending,true);
    assert.equal(reloads,0,'A pending projection must not close the questionnaire');
    assert.match(screen.error,/Envoi à vérifier/);
    context._parcoursScreenSync=async()=>({ok:true,pending:0});
    screen.syncing=true;
    assert.equal((await context._parcoursScreenTextAnswer('incidentDescription','Signalement fictif')).pending,true);
    assert.equal(reloads,0,'An in-flight follow-up sync must not be interrupted by closing the screen');
    context.ONLINE=false;
    const weekly={context:'SIM_F|2026-10-01#1|2026-10-02',day:'2026-10-02',cycle:'2026-10-01#1',
      animals:['SIM01','SIM02'],answers:{...answers,incident:'NON',weeklyFeed:'OUI',weeklyIncidents:'OUI'},
      weighings:[],protocols:[],sopDue:false};
    weekly.step=gerantParcours.questionsForDay(weekly.answers,weekly.animals,weekly.day,[],[],false)
      .findIndex(question=>question.key==='weeklyIncidentDescription');
    context.GERANT_PARCOURS_SCREEN=weekly;
    context._parcoursTextChanged('weeklyIncidentDescription','Problème cette semaine');
    const weeklyReopened={...weekly,answers:{...weekly.answers},textDrafts:null};
    assert.equal(context._parcoursTextDraftValue(weeklyReopened,'weeklyIncidentDescription'),'Problème cette semaine',
      'The weekly incident description also survives reopening');
    weeklyReopened.context='SIM_F|2026-10-01#2|2026-10-02';
    assert.equal(context._parcoursTextDraftValue(weeklyReopened,'weeklyIncidentDescription'),'',
      'Drafts from another cycle must not be reused');
    const careReview={context:'SIM_F|2026-10-01#1|2026-10-03',day:'2026-10-03',animals:['SIM01'],
      answers:{...dailyAnswers,headcount:'1',protocols:[{eventId:'ACT',animalId:'SIM01',label:'Contrôle',value:'NON_VERIFIE'}]},
      weighings:[],protocols:[],sopDue:false};
    careReview.step=gerantParcours.questionsForDay(careReview.answers,careReview.animals,careReview.day,[],[],false)
      .findIndex(question=>question.key==='protocol_review');
    context.GERANT_PARCOURS_SCREEN=careReview;
    assert.ok(careReview.step>=0,'A disappeared unverified task offers an explicit review');
    context.ONLINE=true;
    assert.equal((await context._parcoursScreenAnswer('protocol_review','third_party')).ok,true);
    assert.deepEqual(JSON.parse(JSON.stringify(careReview.answers.protocols[0])),
      {eventId:'ACT',animalId:'SIM01',label:'Contrôle',value:'NON_VERIFIE',resolution:'third_party'},
      'Delegation preserves the original response and does not invent a care record');
    assert.ok(!gerantParcours.questionsForDay(careReview.answers,careReview.animals,careReview.day,[],[],false)
      .some(question=>question.key==='protocol_review'),'A delegated review does not repeat');
    storage.clear();
    screen=makeScreen();context.GERANT_PARCOURS_SCREEN=screen;
    context.localStorage.setItem=()=>{throw new Error('Stockage indisponible');};
    context._parcoursTextChanged('incidentDescription','Nouvelle observation');
    assert.match(status.textContent,/Enregistrement local impossible/);
    assert.equal(context._parcoursTextDraftValue(screen,'incidentDescription'),'Nouvelle observation',
      'Storage failure must not erase the visible text while the page remains open');
  } finally { keys.forEach(key=>{context[key]=previous[key];}); }
}

async function checkGerantIncompleteDisplay() {
  const previous={screen:context.GERANT_PARCOURS_SCREEN,current:context._parcoursScreenCurrent,contextFn:context._parcoursScreenContext,
    service:context.BoanGerantParcours,light:context.LIGHT_MODE,emergency:context.GERANT_PARCOURS_EMERGENCY,sid:context.SID,
    online:context.ONLINE,saveFinished:context._parcoursSaveFinished,render:context.r,meteo:context.METEO,today:context.todayISO,
    weather:context.GERANT_PARCOURS_WEATHER,weatherRefresh:context._parcoursWeatherRefresh,weatherHtml:context._parcoursWeatherHtml,
    flush:context._parcoursFlush,read:context._parcoursRead,ration:context.GERANT_PARCOURS_RATION,cycle:context.CYCLE,live:context.LIVE,feedPlan:context._feedPlanForDate,
    scoreStart:context.GERANT_PARCOURS_SCORE_START,user:context.S,offlineWrites:context._offlineWrites,submit:context.doSubmit,
    retrying:context.GERANT_PARCOURS_RETRYING,sourceWrites:context._parcoursHasPendingSourceWrites};
  try {
    context.BoanGerantParcours=Object.assign({},gerantParcours,{questionnaireDay:()=> '2026-10-03'});
    context.GERANT_PARCOURS_WEATHER={loading:false,error:'Météo indisponible. Réessaie.',loadedAt:0,hours:[]};
    context._parcoursWeatherRefresh=()=>{};
    context._parcoursWeatherHtml=()=>'<div>ALERTE TEST</div>';
    context.LIGHT_MODE=false;context.GERANT_PARCOURS_EMERGENCY=false;context.SID={fondateur:'F'};
    context.ONLINE=false;context.r=()=>{};context.METEO={loaded:false,error:false,week:[]};context.todayISO=()=> '2026-10-03';
    context.GERANT_PARCOURS_RETRYING=false;context._parcoursHasPendingSourceWrites=()=>false;
    context.GERANT_PARCOURS_SCORE_START='2026-10-01';context.LIVE={beteIds:['SIM01'],deceased:[],incidents:[],sold:[],ventes:[]};
    context._parcoursScreenCurrent=()=>true;
    context._parcoursScreenContext=()=>({animals:['SIM01']});
    const answers={headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'OUI',incidentType:'deces',incidentAnimal:'SIM01',incidentId:'SIM01',incidentSeverity:'3'};
    const screen={requestedDay:'2026-10-03',day:'2026-10-03',cycle:'2026-10-01#1',animals:['SIM01'],journal:{days:{}},answers:answers,step:10,weighings:null,protocols:null,loading:false,error:'',conflict:false,finished:false,busy:false};
    context.GERANT_PARCOURS_SCREEN=screen;
    assert.ok(context._parcoursScreenPage().includes('parcours-answer-text'));
    const savedLsGet=context.lsGet;
    context.lsGet=key=>key.startsWith('parcours_input_')?{needsReview:true}:savedLsGet(key);
    assert.match(context._parcoursScreenPage(),/Une pesée ou un soin précédent reste à vérifier/,
      'An unresolved submission remains visible even when the current question changed');
    context.lsGet=savedLsGet;
    assert.ok(context._parcoursScreenPage().includes('_parcoursTextChanged('),'Text entry saves its intermediate draft');
    assert.ok(context._parcoursScreenPage().includes('Continuer'));
    assert.ok(!context._parcoursScreenPage().includes('Tes réponses sont enregistrées.'));
    assert.ok(!context._parcoursScreenPage().includes('ALERTE TEST'),'No weather alert during questions');
    screen.answers={...answers,incident:'NON',weighings:[{id:'SIM01',value:'NON'}]};screen.step=7;
    assert.ok(context._parcoursScreenPage().includes('Pesée à vérifier quand le réseau revient.'));
    screen.answers={...answers,incident:'NON',protocols:[{eventId:'ACT',animalId:'SIM01',value:'NON'}]};
    assert.ok(context._parcoursScreenPage().includes('Soin à vérifier quand le réseau revient.'));
    screen.finished=true;screen.reward={points:4,message:'Merci pour ton travail.'};screen.confirmed=true;screen.pending=0;
    assert.ok(context._parcoursScreenPage().includes('ALERTE TEST'),'Weather alert appears at completion');
    assert.ok(context._parcoursScreenPage().includes('+4 points'));
    assert.ok(context._parcoursScreenPage().includes('Fiche envoyée.'));
    assert.ok(!context._parcoursScreenPage().includes('Points à confirmer.'));
    screen.confirmed=false;
    assert.ok(context._parcoursScreenPage().includes('Points à confirmer.'));
    assert.ok(context._parcoursScreenPage().includes('Gardées sur ce téléphone. Envoi à vérifier.'));
    assert.ok(!context._parcoursScreenPage().includes('Fiche envoyée.'));
    screen.uncertain=true;
    assert.ok(!context._parcoursScreenPage().includes('ALERTE TEST'),'An incomplete report is not treated as finished');
    assert.ok(!context._parcoursScreenPage().includes('+4 points'),'An uncertain report must not show a reward');
    screen.uncertain=false;screen.reward=null;
    assert.ok(!context._parcoursScreenPage().includes('+4 points'),'No points may be invented without reward metadata');
    screen.answers={headcount:'1',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'};
    screen.animals=['SIM01'];screen.weighings=null;screen.protocols=null;screen.cycle='2026-10-01#1';screen.step=7;
    screen.finished=false;screen.uncertain=false;screen.error='';screen.conflict=false;screen.loading=false;
    assert.ok(context._parcoursScreenPage().includes('Pas de connexion. Les tâches restent à vérifier.'));
    context.ONLINE=true;
    const unavailablePage=context._parcoursScreenPage();
    assert.ok(unavailablePage.includes('On ne peut pas vérifier les tâches pour le moment.'));
    assert.ok(unavailablePage.includes('Réessayer'));
    assert.ok(unavailablePage.includes('_parcoursRetrySources()'),'Retry must send pending source writes before refreshing');
    context._parcoursHasPendingSourceWrites=()=>true;
    assert.match(context._parcoursScreenPage(),/Certaines informations ne sont pas encore envoyées/);
    assert.ok(!unavailablePage.includes('Vérifie chaque réponse pour terminer.'),'Unavailable sources are not missing answers');
    assert.ok(!unavailablePage.includes('>Terminer</button>'),'Unavailable sources must not be treated as verified');
    context.ONLINE=false;
    screen.weighings=[];screen.protocols=[];screen.sopDue=false;
    screen.weighings=['SIM01'];screen.answers.weighings=[{id:'SIM01',value:'OUI'}];screen.step=8;
    assert.ok(context._parcoursScreenPage().includes('Il manque une mesure ou un soin.'));
    assert.ok(!context._parcoursScreenPage().includes('>Terminer</button>'),'A declared weighing is not a recorded measurement');
    screen.weighings=[];delete screen.answers.weighings;screen.step=7;
    assert.ok(context._parcoursScreenPage().includes('>Terminer</button>'),'A complete verified report should offer explicit finalization');
    screen.answers.protocols=[{eventId:'ACT',animalId:'SIM01',label:'Contrôle',value:'NON_VERIFIE'}];
    const careReviewPage=context._parcoursScreenPage();
    assert.match(careReviewPage,/n’est plus dans les tâches/);
    assert.match(careReviewPage,/Confier la vérification à la direction/);
    assert.ok(!careReviewPage.includes('>Terminer</button>'),'A disappeared unverified task remains actionable before finishing');
    delete screen.answers.protocols;
    screen.answers.water='NON_VERIFIE';
    let reviewPage=context._parcoursScreenPage();
    assert.ok(!reviewPage.includes('>Terminer</button>'),'Unverified answers must not offer finalization');
    assert.ok(reviewPage.includes('Vérifier cette réponse'),'The unverified answer has a direct review action');
    screen.pending=1;screen.revision=0;context.ONLINE=true;
    let finishFlush;
    context._parcoursFlush=()=>new Promise(resolve=>{finishFlush=resolve;});
    context._parcoursRead=async()=>({ok:true,data:{journal:{days:{[screen.cycle+'|'+screen.day]:{
      status:'brouillon',payload:{answers:{...screen.answers}}}},conflicts:[]},pending:0,confirmed:true}});
    const syncing=context._parcoursScreenSync(screen);
    context._parcoursScreenReview();
    assert.equal(gerantParcours.questionsForDay(screen.answers,screen.animals,screen.day,[],[],false)[screen.step].key,'water');
    finishFlush({sent:1,pending:0});
    await syncing;
    assert.equal(gerantParcours.questionsForDay(screen.answers,screen.animals,screen.day,[],[],false)[screen.step].key,'water',
      'A background sync must not move the manager away from the answer being reviewed');
    assert.match(context._parcoursScreenPage(),/Réponses envoyées · fiche non terminée/);
    screen.pending=1;
    const syncingBack=context._parcoursScreenSync(screen);
    context._parcoursScreenBack();
    assert.equal(gerantParcours.questionsForDay(screen.answers,screen.animals,screen.day,[],[],false)[screen.step].key,'evening');
    finishFlush({sent:1,pending:0});
    await syncingBack;
    assert.equal(gerantParcours.questionsForDay(screen.answers,screen.animals,screen.day,[],[],false)[screen.step].key,'evening',
      'A background sync must not undo the Back button');
    screen.step=7;context.ONLINE=false;
    screen.answers.water='OUI';
    let savedCycleTotal=null,savedScoreExemptRanges=null;
    context._parcoursSaveFinished=async(day,answers,animals,weighings,protocols,late,cycleTotal,scoreExemptRanges)=>{
      savedCycleTotal=cycleTotal;
      savedScoreExemptRanges=scoreExemptRanges;
      return {ok:true,data:{journal:{days:{[screen.cycle+'|'+day]:{
        id:'fixture_complete_00001',cycle:screen.cycle,day:day,status:'termine',payload:{answers:answers,reward:{status:late?'complete_late':'complete',points:late?2:4,cycleTotal:cycleTotal,scoreExemptRanges:scoreExemptRanges}}}},conflicts:[]},pending:1,confirmed:false}};
    };
    assert.equal((await context._parcoursScreenFinish()).ok,true);
    assert.equal(savedCycleTotal,4,'The terminal journal record stores the cumulative cycle score');
    assert.deepEqual(JSON.parse(JSON.stringify(savedScoreExemptRanges)),[],'The terminal journal record stores the exemptions used to calculate the snapshot');
    assert.equal(screen.finished,true);
    assert.deepEqual(JSON.parse(JSON.stringify(screen.reward)),{points:4,message:'Merci pour ton travail.',cycleTotal:4,scoreExemptRanges:[]});
    assert.ok(context._parcoursScreenPage().includes('+4 points'));
    assert.ok(context._parcoursScreenPage().includes('parcours-points-celebrate'),'Newly earned points receive the short animation');
    screen._celebrateUntil=0;
    assert.ok(!context._parcoursScreenPage().includes('parcours-points-celebrate'),'The animation does not restart when revisiting points later');
    assert.ok(context._parcoursScreenPage().includes('Points à confirmer.'));
    let flushCount=0;
    context.ONLINE=true;
    context._parcoursFlush=async()=>({pending:1,error:'Une fiche différente existe déjà pour cette date'});
    await context._parcoursScreenSync(screen);
    const failedSyncPage=context._parcoursScreenPage();
    assert.ok(failedSyncPage.includes('Une fiche différente existe déjà pour cette date'),
      'A failed projection must explain why the finished report remains pending: '+failedSyncPage);
    assert.ok(context._parcoursScreenPage().includes('Réessayer l’envoi'));
    context._parcoursFlush=async()=>{flushCount++;return {sent:1,pending:0};};
    context._parcoursRead=async()=>({ok:true,data:{journal:{days:{[screen.cycle+'|'+screen.day]:{
      id:'fixture_complete_00001',status:'termine',payload:{answers:screen.answers,reward:{status:'complete',points:4}}}},conflicts:[]},pending:0,confirmed:true}});
    context.ONLINE=true;
    await context._parcoursScreenSync(screen);
    assert.equal(flushCount,1,'A finished offline report must sync on reconnection');
    assert.equal(screen.pending,0);
    assert.equal(screen.confirmed,true);
    assert.equal(screen.syncError,'');
    assert.ok(!context._parcoursScreenPage().includes('Points à confirmer.'));
    context.S={user:'gerant',tab:'dashboard',sub:'fiche',sending:false,msg:'',fsa:{date:'',id:'',sym:'',tra:'',res:'',dec:''}};
    context._parcoursOpenExtra('sante');
    assert.equal(context.S.tab,'dashboard','The manager stays in the guided experience');
    assert.ok(context._parcoursScreenPage().includes('Quel problème ?'));
    assert.doesNotMatch(context._parcoursScreenPage(),/>Signaler un décès<\/button>/,
      'The care form routes death reports through the RGA emergency screen');
    assert.ok(!context._parcoursScreenPage().includes('subtabs'),'The manager must not see the founder’s tabbed forms');
    assert.equal(context.S.fsa.dec,'NON');
    context.S.fsa.id='SIM01';context.S.fsa.sym='Toux';
    context._parcoursScreenContext=()=>({cycle:screen.cycle,animals:['SIM01']});
    context._offlineWrites=()=>[{sid:'F',range:'Sante_Mortalite!A:K',vals:['03/10/2026','SIM01','Toux']}];
    context.doSubmit=()=>{throw new Error('Pending care must not be sent twice');};
    context._parcoursSaveExtraCare();
    assert.ok(context.S.msg.includes('attend déjà son envoi'));
    context._offlineWrites=()=>[];
    let submitted=false;context.doSubmit=type=>{submitted=type==='sante';};
    context._parcoursSaveExtraCare();
    assert.ok(submitted,'A new unexpected care uses the existing health writer');
    context._parcoursScreenContext=()=>({animals:['SIM01']});
    context.S.sending=true;
    context._parcoursCloseExtra();
    assert.equal(screen.extraForm,'sante','An in-flight save must not be interrupted');
    context.S.sending=false;
    context._parcoursCloseExtra();
    assert.equal(screen.extraForm,false);
    assert.equal(context.S.tab,'dashboard');
    assert.equal(context.S.sub,'fiche','Returning to the questionnaire restores navigation');
    assert.ok(!context._parcoursScreenPage().includes('Météo indisponible'),'The manager interface no longer shows weather');
    const firstHour=Math.ceil(Date.now()/3600000)*3600000;
    context.GERANT_PARCOURS_WEATHER={loading:false,error:'',loadedAt:Date.now(),hours:Array.from({length:13},(_,index)=>({
      time:new Date(firstHour+index*3600000).toISOString().slice(0,16),rain:index===1?5:0,code:0
    }))};
    assert.ok(!context._parcoursScreenPage().includes('Forte pluie prévue'),'Weather alerts remain hidden in the manager interface');
    context.GERANT_PARCOURS_WEATHER.hours[1].rain=0;
    assert.ok(!context._parcoursScreenPage().includes('Forte pluie prévue'));
    context.CYCLE={initialized:true,dateDebut:'2026-10-01'};
    context.LIVE={loaded:true,source:'live',beteIds:['SIM01','SIM02']};
    context._feedPlanForDate=()=>({effectiveFrom:'2026-10-01',meals:[{name:'Matin',items:[{type:'Ripas',kg:2}]},{name:'Après-midi',roughage:true,items:[]}],dailyItems:[]});
    context.BoanGerantParcours=Object.assign({},gerantParcours,{questionnaireDay:()=>null});
    context.GERANT_PARCOURS_RATION=false;
    const managerHome=context._parcoursScreenPage();
    assert.ok(managerHome.includes('Ration du jour'),'The ration remains accessible before 18 h');
    assert.match(managerHome,/class="founder-hero" aria-label="Espace gérant"/);
    assert.match(managerHome,/class="cnt manager-home"/);
    assert.match(managerHome,/onclick="_parcoursRationOpen\(\)"/);
    assert.match(managerHome,/Reviens à 18 h/);
    assert.doesNotMatch(managerHome,/>Signaler un décès<\/button>/,
      'The death report launcher is available from the emergency screen only');
    assert.doesNotMatch(managerHome,/Stock aliments|_parcoursInventoryOpen|Météo · Thiès/,'Stock and weather are absent from the manager home');
    context.GERANT_PARCOURS_INVENTORY.open=true;
    assert.doesNotMatch(context._parcoursScreenPage(),/STOCK ALIMENTS · RELEVÉ|Ce qu’il reste réellement/,
      'A stale inventory state cannot reopen the removed manager screen');
    context.GERANT_PARCOURS_INVENTORY.open=false;
    context.GERANT_PARCOURS_RATION=true;
    const rationPage=context._parcoursScreenPage();
    assert.ok(rationPage.includes('Ration pour 1 bête'));
    assert.ok(rationPage.includes('Ripas : 2 kg'));
    assert.ok(!rationPage.includes('pour 2 bêtes'),'The ration is displayed for one animal only');
    assert.ok(rationPage.includes('Plan depuis le 01/10/2026'));
    assert.ok(!rationPage.includes('<input'),'The manager cannot edit the ration');
    context.LIVE.source='cache';context.LIVE.loaded=false;
    assert.ok(context._parcoursScreenPage().includes('Plan sur ce téléphone. Vérifie avec la direction.'));
    assert.ok(!context._parcoursScreenPage().includes('pour 2 bêtes'),'An unknown herd size must not produce a herd total');
    context.GERANT_PARCOURS_RATION=false;
    assert.equal(screen.answers.water,'OUI','Viewing the ration must not change the questionnaire');
  } finally {
    context.GERANT_PARCOURS_SCREEN=previous.screen;context._parcoursScreenCurrent=previous.current;context._parcoursScreenContext=previous.contextFn;
    context.GERANT_PARCOURS_RETRYING=previous.retrying;context._parcoursHasPendingSourceWrites=previous.sourceWrites;
    context.BoanGerantParcours=previous.service;context.LIGHT_MODE=previous.light;context.GERANT_PARCOURS_EMERGENCY=previous.emergency;context.SID=previous.sid;
    context.ONLINE=previous.online;context._parcoursSaveFinished=previous.saveFinished;context.r=previous.render;context.METEO=previous.meteo;context.todayISO=previous.today;
    context.GERANT_PARCOURS_WEATHER=previous.weather;context._parcoursWeatherRefresh=previous.weatherRefresh;context._parcoursWeatherHtml=previous.weatherHtml;
    context._parcoursFlush=previous.flush;context._parcoursRead=previous.read;
    context.GERANT_PARCOURS_RATION=previous.ration;context.CYCLE=previous.cycle;context.LIVE=previous.live;context._feedPlanForDate=previous.feedPlan;
    context.GERANT_PARCOURS_SCORE_START=previous.scoreStart;
    context.S=previous.user;context._offlineWrites=previous.offlineWrites;context.doSubmit=previous.submit;
  }
}

async function checkGerantPreviousDraft() {
  const previous={enabled:context.GERANT_PARCOURS_ENABLED,controller:context.GERANT_PARCOURS,screen:context.GERANT_PARCOURS_SCREEN,
    user:context.S,sid:context.SID,cycle:context.CYCLE,live:context.LIVE,online:context.ONLINE,storage:context.localStorage,
    window:context.window,service:context.BoanGerantParcours,proxy:context.sheetsProxy,today:context.todayISO,render:context.r};
  try {
    const saved={};
    context.GERANT_PARCOURS_ENABLED=true;
    context.GERANT_PARCOURS={controller:null,sid:''};
    context.GERANT_PARCOURS_SCREEN=null;
    context.S={page:'app',user:'gerant',sessionToken:'SIM'};
    context.SID={fondateur:'F_PREVIOUS'};
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1};
    context.LIVE={loaded:true,beteIds:['SIM01','SIM02']};
    context.todayISO=()=> '2026-10-03';
    context.ONLINE=true;
    context.localStorage={getItem:key=>Object.prototype.hasOwnProperty.call(saved,key)?saved[key]:null,setItem:(key,value)=>{saved[key]=value;}};
    context.window={crypto:{getRandomValues:bytes=>{bytes.fill(1);return bytes;}}};
    context.BoanGerantParcours=gerantParcours;
    context.sheetsProxy=async()=>({ok:true,values:[['fixture_previous_day_0001','2026-10-01#1','2026-10-02','brouillon','{"answers":{"headcount":"2"}}']]});
    context.r=()=>{};
    assert.equal((await context._parcoursScreenOpen('2026-10-03')).ok,true);
    assert.equal(context.GERANT_PARCOURS_SCREEN.day,'2026-10-02');
    assert.equal(context.GERANT_PARCOURS_SCREEN.requestedDay,'2026-10-03');
    assert.equal(context.GERANT_PARCOURS_SCREEN.answers.headcount,'2');
    assert.equal(context.GERANT_PARCOURS_SCREEN.step,1);
    context.ONLINE=false;
    context._parcoursScreenAskUnknown();
    assert.equal(context.GERANT_PARCOURS_SCREEN.confirmUnknown,true);
    assert.equal((await context._parcoursScreenConfirmUnknown()).ok,false,'Offline uncertainty is not queued');
    context.ONLINE=true;
    assert.equal((await context._parcoursScreenConfirmUnknown()).ok,true);
    assert.equal(context.GERANT_PARCOURS_SCREEN.day,'2026-10-03','An unknown previous-day answer must allow the current day');
    const stored=await context._parcoursRead();
    assert.equal(stored.data.journal.days['2026-10-01#1|2026-10-02'].status,'incertain');
    assert.equal(stored.data.journal.days['2026-10-01#1|2026-10-02'].payload.unknownQuestion,'morning');
    assert.ok(stored.data.pending>=0,'The uncertainty remains available for synchronization');
  } finally {
    context.GERANT_PARCOURS_ENABLED=previous.enabled;context.GERANT_PARCOURS=previous.controller;context.GERANT_PARCOURS_SCREEN=previous.screen;
    context.S=previous.user;context.SID=previous.sid;context.CYCLE=previous.cycle;context.LIVE=previous.live;context.ONLINE=previous.online;
    context.localStorage=previous.storage;context.window=previous.window;context.BoanGerantParcours=previous.service;
    context.sheetsProxy=previous.proxy;context.todayISO=previous.today;context.r=previous.render;
  }
}

async function checkGerantMonitor() {
  const previous={enabled:context.GERANT_PARCOURS_ENABLED,monitor:context.GERANT_PARCOURS_MONITOR,user:context.S,sid:context.SID,
    cycle:context.CYCLE,live:context.LIVE,service:context.BoanGerantParcours,proxy:context.sheetsProxy,today:context.todayISO,render:context.r,
    readSheet:context.readSheet,cyclePending:context._cycleSetupPending,offlineWrites:context._offlineWrites,monitorOpen:context._parcoursMonitorOpen};
  try {
    let reads=0,cycleReads=0;
    context.GERANT_PARCOURS_ENABLED=true;
    context.GERANT_PARCOURS_MONITOR=null;
    context.S={user:'fondateur',sessionToken:'SIM'};
    context.SID={fondateur:'F_MONITOR'};
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1};
    context.LIVE={loaded:true,source:'live',_readWarnings:[]};
    context.todayISO=()=> '2026-10-02';
    context.BoanGerantParcours=Object.assign({},gerantParcours,{questionnaireDay:()=> '2026-10-02'});
    const cycleRow=Array(19).fill('');cycleRow[0]='2026-10-01';cycleRow[18]=1;
    context.readSheet=async (sid,range,options)=>{
      cycleReads++;
      assert.equal(range,'Config_Cycle!A1:S1');assert.equal(options.force,true);
      return [cycleRow];
    };
    context._cycleSetupPending=()=>false;
    context._offlineWrites=()=>[];
    context.sheetsProxy=async()=>{reads++;return {ok:true,values:[
      ['fixture_monitor_today_001','2026-10-01#1','2026-10-02','brouillon','{"answers":{"headcount":"2","water":"NON_VERIFIE","incidentDescription":"Blessure à la patte","incidentSeverity":"2","weeklyFeed":"OUI","facility_fence":"NON","facility_fence_severity":"3","resolutions":{"facility_fence":"third_party"},"weighings":[{"id":"SIM01","value":"OUI"},{"id":"SIM02","value":"NON_VERIFIE"}]}}']
    ]};};
    context.r=()=>{};
    assert.ok(context._parcoursMonitorHtml().includes('Chargement'));
    await new Promise(resolve=>setImmediate(resolve));
    const view=context._parcoursMonitorHtml();
    assert.ok(view.includes('02/10/2026 · En cours'));
    assert.doesNotMatch(view,/<details class="manager-report" open/,'The latest manager response starts collapsed');
    assert.match(view,/class="btn-sec manager-refresh" aria-label="Actualiser les réponses et les points"/,
      'The compact refresh control retains an accessible label');
    assert.match(view,/<summary>[^<]*En cours[^<]*<span class="manager-report-attention">Vérifications en attente · Action confiée à un tiers<\/span><\/summary>/,
      'Unverified answers and delegated actions remain visible in the summary');
    context.S._managerDetailsOpen={'2026-10-01#1|2026-10-02':false};
    assert.ok(!context._parcoursMonitorHtml().includes('<details class="manager-report" open'),
      'The latest response can be collapsed and stays collapsed on rerender');
    context.S._managerDetailsOpen={'2026-10-01#1|2026-10-02':true};
    assert.match(context._parcoursMonitorHtml(),/<details class="manager-report" open/,
      'Opening the response is preserved across renders');
    context.S._managerDetailsOpen={};
    assert.ok(view.includes('Bêtes comptées: 2'));
    assert.ok(view.includes('Eau: Pas vérifié'));
    assert.ok(view.includes('Description: Blessure à la patte'));
    assert.ok(view.includes('Gravité de l’incident: Important'));
    assert.ok(view.includes('Repas de la semaine: Oui'));
    assert.ok(view.includes('Urgence nettoyage: Urgent'));
    assert.ok(view.includes('Nettoyage approfondi enclos : En attente d’un tiers'));
    assert.ok(view.includes('Pesée déclarée SIM01 : Oui · mesure à vérifier'));
    assert.ok(view.includes('Pesée déclarée SIM02 : Pas vérifié'));
    const journalAnswers=context.GERANT_PARCOURS_MONITOR.journal.days['2026-10-01#1|2026-10-02'].payload.answers;
    context.GERANT_PARCOURS_MONITOR.journal.days['2026-10-01#1|2026-10-02'].payload.answers={water:'NON'};
    assert.ok(context._parcoursMonitorHtml().includes('<span class="manager-report-attention">Action à suivre</span>'),
      'An unresolved negative answer remains visible while details are collapsed');
    context.GERANT_PARCOURS_MONITOR.journal.days['2026-10-01#1|2026-10-02'].payload.answers={water:'NON',resolutions:{water:'done'}};
    assert.ok(!context._parcoursMonitorHtml().includes('Action à suivre'),'A completed action is not marked outstanding');
    for (const [field,item,expected] of [
      ['weighings',{id:'SIM01',value:'NON_VERIFIE'},'Vérifications en attente'],
      ['weighings',{id:'SIM01',value:'OUI'},'Vérifications en attente'],
      ['weighings',{id:'SIM01',value:'NON'},'Action à suivre'],
      ['protocols',{animalId:'SIM01',label:'Soin',value:'NON',resolution:'reported_done'},'Vérifications en attente'],
      ['protocols',{animalId:'SIM01',label:'Soin',value:'NON',resolution:'third_party'},'Action confiée à un tiers']
    ]) {
      context.GERANT_PARCOURS_MONITOR.journal.days['2026-10-01#1|2026-10-02'].payload.answers={[field]:[item]};
      assert.ok(context._parcoursMonitorHtml().includes('<span class="manager-report-attention">'+expected+'</span>'),
        'Nested task warnings remain visible while details are collapsed');
    }
    const monitorEntry=context.GERANT_PARCOURS_MONITOR.journal.days['2026-10-01#1|2026-10-02'];
    monitorEntry.status='termine';
    monitorEntry.payload.answers={protocols:[{animalId:'SIM01',label:'Contrôle',value:'NON_VERIFIE'}]};
    assert.match(context._parcoursMonitorHtml(),/Fiche envoyée.*Vérifications en attente/,
      'An old finished report with unchecked answers is not presented as fully verified');
    monitorEntry.payload.answers.protocols[0].resolution='third_party';
    const delegatedView=context._parcoursMonitorHtml();
    assert.match(delegatedView,/Pas vérifié · confié à la direction/);
    assert.match(delegatedView,/Action confiée à un tiers/);
    assert.doesNotMatch(delegatedView,/Vérifications en attente/);
    monitorEntry.status='brouillon';
    const monitorJournal=context.GERANT_PARCOURS_MONITOR.journal;
    const monitorConflict=['fixture_monitor_conflict_1','2026-10-01#1','2026-10-02','brouillon',
      JSON.stringify({answers:{water:'NON',incidentDescription:'<script>dangereux</script>'}})];
    monitorJournal.conflicts=[{reason:'completed',row:monitorConflict,event:{
      id:monitorConflict[0],cycle:monitorConflict[1],day:monitorConflict[2],status:monitorConflict[3],
      payload:JSON.parse(monitorConflict[4])
    }}];
    const conflictView=context._parcoursMonitorHtml();
    assert.match(conflictView,/Fiches à comparer/);
    assert.match(conflictView,/Fiche retenue dans le journal/);
    assert.match(conflictView,/Autre version à examiner/);
    assert.match(conflictView,/Eau<\/strong><div>Non/);
    assert.match(conflictView,/&lt;script&gt;dangereux&lt;\/script&gt;/);
    assert.doesNotMatch(conflictView,/<script>dangereux<\/script>/);
    assert.match(conflictView,/uniquement sur le téléphone/);
    assert.match(conflictView,/Garder la fiche publiée/);
    context._parcoursDecisionPrepare('journal',0,'copie');
    assert.match(context._parcoursDecisionHtml(),/correction manuelle/);
    assert.match(context._parcoursDecisionHtml(),/le gérant restera bloqué/);
    let decisionCalls=0,decisionRecord;
    const savedProxy=context.sheetsProxy,savedCreateId=context._parcoursCreateId;
    context._parcoursCreateId=()=> 'fixture_decision_random_01';
    context.sheetsProxy=async(action,sid,range,value)=>{
      decisionCalls++;decisionRecord=JSON.parse(JSON.stringify(value));
      assert.equal(action,'saveParcoursQuarantine');
      return decisionCalls===1?{ok:false,error:'Copie non confirmée'}:{ok:true,confirmed:true};
    };
    assert.equal((await context._parcoursDecisionSave()).ok,false);
    assert.match(context._parcoursDecisionHtml(),/Copie non confirmée/);
    assert.equal((await context._parcoursDecisionSave()).ok,true);
    assert.equal(decisionRecord.payload.choix,'copie');
    assert.equal(decisionRecord.payload.copie[0],'fixture_monitor_conflict_1');
    assert.match(context._parcoursDecisionHtml(),/Aucune fiche ni aucun point n’a été modifié/);
    const savedQuarantine=context.FONDATEUR_QUARANTINE;
    const terminalDecision=JSON.parse(JSON.stringify(decisionRecord));
    terminalDecision.payload.publiee[3]='termine';
    context.FONDATEUR_QUARANTINE={sid:context.SID.fondateur,token:context.S.sessionToken,offset:0,loading:false,error:'',
      records:[terminalDecision],nextOffset:null};
    context._parcoursCorrectionPrepare(0);
    assert.match(context._parcoursDecisionHtml(),/L’application ne vérifie pas ces corrections/);
    assert.match(context._parcoursDecisionHtml(),/points de cette fiche restent calculés à partir de la fiche publiée/);
    let confirmationRecord;
    context.sheetsProxy=async(action,sid,range,value)=>{
      if (action==='saveParcoursQuarantine') {confirmationRecord=JSON.parse(JSON.stringify(value));return {ok:true,confirmed:true};}
      return {ok:true,records:[terminalDecision],nextOffset:null};
    };
    assert.equal((await context._parcoursDecisionSave()).ok,true);
    assert.equal(confirmationRecord.kind,'correction');
    assert.equal(confirmationRecord.payload.decisionId,terminalDecision.id);
    assert.match(context._parcoursDecisionHtml(),/Le gérant peut vérifier/);
    context.FONDATEUR_QUARANTINE=savedQuarantine;
    context.GERANT_PARCOURS_DECISION=null;
    context.FONDATEUR_QUARANTINE={sid:context.SID.fondateur,token:context.S.sessionToken,offset:0,loading:false,error:'',
      records:[{kind:'conflit',cycle:monitorConflict[1],payload:monitorConflict}],nextOffset:null};
    assert.match(context._parcoursQuarantineHtml(false),/Choisir l’autre version/,
      'The founder can compare and decide on an unrelated local draft');
    context.FONDATEUR_QUARANTINE=savedQuarantine;
    context.sheetsProxy=savedProxy;
    context._parcoursCreateId=savedCreateId;
    context.S.user='rga';
    context._parcoursMonitorOpen=()=>context.GERANT_PARCOURS_MONITOR;
    assert.doesNotMatch(context._parcoursMonitorHtml(),/Fiches à comparer/,'Only the founder sees conflict details');
    context._parcoursMonitorOpen=previous.monitorOpen;
    context.S.user='fondateur';
    const savedDays=monitorJournal.days;
    monitorJournal.days={};
    monitorJournal.conflicts=[{reason:'duplicate_id',event:[
      'fixture_monitor_conflict_2','2026-10-01#1','2026-10-02','brouillon','{"answers":{"water":"NON"}}'
    ]}];
    assert.match(context._parcoursMonitorHtml(),/Fiche retenue indisponible/,
      'A conflicting shared row remains visible even if no canonical day can be identified');
    monitorJournal.days=savedDays;
    monitorJournal.conflicts=[];
    context.GERANT_PARCOURS_MONITOR.journal.days['2026-10-01#1|2026-10-02'].payload.answers=journalAnswers;
    assert.equal(reads,1);
    assert.ok(view.includes('Actualiser les réponses et les points'));
    context._parcoursMonitorReload();
    context._parcoursMonitorHtml();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(reads,2,'The manual refresh re-reads the shared journal');
    assert.equal(cycleReads,2,'The manual refresh also rechecks the cycle');
    context.S.user='commerciale';
    assert.equal(context._parcoursMonitorHtml(),'','The commerciale cannot view the manager journal');
    context.S.user='rga';
    context.LIVE._readWarnings=['Config_Cycle!A1:S1'];
    context.LIVE.loaded=false;context.LIVE.source='partial';
    assert.ok(context._parcoursMonitorHtml().includes('Chargement'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(context._parcoursMonitorHtml().includes('Bêtes comptées: 2'),
      'A fresh targeted cycle read makes responses available despite unrelated loading failures');
    assert.ok(context._parcoursMonitorHtml().includes('Points provisoires'));
    cycleRow[0]='2026-10-03';
    context._parcoursMonitorReload();context._parcoursMonitorHtml();
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(context._parcoursMonitorHtml().includes('Cycle non confirmé'),'A genuinely different cycle is not displayed');
    cycleRow[0]='2026-10-01';
    context._parcoursMonitorReload();context._parcoursMonitorHtml();
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(context._parcoursMonitorHtml().includes('Bêtes comptées: 2'),'Retry rechecks the failed cycle read');
    context._cycleSetupPending=()=>true;
    assert.ok(context._parcoursMonitorHtml().includes('Synchronisation du cycle en attente'));
    context._cycleSetupPending=()=>false;
    context.LIVE._readWarnings=[];
    context.GERANT_PARCOURS_MONITOR=null;
    context.sheetsProxy=async()=>({ok:false,error:'offline'});
    context._parcoursMonitorHtml();
    await new Promise(resolve=>setImmediate(resolve));
    const errorView=context._parcoursMonitorHtml();
    assert.ok(errorView.includes('indisponibles'));
    assert.ok(!errorView.includes('Aucune réponse'),'A failed read must not be presented as an empty journal');

    context.S.user='fondateur';
    context.todayISO=()=> '2026-10-05';
    context.BoanGerantParcours.questionnaireDay=()=> '2026-10-05';
    context.S._managerDetailsOpen={};
    let monitorRows=[
      ['fixture_monitor_oldest_01','2026-10-01#1','2026-10-01','brouillon',JSON.stringify({answers:{water:'NON'}})],
      ['fixture_monitor_future_01','2026-10-01#1','2026-10-06','brouillon',JSON.stringify({answers:{headcount:'99'}})],
      ['fixture_monitor_latest_01','2026-10-01#1','2026-10-05','brouillon',JSON.stringify({answers:{
        headcount:'4',incident:'OUI',incidentDescription:'<script>today</script>'}})],
      ['fixture_monitor_other_001','2026-09-01#1','2026-10-04','brouillon',JSON.stringify({answers:{headcount:'88'}})],
      ['fixture_monitor_older_001','2026-10-01#1','2026-10-03','brouillon',JSON.stringify({answers:{
        incident:'OUI',incidentDescription:'<script>test</script>',water:'NON'}})]
    ];
    context.sheetsProxy=async()=>({ok:true,values:monitorRows});
    async function reloadMonitor() {
      context._parcoursMonitorReload();context._parcoursMonitorHtml();
      await new Promise(resolve=>setImmediate(resolve));
      return context._parcoursMonitorHtml();
    }
    const compact=await reloadMonitor();
    assert.equal((compact.match(/<details class="manager-report"/g)||[]).length,1,
      'The dashboard displays only the current day’s report');
    assert.match(compact,/<details class="manager-report"[^>]*><summary>05\/10\/2026/);
    assert.doesNotMatch(compact,/<details class="manager-report" open/);
    assert.ok(compact.includes('Fiche du jour'));
    assert.ok(!compact.includes('class="manager-history"')&&!compact.includes('01/10/2026 ·')&&!compact.includes('03/10/2026 ·'),
      'Previous reports are not shown on the dashboard');
    assert.ok(!compact.includes('Bêtes comptées: 99')&&!compact.includes('Bêtes comptées: 88'),
      'Future entries and entries from another cycle are excluded');
    assert.ok(compact.includes('&lt;script&gt;today&lt;/script&gt;')&&!compact.includes('<script>today</script>'),
      'Today’s answers remain escaped');
    context.S._managerDetailsOpen={'2026-10-01#1|2026-10-05':false};
    const reopened=await reloadMonitor();
    assert.doesNotMatch(reopened,/<details class="manager-report" open[^>]*><summary>05\/10\/2026/,
      'The current day’s disclosure state survives a refresh');
    context.S._managerDetailsOpen={};
    monitorRows=monitorRows.filter(row=>row[2]!=='2026-10-05');
    const lastAvailable=await reloadMonitor();
    assert.ok(lastAvailable.includes('Dernière fiche synchronisée'));
    assert.match(lastAvailable,/<details class="manager-report"[^>]*><summary>03\/10\/2026 · En cours/);
    assert.doesNotMatch(lastAvailable,/<details class="manager-report" open/);
    assert.ok(lastAvailable.includes('&lt;script&gt;test&lt;/script&gt;')&&!lastAvailable.includes('<script>test</script>'));
    assert.ok(!lastAvailable.includes('01/10/2026 ·')&&!lastAvailable.includes('Bêtes comptées: 99')
      &&!lastAvailable.includes('Bêtes comptées: 88'),'Only the latest available report of the current cycle is shown');
    monitorRows.push(['fixture_monitor_newest_01','2026-10-01#1','2026-10-05','brouillon',
      JSON.stringify({answers:{headcount:'3'}})]);
    const newReport=await reloadMonitor();
    assert.ok(newReport.includes('Fiche du jour')&&newReport.includes('Bêtes comptées: 3'));
    assert.ok(!newReport.includes('03/10/2026 ·'),'A newly synchronized report replaces the previous one');
    monitorRows=monitorRows.filter(row=>row[1]!=='2026-10-01#1'||row[2]>'2026-10-05');
    assert.ok((await reloadMonitor()).includes('Aucune fiche du gérant synchronisée pour ce cycle.'),
      'Future reports and reports from another cycle do not replace an absent current-cycle report');
  } finally {
    context.GERANT_PARCOURS_ENABLED=previous.enabled;context.GERANT_PARCOURS_MONITOR=previous.monitor;context.S=previous.user;
    context.SID=previous.sid;context.CYCLE=previous.cycle;context.LIVE=previous.live;context.BoanGerantParcours=previous.service;
    context.sheetsProxy=previous.proxy;context.todayISO=previous.today;context.r=previous.render;context.readSheet=previous.readSheet;
    context._cycleSetupPending=previous.cyclePending;context._offlineWrites=previous.offlineWrites;context._parcoursMonitorOpen=previous.monitorOpen;
  }
}

async function checkFarmWeather() {
  const previous={meteo:context.METEO,fetch:context.fetch,render:context.r};
  try {
    let requested='';
    context.METEO={loaded:false,error:false,week:[]};
    context.r=()=>{};
    context.fetch=async url=>{
      requested=url;
      return {json:async()=>({current:{temperature_2m:32,precipitation:0,windspeed_10m:14,weathercode:1},
        daily:{time:['2026-10-02','2026-10-03'],temperature_2m_max:[34,35],temperature_2m_min:[24,25],
          precipitation_sum:[0,8.5],weathercode:[1,63],wind_speed_10m_max:[17.4,null]}})};
    };
    await context.fetchMeteo();
    const url=new URL(requested);
    assert.equal(url.searchParams.get('latitude'),'14.745704');
    assert.equal(url.searchParams.get('longitude'),'-16.774002');
    assert.ok(url.searchParams.get('daily').split(',').includes('wind_speed_10m_max'));
    assert.equal(context.METEO.week[0].wind,17);
    assert.equal(context.METEO.week[1].wind,null,'Missing wind data must remain unknown, not zero');
  } finally {
    context.METEO=previous.meteo;context.fetch=previous.fetch;context.r=previous.render;
  }
}

async function checkGerantDailyInventory() {
  const keys=['CYCLE','SID','STOCK_MVTS','GERANT_PARCOURS_INVENTORY','todayISO','_feedPlanForDate',
    '_offlineWrites','lsGet','lsSet','appendRow','r','saveMvts'];
  const saved=Object.fromEntries(keys.map(key=>[key,context[key]]));
  try {
    const storage=new Map(),writes=[];
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1,stockLines:[{type:'Ripas',kg:100},{type:'Koray',kg:50}]};
    context.SID={fondateur:'F',gerant:'G'};
    context.STOCK_MVTS=[];
    context.GERANT_PARCOURS_INVENTORY={open:false};
    context.todayISO=()=> '2026-10-03';
    context._feedPlanForDate=()=>({perHead:{Ripas:2,Koray:1}});
    context._offlineWrites=()=>[];
    context.lsGet=key=>storage.has(key)?JSON.parse(storage.get(key)):null;
    context.lsSet=(key,value)=>{storage.set(key,JSON.stringify(value));return true;};
    context.saveMvts=actualSaveMvts;
    context.r=()=>{};
    context.appendRow=async(sid,range,row)=>{writes.push({sid,range,row});return {ok:true};};
    context._parcoursInventoryOpen();
    assert.match(context._parcoursInventoryHtml(),/Stock aliments/);
    assert.match(context._parcoursInventoryHtml(),/après les repas/);
    assert.equal((await context._parcoursSaveInventory()).ok,false,'Blank fields cannot silently record zero');
    assert.equal(writes.length,0);
    context._parcoursInventoryChanged(0,'0');
    context._parcoursInventoryChanged(1,'12,5');
    context._parcoursInventoryOpen();
    assert.equal(context.GERANT_PARCOURS_INVENTORY.values.Koray,'12,5','A locally saved draft survives reopening');
    assert.equal((await context._parcoursSaveInventory()).ok,true);
    assert.equal(writes.length,4,'The same measured counts go to Founder and Manager, never financial KPIs');
    assert.deepEqual(writes.map(item=>item.sid),['F','G','F','G']);
    assert.deepEqual(Array.from(writes[0].row),['03/10/2026','Ripas',0,'','','','INVENTAIRE_SOIR']);
    assert.equal(writes[2].row[2],12.5);
    assert.equal(context._parcoursInventoryStatus(),'Relevé enregistré');
    context._parcoursInventoryOpen();
    assert.equal(context.GERANT_PARCOURS_INVENTORY.saved,true,'Reopening a saved count prevents accidental duplicate entry');
    assert.doesNotMatch(context._parcoursInventoryHtml(),/>Enregistrer le relevé</);
    context.todayISO=()=> '2026-10-04';
    assert.equal(context._parcoursInventoryStatus(),'À relever aujourd’hui','The reminder becomes due again every day, including Sunday');
    context._parcoursInventoryOpen();
    assert.equal(Object.keys(context.GERANT_PARCOURS_INVENTORY.values).length,0,'Yesterday’s quantities are not presented as today’s measurement');
    context._parcoursInventoryChanged(0,'-1');
    context._parcoursInventoryChanged(1,'2');
    assert.equal((await context._parcoursSaveInventory()).ok,false);
    context._parcoursInventoryChanged(0,'2');
    context.appendRow=async()=>({ok:true,pending:true});
    assert.equal((await context._parcoursSaveInventory()).pending,true);
    assert.match(context.GERANT_PARCOURS_INVENTORY.message,/Envoi en attente/);
    context._offlineWrites=()=>[{sid:'F',range:'Stock_Nourriture!A:G',vals:['04/10/2026','Ripas',2,'','','','INVENTAIRE_SOIR']}];
    assert.equal(context._parcoursInventoryStatus(),'Envoi en attente');
    assert.equal(gerantParcours.questionsForDay({},['SIM01'],'2026-10-04',[],[],false).length,7,
      'Inventory is a separate interface: no new stock question is injected in the daily questionnaire');
    context.todayISO=()=> '2026-10-05';
    context._parcoursInventoryOpen();
    context._parcoursInventoryChanged(0,'2');
    context._parcoursInventoryChanged(1,'2');
    context.appendRow=async()=>({ok:false,err:'Échec simulé'});
    assert.equal((await context._parcoursSaveInventory()).ok,false);
    assert.equal(context.GERANT_PARCOURS_INVENTORY.values.Ripas,'2','A failed send preserves measured quantities');
    assert.match(context.GERANT_PARCOURS_INVENTORY.error,/Échec simulé/);
  } finally {Object.assign(context,saved);}
  const queue=[];
  let outbound=0;
  const inventoryQueue=vm.createContext({
    ONLINE:false,SID:{fondateur:'F',gerant:'G'},TABLE_RANGES:{Stock_Nourriture:{start:5,end:500}},
    _offlineCycleScoped:()=>true,
    _enqueueOfflineWrite:(sid,range,vals)=>{const item={id:'inventory-queued',sid,range,vals};queue.push(item);return item;},
    _offlinePendingResult:(item,error)=>({ok:true,pending:true,err:error}),
    _sessionReady:async()=>true,
    _removeOfflineWrite:id=>{const index=queue.findIndex(item=>item.id===id);if(index>=0)queue.splice(index,1);return true;},
    _clearSheetReadCache:()=>{},
    sheetsProxy:async(action,sid,range,row)=>{
      outbound++;
      assert.equal(action,'appendTableRow','Offline inventory replay must use the locked server allocator, never a generic overwrite');
      assert.equal(row[2],0);
      return {ok:true};
    }
  });
  new vm.Script(actualAppendRow.toString()+'\n'+actualReplayOfflineWrite.toString()+'\n'+actualSendOfflineTableWrite.toString()).runInContext(inventoryQueue);
  assert.equal((await inventoryQueue.appendRow('F','Stock_Nourriture!A:G',['03/10/2026','Ripas',0,'','','','INVENTAIRE_SOIR'])).ok,false);
  assert.equal(queue.length,0,'Offline inventory is not added to the queue');
  queue.push({id:'inventory-legacy',sid:'F',range:'Stock_Nourriture!A:G',vals:['03/10/2026','Ripas',0,'','','','INVENTAIRE_SOIR']});
  assert.equal(outbound,0);
  inventoryQueue.ONLINE=true;
  assert.equal((await inventoryQueue._replayOfflineWrite(queue[0],false,false,true)).ok,true);
  assert.equal(outbound,1);
  assert.equal(queue.length,0);
}

async function checkParcoursWeather() {
  await checkGerantDailyInventory();
  let fakeTime=Date.parse('2026-10-04T01:30:00Z'),refreshCount=0;
  const fakeDate=class extends Date {static now(){return fakeTime;}};
  const display=vm.createContext({
    Date:fakeDate,BoanGerantParcours:gerantParcours,
    GERANT_PARCOURS_WEATHER:{loading:false,error:'',loadedAt:fakeTime,hours:eveningForecast.map(item=>({...item,rain:0,code:0}))},
    _parcoursWeatherRefresh:()=>{refreshCount++;},_escHtml:value=>value,console
  });
  new vm.Script(context._parcoursWeatherHtml.toString()).runInContext(display);
  const weatherScreen={requestedDay:'2026-10-03'};
  display.GERANT_PARCOURS_WEATHER.hours[1].code=95;
  assert.equal(display._parcoursWeatherHtml(weatherScreen),'','A past storm is not presented as upcoming');
  display.GERANT_PARCOURS_WEATHER.hours[20].rain=5;
  assert.match(display._parcoursWeatherHtml(weatherScreen),/Forte pluie prévue.*14 h/);
  display.GERANT_PARCOURS_WEATHER.hours[20].rain=0;
  display.GERANT_PARCOURS_WEATHER.hours[24].code=95;
  assert.equal(display._parcoursWeatherHtml(weatherScreen),'','The next 18 h is outside the window');
  display.GERANT_PARCOURS_WEATHER.error='Météo indisponible';
  assert.match(display._parcoursWeatherHtml(weatherScreen),/Météo indisponible.*Réessayer/);
  fakeTime=eveningEnd;
  const before=refreshCount;
  assert.equal(display._parcoursWeatherHtml(weatherScreen),'');
  assert.equal(refreshCount,before,'An expired window does not fetch forecasts');
  const previous={weather:context.GERANT_PARCOURS_WEATHER,fetch:context.fetch,render:context.r,
    online:context.ONLINE,service:context.BoanGerantParcours};
  try {
    context.GERANT_PARCOURS_WEATHER={loading:false,error:'',loadedAt:0,hours:[]};
    context.ONLINE=true;context.r=()=>{};context.BoanGerantParcours=gerantParcours;
    const firstHour=Math.ceil(Date.now()/3600000)*3600000;
    let requests=0,requested='';
    context.fetch=async url=>{
      requests++;requested=url;
      return {ok:true,json:async()=>({hourly:{
        time:Array.from({length:13},(_,index)=>new Date(firstHour+index*3600000).toISOString().slice(0,16)),
        precipitation:Array(13).fill(0),weather_code:Array(13).fill(0)
      }})};
    };
    await context._parcoursWeatherRefresh(false);
    assert.equal(context.GERANT_PARCOURS_WEATHER.error,'');
    assert.ok(context.GERANT_PARCOURS_WEATHER.loadedAt);
    assert.equal(new URL(requested).searchParams.get('timezone'),'Africa/Dakar');
    assert.equal(new URL(requested).searchParams.get('hourly'),'precipitation,weather_code');
    await context._parcoursWeatherRefresh(false);
    assert.equal(requests,1,'Rerenders reuse recent hourly forecasts');
    context.fetch=async()=>({ok:false});
    await context._parcoursWeatherRefresh(true);
    assert.match(context.GERANT_PARCOURS_WEATHER.error,/Météo indisponible/);
    assert.equal(context.GERANT_PARCOURS_WEATHER.loadedAt,0,'A failed refresh must not present stale forecasts as current');
    context.ONLINE=false;
    context._parcoursWeatherRefresh(true);
    assert.match(context.GERANT_PARCOURS_WEATHER.error,/connexion/);
  } finally {
    context.GERANT_PARCOURS_WEATHER=previous.weather;context.fetch=previous.fetch;context.r=previous.render;
    context.ONLINE=previous.online;context.BoanGerantParcours=previous.service;
  }
}

function checkScheduledWeighingContext() {
  const previous={cycle:context.CYCLE,live:context.LIVE,sid:context.SID,screen:context.GERANT_PARCOURS_SCREEN,
    controller:context._parcoursController,service:context.BoanGerantParcours,protocol:context._getSopProtocol,
    offline:context._offlineWrites,today:context.todayISO};
  try {
    context.CYCLE={initialized:true,dateDebut:'2026-10-01',numCycle:1,peseeFreq:30,peseeMethode:'ruban'};
    context.SID={fondateur:'SIM_F'};context.GERANT_PARCOURS_SCREEN=null;context._parcoursController=()=>({});
    context.BoanGerantParcours=gerantParcours;context._offlineWrites=()=>[];context.todayISO=()=> '2026-10-31';
    context._getSopProtocol=()=>[{id:'weight_A',j:2,type:'pesee',label:'Pesée prévue'}];
    context.LIVE={loaded:true,source:'live',beteIds:['SIM01'],incidents:[],deceased:[],
      _parcoursData:{cycle:'2026-10-01#1',pesees:[],schedulePesees:[],health:[],sops:[]}};
    let info=context._parcoursScreenContext('2026-10-03');
    assert.deepEqual(Array.from(info.weighings),['SIM01'],'A protocol weighing appears even before the periodic due date');
    assert.equal(info.sopDue,true,'The first checklist is due immediately');
    const questions=gerantParcours.questionsForDay({},info.animals,info.day,info.weighings,info.protocols,info.sopDue);
    assert.equal(questions.filter(question=>question.key==='weighing').length,1);
    context.LIVE._parcoursData.sops=['03/10/2026'];
    info=context._parcoursScreenContext('2026-10-16');
    assert.equal(info.sopDue,false);
    assert.ok(!gerantParcours.questionsForDay({},info.animals,info.day,info.weighings,info.protocols,info.sopDue).some(q=>q.key.startsWith('facility_')));
    info=context._parcoursScreenContext('2026-10-17');
    assert.equal(info.sopDue,true);
    assert.equal(gerantParcours.questionsForDay({},info.animals,info.day,info.weighings,info.protocols,info.sopDue).filter(q=>q.key.startsWith('facility_')).length,3);
    context.LIVE._parcoursData.sops=null;
    assert.equal(context._parcoursScreenContext('2026-10-17').sopDue,null,'An unavailable SOP source is not treated as a completed check');
    context.LIVE._parcoursData.sops=['03/10/2026'];
    context._getSopProtocol=()=>[{id:'weight_A',j:30,type:'pesee',label:'Pesée prévue'}];
    info=context._parcoursScreenContext('2026-10-31');
    assert.deepEqual(Array.from(info.weighings),['SIM01'],'A periodic and protocol weighing on the same day produce one question');
    const typedRow=['31/10/2026','','SIM01','ESTIMÉE',280,140,160,'','2026-10-01'];
    const readings=context._parcoursWeighingRows([], [typedRow]);
    context.LIVE._parcoursData.schedulePesees=readings;
    context.LIVE._parcoursData.pesees=readings;
    info=context._parcoursScreenContext('2026-10-31');
    assert.deepEqual(Array.from(info.weighings),[],'A saved tape measurement clears both same-day reminders');
    context._getSopProtocol=()=>[{id:'',j:30,type:'pesee',label:'Pesée prévue'}];
    assert.equal(context._parcoursScreenContext('2026-10-31').weighings,null,'Invalid scheduled data cannot silently permit completion');
  } finally {
    context.CYCLE=previous.cycle;context.LIVE=previous.live;context.SID=previous.sid;context.GERANT_PARCOURS_SCREEN=previous.screen;
    context._parcoursController=previous.controller;context.BoanGerantParcours=previous.service;context._getSopProtocol=previous.protocol;
    context._offlineWrites=previous.offline;context.todayISO=previous.today;
  }
}

function checkGerantPreview() {
  const previous={location:context.location,storage:context.localStorage,preview:context._gerantPreview,
    key:context._gerantPreviewKey,render:context.r,service:context.BoanGerantParcours,escape:context._escHtml,ready:context._boanrPreviewStorageReady,document:context.document};
  const saved={};
  let quota=false;
  try {
    context.location={protocol:'https:',search:'?simulation=parcours-gerant'};
    assert.equal(context._gerantPreviewEnabled(),false,'Preview must never activate on a deployed HTTPS application');
    context.location={protocol:'file:',search:'?simulation=parcours-gerant'};
    assert.equal(context._gerantPreviewEnabled(),true);
    context._gerantPreviewKey='boanr_simulation_isolee_parcours_v1';
    context._boanrPreviewStorageReady=true;
    context.localStorage={getItem:key=>Object.prototype.hasOwnProperty.call(saved,key)?saved[key]:null,
      setItem:(key,value)=>{if(quota) throw new Error('quota');saved[key]=value;}};
    context._gerantPreview={step:0,answers:{},emergency:false};
    context.r=()=>{};
    context.document={body:{classList:{toggle:(name,value)=>{saved.appliedTheme=value;}}}};
    context._escHtml=value=>String(value);
    context.BoanGerantParcours=gerantParcours;
    context._gerantPreviewAnswer('headcount','3');
    context._gerantPreviewAnswer('morning','OUI');
    assert.equal(context._gerantPreviewLoad().step,2,'A reload must recover the next unanswered question');
    assert.equal(context._gerantPreviewLoad().answers.morning,'OUI');
    assert.deepEqual(Object.keys(saved),['boanr_simulation_isolee_parcours_v1'],'The preview writes only its isolated storage key');
    assert.ok(context._gerantPreviewPage().includes('aria-label="Passer au thème clair"'));
    context._gerantPreviewToggleTheme();
    assert.equal(context._gerantPreviewLoad().light,true);
    assert.equal(context._gerantPreviewLoad().answers.morning,'OUI','Changing the preview theme preserves answers');
    assert.ok(context._gerantPreviewPage().includes('aria-label="Passer au thème sombre"'));
    context._gerantPreview={step:7,answers:{headcount:'3',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'NON'},emergency:false,light:true};
    assert.ok(context._gerantPreviewPage().includes('+4 points'));
    assert.ok(context._gerantPreviewPage().includes('Points simulés'));
    context._gerantPreview={step:10,answers:{headcount:'3',morning:'OUI',afternoon:'OUI',evening:'OUI',water:'OUI',enclosure:'OUI',incident:'OUI',incidentType:'sante',incidentAnimal:'SIM01',incidentId:'SIM01',incidentSeverity:'2'},emergency:false,light:true};
    assert.ok(context._gerantPreviewPage().includes('gerant-preview-text'));
    assert.equal(context._gerantPreviewTextAnswer('incidentDescription','Bête blessée'),true);
    assert.equal(context._gerantPreview.answers.incidentDescription,'Bête blessée');
    assert.ok(context._gerantPreviewPage().includes('+4 points'),'The fully described incident can complete the local simulation');
    context._gerantPreview.answers.water='NON';
    assert.ok(!context._gerantPreviewPage().includes('+4 points'),'Outstanding work must not earn the simulated reward');
    context._gerantPreview={step:2,answers:{headcount:'3',morning:'OUI'},emergency:false,light:true};
    quota=true;
    context._gerantPreviewAnswer('afternoon','NON');
    assert.equal(context._gerantPreview.step,2,'A failed local save must not advance the preview');
    assert.ok(context._gerantPreview.error);
    assert.ok(context._gerantPreviewPage().includes('Simulation locale'));
    context._boanrPreviewStorageReady=false;
    assert.ok(context._gerantPreviewPage().includes('stockage local non accessible'));
  } finally {
    context.location=previous.location;
    context.localStorage=previous.storage;
    context._gerantPreview=previous.preview;
    context._gerantPreviewKey=previous.key;
    context.r=previous.render;
    context.BoanGerantParcours=previous.service;
    context._escHtml=previous.escape;
    context._boanrPreviewStorageReady=previous.ready;
    context.document=previous.document;
  }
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

async function checkAiContextAndInterface() {
  let fetchCalls=0,request;
  const ai=vm.createContext({
    S:{_aiOpen:true,_aiQuestion:'</textarea><script>test</script>',sessionToken:'SIM'},
    LIVE:{loaded:true,source:'cache',incidents:[{clos:'NON'},{clos:'OUI'}]},
    CYCLE:{dateDebut:'2026-10-01'},
    todayISO:()=> '2026-10-15',isoToFr:context.isoToFr,
    _validCalendarDay:value=>value,fmt:value=>String(value),
    _priceDisplay:value=>String(value),
    _escHtml:context._escHtml,r:()=>{},
    _pendingDeathIdsForHerd:()=>[],_feedActiveHeads:()=>2,_sopActiveBeteIds:()=>['A','B'],
    _hasStockData:()=>true,_feedStockSource:()=>[],
    _feedStockStatus:()=>({items:[{type:'Ripas',kg:0,days:0},{type:'Koray',kg:12.5,days:null}]}),
    _feedPlanForDate:()=>({perHead:{Ripas:1.25}}),
    _commercialMarketSummary:()=>({latest:{day:'2026-10-10',price:1850,kind:'moyen',market:'Marché test'},age:5}),
    _treasuryCycleSnapshot:()=>({value:{sales:0,expenses:20,balance:-20}}),
    _kpiFinalProjection:()=>({daysRemaining:0,gmq:0,currentWeight:300,finalWeight:300}),
    _sopScheduleSummary:()=> '1/2 suivis enregistrés',
    fetch:async(url,options)=>{
      fetchCalls++;request={url,body:JSON.parse(options.body)};
      return {ok:false,json:async()=>({error:'Session <expirée>'})};
    }
  });
  const start=html.indexOf('function _aiSnapshot()');
  const end=html.indexOf('// Partager la réponse IA',start);
  assert.ok(start>=0&&end>start);
  new vm.Script(html.slice(start,end)).runInContext(ai);
  let result=ai.buildAIContext();
  assert.match(result,/indisponibles ou non actualisés/);
  assert.doesNotMatch(result,/1850|300 kg|Ripas|Flux enregistrés/,'Cache data is not supplied as confirmed');
  assert.match(ai.pageAI(),/&lt;\/textarea&gt;&lt;script&gt;test&lt;\/script&gt;/,'Question text is escaped');
  assert.match(ai.pageAI(),/envoyés à Claude/);
  ai.LIVE.source='live';
  result=ai.buildAIContext();
  assert.match(result,/Ripas : 0 kg ; ration actuelle estimée : 2\.5 kg\/j ; couverture : 0 jour/);
  assert.match(result,/Alertes ouvertes : 1/);
  assert.match(result,/Koray : 12\.5 kg ; ration actuelle estimée : 0 kg\/j ; couverture : non calculable/);
  assert.match(result,/GMQ moyen observé 0 g\/j ; poids moyen actuel estimé 300 kg/);
  assert.match(result,/10\/10\/2026 : 1850 FCFA\/kg vif \(prix moyen, Marché test, 5 jour/);
  assert.match(result,/ventes encaissées 0 FCFA ; dépenses 20 FCFA ; différence -20 FCFA/);
  assert.match(result,/1\/2 suivis enregistrés/);
  assert.doesNotMatch(result,/undefined|NaN|A, B/);
  ai._kpiFinalProjection=()=>({daysRemaining:10,gmq:null,currentWeight:null,finalWeight:null});
  assert.match(ai.buildAIContext(),/Projection de poids fiable indisponible/);
  await ai.askAI('  Question test  ');
  assert.equal(fetchCalls,1);
  assert.equal(request.body.messages[0].content,'Question test');
  assert.match(request.body.system,/ne prescris ni traitement ni dose/);
  assert.match(ai.S._aiError,/Session <expirée>/,'String API errors are displayed');
  assert.match(ai.pageAI(),/Session &lt;expirée&gt;/,'API errors are escaped');
  await ai.askAI('   ');
  assert.equal(fetchCalls,1,'Empty questions never trigger a request');
  let resolveFetch;
  ai.fetch=()=>new Promise(resolve=>{resolveFetch=resolve;});
  ai.S._aiOpen=true;
  const pending=ai.askAI('Analyse test');
  assert.equal(ai.S._aiLoading,true);
  ai.closeAI();
  ai.S._aiOpen=true;
  resolveFetch({ok:true,json:async()=>({content:[{text:'Ancienne réponse'}]})});
  await pending;
  assert.equal(ai.S._aiResult,null,'Closing the modal prevents a late response from reopening stale content');
  assert.equal(ai.S._aiLoading,false);
}

function checkCycleAndAccessPresentation() {
  const ui=vm.createContext({
    S:{_pwdMgrOpen:true,_pwdMgrStep:'auth',_pwdMgrError:'<erreur>',_pwdMgrNewLogin:'',_cycleSaveInProgress:false},
    MODAL:{step:1,data:{dateDebut:'2026-10-01',nbBetes:2,betes:[],stockLines:[]}},
    CYCLE:{numCycle:1},PWD_ROLES:[{key:'fondateur',label:'Direction',icon:'🔑'}],
    _escHtml:context._escHtml,todayISO:()=> '2026-10-01',_feedPlanHtml:()=> '<section>PLAN_PREVIEW</section>',r:()=>{},
    _cycleSetupPending:()=>false,setTimeout:()=>{}
  });
  for (const name of ['_cycleRaceEntry','_cycleRaceName','_setCycleRace','_cycleFoirailEntry','_cycleFoirailName','_setCycleFoirail','addBeteModal','pageModal','pagePwdManager']) {
    const start=html.indexOf('function '+name+'(');
    let source='',script;
    for (const line of html.slice(start).split('\n')) {
      source+=line+'\n';
      try {script=new vm.Script(source);break;} catch {}
    }
    assert.ok(script,name+' must parse');
    script.runInContext(ui);
  }
  for(let step=1;step<=4;step++) {
    ui.MODAL.step=step;
    const rendered=ui.pageModal();
    assert.match(rendered,new RegExp('aria-valuenow="'+step+'"'));
    assert.match(rendered,step===4?/onclick="saveCycle\(\)"/:/MODAL\.step\+\+/);
    if(step===1) assert.doesNotMatch(rendered,/PLAN_PREVIEW/,
      'Cycle setup does not show the feed plan configured by the Founder');
  }
  ui.MODAL.data.betes=[];
  ui.MODAL.data.nbBetes=0;
  assert.match(ui.pageModal(),/Aucune bête pour le moment/,'An empty herd explains how to add animals');
  ui.MODAL.data.nbBetes=2;
  ui.MODAL.step=2;
  ui.MODAL.data.capital=0;
  assert.match(ui.pageModal(),/Capital investi \(FCFA\)<\/label><input[^>]*value="0"/,
    'An explicitly entered zero capital must not display a fictitious default');
  ui.MODAL.step=4;
  ui.pageModal();
  assert.equal(ui.MODAL.data.betes[0].poidsEntree,'','Animals cannot inherit a fictitious default weight');
  assert.match(ui.pageModal(),/Les historiques, finances et incidents sont conservés/);
  assert.match(ui.pageModal(),/sauvegarde complète/);
  assert.doesNotMatch(ui.pageModal(),/Fiche_Quotidienne|A5:Z9999/,'The initial warning avoids technical sheet ranges');
  assert.match(ui.pageModal(),/<button disabled onclick="saveCycle\(\)"/,
    'Starting a new cycle requires acknowledging the data changes');
  ui.MODAL.cycleEffectsAccepted=true;
  assert.match(ui.pageModal(),/<button\s+onclick="saveCycle\(\)"/,
    'The founder can start after acknowledging the data changes');
  ui.MODAL.step=1;
  ui.MODAL.data.race='Djakoré';
  assert.match(ui.pageModal(),/<option value="Autre"/,'Cycle setup offers a custom race choice');
  assert.doesNotMatch(ui.pageModal(),/Préciser la race/,
    'The custom race field stays hidden for a predefined race');
  ui.MODAL.data.race='Autre';
  ui.MODAL.data.raceCustom='<Race test>';
  assert.match(ui.pageModal(),/value="&lt;Race test&gt;"/,
    'The custom race field is shown and HTML-escaped');
  ui.MODAL.step=4;
  ui.MODAL.data.betes=[];
  ui.MODAL.data.nbBetes=2;
  ui.pageModal();
  assert.deepEqual(ui.MODAL.data.betes.map(animal=>[animal.race,animal.raceCustom]),
    [['Autre','<Race test>'],['Autre','<Race test>']],
    'Animals generated from a custom cycle race inherit its name');
  ui.addBeteModal(1);
  assert.deepEqual(ui.MODAL.data.betes[2]&&[ui.MODAL.data.betes[2].race,ui.MODAL.data.betes[2].raceCustom],
    ['Autre','<Race test>'],'Additional animals inherit the selected custom race');
  assert.equal(ui._cycleRaceName({race:'Autre',raceCustom:'  Zébu Maure  '}),'Zébu Maure',
    'The cycle stores the trimmed custom race name');
  assert.equal(ui._cycleRaceName({race:'Gobra',raceCustom:'Ignored'}),'Gobra',
    'Predefined races remain unchanged');
  ui.MODAL.data.race='Gobra';
  ui.MODAL.data.raceCustom='stale';
  ui._setCycleRace('Autre');
  assert.equal(ui.MODAL.data.raceCustom,'',
    'Switching from a predefined race does not reuse an old custom label');
  ui.MODAL.data.race='Zébu Maure';
  ui.MODAL.data.raceCustom='';
  ui._setCycleRace('Autre');
  assert.equal(ui.MODAL.data.raceCustom,'Zébu Maure',
    'Switching a legacy custom race to Autre preserves its name');
  ui.MODAL.step=3;
  ui.MODAL.data.foirail='Thiès';
  assert.match(ui.pageModal(),/<option value="Autre"/,'Cycle setup offers a custom market choice');
  assert.doesNotMatch(ui.pageModal(),/Préciser le foirail/);
  ui._setCycleFoirail('Autre');
  ui.MODAL.data.foirailCustom=' <Louga> ';
  assert.match(ui.pageModal(),/value="&lt;Louga&gt;"/,'The custom market field escapes its value');
  ui.MODAL.step=2;
  ui.MODAL.step=3;
  assert.match(ui.pageModal(),/value="&lt;Louga&gt;"/,'The custom market survives step navigation');
  assert.equal(ui._cycleFoirailName(ui.MODAL.data),'<Louga>','The custom market name is trimmed');
  ui.MODAL.data.foirail='Louga';
  assert.match(ui.pageModal(),/value="Louga"/,'An existing custom market is editable');
  ui._setCycleFoirail('Diourbel');
  assert.equal(ui._cycleFoirailName(ui.MODAL.data),'Diourbel');
  assert.doesNotMatch(ui.pageModal(),/Préciser le foirail/,'A predefined market hides the custom field');
  ui._setCycleFoirail('Autre');
  assert.equal(ui.MODAL.data.foirailCustom,'','Switching back does not revive an obsolete name');
  assert.match(ui.pagePwdManager(),/for="pwd-mgr-current-inp"/);
  assert.match(ui.pagePwdManager(),/&lt;erreur&gt;/);
  ui.S._pwdMgrStep='choose';
  assert.match(ui.pagePwdManager(),/pwdMgrSelectRole\('fondateur'\)/);
  ui.S._pwdMgrStep='change';ui.S._pwdMgrRole='fondateur';ui.S._pwdMgrNewLogin='<test>';
  assert.match(ui.pagePwdManager(),/value="&lt;test&gt;"/);
  assert.match(ui.pagePwdManager(),/onclick="pwdMgrApply\(\)"/);
  ui.S._pwdMgrStep='done';ui.S._pwdMgrSuccess='<ok>';
  assert.match(ui.pagePwdManager(),/&lt;ok&gt;/);
}
checkCycleAndAccessPresentation();

async function checkLoginLandingPage() {
  const usersSource=html.match(/var USERS = \{[\s\S]*?\n\};/);
  assert.ok(usersSource,'The application role navigation must be available');
  for (const role of ['fondateur','rga','commerciale','gerant']) {
    const renders=[], timers=[];
    let calendarEntries=0, pushStarts=0;
    const calendar={enter:()=>{calendarEntries++;}};
    const login=vm.createContext({
      S:{lid:'acteur-fictif',lpw:'mot-de-passe-fictif',page:'login'},SID:{},
      window:{BoanCalendar:calendar,BoanPush:{start:()=>{pushStarts++;}}},BoanCalendar:calendar,
      fetch:async()=>({json:async()=>({ok:true,user:{role},sessionToken:'session-fictive',sid:{}})}),
      _ensureNavSchema:()=>{},_restoreNavState:()=>({tab:'dashboard',sub:''}),_saveNavState:()=>{},
      _newTreasuryLedgerState:()=>({}),_flushOfflineWrites:async()=>({}),loadLiveData:async()=>({}),
      loadPrix:()=>{},loadAlimPrix:()=>{},rebuildAlimList:()=>{},_loadTreasuryLedger:()=>{},
      getSaisieSubtabs:()=>[['fiche']],setTimeout:fn=>{timers.push(fn);},
      r:()=>{if(login.S.page==='app') renders.push({tab:login.S.tab,required:login.S._pushRequired});},
      GERANT_PARCOURS_ENABLED:true,_parcoursScreenPage:()=> 'parcours-gérant'
    });
    vm.runInContext(usersSource[0],login);
    for (const name of ['doLogin','_defaultSubForTab','_getSubtabsForTab','_normalizeSubForTab','pageApp']) {
      new vm.Script(context[name].toString()).runInContext(login);
    }
    login.doLogin();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(login.S.page,'app');
    assert.equal(renders[0].tab,role==='gerant'?'dashboard':'calendrier',
      role+' must see the intended first tab even with a saved dashboard');
    assert.notEqual(renders[0].required,true,role+' can access the app without enabling notifications');
    assert.equal(pushStarts,1,role+' checks the push state after login');
    for (const timer of timers) timer();
    assert.equal(calendarEntries,role==='gerant'?0:1,role+' opens the calendar without waiting for notification activation');
    if (role==='gerant') assert.equal(login.pageApp(),'parcours-gérant','The manager keeps the guided screen');
  }
}

checkPersistence().then(checkDeviceSync).then(checkWeighingMethodConfiguration).then(checkMarketObservationLoading).then(checkProtectedSopProjection).then(checkCnaasAcrossCycles).then(checkCnaasCompletionReliability).then(checkResetEntry).then(checkCycleGainArchive).then(checkPendingArchiveBeforeReplacement).then(checkFiche).then(checkIncidentDescriptionRequired).then(checkIncidentDraftRecovery).then(checkFieldBounds).then(checkSopRouting).then(checkSopDashboardBoundary).then(checkDashboardFreshnessMarkers).then(checkDashboardStockKnowledge).then(checkCommercialValidation).then(checkRgaProjectionConfidence).then(checkTreasurySourceConsistency).then(checkTreasuryLedger).then(checkFinancialLock).then(checkCycleResetClearsSubmissions).then(checkArchiveRecovery).then(checkSimulatorDefaults).then(checkInsuranceAndMortality).then(checkManualOffPlanConsumption).then(checkTreasuryProjectionAccuracy).then(checkSidebarIndicators).then(checkFounderSheetsAccess).then(checkSheetsAuthorization).then(checkCycleFicheGridHelper).then(checkSecurityPolicies).then(checkNotificationRoleGuard).then(checkCronQuerySecretRejected).then(checkTokenEndpointRetired).then(checkPasswordHash).then(checkAuthPasswordIntegration).then(checkLoginLandingPage).then(checkSheetsHandlerProjection).then(checkStandaloneDeathScreen).then(checkGerantParcoursQueue).then(checkGerantParcoursController).then(checkParcoursIdempotencyStore).then(checkParcoursSheetWriter).then(checkGerantParcoursAdapter).then(checkGerantParcoursScreen).then(checkGerantRgaContact).then(checkGerantFacilityEmergency).then(checkGerantIncompleteDisplay).then(checkGerantPreviousDraft).then(checkGerantMonitor).then(checkFarmWeather).then(checkParcoursWeather).then(checkScheduledWeighingContext).then(checkGerantPreview).then(checkAiFounderRoleGuard).then(checkAiContextAndInterface).then(checkLivrablesBeteEmptyState).then(checkKpiPdfUsesDashboardStockRows).then(checkGerantKeepsAliments).then(checkSwipeIgnoresHorizontalScroller).then(require('./test-commercial-routing.cjs')).then(() => {
  console.log('PASS: inline script syntax');
  console.log('PASS: GMQ baseline, real intervals, previous cycle, late arrival, losses, zero-day interval');
  console.log('PASS: SOP identity, cycle, reset, active herd and partial completion');
  console.log('PASS: SOP failed/pending/confirmed writes and Sheets round-trip');
  console.log('PASS: protected SOP projection, sequential copies, missing tab and resets');
  console.log('PASS: two-device convergence, canonical empty/zero values, no cache republishing, offline fallback');
  console.log('PASS: weighing-method synchronization and RGA configuration merge');
  console.log('PASS: reset entry, required closure receipt, explicit zero, stale drafts and founder-only access');
  console.log('PASS: daily fiche requires four explicit OUI/NON checks');
  console.log('PASS: feed quantities and weighing date/weight/active-animal bounds');
  console.log('PASS: health bounds, SOP completeness and selected weekly summary validation');
  console.log('PASS: SOP checklist routes to health/weighing only after successful submission');
  console.log('PASS: dashboard SOP status matches the daily submission boundary');
  console.log('PASS: dashboard and sidebar reminders use the newest shared/local date');
  console.log('PASS: dashboard distinguishes unknown stock from confirmed zero');
  console.log('PASS: commercial market/feed prices and animal sales reject invalid values and dates');
  console.log('PASS: RGA projection confidence cannot be green when projected margin is non-positive');
  console.log('PASS: treasury expense calculations preserve ledger source and reconciliation rules');
  console.log('PASS: treasury reversals, strict savings history and distributed financial write locks');
  console.log('PASS: new cycle clears fiche/bilan/SOP markers and forms before Config_App sync');
  console.log('PASS: simulator defaults use entry weight + GMQ, ration cost and health budget');
  console.log('PASS: CNAAS premium, mortality risk net of indemnity and break-even price');
  console.log('PASS: off-plan feed manual consumption; arrivals restricted to the Founder');
    console.log('PASS: treasury projection reconciles mortality, actual health, manual feed and sales');
  console.log('PASS: Founder Sheets allowlist and RGA/Commerciale Contacts/CNAAS write permissions');
  console.log('PASS: Sheets role read scopes, clear/batch restrictions and sensitive data projections');
  console.log('PASS: allowlisted CORS origins, header-only cron secret and verified idempotent sale notifications');
  console.log('PASS: browser-facing Google token endpoint retired');
  console.log('PASS: new password overrides use scrypt; legacy Base64 overrides remain verifiable');
  console.log('PASS: typed balance/tape validation, same-type gains, isolated writes and offline sheet bootstrap');
  console.log('PASS: gerant preview isolation, offline queue, journal conflicts, schedule and scoring');
  console.log('PASS: open CNAAS tasks survive cycle changes; old weighing responses cannot restore prior-cycle UI');
  console.log('PASS: auth handler accepts a valid scrypt override and rejects an invalid password');
  console.log('PASS: Sheets read handler applies the commercial health-data projection');
  console.log('PASS: AI proxy is Founder-only and blocks provider calls from other roles');
  console.log('PASS: AI context reliability, privacy, rendering, errors and stale response handling');
  console.log('PASS: Livrables Bêtes shows an empty live herd without demo IDs and keeps the pre-load fallback');
  console.log('PASS: KPI PDF stock rows use the same Dashboard stock summary data');
  console.log('PASS: Gerant retains the Aliments tab for inventory and off-plan feed');
  console.log('PASS: tab swipes ignore horizontal table scrollers and still work elsewhere');
  console.log('PASS: sidebar weighing and stock indicators at schedule boundaries');
  console.log('PASS: immediate sidebar navigation and cached Dakar date formatting');
  console.log('PASS: dashboard stock summary shows inventory, estimated consumption and daily ration');
}).catch(error => { console.error(error); process.exitCode = 1; });