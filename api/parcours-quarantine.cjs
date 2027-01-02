'use strict';

const {createHmac}=require('node:crypto');
const parcours=require('../services/gerant-parcours.js');
const SHEET='Quarantaine_Parcours';
const LIMIT=1000;
const PAGE_SIZE=20;

function validate(record, allowedSids) {
  if (!record || typeof record!=='object' || Array.isArray(record)
    || !['parcours','conflit','decision','correction','deces','ecriture'].includes(record.kind)
    || typeof record.id!=='string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(record.id)
    || typeof record.cycle!=='string' || record.cycle.length>32
    || !record.payload || typeof record.payload!=='object'
    || JSON.stringify(record.payload).length>(['decision','correction'].includes(record.kind)?26000:12000)) return false;
  const payload=record.payload;
  if (record.kind==='correction') {
    if (Array.isArray(payload) || payload.id!==record.id || payload.cycle!==record.cycle
      || typeof payload.decisionId!=='string' || record.id!=='correction_'+payload.decisionId) return false;
    return validate({kind:'decision',id:payload.decisionId,cycle:record.cycle,payload:{
      id:payload.decisionId,cycle:record.cycle,day:payload.day,choix:'copie',
      publiee:payload.publiee,copie:payload.copie
    }},allowedSids);
  }
  if (record.kind==='decision') {
    if (Array.isArray(payload) || payload.id!==record.id || payload.cycle!==record.cycle
      || !['publiee','copie'].includes(payload.choix) || typeof payload.day!=='string'
      || !Array.isArray(payload.publiee) || !Array.isArray(payload.copie)
      || payload.publiee[1]!==record.cycle || payload.copie[1]!==record.cycle
      || payload.publiee[2]!==payload.day || payload.copie[2]!==payload.day
      || !/^decision_[a-zA-Z0-9_-]{1,140}$/.test(record.id)
      || JSON.stringify(payload.publiee)===JSON.stringify(payload.copie)) return false;
    try { parcours.readJournal([payload.publiee]); parcours.readJournal([payload.copie]); return true; }
    catch (error) { return false; }
  }
  if (record.kind==='parcours' || record.kind==='conflit') {
    const valid=Array.isArray(payload) && payload.length===5 && payload[0]===record.id && payload[1]===record.cycle
      && typeof payload[2]==='string' && ['brouillon','termine','incertain'].includes(payload[3])
      && typeof payload[4]==='string';
    if (!valid || record.kind==='parcours') return valid;
    try { parcours.readJournal([payload]); return true; } catch (error) { return false; }
  }
  if (Array.isArray(payload) || payload.id!==record.id) return false;
  if (record.kind==='deces') return payload.cycle===record.cycle;
  return String(payload.cycle||'')===record.cycle && !!payload.sid && allowedSids.includes(String(payload.sid))
    && typeof payload.range==='string' && payload.range.length<=100 && Array.isArray(payload.vals);
}

function sheetUrl(sid, range) {
  return 'https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)+'/values/'+SHEET+'!'+range;
}

async function exists(options) {
  const response=await options.fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(options.sid)
    +'?fields=sheets.properties(sheetId,title)',{headers:options.headers});
  const data=await response.json();
  if (!response.ok || !data || data.error || !Array.isArray(data.sheets) || !data.sheets.length
    || data.sheets.some(function(sheet){return !sheet || !sheet.properties || typeof sheet.properties.title!=='string' || !sheet.properties.title;})) {
    throw new Error('Lecture des onglets impossible');
  }
  return data.sheets.some(function(sheet){return sheet && sheet.properties && sheet.properties.title===SHEET;});
}

async function read(options, range, columns, maximum) {
  const response=await options.fetch(sheetUrl(options.sid,range)+'?valueRenderOption=UNFORMATTED_VALUE',{headers:options.headers});
  const data=await response.json();
  if (!response.ok || !data || data.error || typeof data.range!=='string'
    || data.range.replace(/^'([^']+)'!/,'$1!')!==SHEET+'!'+range
    || (data.majorDimension!==undefined && data.majorDimension!=='ROWS')
    || (data.values!==undefined && (!Array.isArray(data.values) || data.values.length>maximum
      || data.values.some(function(row){return !Array.isArray(row)||row.length>columns
        || row.some(function(cell){return typeof cell!=='string';});})))) {
    throw new Error('Lecture de la quarantaine invalide');
  }
  return data.values||[];
}

