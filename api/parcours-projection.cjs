'use strict';

const parcours=require('../services/gerant-parcours.js');
const cycleSales=require('../services/cycle-sales.js');

function parseEntry(entry) {
  if (!Array.isArray(entry)||entry.length!==5||entry[3]!=='termine') return [];
  var cycle=String(entry[1]||'');
  var cycleStart=cycle.split('#')[0];
  var payload;
  try { payload=JSON.parse(entry[4]); } catch (error) { throw new Error('Données du formulaire invalides'); }
  if (!payload||!payload.answers||typeof payload.answers!=='object') throw new Error('Réponses du formulaire manquantes');
  var answers=payload.answers, day=entry[2], projected=[];
  projected.push({sheet:'Fiche_Quotidienne',range:'Fiche_Quotidienne!A:G',key:day,values:parcours.dailyFicheRow(day,answers)});
  if (parcours.scheduledChecks(day).weekly) {
    projected.push({sheet:'Hebdomadaire',range:'Hebdomadaire!A:H',key:'Semaine '+parcours.cycleWeekNumber(cycleStart,day),
      values:parcours.weeklyFicheRow(day,answers,cycleStart)});
  }
  if (parcours.scheduledChecks(day,payload.sopDue).facilities) {
    var sopRow=parcours.sopChecklistRow(day,answers);
    projected.push({sheet:'SOP_Check',range:'SOP_Check!A:D',key:sopRow[0],values:sopRow});
  }
  var incident=parcours.incidentFicheRow(day,answers);
  if (incident) projected.push({sheet:'Incidents',range:'Incidents!A:G',key:JSON.stringify([incident[0],incident[1],incident[2]]),values:incident});
  return projected;
}

function parsePendingDeathEntry(entry) {
  var payload;
  try { payload=JSON.parse(entry[4]); } catch (error) { throw new Error('Données du formulaire invalides'); }
  var answers=payload&&payload.answers;
  if (!answers||typeof answers!=='object'||Array.isArray(answers)
    || answers.incident!=='OUI'||answers.incidentType!=='deces'
    || typeof answers.incidentId!=='string'||!answers.incidentId.trim()
    || typeof answers.incidentDescription!=='string'||!answers.incidentDescription.trim()) return [];
  var incident=parcours.incidentFicheRow(entry[2],answers);
  return incident?[{sheet:'Incidents',range:'Incidents!A:G',key:JSON.stringify([incident[0],incident[1],incident[2]]),values:incident}]:[];
}

function normalizedDay(value) {
  var text=String(value||'').trim(),match=/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(text);
  if (match) text=match[3]+'-'+('0'+match[2]).slice(-2)+'-'+('0'+match[1]).slice(-2);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  var date=new Date(text+'T00:00:00Z');
  return isFinite(date.getTime())&&date.toISOString().slice(0,10)===text?text:'';
}

