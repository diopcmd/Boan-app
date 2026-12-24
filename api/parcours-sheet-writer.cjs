'use strict';

const {normalizeSheetDay}=require('./parcours-projection.cjs');
const cycleSales=require('../services/cycle-sales.js');

const BOUNDS={
  Fiche_Quotidienne:{start:5,end:9999,lastColumn:'G'},
  Hebdomadaire:{start:4,end:200,lastColumn:'H'},
  SOP_Check:{start:4,end:200,lastColumn:'D'},
  Stock_Nourriture:{start:5,end:500,lastColumn:'G'},
  Incidents:{start:5,end:200,lastColumn:'G',storageColumn:'H'}
};

function sameRow(left,right,sheet) {
  for (var index=0;index<right.length;index++) {
    var a=left[index],b=right[index];
    if ((a===null||a===undefined||a==='')&&(b===null||b===undefined||b==='')) continue;
    if (index===0 && sheet!=='Hebdomadaire' && normalizeSheetDay(a) && normalizeSheetDay(a)===normalizeSheetDay(b)) continue;
    if (String(a)!==String(b)) return false;
  }
  return true;
}

function sameIdentity(sheet,left,right) {
  var samePeriod=sheet==='Hebdomadaire' ? String(left[0]||'')===String(right[0]||'')
    : !!normalizeSheetDay(left[0]) && normalizeSheetDay(left[0])===normalizeSheetDay(right[0]);
  if (sheet==='Incidents') return samePeriod
    && String(left[1]||'')===String(right[1]||'') && String(left[2]||'')===String(right[2]||'');
  if (sheet==='Stock_Nourriture') return samePeriod && left[1]===right[1] && left[6]===right[6];
  return samePeriod;
}