async function list(options, offset) {
  if (!Number.isInteger(offset) || offset<0 || offset>=LIMIT || offset%PAGE_SIZE!==0) {
    return {ok:false,status:400,error:'Page de quarantaine invalide'};
  }
  try {
    if (!await exists(options)) return {ok:true,records:[],nextOffset:null};
    const end=Math.min(LIMIT,offset+PAGE_SIZE);
    const rows=await read(options,'A'+(offset+1)+':D'+end,4,end-offset);
    const records=rows.filter(function(row){return row.length>0;}).map(function(row){
      if (row.length!==4 || !row[0] || !row[1] || !row[3]) throw new Error('Ligne de quarantaine invalide');
      const payload=JSON.parse(row[3]);
      const payloadId=Array.isArray(payload)?payload[0]:payload&&payload.id;
      if (!['parcours','conflit','decision','correction','deces','ecriture'].includes(row[1]) || row[0]!==row[1]+':'+payloadId) throw new Error('Identité de quarantaine invalide');
      return {id:row[0],kind:row[1],cycle:row[2],payload:payload};
    });
    return {ok:true,records:records,nextOffset:rows.length===PAGE_SIZE&&end<LIMIT?end:null};
  } catch (error) {
    return {ok:false,status:502,error:'Quarantaine impossible à lire; réessayez'};
  }
}

function sameJournalRow(row, event) {
  if (!Array.isArray(row) || !event) return false;
  if (Array.isArray(event)) return JSON.stringify(row)===JSON.stringify(event);
  try {
    return row[0]===event.id && row[1]===event.cycle && row[2]===event.day && row[3]===event.status
      && JSON.stringify(JSON.parse(row[4]))===JSON.stringify(event.payload);
  } catch (error) { return false; }
}

async function verifyDecision(options, record, journalRows) {
  if (!validate(record,[]) || record.kind!=='decision') throw new Error('Décision invalide');
  const choice=record.payload, journal=parcours.readJournal(journalRows);
  const current=journal.days[record.cycle+'|'+choice.day];
  if (!sameJournalRow(choice.publiee,current)) throw new Error('La fiche publiée a changé. Actualisez avant de choisir.');
  if (choice.choix==='copie' && choice.publiee[3]==='brouillon') {
    const data=JSON.parse(choice.copie[4]);
    if (!data.answers || typeof data.answers!=='object' || Array.isArray(data.answers)) {
      throw new Error('Les réponses de la copie sont illisibles; vérification manuelle nécessaire');
    }
    const related=await findDayDecisions(options,record.cycle,choice.day);
    if (!related.ok) throw new Error(related.error);
    const copies=related.decisions.map(function(item){return item.copie;});
    const local=copies.filter(function(row,index){
      return !journalRows.some(function(shared){return sameJournalRow(row,shared);})
        && copies.findIndex(function(other){return sameJournalRow(row,other);})===index;
    });
    const merged=parcours.readJournal(journalRows.concat(local));
    const applicable=parcours.verifiedConflictChoices(journal,merged,related.decisions,local);
    if (applicable.some(function(item){return item.choix==='copie' && !sameJournalRow(item.copie,choice.copie);})) {
      throw new Error('Une autre copie est déjà choisie pour ce brouillon; gardez la fiche publiée ou contactez la direction');
    }
  }
  if (journal.conflicts.some(function(conflict){return sameJournalRow(choice.copie,conflict.row);})) return;
  if (!await exists(options)) throw new Error('Copie du téléphone introuvable.');
  const rows=await read(options,'A1:D'+LIMIT,4,LIMIT);
  const found=rows.filter(function(row){return row[0]==='conflit:'+choice.copie[0];});
  if (found.length!==1 || found[0][1]!=='conflit' || found[0][2]!==record.cycle) throw new Error('Copie du téléphone introuvable.');
  let copy;
  try { copy=JSON.parse(found[0][3]); } catch (error) { throw new Error('Copie du téléphone illisible.'); }
  if (!sameJournalRow(choice.copie,copy)) throw new Error('La copie a changé. Actualisez avant de choisir.');
  const direct=parcours.readJournal(journalRows.concat([copy]));
  if (direct.conflicts.some(function(conflict){return sameJournalRow(copy,conflict.row);})) return;
  const related=await findDayDecisions(options,record.cycle,choice.day);
  if (!related.ok) throw new Error(related.error);
  const candidates=related.decisions.map(function(item){return item.copie;}).concat([copy]);
  const local=candidates.filter(function(row,index){
    return !journalRows.some(function(shared){return sameJournalRow(row,shared);})
      && candidates.findIndex(function(other){return sameJournalRow(row,other);})===index;
  });
  const merged=parcours.readJournal(journalRows.concat(local));
  const prior=parcours.verifiedConflictChoices(journal,merged,related.decisions,local).filter(function(item){
    return sameJournalRow(item.copie,copy);
  })[0];
  if (prior && (prior.choix!==choice.choix || !sameJournalRow(prior.publiee,choice.publiee))) {
    throw new Error('Cette copie a déjà une décision applicable; vérification nécessaire');
  }
  const other=related.decisions.filter(function(item){return !sameJournalRow(item.copie,copy);});
  const verified=parcours.verifiedConflictChoices(journal,merged,other.concat([choice]),local);
  if (!verified.some(function(item){return item.id===choice.id;})) {
    throw new Error('Ce brouillon ne correspond pas à un conflit lié à une décision vérifiée');
  }
}

