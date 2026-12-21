'use strict';

const {createHmac}=require('node:crypto');
const SHEET='Quarantaine_Parcours';
const LIMIT=1000;
const PAGE_SIZE=20;

function validate(record, allowedSids) {
  if (!record || typeof record!=='object' || Array.isArray(record)
    || !['parcours','deces','ecriture'].includes(record.kind)
    || typeof record.id!=='string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(record.id)
    || typeof record.cycle!=='string' || record.cycle.length>32
    || !record.payload || typeof record.payload!=='object'
    || JSON.stringify(record.payload).length>12000) return false;
  const payload=record.payload;
  if (record.kind==='parcours') {
    return Array.isArray(payload) && payload.length===5 && payload[0]===record.id && payload[1]===record.cycle
      && typeof payload[2]==='string' && ['brouillon','termine','incertain'].includes(payload[3])
      && typeof payload[4]==='string';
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
      if (!['parcours','deces','ecriture'].includes(row[1]) || row[0]!==row[1]+':'+payloadId) throw new Error('Identité de quarantaine invalide');
      return {id:row[0],kind:row[1],cycle:row[2],payload:payload};
    });
    return {ok:true,records:records,nextOffset:rows.length===PAGE_SIZE&&end<LIMIT?end:null};
  } catch (error) {
    return {ok:false,status:502,error:'Quarantaine impossible à lire; réessayez'};
  }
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
    const ids=await read(options,'A1:A'+LIMIT,1,LIMIT);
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
    if (index<0) result={ok:false,status:409,error:'Quarantaine pleine; contactez la direction'};
    else {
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

module.exports={validate:validate,list:list,save:save};
