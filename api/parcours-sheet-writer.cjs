'use strict';

const BOUNDS={
  Fiche_Quotidienne:{start:4,end:500,lastColumn:'G'},
  Hebdomadaire:{start:4,end:200,lastColumn:'H'},
  SOP_Check:{start:4,end:200,lastColumn:'H'},
  Incidents:{start:5,end:200,lastColumn:'G'}
};

function sameRow(left,right) {
  for (var index=0;index<right.length;index++) {
    var a=left[index],b=right[index];
    if ((a===null||a===undefined||a==='')&&(b===null||b===undefined||b==='')) continue;
    if (String(a)!==String(b)) return false;
  }
  return true;
}

function sameIdentity(sheet,left,right) {
  if (sheet==='Incidents') return String(left[0]||'')===String(right[0]||'')
    && String(left[1]||'')===String(right[1]||'') && String(left[2]||'')===String(right[2]||'');
  return String(left[0]||'')===String(right[0]||'');
}

function encodeRange(sheet, range) {
  return encodeURIComponent(sheet)+range.slice(sheet.length);
}

async function writeProjections(options) {
  options=options||{};
  var sid=options.sid,cycle=options.cycle,projections=options.projections||[];
  var fetcher=options.fetch,idempotency=options.idempotency,authorize=options.authorize,headers=options.headers||{};
  if (!sid||!cycle||typeof fetcher!=='function'||typeof authorize!=='function') {
    return {ok:false,status:503,error:'Projection des fiches indisponible'};
  }
  for (var index=0;index<projections.length;index++) {
    var projection=projections[index],bounds=projection&&BOUNDS[projection.sheet];
    if (!bounds||!Array.isArray(projection.values)||!projection.values.length) return {ok:false,status:400,error:'Projection de fiche invalide'};
    var rowRange=projection.sheet+'!A'+bounds.start+':'+bounds.lastColumn+bounds.start;
    var allowed=authorize(rowRange,projection.values);
    if (!allowed||!allowed.ok) return {ok:false,status:403,error:allowed&&allowed.err||'Projection non autorisée'};
    var reservationKey='boanr:parcours:projection:'+sid+':'+cycle+':'+encodeURIComponent(projection.sheet)+':'+encodeURIComponent(projection.key);
    var record={status:'pending',row:JSON.stringify(projection.values)};
    var reservation={state:'reserved'},recovering=false;
    if (idempotency) {
      try { reservation=await idempotency.reserve(reservationKey,record,0); }
      catch (error) { return {ok:false,status:503,error:'Verrou des fiches indisponible'}; }
    }
    if (reservation.state==='complete') continue;
    if (reservation.state==='conflict') return {ok:false,status:409,error:'Cette fiche est déjà en cours de transfert; vérification requise'};
    recovering=reservation.state==='pending';
    if (reservation.state!=='reserved'&&!recovering) return {ok:false,status:409,error:'Cette fiche est déjà en cours de transfert; vérification requise'};

    var readRange=projection.sheet+'!A'+bounds.start+':'+bounds.lastColumn+bounds.end;
    var readUrl='https://sheets.googleapis.com/v4/spreadsheets/'+sid+'/values/'+encodeRange(projection.sheet,readRange)
      +'?valueRenderOption=UNFORMATTED_VALUE';
    var readResponse,readData;
    try {
      readResponse=await fetcher(readUrl,{headers:headers});
      readData=await readResponse.json();
    } catch (error) { return {ok:false,status:502,error:'Lecture de la fiche existante impossible'}; }
    if (!readResponse.ok||!readData||readData.error) return {ok:false,status:502,error:'Lecture de la fiche existante impossible'};
    var rows=Array.isArray(readData.values)?readData.values:[];
    var existingIndex=-1;
    for (var rowIndex=0;rowIndex<rows.length;rowIndex++) {
      if (sameIdentity(projection.sheet,rows[rowIndex],projection.values)) { existingIndex=rowIndex; break; }
    }
    if (existingIndex>=0) {
      var existing=rows[existingIndex];
      var closedIncident=projection.sheet==='Incidents' && String(existing[6]||'').trim().toUpperCase()==='OUI'
        && projection.values[6]==='NON' && sameRow(existing,projection.values.slice(0,5));
      if (!sameRow(existing,projection.values) && !closedIncident) return {ok:false,status:409,error:'Une fiche différente existe déjà pour cette date'};
      try { if (idempotency) {
        if (!await idempotency.complete(reservationKey,reservation.value,record)) return {ok:false,status:503,error:'Confirmation de fiche à vérifier'};
      } } catch (error) { return {ok:false,status:503,error:'Confirmation de fiche à vérifier'}; }
      continue;
    }
    if (recovering) return {ok:false,status:503,error:'Transfert précédent à vérifier; aucune nouvelle ligne ajoutée'};
    if (rows.length>=bounds.end-bounds.start+1) return {ok:false,status:409,error:'Tableau '+projection.sheet+' complet; aucune nouvelle ligne ajoutée'};

    var appendRange=projection.sheet+'!A:'+bounds.lastColumn;
    var appendUrl='https://sheets.googleapis.com/v4/spreadsheets/'+sid+'/values/'+encodeRange(projection.sheet,appendRange)
      +':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS';
    var appendResponse,appendData;
    try {
      appendResponse=await fetcher(appendUrl,{method:'POST',headers:headers,body:JSON.stringify({values:[projection.values]})});
      appendData=await appendResponse.json();
    } catch (error) { return {ok:false,status:502,error:'Envoi de la fiche à vérifier'}; }
    if (!appendResponse.ok||!appendData||appendData.error||!appendData.updates||appendData.updates.updatedRows!==1) {
      return {ok:false,status:502,error:'Envoi de la fiche à vérifier'};
    }
    try { if (idempotency) {
      if (!await idempotency.complete(reservationKey,reservation.value,record)) return {ok:false,status:503,error:'Confirmation de fiche à vérifier'};
    } } catch (error) { return {ok:false,status:503,error:'Confirmation de fiche à vérifier'}; }
  }
  return {ok:true};
}

module.exports={writeProjections:writeProjections};