function validDecisionLookup(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length>20) return false;
  try {
    return rows.every(function(row){
      if (!Array.isArray(row) || row.length!==5 || typeof row[4]!=='string' || row[4].length>12000) return false;
      parcours.readJournal([row]);
      return true;
    });
  } catch (error) { return false; }
}

async function readDecisions(options, matches) {
  try {
    if (!options.store || typeof options.store.get!=='function') throw new Error('Protection indisponible');
    const lockKey='boanr:quarantine:'+encodeURIComponent(options.sid);
    if (await options.store.get(lockKey)) throw new Error('Écriture en cours ou incertaine');
    if (!await exists(options)) {
      if (await options.store.get(lockKey)) throw new Error('Écriture en cours ou incertaine');
      return {ok:true,decisions:[]};
    }
    const rows=await read(options,'A1:D'+LIMIT,4,LIMIT), decisions=[];
    rows.filter(function(row){return row[1]==='decision';}).forEach(function(row){
      const payload=JSON.parse(row[3]);
      const record={kind:row[1],id:payload.id,cycle:row[2],payload:payload};
      if (row.length!==4 || row[0]!=='decision:'+record.id || !validate(record,[])) throw new Error('Décision illisible');
      if (matches(payload)) {
        if (decisions.some(function(item){
          return JSON.stringify(item.copie)===JSON.stringify(payload.copie)
            && JSON.stringify(item.publiee)===JSON.stringify(payload.publiee);
        })) {
          throw new Error('Décisions multiples');
        }
        delete payload.correctionManuelle;
        decisions.push(payload);
      }
    });
    decisions.forEach(function(decision){
      const key='correction:correction_'+decision.id;
      const found=rows.filter(function(row){return row[0]===key;});
      if (found.length>1) throw new Error('Corrections multiples');
      if (!found.length) return;
      const row=found[0], payload=JSON.parse(row[3]);
      const correction={kind:row[1],id:payload.id,cycle:row[2],payload:payload};
      if (row.length!==4 || !validate(correction,[]) || correction.kind!=='correction'
        || decision.choix!=='copie' || payload.decisionId!==decision.id || payload.cycle!==decision.cycle
        || payload.day!==decision.day || JSON.stringify(payload.publiee)!==JSON.stringify(decision.publiee)
        || JSON.stringify(payload.copie)!==JSON.stringify(decision.copie)) throw new Error('Correction illisible');
      decision.correctionManuelle=true;
    });
    if (await options.store.get(lockKey)) throw new Error('Écriture en cours ou incertaine');
    return {ok:true,decisions:decisions};
  } catch (error) {
    return {ok:false,status:502,error:'Décisions impossibles à vérifier; la fiche reste bloquée'};
  }
}

