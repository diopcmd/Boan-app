'use strict';

const {createHmac,randomUUID}=require('node:crypto');

const TABLES={
  Fiche_Quotidienne:{start:5,end:9999,lastColumn:'G',cycleScoped:true},
  SOP_Check:{start:4,end:200,lastColumn:'D',cycleScoped:true},
  Stock_Nourriture:{start:5,end:500,lastColumn:'G',cycleScoped:true},
  Incidents:{start:5,end:200,lastColumn:'G',cycleScoped:true},
  Pesees:{start:4,end:200,lastColumn:'I',cycleScoped:true},
  Pesees_Suivi:{start:4,end:500,lastColumn:'I',cycleScoped:true},
  Sante_Mortalite:{start:5,end:200,lastColumn:'K',cycleScoped:true},
  Hebdomadaire:{start:4,end:200,lastColumn:'H',cycleScoped:true},
  KPI_Mensuels:{start:4,end:50,lastColumn:'K',cycleScoped:true},
  KPI_Hebdo:{start:4,end:50,lastColumn:'J',cycleScoped:true},
  Ventes_CNAAS:{start:4,end:500,lastColumn:'I',dynamicCapacity:true},
  Contacts_Refs:{start:4,end:500,lastColumn:'N'},
  Suivi_Marche:{start:4,end:200,lastColumn:'E',dynamicCapacity:true},
  Historique_Cycles:{start:2,end:200,lastColumn:'AC'}
};

function parseRange(range) {
  const match=/^([A-Za-z_]+)!A:([A-Z]+)$/.exec(String(range||''));
  const table=match&&TABLES[match[1]];
  return table&&match[2]===table.lastColumn?{sheet:match[1],table:table}:null;
}

function columnNumber(name) {
  return String(name||'').split('').reduce(function(total,letter){
    return total*26+letter.charCodeAt(0)-64;
  },0);
}

function emptyRow(row) {
  return !row||!row.some(function(value){return value!==''&&value!==null&&value!==undefined;});
}

function sameRow(row,values,width) {
  if (!Array.isArray(row)) return false;
  for (let index=0;index<width;index++) {
    const expected=values[index],actual=row[index];
    if (expected===''||expected===null||expected===undefined) {
      if (actual!==''&&actual!==null&&actual!==undefined) return false;
    } else if (String(actual)!==String(expected)) return false;
  }
  return true;
}

function validRows(rows,table,end) {
  return Array.isArray(rows)&&rows.length<=end-table.start+1
    &&rows.every(function(row){
      return Array.isArray(row)&&row.length<=columnNumber(table.lastColumn)
        &&row.every(function(value){return value===null||['string','number','boolean'].indexOf(typeof value)>=0;});
    });
}