function weeklyAlert(stock,incident) {
  var hasStock=stock!==null&&stock!==undefined&&String(stock).trim()!=='';
  var weeks=Number(stock);
  if (incident==='OUI'||(hasStock&&isFinite(weeks)&&weeks>=0&&weeks<2)) return 'APPELER DIRECTION';
  if (!hasStock||!isFinite(weeks)||weeks<0) return 'STOCK INCONNU — INVENTAIRE À SAISIR';
  return weeks<4?'PRÉPARER LE RÉAPPROVISIONNEMENT':'SEMAINE OK';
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
    var incident=projection.sheet==='Incidents',storageColumn=bounds.storageColumn||bounds.lastColumn;
    var storedValues=incident?projection.values.concat([cycle]):projection.values;
    if (incident) {
      try {cycleSales.parseIdentity(cycle);} catch (error) {
        return {ok:false,status:409,error:'Cycle de l’incident invalide'};
      }
      if (typeof options.prepareIncidentStorage!=='function') return {ok:false,status:503,error:'Protection des incidents indisponible'};
      var prepared=await options.prepareIncidentStorage(sid);
      if (!prepared||!prepared.ok) return prepared||{ok:false,status:503,error:'Colonne de cycle des incidents indisponible'};
    }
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

    var readRange=projection.sheet+'!A'+bounds.start+':'+storageColumn+bounds.end;
    var readUrl='https://sheets.googleapis.com/v4/spreadsheets/'+sid+'/values/'+encodeRange(projection.sheet,readRange)
      +'?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING';
    var readResponse,readData;
    try {
      readResponse=await fetcher(readUrl,{headers:headers});
      readData=await readResponse.json();
    } catch (error) { return {ok:false,status:502,error:'Lecture de la fiche existante impossible'}; }
    if (!readResponse.ok||!readData||readData.error) return {ok:false,status:502,error:'Lecture de la fiche existante impossible'};
    if ((readData.majorDimension!==undefined&&readData.majorDimension!=='ROWS')
      ||(readData.values===undefined&&(typeof readData.range!=='string'
        ||readData.range.replace(/^'([^']+)'!/,'$1!')!==readRange))
      ||(readData.values!==undefined&&(!Array.isArray(readData.values)
        ||readData.values.length>bounds.end-bounds.start+1
        ||readData.values.some(function(row){return !Array.isArray(row)||row.length>storageColumn.charCodeAt(0)-64
          ||row.some(function(cell){return cell!==null&&['string','number','boolean'].indexOf(typeof cell)<0;});})))) {
      return {ok:false,status:502,error:'Lecture de la fiche existante invalide; projection refusée'};
    }
    var rows=readData.values||[];
    var deathReport=projection.sheet==='Incidents'
      &&String(projection.values[2]||'').trim().toLowerCase()==='décès à confirmer';
    var existingIndex=-1,identityCount=0;
    for (var rowIndex=0;rowIndex<rows.length;rowIndex++) {
      if (sameIdentity(projection.sheet,rows[rowIndex],projection.values)) {
        if (incident&&!rows[rowIndex][7]) return {ok:false,status:409,error:'Incident existant sans cycle confirmé; vérification nécessaire'};
        if (incident&&rows[rowIndex][7]!==cycle) continue;
        existingIndex=rowIndex;
        identityCount++;
        if (!deathReport&&['Fiche_Quotidienne','Hebdomadaire','Stock_Nourriture'].indexOf(projection.sheet)<0) break;
      }
    }
    if (identityCount>1 && (deathReport||['Fiche_Quotidienne','Hebdomadaire','Stock_Nourriture'].indexOf(projection.sheet)>=0)) {
      return {ok:false,status:409,error:'Plusieurs fiches existent pour cette période; vérification requise'};
    }
    if (existingIndex>=0) {
      var existing=rows[existingIndex];
      var closedIncident=projection.sheet==='Incidents' && String(existing[6]||'').trim().toUpperCase()==='OUI'
        && projection.values[6]==='NON' && sameRow(existing,projection.values.slice(0,5),projection.sheet);
      var weeklyMerge=projection.sheet==='Hebdomadaire'&&options.mergeWeeklyFiche===true;
      var weeklyValues=weeklyMerge?projection.values.slice():null;
      if (weeklyMerge) {
        weeklyValues[3]=existing[3];
        weeklyValues[6]=weeklyAlert(existing[3],weeklyValues[4]);
      }
      if (!sameRow(existing,weeklyValues||storedValues,projection.sheet) && !closedIncident) {
        if (weeklyMerge) {
          var weeklyRow=bounds.start+existingIndex;
          var weeklyRange=projection.sheet+'!A'+weeklyRow+':H'+weeklyRow;
          var weeklyAllowed=authorize(weeklyRange,projection.values,'write');
          if (!weeklyAllowed||!weeklyAllowed.ok) return {ok:false,status:403,error:weeklyAllowed&&weeklyAllowed.err||'Mise à jour hebdomadaire non autorisée'};
          var weeklyUrl='https://sheets.googleapis.com/v4/spreadsheets/'+sid+'/values:batchUpdate';
          var weeklyData=[
            {range:projection.sheet+'!B'+weeklyRow+':C'+weeklyRow,values:[[weeklyValues[1],weeklyValues[2]]]},
            {range:projection.sheet+'!E'+weeklyRow+':H'+weeklyRow,values:[[weeklyValues[4],weeklyValues[5],weeklyValues[6],weeklyValues[7]]]}
          ];
          var weeklyResponse,weeklyResult;
          try {
            weeklyResponse=await fetcher(weeklyUrl,{method:'POST',headers:headers,body:JSON.stringify({valueInputOption:'RAW',data:weeklyData})});
            weeklyResult=await weeklyResponse.json();
          } catch (error) { return {ok:false,status:502,error:'Mise à jour hebdomadaire à vérifier'}; }
          if (!weeklyResponse.ok||!weeklyResult||weeklyResult.error||!Array.isArray(weeklyResult.responses)
            ||weeklyResult.responses.length!==2||weeklyResult.responses.some(function(item){return !item||item.updatedRows!==1;})) {
            return {ok:false,status:502,error:'Mise à jour hebdomadaire à vérifier'};
          }
        } else {
          if (projection.sheet!=='Fiche_Quotidienne' || options.replaceDailyFiche!==true) {
            return {ok:false,status:409,error:'Une fiche différente existe déjà pour cette date'};
          }
          var targetRow=bounds.start+existingIndex;
          var targetRange=projection.sheet+'!A'+targetRow+':'+bounds.lastColumn+targetRow;
          var writeAllowed=authorize(targetRange,projection.values,'write');
          if (!writeAllowed||!writeAllowed.ok) return {ok:false,status:403,error:writeAllowed&&writeAllowed.err||'Remplacement non autorisé'};
          var writeUrl='https://sheets.googleapis.com/v4/spreadsheets/'+sid+'/values/'+encodeRange(projection.sheet,targetRange)
            +'?valueInputOption=RAW';
          var writeResponse,writeData;
          try {
            writeResponse=await fetcher(writeUrl,{method:'PUT',headers:headers,body:JSON.stringify({values:[projection.values]})});
            writeData=await writeResponse.json();
          } catch (error) { return {ok:false,status:502,error:'Remplacement de la fiche à vérifier'}; }
          if (!writeResponse.ok||!writeData||writeData.error||writeData.updatedRows!==1) {
            return {ok:false,status:502,error:'Remplacement de la fiche à vérifier'};
          }
        }
      }
      try { if (idempotency) {
        if (!await idempotency.complete(reservationKey,reservation.value,record)) return {ok:false,status:503,error:'Confirmation de fiche à vérifier'};
      } } catch (error) { return {ok:false,status:503,error:'Confirmation de fiche à vérifier'}; }
      continue;
    }
    if (recovering) return {ok:false,status:503,error:'Transfert précédent à vérifier; aucune nouvelle ligne ajoutée'};
    var freeIndex=-1;
    for (var candidate=0;candidate<=bounds.end-bounds.start;candidate++) {
      if (!rows[candidate] || !rows[candidate].some(function(value){return value!==''&&value!==null&&value!==undefined;})) {
        freeIndex=candidate;
        break;
      }
    }
    if (freeIndex<0) return {ok:false,status:409,error:'Tableau '+projection.sheet+' complet; aucune nouvelle ligne ajoutée'};
    var newRow=bounds.start+freeIndex;
    var newRange=projection.sheet+'!A'+newRow+':'+storageColumn+newRow;
    var newAllowed=authorize(projection.sheet+'!A'+newRow+':'+bounds.lastColumn+newRow,projection.values,'write');
    if (!newAllowed||!newAllowed.ok) return {ok:false,status:403,error:newAllowed&&newAllowed.err||'Écriture de fiche non autorisée'};
    var newUrl='https://sheets.googleapis.com/v4/spreadsheets/'+sid+'/values/'+encodeRange(projection.sheet,newRange)
      +'?valueInputOption=RAW';
    var newResponse,newData;
    try {
      newResponse=await fetcher(newUrl,{method:'PUT',headers:headers,body:JSON.stringify({values:[storedValues]})});
      newData=await newResponse.json();
    } catch (error) { return {ok:false,status:502,error:'Envoi de la fiche à vérifier'}; }
    if (!newResponse.ok||!newData||newData.error||newData.updatedRows!==1) {
      return {ok:false,status:502,error:'Envoi de la fiche à vérifier'};
    }
    try { if (idempotency) {
      if (!await idempotency.complete(reservationKey,reservation.value,record)) return {ok:false,status:503,error:'Confirmation de fiche à vérifier'};
    } } catch (error) { return {ok:false,status:503,error:'Confirmation de fiche à vérifier'}; }
  }
  return {ok:true};
}

module.exports={writeProjections:writeProjections};