async function findDecisions(options, copies) {
  if (!validDecisionLookup(copies)) return {ok:false,status:400,error:'Copies à vérifier invalides'};
  return readDecisions(options,function(payload){
    return copies.some(function(copy){return JSON.stringify(payload.copie)===JSON.stringify(copy);});
  });
}

async function findDayDecisions(options, cycle, day) {
  return readDecisions(options,function(payload){return payload.cycle===cycle&&payload.day===day;});
}

async function verifyCorrection(options, record, journalRows) {
  if (!validate(record,[]) || record.kind!=='correction') throw new Error('Confirmation invalide');
  const confirmation=record.payload;
  if (confirmation.publiee[3]==='brouillon') {
    const data=JSON.parse(confirmation.copie[4]);
    if (!data.answers || typeof data.answers!=='object' || Array.isArray(data.answers)) {
      throw new Error('Les réponses de la copie sont illisibles; vérification manuelle nécessaire');
    }
    const existing=await findManualCorrections(options,confirmation.cycle,confirmation.day);
    if (existing.some(function(item){return item.id!==confirmation.decisionId && item.publiee[3]==='brouillon';})) {
      throw new Error('Une autre copie a déjà été choisie pour ce brouillon; vérification manuelle nécessaire');
    }
  }
  const result=await findDayDecisions(options,confirmation.cycle,confirmation.day);
  if (!result.ok) throw new Error(result.error);
  const decision=result.decisions.filter(function(item){return item.id===confirmation.decisionId;})[0];
  if (!decision || decision.choix!=='copie' || decision.cycle!==confirmation.cycle || decision.day!==confirmation.day
    || JSON.stringify(decision.publiee)!==JSON.stringify(confirmation.publiee)
    || JSON.stringify(decision.copie)!==JSON.stringify(confirmation.copie)) {
    throw new Error('Décision introuvable ou modifiée; actualisez avant de confirmer');
  }
  const shared=parcours.readJournal(journalRows);
  const candidates=result.decisions.map(function(item){return item.copie;});
  const local=candidates.filter(function(row,index){
    return !journalRows.some(function(item){return sameJournalRow(row,item);})
      && candidates.findIndex(function(item){return sameJournalRow(row,item);})===index;
  });
  const merged=parcours.readJournal(journalRows.concat(local));
  if (!parcours.verifiedConflictChoices(shared,merged,result.decisions,local).some(function(item){return item.id===decision.id;})) {
    throw new Error('Les versions ont changé; comparez-les à nouveau');
  }
}

async function findManualCorrections(options, cycle, day) {
  if (!options.store || typeof options.store.get!=='function') throw new Error('Protection indisponible');
  const lockKey='boanr:quarantine:'+encodeURIComponent(options.sid);
  if (await options.store.get(lockKey)) throw new Error('Écriture en cours ou incertaine');
  const available=await exists(options);
  const rows=available?await read(options,'A1:D'+LIMIT,4,LIMIT):[];
  const found=[];
  rows.filter(function(row){return row[1]==='correction'&&row[2]===cycle;}).forEach(function(row){
    const payload=JSON.parse(row[3]);
    const correction={kind:row[1],id:payload.id,cycle:row[2],payload:payload};
    if (row.length!==4 || row[0]!=='correction:'+correction.id || !validate(correction,[])) throw new Error('Correction illisible');
    if (payload.day!==day) return;
    const matching=rows.filter(function(item){return item[0]==='decision:'+payload.decisionId;});
    if (matching.length!==1) throw new Error('Décision de correction introuvable');
    const selected=JSON.parse(matching[0][3]);
    if (matching[0][1]!=='decision' || matching[0][2]!==cycle
      || !validate({kind:'decision',id:selected.id,cycle:cycle,payload:selected},[])
      || selected.choix!=='copie' || selected.day!==day
      || JSON.stringify(selected.publiee)!==JSON.stringify(payload.publiee)
      || JSON.stringify(selected.copie)!==JSON.stringify(payload.copie)) throw new Error('Décision de correction incohérente');
    if (found.some(function(item){return item.id===selected.id;})) throw new Error('Corrections multiples');
    found.push(selected);
  });
  if (await options.store.get(lockKey)) throw new Error('Écriture en cours ou incertaine');
  return found;
}