function noHerdExemptRanges(options) {
  options=options||{};
  var cycleStart=normalizedDay(options.cycleStart),end=normalizedDay(options.endDay),config=options.cycleRow||[];
  if (!cycleStart||!end||end<cycleStart) throw new RangeError('Période d’exemption invalide');
  var animals=[];
  try {
    var registry=JSON.parse(config[13]||'[]');
    if (Array.isArray(registry)) registry.forEach(function(animal){
      var id=String(animal&&animal.id||'').trim();if(id&&animals.indexOf(id)<0)animals.push(id);
    });
  } catch (error) { throw new RangeError('Registre du cycle illisible'); }
  var count=Math.max(0,parseInt(config[1],10)||animals.length),
    incidents=cycleSales.scopeIncidents((options.incidentRows||[]).filter(function(row){
      return row&&row.some(function(value){return value!==''&&value!==null&&value!==undefined;});
    }),cycleStart,config[18]||1,end),
    health=cycleSales.scopeHealth((options.healthRows||[]).filter(function(row){
      return row&&row.some(function(value){return value!==''&&value!==null&&value!==undefined;});
    }),cycleStart,config[18]||1,end),
    sales=cycleSales.scope(options.saleRows||[],cycleStart,config[18]||1,end);
  function addId(id) {id=String(id||'').trim();if(id&&animals.indexOf(id)<0)animals.push(id);}
  function relevantIncident(row) {
    if (!row||String(row[2]||'').trim().toLowerCase()!=='décès à confirmer') return null;
    var id=String(row[1]||'').trim(),start=normalizedDay(row[0]);if(!id||!start||start>end)return null;
    var action=String(row[5]||''),decisionText=/\b(\d{2}\/\d{2}\/\d{4})\b/.exec(action)||/\b(\d{4}-\d{2}-\d{2})\b/.exec(action);
    var decision=decisionText?normalizedDay(decisionText[1]):'';
    var closed=String(row[6]||'').trim().toUpperCase()==='OUI';
    if (start<cycleStart) {
      if (closed&&(!/non confirmé/i.test(action)||decision&&decision<=cycleStart)) return null;
      start=cycleStart;
    }
    return {id:id,start:start,action:action,decision:decision,closed:closed};
  }
  incidents.forEach(function(row){var incident=relevantIncident(row);if(incident)addId(incident.id);});
  health.forEach(function(row){
    if(!row||String(row[6]||'').trim().toUpperCase()!=='OUI') return;
    var day=normalizedDay(row[0]);
    if(day&&day>=cycleStart&&day<=end) addId(row[1]);
  });
  sales.forEach(function(row){
    var day=normalizedDay(row&&row[0]);
    if(day&&day>=cycleStart&&day<=end)addId(row[1]);
  });
  for (var index=1;animals.length<count;index++) addId('B'+('0'+index).slice(-2));
  if (!animals.length) return [];
  var deaths={},sold={},pending={};
  health.forEach(function(row){
    if (!row||String(row[6]||'').trim().toUpperCase()!=='OUI') return;
    var id=String(row[1]||'').trim(),day=normalizedDay(row[0]);if(id&&day&&day>=cycleStart)deaths[id]=!deaths[id]||day<deaths[id]?day:deaths[id];
  });
  sales.forEach(function(row){
    var id=String(row&&row[1]||'').trim(),day=normalizedDay(row&&row[0]);if(id&&day&&day>=cycleStart)sold[id]=!sold[id]||day<sold[id]?day:sold[id];
  });
  incidents.forEach(function(row){
    var incident=relevantIncident(row);if(!incident)return;
    var id=incident.id,start=incident.start,action=incident.action,decision=incident.decision,closed=incident.closed;
    if (/décès confirmé/i.test(action)) {
      if (!deaths[id]) deaths[id]=decision||start;
    } else if (!closed||/non confirmé/i.test(action)) {
      (pending[id]=pending[id]||[]).push({start:start,reactivated:/non confirmé/i.test(action)?decision||end:''});
    }
  });
  var ranges=[],rangeStart='';
  for (var date=new Date(cycleStart+'T00:00:00Z');date.toISOString().slice(0,10)<=end;date.setUTCDate(date.getUTCDate()+1)) {
    var day=date.toISOString().slice(0,10);
    var active=animals.some(function(id){
      if (deaths[id]&&deaths[id]<=day) return false;
      if (sold[id]&&sold[id]<=day) return false;
      var pendingRows=pending[id]||[];
      if (pendingRows.some(function(item){return item.start<=day&&(!item.reactivated||day<item.reactivated);})) return false;
      return true;
    });
    if (!active&&!rangeStart) rangeStart=day;
    if (active&&rangeStart) {
      var previous=new Date(date.getTime());previous.setUTCDate(previous.getUTCDate()-1);
      ranges.push({start:rangeStart,end:previous.toISOString().slice(0,10)});rangeStart='';
    }
  }
  if (rangeStart) ranges.push({start:rangeStart,end:end});
  return ranges;
}

function expectedCycleTotal(entry, journalRows, scoreStartDay) {
  if (!Array.isArray(entry)||entry.length!==5||entry[3]!=='termine') throw new TypeError('Événement de score invalide');
  var cycle=String(entry[1]||''),cycleStart=cycle.split('#')[0];
  var payload;
  try {payload=JSON.parse(entry[4]);} catch (error) {throw new Error('Données de score invalides');}
  var journal=parcours.readJournal((Array.isArray(journalRows)?journalRows:[]).concat([entry]));
  var start=cycleStart;
  scoreStartDay=typeof scoreStartDay==='string'?scoreStartDay:parcours.scoreActivationDay;
  if (scoreStartDay>start) start=scoreStartDay;
  return parcours.scoreThrough({cycle:cycle,startDay:start,endDay:entry[2],journal:journal,
    exemptRanges:payload&&payload.reward&&payload.reward.scoreExemptRanges||[]}).points;
}

module.exports={parseEntry:parseEntry,parsePendingDeathEntry:parsePendingDeathEntry,expectedCycleTotal:expectedCycleTotal,
  scoreActivationDay:parcours.scoreActivationDay,noHerdExemptRanges:noHerdExemptRanges,normalizeSheetDay:normalizedDay};