async function append(options,input) {
  const parsed=parseRange(input&&input.range),table=parsed&&parsed.table;
  if (!options||!options.store||typeof options.store.reserve!=='function'
    ||typeof options.store.replace!=='function'||typeof options.store.complete!=='function'
    ||typeof options.store.release!=='function'||typeof options.readRows!=='function'
    ||typeof options.readRow!=='function'||typeof options.writeRow!=='function'
    ||typeof options.authorize!=='function'
    ||(table&&table.dynamicCapacity&&(typeof options.readCapacity!=='function'||typeof options.growCapacity!=='function'))
    ||typeof options.fingerprintKey!=='string'||options.fingerprintKey.length<32
    ||!parsed||!input||typeof input.sid!=='string'||!input.sid
    ||typeof input.operationId!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(input.operationId)
    ||!Array.isArray(input.values)||!input.values.length||input.values.length>columnNumber(table.lastColumn)
    ||input.values.some(function(value){return Array.isArray(value)
      ||(value!==null&&['string','number','boolean'].indexOf(typeof value)<0);})) {
    return {ok:false,status:400,error:'Ajout de ligne invalide'};
  }
  const start=table.start;
  if (input.targetLine!==undefined&&input.targetLine!==null
    &&(!Number.isSafeInteger(input.targetLine)||input.targetLine<start
      ||(!table.dynamicCapacity&&input.targetLine>table.end))) {
    return {ok:false,status:400,error:'Ligne réservée invalide'};
  }
  const rowFingerprint=createHmac('sha256',options.fingerprintKey)
    .update(JSON.stringify([parsed.sheet,input.values])).digest('hex');
  const operationKey='boanr:table-row:event:'+encodeURIComponent(input.sid)+':'+encodeURIComponent(parsed.sheet)
    +':'+encodeURIComponent(input.operationId);
  const tableLockKey='boanr:table-row:lease:'+encodeURIComponent(input.sid)+':'+encodeURIComponent(parsed.sheet);
  const requested={status:'pending',eventId:input.operationId,row:rowFingerprint};
  let lease,operation,keepOperation=false;
  try {
    lease=await options.store.reserve(tableLockKey,{status:'pending',eventId:'table:'+randomUUID(),row:parsed.sheet},120);
    if (!lease||lease.state!=='reserved') return {ok:false,status:409,retryable:true,error:'Une écriture concurrente est en cours; réessaie'};
    const operationReservation=await options.store.reserve(operationKey,requested,0);
    if (!operationReservation||operationReservation.state==='conflict') {
      return {ok:false,status:409,requiresReview:true,error:'Identifiant de saisie réutilisé avec un contenu différent'};
    }
    operation=operationReservation;
    let record;
    try {record=JSON.parse(operation.value);}
    catch (error) {return {ok:false,status:409,error:'Reprise de saisie à vérifier'};}
    if (record.targetLine!==undefined&&input.targetLine!==undefined&&record.targetLine!==input.targetLine) {
      return {ok:false,status:409,requiresReview:true,error:'La ligne réservée a changé; vérification nécessaire'};
    }
    let targetLine=record.targetLine||input.targetLine||null;
    if (operation.state==='complete') {
      keepOperation=true;
      if (!targetLine) return {ok:false,status:409,error:'Ligne d’une saisie confirmée introuvable'};
      const completedRow=await options.readRow(input.sid,parsed.sheet,targetLine,table.lastColumn);
      if (!Array.isArray(completedRow)) throw new Error('Lecture de ligne invalide');
      return sameRow(completedRow,input.values,columnNumber(table.lastColumn))
        ? {ok:true,duplicate:true,row:targetLine}
        : {ok:false,status:409,requiresReview:true,error:'Ligne d’une saisie confirmée modifiée; vérification nécessaire'};
    }

    if (!targetLine) {
      let end=table.end,capacity;
      if (table.dynamicCapacity) {
        capacity=await options.readCapacity(input.sid);
        end=capacity&&capacity.rowCount;
        if (!Number.isSafeInteger(end)||end<1) throw new Error('Capacité du tableau invalide');
      }
      let rows=end>=start?await options.readRows(input.sid,parsed.sheet,start,end,table.lastColumn):[];
      if (!validRows(rows,table,Math.max(end,start-1))) throw new Error('Lecture du tableau invalide');
      let freeIndex=-1;
      for (let index=0;index<end-start+1;index++) {
        if (emptyRow(rows[index])) {freeIndex=index;break;}
      }
      if (freeIndex<0&&table.dynamicCapacity) {
        const grown=await options.growCapacity(input.sid,capacity);
        const newEnd=grown&&grown.rowCount;
        if (!Number.isSafeInteger(newEnd)||newEnd<=end||newEnd<start) throw new Error('Agrandissement du tableau non confirmé');
        rows=await options.readRows(input.sid,parsed.sheet,start,newEnd,table.lastColumn);
        if (!validRows(rows,table,newEnd)) throw new Error('Lecture du tableau invalide');
        end=newEnd;
        for (let index=0;index<end-start+1;index++) {
          if (emptyRow(rows[index])) {freeIndex=index;break;}
        }
      }
      if (freeIndex<0) return {ok:false,status:409,error:'Tableau complet; aucune ligne ajoutée'};
      targetLine=start+freeIndex;
      const nextRecord=Object.assign({},record,{targetLine:targetLine});
      const checkpoint=await options.store.replace(operationKey,operation.value,nextRecord);
      if (!checkpoint) return {ok:false,status:503,error:'Réservation de ligne à vérifier; aucune nouvelle ligne ajoutée'};
      operation={state:'pending',value:checkpoint};
      record=nextRecord;
    }
    if (record.targetLine!==targetLine) {
      const nextRecord=Object.assign({},record,{targetLine:targetLine});
      const checkpoint=await options.store.replace(operationKey,operation.value,nextRecord);
      if (!checkpoint) return {ok:false,status:503,error:'Réservation de ligne à vérifier; aucune nouvelle ligne ajoutée'};
      operation={state:'pending',value:checkpoint};
      record=nextRecord;
    }
    keepOperation=true;

    let current=await options.readRow(input.sid,parsed.sheet,targetLine,table.lastColumn);
    if (!Array.isArray(current)) throw new Error('Lecture de ligne invalide');
    const targetRange=parsed.sheet+'!A'+targetLine+':'+table.lastColumn+targetLine;
    const authorization=await options.authorize(targetRange,input.values);
    if (!authorization||!authorization.ok) {
      return {ok:false,status:authorization&&authorization.status||403,error:authorization&&authorization.error||'Écriture non autorisée'};
    }
    if (sameRow(current,input.values,columnNumber(table.lastColumn))) {
      const confirmed=await options.store.complete(operationKey,operation.value,record);
      if (!confirmed) return {ok:false,status:503,error:'Confirmation de ligne à vérifier'};
      return {ok:true,duplicate:true,row:targetLine};
    }
    if (!emptyRow(current)) {
      return {ok:false,status:409,requiresReview:true,error:'La ligne réservée est occupée par une autre saisie; vérification nécessaire'};
    }

    await options.writeRow(input.sid,parsed.sheet,targetLine,table.lastColumn,input.values);
    current=await options.readRow(input.sid,parsed.sheet,targetLine,table.lastColumn);
    if (!Array.isArray(current)||!sameRow(current,input.values,columnNumber(table.lastColumn))) {
      return {ok:false,status:502,error:'Écriture de ligne non confirmée; réessaie sans changer la saisie'};
    }
    const confirmed=await options.store.complete(operationKey,operation.value,record);
    if (!confirmed) return {ok:false,status:503,error:'Ligne écrite mais confirmation à vérifier'};
    return {ok:true,duplicate:false,row:targetLine};
  } catch (error) {
    return {ok:false,status:error&&error.missingSheet?404:502,missingSheet:!!(error&&error.missingSheet),
      error:keepOperation
        ? 'Écriture en cours de vérification; réessaie sans changer la saisie'
        : 'Écriture non transmise; réessaie'};
  } finally {
    if (lease&&lease.state==='reserved') {
      try {await options.store.release(tableLockKey,lease.value);}
      catch (error) {console.error('[table-row] libération du verrou impossible',error);}
    }
    if (operation&&!keepOperation) {
      try {await options.store.release(operationKey,operation.value);}
      catch (error) {console.error('[table-row] libération de la réservation impossible',error);}
    }
  }
}

module.exports={TABLES:TABLES,parseRange:parseRange,columnNumber:columnNumber,append:append};