async function recoverReview(options, record) {
  if (!validate(record,[]) || !['decision','correction'].includes(record.kind) || !options.store
    || typeof options.store.get!=='function' || typeof options.store.release!=='function'
    || typeof options.fingerprintKey!=='string' || options.fingerprintKey.length<32) {
    return {ok:false,status:503,error:'Confirmation impossible à vérifier'};
  }
  try {
    const key='boanr:quarantine:'+encodeURIComponent(options.sid);
    const raw=await options.store.get(key);
    if (!raw) return null;
    const pending=JSON.parse(raw);
    const fingerprint=createHmac('sha256',options.fingerprintKey).update(JSON.stringify([record.cycle,record.payload])).digest('hex');
    if (pending.eventId!==record.kind+':'+record.id || pending.row!==fingerprint
      || !Number.isInteger(pending.target) || pending.target<1 || pending.target>LIMIT) {
      throw new Error('Écriture en cours ou incertaine');
    }
    const range='A'+pending.target+':D'+pending.target;
    const saved=await read(options,range,4,1);
    const expected=[record.kind+':'+record.id,record.kind,record.cycle,JSON.stringify(record.payload)];
    if (saved.length!==1 || JSON.stringify(saved[0])!==JSON.stringify(expected)
      || !await options.store.release(key,raw)) throw new Error('Confirmation incertaine');
    return {ok:true,confirmed:true,duplicate:true};
  } catch (error) {
    return {ok:false,status:409,error:'Confirmation en attente de vérification; protection conservée'};
  }
}

async function verifyReviewedAppend(options, journalRows, event, copies) {
  if (!Array.isArray(copies) || copies.length>LIMIT || copies.some(function(copy){
    return !validDecisionLookup([copy]) || copy[1]!==event[1] || copy[2]!==event[2];
  })) throw new Error('Versions à vérifier invalides');
  const shared=parcours.readJournal(journalRows);
  const relevant=shared.conflicts.filter(function(conflict){
    return conflict.row[1]===event[1] && conflict.row[2]===event[2];
  }).map(function(conflict){return conflict.row;});
  if (relevant.length+copies.length>LIMIT) throw new Error('Trop de conflits; vérification manuelle nécessaire');
  const candidates=copies.concat(relevant).filter(function(row,index,all){
    return all.findIndex(function(other){return JSON.stringify(other)===JSON.stringify(row);})===index;
  });
  const marker=JSON.parse(event[4])._review;
  const duplicate=journalRows.some(function(row){return JSON.stringify(row)===JSON.stringify(event);});
  if (!candidates.length) {
    if (marker && !duplicate) throw new Error('Décisions de suivi manquantes');
    return shared;
  }
  const decisions=[];
  for (let index=0;index<candidates.length;index+=20) {
    const result=await findDecisions(options,candidates.slice(index,index+20));
    if (!result.ok) throw new Error(result.error);
    decisions.push.apply(decisions,result.decisions);
  }
  const local=copies.filter(function(copy){
    return !journalRows.some(function(row){return JSON.stringify(row)===JSON.stringify(copy);});
  });
  const merged=parcours.readJournal(journalRows.concat(local));
  const approved=parcours.verifiedConflictChoices(shared,merged,decisions,local)
    .filter(parcours.isReleasedConflictChoice);
  if (candidates.some(function(copy){
    return !approved.some(function(choice){return JSON.stringify(choice.copie)===JSON.stringify(copy);});
  })) throw new Error('La décision ou la fiche a changé; vérifiez à nouveau le conflit');
  if (!duplicate) {
    const current=shared.days[event[1]+'|'+event[2]];
    const ids=approved.map(function(choice){return choice.id;}).sort();
    if (!current || !marker || marker.parent!==current.id || !Array.isArray(marker.decisions)
      || JSON.stringify(marker.decisions.slice().sort())!==JSON.stringify(ids)) {
      throw new Error('La fiche a changé; actualisez avant de continuer');
    }
  }
  return shared;
}

async function save(options, record) {
  const store=options.store;
  if (!store || typeof store.reserve!=='function' || typeof store.replace!=='function' || typeof store.release!=='function'
    || typeof options.fingerprintKey!=='string' || options.fingerprintKey.length<32) {
    return {ok:false,status:503,error:'Protection indisponible; aucune copie en quarantaine'};
  }
  const lockKey='boanr:quarantine:'+encodeURIComponent(options.sid);
  const fingerprint=createHmac('sha256',options.fingerprintKey).update(JSON.stringify([record.cycle,record.payload])).digest('hex');
  const lockRecord={status:'pending',eventId:record.kind+':'+record.id,row:fingerprint};
  let reservation;
  try {
    reservation=await store.reserve(lockKey,lockRecord,0);
  } catch (error) {
    return {ok:false,status:503,error:'Protection indisponible; aucune copie en quarantaine'};
  }
  if (reservation && reservation.state==='pending') {
    try {
      const pending=JSON.parse(reservation.value);
      if (Number.isInteger(pending.target) && pending.target>=1 && pending.target<=LIMIT) {
        const row=[lockRecord.eventId,record.kind,record.cycle,JSON.stringify(record.payload)];
        const range='A'+pending.target+':D'+pending.target;
        const saved=await read(options,range,4,1);
        if (saved.length===1 && JSON.stringify(saved[0])===JSON.stringify(row)
          && await store.release(lockKey,reservation.value)) return {ok:true,confirmed:true,duplicate:true};
      }
    } catch (error) {
      return {ok:false,status:409,error:'Copie impossible à vérifier; protection conservée pour la direction'};
    }
    return {ok:false,status:409,error:'Copie en quarantaine à vérifier par la direction; protection conservée'};
  }
  if (!reservation || reservation.state!=='reserved') {
    return {ok:false,status:409,error:'Quarantaine occupée ou à vérifier par la direction'};
  }
  let uncertain=false,result;
  try {
    if (!await exists(options)) {
      uncertain=true;
      const response=await options.fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(options.sid)+':batchUpdate',{
        method:'POST',headers:options.headers,body:JSON.stringify({requests:[{addSheet:{properties:{title:SHEET}}}]})
      });
      const data=await response.json();
      if (!response.ok || !data || data.error || !Array.isArray(data.replies)
        || !data.replies[0] || !data.replies[0].addSheet
        || !data.replies[0].addSheet.properties || data.replies[0].addSheet.properties.title!==SHEET) {
        throw new Error('Création non confirmée');
      }
      uncertain=false;
    }
    if (record.kind==='decision') {
      const existingRows=await read(options,'A1:D'+LIMIT,4,LIMIT);
      const matching=existingRows.filter(function(row){return row[1]==='decision';}).map(function(row){
        const payload=JSON.parse(row[3]), prior={kind:row[1],id:payload.id,cycle:row[2],payload:payload};
        if (row.length!==4 || row[0]!=='decision:'+prior.id || !validate(prior,[])) throw new Error('Décision illisible');
        return prior;
      }).filter(function(prior){return JSON.stringify(prior.payload.copie)===JSON.stringify(record.payload.copie);});
      const current=record.payload;
      const samePair=matching.filter(function(prior){
        return JSON.stringify(prior.payload.publiee)===JSON.stringify(current.publiee);
      });
      if (samePair.length>1) throw new Error('Décisions multiples');
      if (samePair.length===1) {
        const prior=samePair[0].payload;
        result=prior.choix===current.choix && JSON.stringify(prior.publiee)===JSON.stringify(current.publiee)
          ? {ok:true,confirmed:true,duplicate:true}
          : {ok:false,status:409,error:'Cette copie a déjà une décision différente; vérification nécessaire'};
      } else if (matching.length) {
        if (!Array.isArray(options.journalRows)) throw new Error('Journal non vérifié');
        const shared=parcours.readJournal(options.journalRows);
        const present=options.journalRows.some(function(row){return JSON.stringify(row)===JSON.stringify(current.copie);});
        const combined=parcours.readJournal(options.journalRows.concat(present?[]:[current.copie]));
        if (matching.some(function(prior){
          return parcours.verifiedConflictChoices(shared,combined,[prior.payload]).length>0;
        })) {
          result={ok:false,status:409,error:'Cette copie a déjà une décision applicable; vérification nécessaire'};
        }
      }
    }
    const ids=result?[]:await read(options,'A1:A'+LIMIT,1,LIMIT);
    const key=record.kind+':'+record.id;
    const matches=[];
    ids.forEach(function(row,index){if (row[0]===key) matches.push(index);});
    if (matches.length>1) throw new Error('Copies multiples');
    let index=matches.length?matches[0]:-1;
    if (index<0) {
      for (let i=0;i<LIMIT;i++) {
        if (!ids[i] || !ids[i][0]) {index=i;break;}
      }
    }
    if (!result && index<0) result={ok:false,status:409,error:'Quarantaine pleine; contactez la direction'};
    else if (!result) {
      const row=[key,record.kind,record.cycle,JSON.stringify(record.payload)];
      const range='A'+(index+1)+':D'+(index+1);
      if (matches.length) {
        const existing=await read(options,range,4,1);
        result=existing.length===1 && JSON.stringify(existing[0])===JSON.stringify(row)
          ? {ok:true,confirmed:true,duplicate:true}
          : {ok:false,status:409,error:'Copie différente en quarantaine; vérification nécessaire'};
      } else {
        const target=await read(options,range,4,1);
        if (target.length && target[0].some(function(value){return value!=='';})) {
          result={ok:false,status:409,error:'Ligne de quarantaine occupée; vérification nécessaire'};
        } else {
          uncertain=true;
          const checkpoint=await store.replace(lockKey,reservation.value,Object.assign({},lockRecord,{target:index+1}));
          if (!checkpoint) throw new Error('Protection non confirmée');
          reservation.value=checkpoint;
          uncertain=true;
          const response=await options.fetch(sheetUrl(options.sid,range)+'?valueInputOption=RAW',{
            method:'PUT',headers:options.headers,body:JSON.stringify({values:[row]})
          });
          const data=await response.json();
          if (!response.ok || !data || data.error || data.updatedRows!==1) throw new Error('Écriture non confirmée');
          const saved=await read(options,range,4,1);
          if (saved.length!==1 || JSON.stringify(saved[0])!==JSON.stringify(row)) throw new Error('Copie non confirmée');
          uncertain=false;
          result={ok:true,confirmed:true};
        }
      }
    }
  } catch (error) {
    result={ok:false,status:uncertain?409:502,error:uncertain
      ? 'Copie en quarantaine à vérifier par la direction; protection conservée'
      : 'Copie en quarantaine impossible; saisie conservée sur le téléphone'};
  }
  if (uncertain) return result;
  try {
    if (!await store.release(lockKey,reservation.value)) throw new Error('Libération non confirmée');
  } catch (error) {
    return {ok:false,status:503,error:'Protection de quarantaine à vérifier par la direction'};
  }
  return result;
}

module.exports={validate:validate,list:list,save:save,verifyDecision:verifyDecision,verifyCorrection:verifyCorrection,recoverReview:recoverReview,
  findManualCorrections:findManualCorrections,validDecisionLookup:validDecisionLookup,findDecisions:findDecisions,
  verifyReviewedAppend:verifyReviewedAppend};
