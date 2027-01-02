// api/sheets.js — Vercel Serverless Function
// Proxy Google Sheets : lit et écrit via la SA sécurisée côté serveur

import { createSign, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import { isAllowedOrigin } from './_security.js';
import projectionModule from './parcours-projection.cjs';
import sheetWriterModule from './parcours-sheet-writer.cjs';
import commercialHistory from './commercial-history.cjs';
import cycleSales from '../services/cycle-sales.js';
import treasuryLedger from '../services/treasury-ledger.js';
import idempotencyModule from './parcours-idempotency.cjs';
import financialLockModule from './financial-lock.cjs';
import quarantineModule from './parcours-quarantine.cjs';
import deathReportModule from './parcours-death-report.cjs';
import tableRowWriteModule from './table-row-write.cjs';
import sopProtocolDefault from '../services/sop-protocol.js';

const {parseEntry:parseParcoursEntry,parsePendingDeathEntry:parsePendingDeathEntry}=projectionModule;
const {writeProjections:writeParcoursProjections}=sheetWriterModule;
const {createIdempotencyStore}=idempotencyModule;
const {runLocked}=financialLockModule;

function isMissingParcoursJournal(responseData, range) {
  const message=responseData&&responseData.error&&responseData.error.message;
  return range==='Parcours_Gerant!A1:E50000'&&typeof message==='string'
    && /Unable to parse range:\s*'?Parcours_Gerant'?!/i.test(message);
}

function internalSheetReadError(kind, status) {
  const error=new Error('Lecture interne impossible');
  error.readKind=kind;
  if (Number.isInteger(status) && status>=100 && status<=599) error.httpStatus=status;
  return error;
}

async function readInternalSheetRows(sid, range, headers) {
  const parts=String(range||'').split('!');
  if (parts.length!==2) throw new Error('Plage interne invalide');
  const encoded=encodeURIComponent(parts[0])+'!'+parts[1];
  let response;
  try {
    response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encoded}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,{headers:headers});
  } catch (error) { throw internalSheetReadError('network'); }
  if (!response.ok) throw internalSheetReadError('http',response.status);
  let result;
  try { result=await response.json(); }
  catch (error) { throw internalSheetReadError('invalid_response'); }
  if (!result||result.error
    ||(range==='Ventes_Betes!L1:L3'&&(!/^'?Ventes_Betes'?!L1:L3$/.test(String(result.range||''))
      ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')))
    ||(result.values===undefined&&(typeof result.range!=='string'||!result.range))
    ||(result.values!==undefined&&(!Array.isArray(result.values)||result.values.some(row=>!Array.isArray(row))))) {
    throw internalSheetReadError('invalid_response');
  }
  return result.values||[];
}

async function readParcoursCycleRows(sid, role, headers) {
  for (let attempt=0;attempt<2;attempt++) {
    try { return await readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers); }
    catch (error) {
      const retryable=error.readKind==='network'
        || (error.readKind==='http' && (error.httpStatus===429 || error.httpStatus>=500));
      if (attempt===0 && retryable) {
        await new Promise(function(resolve){setTimeout(resolve,250);});
        continue;
      }
      console.error('[parcours] lecture du cycle impossible', {
        classeur:role, type:error.readKind||'unknown', status:error.httpStatus||null
      });
      throw error;
    }
  }
}

async function readArchivedCycleRows(sid, headers) {
  try {
    const response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}/values/Historique_Cycles!A2:AB?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,{headers:headers});
    const result=await response.json();
    if (!response.ok||!result||result.error
      ||!/^'?Historique_Cycles'?!A2:AB(?:[1-9]\d*)?$/.test(String(result.range||''))
      ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')
      ||(result.values!==undefined&&(!Array.isArray(result.values)||result.values.some(function(row){return !Array.isArray(row);})))) {
      throw new Error('Lecture des archives de cycle invalide');
    }
    return result.values||[];
  } catch (error) {
    const response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets(properties(title))`,{headers:headers});
    const result=await response.json();
    if (!response.ok||!result||result.error||!Array.isArray(result.sheets)||!result.sheets.length
      ||result.sheets.some(function(sheet){return !sheet||!sheet.properties||typeof sheet.properties.title!=='string';})
      ||result.sheets.some(function(sheet){return sheet.properties.title==='Historique_Cycles';})) throw error;
    return [];
  }
}

function normalizeConfigAppRows(rows) {
  if (!Array.isArray(rows)||rows.length>200) return null;
  const keys=new Set(),normalized=[];
  for (const row of rows) {
    if (!Array.isArray(row)||row.length>2||row.some(function(cell){
      return cell!==null&&cell!==undefined&&['string','number','boolean'].indexOf(typeof cell)<0;
    })) return null;
    const copy=row.map(function(cell){return cell===null||cell===undefined?'':cell;});
    while (copy.length&&copy[copy.length-1]==='') copy.pop();
    if (copy.length&&typeof copy[0]!=='string') return null;
    if (copy[0]) {
      if (keys.has(copy[0])) return null;
      keys.add(copy[0]);
    }
    normalized.push(copy);
  }
  while (normalized.length&&!normalized[normalized.length-1].length) normalized.pop();
  return normalized;
}

function configAppValuesEqual(left,right) {
  if (left===undefined||right===undefined) return left===right;
  function parse(value) {
    if (typeof value!=='string') return value;
    try {return JSON.parse(value);} catch (error) {return value;}
  }
  return JSON.stringify(parse(left))===JSON.stringify(parse(right));
}

function normalizeSopReference(protocol) {
  if (protocol===null) return null;
  if (!Array.isArray(protocol)) throw new Error('Protocole SOP invalide');
  const used=new Set();
  return protocol.map(function(item,index){
    const raw=String(item&&item.type||'sante')+'_'+String(item&&item.j||index+1)+'_'
      +String(item&&item.label||'etape_'+index);
    const slug=raw.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');
    let id=item&&item.id?String(item.id):'sop_'+(slug||'step_'+index);
    while (used.has(id)) id+='_dup';
    used.add(id);
    return {id:id,j:parseInt(item&&item.j)||1,
      ico:item&&item.ico||(item&&item.type==='pesee'?'\u2696\ufe0f':'\ud83d\udc89'),
      label:String(item&&item.label||'Étape'),type:item&&item.type==='pesee'?'pesee':'sante',
      note:String(item&&item.note||'')};
  });
}

async function readConfigAppRows(sid,headers) {
  const response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/Config_App!A:B?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,{headers:headers});
  const result=await response.json();
  if (!response.ok||!result||result.error||typeof result.range!=='string'
    ||result.range.replace(/^'([^']+)'!/,'$1!').split('!')[0]!=='Config_App'
    ||(result.values!==undefined&&!Array.isArray(result.values))) throw new Error('Lecture Config_App invalide');
  const rows=normalizeConfigAppRows(result.values||[]);
  if (!rows) throw new Error('Configuration invalide ou clés en double');
  return rows;
}

function genericTableRowUpdates(action,range,values,data) {
  const updates=action==='write'?[{range:range,values:values}]
    :action==='batchUpdateValues'?(data||[]):[];
  return updates.map(function(update){
    if (!update||typeof update.range!=='string') return null;
    const match=/^([A-Za-z_]+)!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(update.range);
    const parsed=match&&tableRowWriteModule.TABLES[match[1]];
    if (!parsed) return null;
    const firstColumn=tableRowWriteModule.columnNumber(match[2]);
    const lastColumn=tableRowWriteModule.columnNumber(match[4]||match[2]);
    const row=Number(match[3]),end=Number(match[5]||row);
    if (lastColumn<firstColumn) return {invalid:true};
    if (firstColumn>tableRowWriteModule.columnNumber(parsed.lastColumn)
      ||(!parsed.dynamicCapacity&&row>parsed.end)||end<parsed.start) return null;
    const valueRows=Array.isArray(update.values)&&Array.isArray(update.values[0])?update.values:[update.values];
    if (row!==end||!Array.isArray(update.values)||valueRows.length!==1
      ||!Array.isArray(valueRows[0])||valueRows[0].some(Array.isArray)) return {invalid:true};
    return {sheet:match[1],row:row,lastColumn:parsed.lastColumn,cycleScoped:!!parsed.cycleScoped};
  }).filter(Boolean);
}

async function readTableRowsStrict(sid, sheet, start, end, lastColumn, headers) {
  const range=sheet+'!A'+start+':'+lastColumn+end;
  const encoded=encodeURIComponent(sheet)+'!A'+start+':'+lastColumn+end;
  const response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encoded}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,{headers:headers});
  const result=await response.json();
  const returnedRange=result&&typeof result.range==='string'?result.range.replace(/^'([^']+)'!/,'$1!'):'';
  if (!response.ok||!result||result.error) {
    const error=new Error('Lecture du tableau impossible');
    const message=result&&result.error&&result.error.message;
    error.missingSheet=typeof message==='string'
      &&new RegExp("Unable to parse range:\\s*'?"+sheet+"!","i").test(message);
    throw error;
  }
  if (returnedRange!==range
    ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')
    ||(result.values!==undefined&&!Array.isArray(result.values))) {
    throw new Error('Lecture du tableau impossible');
  }
  return result.values||[];
}

async function readTrackedGrid(sid,headers,title,minColumns) {
  const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)
    +'?fields=sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))';
  const response=await fetch(url,{headers:headers});
  const data=await response.json();
  if (!response.ok||!data||data.error||!Array.isArray(data.sheets)) throw new Error('Métadonnées du tableau illisibles');
  const sheets=data.sheets.filter(function(sheet){return sheet&&sheet.properties&&sheet.properties.title===title;});
  if (!sheets.length) {
    const error=new Error('Feuille '+title+' introuvable');
    error.missingSheet=true;
    throw error;
  }
  const properties=sheets.length===1&&sheets[0].properties,grid=properties&&properties.gridProperties;
  if (!grid||!Number.isSafeInteger(properties.sheetId)||properties.sheetId<0
    ||!Number.isSafeInteger(grid.rowCount)||grid.rowCount<1
    ||!Number.isSafeInteger(grid.columnCount)||grid.columnCount<minColumns) throw new Error('Dimensions du tableau invalides');
  return {sheetId:properties.sheetId,rowCount:grid.rowCount,columnCount:grid.columnCount};
}

async function prepareCycleStorageColumn(sid,headers,sheet) {
  const health=sheet==='Sante_Mortalite',incident=sheet==='Incidents';
  if (!health&&!incident&&['Pesees','Pesees_Suivi'].indexOf(sheet)<0) throw new Error('Feuille de cycle invalide');
  const column=health?'L':incident?'H':'J',firstRow=health||incident?5:4;
  const marker='BOAN_CYCLE_ID';
  const grid=await readTrackedGrid(sid,headers,sheet,health?12:incident?8:10);
  if (grid.rowCount>10000) return {ok:false,status:409,error:'Colonne de cycle trop grande à vérifier'};
  const range=sheet+'!'+column+'1:'+column+grid.rowCount;
  const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)+'/values/'+range;
  async function readColumn() {
    const response=await fetch(url+'?valueRenderOption=FORMULA',{headers:headers});
    const data=await response.json();
    if (!response.ok||!data||data.error||typeof data.range!=='string'
      ||data.range.replace(/^'([^']+)'!/,'$1!')!==range
      ||(data.majorDimension!==undefined&&data.majorDimension!=='ROWS')
      ||(data.values!==undefined&&(!Array.isArray(data.values)||data.values.length>grid.rowCount
        ||data.values.some(row=>!Array.isArray(row)||row.length>1
          ||row.some(value=>value!==null&&['string','number','boolean'].indexOf(typeof value)<0))))) throw new Error('Lecture de la colonne de cycle invalide');
    return data.values||[];
  }
  function cell(rows,index) {
    const value=rows[index]&&rows[index][0];
    return value===undefined||value===null?'':value;
  }
  let rows=await readColumn();
  const header=cell(rows,0);
  const incompatible='Colonne '+column+' de '+sheet+' déjà utilisée; vérification nécessaire';
  if (header!==''&&header!==marker) return {ok:false,status:409,requiresReview:true,error:incompatible};
  for (let index=1;index<firstRow-1;index++) {
    if (cell(rows,index)!=='') return {ok:false,status:409,requiresReview:true,error:incompatible};
  }
  for (let index=firstRow-1;index<rows.length;index++) {
    const value=cell(rows,index);
    if (value==='') continue;
    if (!header) return {ok:false,status:409,requiresReview:true,error:incompatible};
    try {cycleSales.parseIdentity(value);}
    catch (error) {return {ok:false,status:409,requiresReview:true,error:'Identité de cycle invalide en colonne '+column+'; vérification nécessaire'};}
  }
  if (!header) {
    const response=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)
      +'/values/'+sheet+'!'+column+'1?valueInputOption=RAW',{
      method:'PUT',headers:headers,body:JSON.stringify({values:[[marker]]})
    });
    const data=await response.json();
    if (!response.ok||!data||data.error||data.updatedRows!==1) throw new Error('Réservation de colonne non confirmée');
    rows=await readColumn();
    if (cell(rows,0)!==marker||rows.slice(1).some((row,index)=>cell(rows,index+1)!=='')) throw new Error('Réservation de colonne non confirmée');
  }
  return {ok:true};
}

async function readCycleColumnMarker(sid,headers,sheet,column) {
  const range=sheet+'!'+column+'1:'+column+'4';
  const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)+'/values/'+range+'?valueRenderOption=FORMULA';
  const response=await fetch(url,{headers:headers}),data=await response.json();
  if (!response.ok||!data||data.error||typeof data.range!=='string'
    ||data.range.replace(/^'([^']+)'!/,'$1!')!==range
    ||(data.majorDimension!==undefined&&data.majorDimension!=='ROWS')
    ||(data.values!==undefined&&(!Array.isArray(data.values)||data.values.length>4
      ||data.values.some(row=>!Array.isArray(row)||row.length>1
        ||row.some(value=>value!==null&&['string','number','boolean'].indexOf(typeof value)<0))))) {
    throw new Error('En-tête de cycle illisible');
  }
  const rows=data.values||[],header=rows[0]&&rows[0][0];
  if ((header!==undefined&&header!==null&&header!==''&&header!=='BOAN_CYCLE_ID')
    ||rows.slice(1).some(row=>row[0]!==undefined&&row[0]!==null&&row[0]!=='')) {
    throw new Error('Colonne de cycle incompatible');
  }
  return header==='BOAN_CYCLE_ID';
}
function cycleMarkerMatches(rows,marked,column) {
  return marked||!(rows||[]).some(row=>row&&row[column]!==undefined&&row[column]!==null&&row[column]!=='');
}

async function growTrackedGrid(sid,previous,headers,title,minColumns) {
  const current=await readTrackedGrid(sid,headers,title,minColumns);
  if (current.sheetId!==previous.sheetId||current.rowCount<previous.rowCount) throw new Error('Dimensions du tableau modifiées');
  if (current.rowCount>previous.rowCount) return current;
  const length=Math.max(100,4-current.rowCount);
  const response=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)+':batchUpdate',{
    method:'POST',headers:headers,
    body:JSON.stringify({requests:[{appendDimension:{sheetId:current.sheetId,dimension:'ROWS',length:length}}]})
  });
  const data=await response.json();
  if (!response.ok||!data||data.error) throw new Error('Agrandissement du tableau impossible');
  const grown=await readTrackedGrid(sid,headers,title,minColumns);
  if (grown.sheetId!==current.sheetId||grown.rowCount<current.rowCount+length) throw new Error('Agrandissement du tableau non confirmé');
  return grown;
}

function readCnaasGrid(sid,headers) { return readTrackedGrid(sid,headers,'Ventes_CNAAS',9); }

async function ensureParcoursJournalSheet(sid, headers) {
  const spreadsheetUrl=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title)`;
  try {
    const metadataResponse=await fetch(spreadsheetUrl,{headers});
    const metadata=await metadataResponse.json();
    if (!metadataResponse.ok||!metadata||metadata.error) return {ok:false,error:'Vérification du classeur impossible'};
    if ((metadata.sheets||[]).some(function(sheet){return sheet.properties&&sheet.properties.title==='Parcours_Gerant';})) {
      return {ok:false,error:'L’onglet du parcours existe mais reste illisible'};
    }
    const addResponse=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`,{
      method:'POST',headers,body:JSON.stringify({requests:[{addSheet:{properties:{title:'Parcours_Gerant'}}}]})
    });
    const addResult=await addResponse.json();
    if (addResponse.ok&&!addResult.error) return {ok:true};
    const verifyResponse=await fetch(spreadsheetUrl,{headers});
    const verify=await verifyResponse.json();
    if (verifyResponse.ok&&!verify.error&&(verify.sheets||[]).some(function(sheet){return sheet.properties&&sheet.properties.title==='Parcours_Gerant';})) return {ok:true};
    return {ok:false,error:'Création de l’onglet du parcours impossible'};
  } catch (error) { return {ok:false,error:'Création de l’onglet du parcours impossible'}; }
}

const TREASURY_HEADERS=['ID','Type','Date réelle','Saisi le','Rôle','Mois','Poste','Montant FCFA','Libellé','Motif','Écriture liée'];
const SAVINGS_HEADERS=['ID','Type','Date','Saisi le','Rôle','Épargne','Montant FCFA','Libellé','Écriture liée'];
const TREASURY_ASSIGNMENT_HEADERS=['ID','Action','ID ouverture','Début cycle','Numéro cycle','Saisi le'];
const TREASURY_RANGE='Tresorerie!A1:K10000';
const SAVINGS_RANGE='Epargne_Fondateur!A1:I10000';

function dakarToday() {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Dakar',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const values={};
  parts.forEach(function(part){values[part.type]=part.value;});
  return values.year+'-'+values.month+'-'+values.day;
}

async function ensureTreasurySheets(sid, headers) {
  const metadataUrl=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title)`;
  try {
    const metadataResponse=await fetch(metadataUrl,{headers});
    const metadata=await metadataResponse.json();
    if (!metadataResponse.ok||!metadata||metadata.error) return {ok:false,error:'Vérification du classeur impossible'};
    const names=(metadata.sheets||[]).map(function(sheet){return sheet.properties&&sheet.properties.title;});
    const missing=[];
    if (names.indexOf('Tresorerie')<0) missing.push({addSheet:{properties:{title:'Tresorerie',gridProperties:{rowCount:10000,columnCount:11}}}});
    if (names.indexOf('Epargne_Fondateur')<0) missing.push({addSheet:{properties:{title:'Epargne_Fondateur',gridProperties:{rowCount:10000,columnCount:9}}}});
    if (names.indexOf('Tresorerie_Cycles')<0) missing.push({addSheet:{properties:{title:'Tresorerie_Cycles',gridProperties:{rowCount:10000,columnCount:6}}}});
    if (missing.length) {
      const addResponse=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`,{
        method:'POST',headers,body:JSON.stringify({requests:missing})
      });
      const addResult=await addResponse.json();
      if (!addResponse.ok||!addResult||addResult.error) return {ok:false,error:'Création des journaux financiers impossible'};
    }
    const headersToWrite=[];
    const specs=[
      {range:'Tresorerie!A1:K1',header:TREASURY_HEADERS},
      {range:'Epargne_Fondateur!A1:I1',header:SAVINGS_HEADERS},
      {range:'Tresorerie_Cycles!A1:F1',header:TREASURY_ASSIGNMENT_HEADERS}
    ];
    for (const spec of specs) {
      let existing;
      try { existing=await readInternalSheetRows(sid,spec.range,headers); }
      catch (error) { return {ok:false,error:'Lecture des en-têtes financiers impossible'}; }
      const row=existing[0]||[];
      if (row.every(function(cell){return cell===undefined||cell===null||cell==='';})) headersToWrite.push({range:spec.range,values:[spec.header]});
      else if (JSON.stringify(row.slice(0,spec.header.length))!==JSON.stringify(spec.header)) {
        return {ok:false,error:'En-têtes financiers inattendus; vérification manuelle requise'};
      }
    }
    if (headersToWrite.length) {
      const headerResponse=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}/values:batchUpdate?valueInputOption=RAW`,{
        method:'POST',headers,body:JSON.stringify({data:headersToWrite})
      });
      const headerResult=await headerResponse.json();
      if (!headerResponse.ok||!headerResult||headerResult.error) return {ok:false,error:'Initialisation des en-têtes financiers impossible'};
    }
    return {ok:true};
  } catch (error) { return {ok:false,error:'Initialisation des journaux financiers impossible'}; }
}

async function cycleOpeningSheet(sid,headers,create,title) {
  title=title||'Tresorerie_Ouvertures';
  const base=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}`;
  async function metadata() {
    const response=await fetch(base+'?fields=sheets(properties(title,gridProperties(rowCount,columnCount)))',{headers});
    const result=await response.json();
    if (!response.ok||!result||result.error||!Array.isArray(result.sheets)||!result.sheets.length
      ||result.sheets.some(function(sheet){return !sheet||!sheet.properties||typeof sheet.properties.title!=='string';})) {
      throw new Error('Vérification des ouvertures financières impossible');
    }
    return result.sheets.find(function(sheet){return sheet.properties.title===title;});
  }
  let sheet=await metadata();
  if (!sheet&&!create) return null;
  if (!sheet) {
    const response=await fetch(base+':batchUpdate',{method:'POST',headers,body:JSON.stringify({requests:[
      {addSheet:{properties:{title:title,gridProperties:{rowCount:10000,columnCount:12}}}}
    ]})});
    const result=await response.json();
    if (!response.ok||!result||result.error) throw new Error('Création du journal des ouvertures impossible');
    sheet=await metadata();
  }
  const grid=sheet&&sheet.properties.gridProperties;
  if (!grid||!Number.isInteger(grid.rowCount)||!Number.isInteger(grid.columnCount)
    ||grid.rowCount<10000||grid.columnCount<12) throw new Error('Grille des ouvertures financières incompatible');
  return base;
}

async function readCycleTreasuryEvents(sid,headers,openings,create) {
  const title='Tresorerie_Operations',base=await cycleOpeningSheet(sid,headers,create,title);
  if (!base) return [];
  async function readRows() {
    const response=await fetch(base+'/values/'+title+'!A1:L10000?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING',{headers});
    const result=await response.json();
    if (!response.ok||!result||result.error
      ||String(result.range||'').replace(/^'([^']+)'!/,'$1!')!==title+'!A1:L10000'
      ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')
      ||(result.values!==undefined&&(!Array.isArray(result.values)||result.values.length>10000
        ||result.values.some(function(row){return !Array.isArray(row)||row.length>12;})))) {
      throw new Error('Lecture des mouvements financiers par cycle invalide');
    }
    return result.values||[];
  }
  let rows=await readRows();
  if (!rows.length&&create) {
    const response=await fetch(base+'/values/'+title+'!A1:L1?valueInputOption=RAW',{
      method:'PUT',headers,body:JSON.stringify({values:[treasuryLedger.CYCLE_EVENT_HEADERS]})
    });
    const result=await response.json();
    if (!response.ok||!result||result.error||result.updatedRows!==1) throw new Error('En-têtes des mouvements par cycle non confirmés');
    rows=await readRows();
  }
  return treasuryLedger.cycleEventsFromRows(rows,openings);
}

async function readCycleOpenings(sid,headers,create) {
  const base=await cycleOpeningSheet(sid,headers,create);
  if (!base) return [];
  async function readRows() {
    const response=await fetch(base+'/values/Tresorerie_Ouvertures!A1:L10000?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING',{headers});
    const result=await response.json();
    if (!response.ok||!result||result.error
      ||String(result.range||'').replace(/^'([^']+)'!/,'$1!')!=='Tresorerie_Ouvertures!A1:L10000'
      ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')
      ||(result.values!==undefined&&(!Array.isArray(result.values)||result.values.length>10000
        ||result.values.some(function(row){return !Array.isArray(row)||row.length>12;})))) {
      throw new Error('Lecture des ouvertures financières invalide');
    }
    return result.values||[];
  }
  let rows=await readRows();
  if (!rows.length&&create) {
    const response=await fetch(base+'/values/Tresorerie_Ouvertures!A1:L1?valueInputOption=RAW',{
      method:'PUT',headers,body:JSON.stringify({values:[treasuryLedger.CYCLE_OPENING_HEADERS]})
    });
    const result=await response.json();
    if (!response.ok||!result||result.error||result.updatedRows!==1) throw new Error('En-têtes des ouvertures non confirmés');
    rows=await readRows();
  }
  return treasuryLedger.cycleOpeningsFromRows(rows);
}

async function recordCycleOpening(sid,headers,input,transition) {
  if (!input||typeof input.id!=='string'||input.id!==transition.id) return {ok:false,status:400,error:'Identifiant d’ouverture invalide'};
  let opening;
  try {opening=treasuryLedger.cycleOpeningFromInput(input);}
  catch (error) {return {ok:false,status:400,error:error.message};}
  let current;
  try {current=await readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers);}
  catch (error) {return {ok:false,status:502,error:'Cycle impossible à vérifier avant l’ouverture financière'};}
  const row=current[0]||[];
  if (cycleIdentityFingerprint(row)!==transition.value.row
    ||projectionModule.normalizeSheetDay(row[0])!==opening.date||Number(row[18]||1)!==opening.number) {
    return {ok:false,status:409,error:'Cycle différent de l’ouverture financière'};
  }
  return withFinancialLock(sid,'CycleOpening',async function(){
    let existing;
    try {existing=await readCycleOpenings(sid,headers,true);}
    catch (error) {return {ok:false,status:502,error:error.message};}
    function same(item) {
      return item.id===input.id&&item.date===opening.date&&item.number===opening.number
        &&item.available===opening.available&&JSON.stringify(item.envelopes)===JSON.stringify(opening.envelopes);
    }
    const found=existing.filter(function(item){return item.id===input.id||(item.date===opening.date&&item.number===opening.number);});
    if (found.length) return found.length===1&&same(found[0])?{ok:true,duplicate:true}:
      {ok:false,status:409,error:'Une ouverture différente existe déjà pour ce cycle'};
    if (existing.length>=9999) return {ok:false,status:409,error:'Journal des ouvertures financières plein'};
    const values=[input.id,opening.date,opening.number,opening.available].concat(
      treasuryLedger.CATEGORIES.map(function(category){return opening.envelopes[category.id];}),[new Date().toISOString()]);
    const result=await appendSheetRows(sid,'Tresorerie_Ouvertures!A:L',[values],headers);
    if (!result.ok) return result;
    try {existing=await readCycleOpenings(sid,headers,false);}
    catch (error) {return {ok:false,status:502,error:error.message};}
    return existing.some(same)?{ok:true}:{ok:false,status:502,error:'Ouverture financière non confirmée à la relecture'};
  });
}

async function appendSheetRows(sid,range,rows,headers) {
  const parts=range.split('!');
  const url=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}/values/${encodeURIComponent(parts[0])}!${parts[1]}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify({values:rows})});
  const result=await response.json();
  return response.ok&&!result.error&&result.updates&&result.updates.updatedRows===rows.length
    ? {ok:true} : {ok:false,status:502,error:'Écriture du journal financier impossible'};
}

async function withFinancialLock(sid,ledger,operation) {
  let store;
  try {
    const directConfig=process.env.UPSTASH_REDIS_REST_URL||process.env.UPSTASH_REDIS_REST_TOKEN;
    store=createIdempotencyStore({
      url:directConfig?process.env.UPSTASH_REDIS_REST_URL:process.env.KV_REST_API_URL,
      token:directConfig?process.env.UPSTASH_REDIS_REST_TOKEN:process.env.KV_REST_API_TOKEN,
      fetch:fetch
    });
  } catch (error) {
    return {ok:false,status:503,error:'Verrou financier non configuré; aucune écriture effectuée'};
  }
  return runLocked({
    store:store,
    key:'boanr:financial:'+encodeURIComponent(sid)+':'+ledger,
    record:{status:'pending',eventId:randomUUID(),row:ledger},
    ttlSeconds:60
  },operation);
}

function createSheetsIdempotencyStore() {
  const directConfig=process.env.UPSTASH_REDIS_REST_URL||process.env.UPSTASH_REDIS_REST_TOKEN;
  return createIdempotencyStore({
    url:directConfig?process.env.UPSTASH_REDIS_REST_URL:process.env.KV_REST_API_URL,
    token:directConfig?process.env.UPSTASH_REDIS_REST_TOKEN:process.env.KV_REST_API_TOKEN,
    fetch:fetch
  });
}

async function finishConfigAppQueue(store,key,ticket,acquired) {
  try {
    const finished=acquired
      ?await store.releaseOrdered(key,ticket)
      :await store.cancelOrdered(key,ticket);
    if (!finished) throw new Error('File de configuration non libérée');
  } catch (error) {
    console.error('[config] libération de la file Config_App impossible',error);
  }
}

async function acquireParcoursCycleLease(sid) {
  let store;
  try {store=createSheetsIdempotencyStore();}
  catch (error) {return {ok:false,status:503,error:'Protection du cycle indisponible; aucune écriture effectuée'};}
  const key='boanr:parcours-death:cycle:'+encodeURIComponent(sid);
  let reservation;
  try {
    reservation=await store.reserve(key,{status:'pending',eventId:'cycle:'+randomUUID(),row:'cycle'},120);
  } catch (error) {return {ok:false,status:503,error:'Protection du cycle indisponible; aucune écriture effectuée'};}
  if (!reservation||reservation.state!=='reserved') {
    return {ok:false,status:409,error:'Un signalement, une décision ou un changement de cycle est en cours'};
  }
  return {ok:true,store:store,key:key,value:reservation.value};
}

async function releaseParcoursCycleLease(lease) {
  try {
    if (!await lease.store.release(lease.key,lease.value)) throw new Error('Verrou du cycle non libéré');
  } catch (error) {console.error('[parcours] libération du verrou de cycle impossible',error);}
}

function cycleTransitionKey() {
  return 'boanr:cycle-transition:'+encodeURIComponent(process.env.SID_FONDATEUR||'');
}

function cycleIdentityFingerprint(row) {
  return createHmac('sha256',process.env.SESSION_SECRET||'')
    .update(JSON.stringify([
      projectionModule.normalizeSheetDay(row&&row[0]),
      Number(row&&row[18]||1),
      String(row&&row[13]||'')
    ])).digest('hex');
}

async function readCycleTransition(store) {
  if (!store||typeof store.get!=='function') {
    return {ok:false,status:503,error:'État de transition du cycle indisponible'};
  }
  let raw;
  try {raw=await store.get(cycleTransitionKey());}
  catch (error) {return {ok:false,status:503,error:'État de transition du cycle indisponible'};}
  if (!raw) return {ok:true,active:null};
  let value;
  try {value=JSON.parse(raw);}
  catch (error) {return {ok:false,status:503,error:'État de transition du cycle invalide'};}
  const match=value&&typeof value.eventId==='string'&&/^cycle-transition:[a-zA-Z0-9_-]{16,80}$/.exec(value.eventId);
  if (!match||value.status!=='pending'||typeof value.row!=='string') {
    return {ok:false,status:503,error:'État de transition du cycle invalide'};
  }
  return {ok:true,active:{raw:raw,value:value,id:value.eventId.slice('cycle-transition:'.length)}};
}

function cycleTransitionMutationAllowed(action,sid,range,values,data,requests,body,active,role) {
  const transitionId=body&&body.cycleTransitionId;
  const cycleSids=[process.env.SID_FONDATEUR,process.env.SID_GERANT].filter(Boolean);
  if (role!=='fondateur'||cycleSids.indexOf(String(sid))<0||!active||transitionId!==active.id) return false;
  if (action==='clear') {
    const allowed=[
      'Fiche_Quotidienne!A5:Z9999','SOP_Check!A4:Z200','Stock_Nourriture!A5:Z500',
      'Hebdomadaire!A4:Z200',
      'KPI_Mensuels!A4:Z50','KPI_Hebdo!A4:Z50','Config_App!A1:B200'
    ];
    return allowed.indexOf(range)>=0;
  }
  if (action==='ensureCycleFicheGrid') return range==='Fiche_Quotidienne!A5:Z9999';
  if (action==='ensureHistoryGrid') return range==='Historique_Cycles!A1:AC2';
  if (action==='recordCycleOpening') return String(sid)===String(process.env.SID_FONDATEUR)
    &&range==='Tresorerie_Ouvertures!A:L'&&values&&values.id===transitionId;
  if (action==='batchUpdateSpreadsheet') {
    return Array.isArray(requests)&&requests.length===1&&requests[0]&&requests[0].addSheet
      &&requests[0].addSheet.properties&&requests[0].addSheet.properties.title==='Config_App';
  }
  const updates=action==='write'?[{range:range,values:Array.isArray(values)&&Array.isArray(values[0])?values:[values]}]
    :action==='batchUpdateValues'?(data||[]):[];
  if (!updates.length) return false;
  return updates.every(function(update){
    if (!update||typeof update.range!=='string'||!Array.isArray(update.values)) return false;
    if (update.range==='Config_Cycle!A1') {
      return update.values.length===1&&Array.isArray(update.values[0])
        &&cycleIdentityFingerprint(update.values[0])===active.value.row;
    }
    if (update.range==='Config_App!A1') return true;
    if (update.range==='Historique_Cycles!AC1') {
      return update.values.length===1&&Array.isArray(update.values[0])&&update.values[0][0]==='Snapshot cycle JSON';
    }
    const archiveRange=/^Historique_Cycles!A(\d+):AC\1$/.exec(update.range);
    if (archiveRange) {
      return Number(archiveRange[1])>=2&&Number(archiveRange[1])<=200&&update.values.length===1
        &&Array.isArray(update.values[0])&&update.values[0].length<=29;
    }
    if (update.range==='Stock_Nourriture!G4') {
      return update.values.length===1&&Array.isArray(update.values[0])&&update.values[0][0]==='Type mouvement';
    }
    if (update.range==='Stock_Nourriture!A5') {
      return action==='batchUpdateValues'&&update.values.length<=496&&update.values.every(function(row){
        return Array.isArray(row)&&row.length<=7;
      });
    }
    return false;
  });
}

function isCycleTransitionScopedMutation(action,range,data,requests) {
  if (action==='updateObjectives'||action==='syncSopProjection') return true;
  const sheets=['Config_Cycle','Config_App','Fiche_Quotidienne','SOP_Check','Stock_Nourriture','Incidents',
    'Pesees','Pesees_Suivi','Sante_Mortalite','Hebdomadaire','KPI_Mensuels','KPI_Hebdo','Historique_Cycles',
    'Ventes_Betes','Ventes_CNAAS','Suivi_Aliments','Suivi_Marche','Tresorerie','Tresorerie_Cycles','Epargne_Fondateur','Tresorerie_Ouvertures','Tresorerie_Operations'];
  if (action==='ensureCycleFicheGrid'||action==='ensureHistoryGrid') return true;
  if (action==='batchUpdateSpreadsheet') {
    return Array.isArray(requests)&&requests.some(function(request){
      return request&&request.addSheet&&request.addSheet.properties&&request.addSheet.properties.title==='Config_App';
    });
  }
  const ranges=action==='batchUpdateValues'?(data||[]).map(function(item){return item&&item.range;}):[range];
  return ranges.some(function(value){
    return typeof value==='string'&&sheets.indexOf(value.split('!')[0])>=0;
  });
}

function cycleConfigUpdates(action,range,values,data) {
  const updates=action==='write'?[{range:range,values:[Array.isArray(values)&&Array.isArray(values[0])?values[0]:values]}]
    :action==='batchUpdateValues'?(data||[]):[];
  return updates.filter(function(item){return item&&typeof item.range==='string'
    &&/^Config_Cycle![A-Z]+1(?::[A-Z]+1)?$/.test(item.range);});
}

function isConfigAppMutation(action,range,data) {
  if (action==='syncConfigApp'||action==='updateObjectives') return true;
  if (['append','write','clear','batchUpdateValues'].indexOf(action)<0) return false;
  const updates=action==='batchUpdateValues'?(data||[]):[{range:range}];
  return updates.some(function(update){
    return update&&typeof update.range==='string'&&update.range.split('!')[0]==='Config_App';
  });
}

function authorizeTableRowAppend(sessionPayload,sid,range,values) {
  const parsed=tableRowWriteModule.parseRange(range);
  if (!parsed||!Array.isArray(values)||!values.length||values.length>tableRowWriteModule.columnNumber(parsed.table.lastColumn)
    ||values.some(function(value){return Array.isArray(value)
      ||(value!==null&&['string','number','boolean'].indexOf(typeof value)<0);})) {
    return {ok:false,err:'Ajout de ligne invalide'};
  }
  const role=normalizeRole(sessionPayload.role);
  if (parsed.sheet==='Stock_Nourriture'&&role==='gerant') {
    return authorizeSheetsAccess(sessionPayload,sid,'Stock_Nourriture!A:G','append',{values:values});
  }
  const row=parsed.sheet+'!A'+parsed.table.start+':'+parsed.table.lastColumn+parsed.table.start;
  return authorizeSheetsAccess(sessionPayload,sid,row,'write',{values:values});
}

async function guardDeathSheetMutation(action,sid,range,values,data,headers) {
  const updates=action==='write'?[{range:range,values:Array.isArray(values)&&Array.isArray(values[0])?values:[values]}]
    :action==='batchUpdateValues'?(data||[]):[];
  const directSheet=String(range||'').split('!')[0];
  if (action==='clear'&&['Incidents','Sante_Mortalite'].indexOf(directSheet)>=0) {
    return {ok:false,status:403,error:'Les incidents et décisions de mortalité ne peuvent pas être effacés par une écriture générique'};
  }
  if (action==='append') {
    if (directSheet==='Incidents'&&String(values&&values[2]||'').trim().toLowerCase()==='décès à confirmer') {
      return {ok:false,status:403,error:'Un signalement de décès doit passer par le parcours sécurisé'};
    }
    if (directSheet==='Sante_Mortalite'&&String(values&&values[6]||'').trim().toUpperCase()==='OUI') {
      return {ok:false,status:403,error:'Une mortalité doit être confirmée par la RGA'};
    }
  }
  for (const update of updates) {
    const sheet=String(update&&update.range||'').split('!')[0];
    if (['Incidents','Sante_Mortalite'].indexOf(sheet)<0) continue;
    const last=sheet==='Incidents'?'G':'K',columns=sheet==='Incidents'?7:11;
    const match=new RegExp('^'+sheet+'!A(\\d+):'+last+'(\\d+)$').exec(update.range);
    if (!match) return {ok:false,status:403,error:'Écriture partielle de décision de mortalité interdite'};
    const start=Number(match[1]),end=Number(match[2]),count=end-start+1;
    if (start<5||end>(sheet==='Incidents'?500:200)||count<1||count>196) {
      return {ok:false,status:400,error:'Plage de décision de mortalité invalide'};
    }
    const incoming=update.values;
    if (!Array.isArray(incoming)||incoming.length!==count||incoming.some(function(row){
      return !Array.isArray(row)||row.length>columns;
    })) return {ok:false,status:400,error:'Lignes de décision de mortalité invalides'};
    const readRange=sheet+'!A'+start+':'+last+end;
    const parts=readRange.split('!');
    const response=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)
      +'/values/'+encodeURIComponent(parts[0])+'!'+parts[1]+'?valueRenderOption=UNFORMATTED_VALUE',{headers:headers});
    const result=await response.json();
    if (!response.ok||!result||result.error||typeof result.range!=='string'
      ||result.range.replace(/^'([^']+)'!/,'$1!')!==readRange
      ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')
      ||(result.values!==undefined&&(!Array.isArray(result.values)||result.values.length>count
        ||result.values.some(function(row){return !Array.isArray(row)||row.length>columns;})))) {
      return {ok:false,status:502,error:'Décès existants impossibles à vérifier; aucune écriture effectuée'};
    }
    const current=result.values||[];
    for (let index=0;index<count;index++) {
      const before=current[index]||[],next=incoming[index];
      if (sheet==='Incidents') {
        if (String(before[2]||'').trim().toLowerCase()==='décès à confirmer'
          ||String(next[2]||'').trim().toLowerCase()==='décès à confirmer') {
          return {ok:false,status:403,error:'Un signalement de décès doit être traité par la décision sécurisée de la RGA'};
        }
      } else if (String(before[6]||'').trim().toUpperCase()==='OUI'
        ||String(next[6]||'').trim().toUpperCase()==='OUI') {
        return {ok:false,status:403,error:'Une mortalité doit être confirmée par la décision sécurisée de la RGA'};
      }
    }
  }
  return {ok:true};
}

async function appendTreasuryEventsUnlocked(sid,role,requested,headers,cycleMode) {
  role=role==='fondateur'?'fondateur':role==='rga'?'rga':'';
  if (!role||!Array.isArray(requested)||!requested.length||requested.length>20) return {ok:false,error:'Écritures de trésorerie invalides'};
  const today=dakarToday(),currentMonth=today.slice(0,7),now=new Date().toISOString();
  let rows,openings,currentRow;
  try {
    rows=await readInternalSheetRows(sid,'Tresorerie!A2:K10000',headers);
    openings=await readCycleOpenings(sid,headers,false);
    currentRow=(await readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers))[0]||[];
  }
  catch (error) { return {ok:false,status:409,error:'Initialise d’abord le journal depuis le compte Fondateur'}; }
  let existing,allEvents,opening=null,cycleKey='';
  try {
    const legacy=treasuryLedger.eventsFromRows(rows);
    cycleKey=projectionModule.normalizeSheetDay(currentRow[0])+'#'+Number(currentRow[18]||1);
    opening=openings.find(function(item){return item.date+'#'+item.number===cycleKey;})||null;
    if (!cycleMode&&opening) return {ok:false,status:409,error:'Actualise l’application pour utiliser le budget du cycle actif'};
    if (cycleMode&&!opening) return {ok:false,status:409,error:'Ouverture financière du cycle actif introuvable'};
    const cycleEvents=cycleMode?await readCycleTreasuryEvents(sid,headers,openings,true):[];
    allEvents=legacy.concat(cycleEvents);
    existing=cycleMode?cycleEvents.filter(function(event){return event.cycle===cycleKey;}):legacy;
  }
  catch (error) { return {ok:false,status:409,error:error.message}; }
  const ids=new Set(allEvents.map(function(event){return event.id;}));
  const staged=[],stagedIds=new Set();
  for (const input of requested) {
    if (!input||typeof input!=='object'||Array.isArray(input)
      ||!/^[a-zA-Z0-9_-]{16,80}$/.test(String(input.id||''))
      ||stagedIds.has(input.id)||typeof input.label!=='string'||input.label.length>120
      ||(input.reason!==undefined&&(typeof input.reason!=='string'||input.reason.length>300))) {
      return {ok:false,error:'Écriture de trésorerie invalide'};
    }
    stagedIds.add(input.id);
    if (cycleMode&&input.cycle!==cycleKey) return {ok:false,status:409,error:'Cette écriture appartient à un autre cycle'};
    if (ids.has(input.id)) {
      const previous=existing.find(function(event){return event.id===input.id;});
      if (!previous||previous.kind!==input.kind||previous.category!==input.category||previous.amount!==input.amount
        ||previous.month!==input.month||previous.date!==input.date||previous.label!==input.label.trim()
        ||previous.reason!==String(input.reason||'').trim()||previous.linkedId!==(input.linkedId||'')) {
        return {ok:false,status:409,error:'Identifiant de trésorerie déjà utilisé'};
      }
      continue;
    }
    if (!treasuryLedger.isMonth(input.month)||!treasuryLedger.isDay(input.date)
      ||treasuryLedger.monthOf(input.date)!==input.month||!treasuryLedger.safeAmount(input.amount)) {
      return {ok:false,error:'Date, mois ou montant invalide'};
    }
    if (cycleMode&&(input.date<opening.date||input.kind==='opening'||input.kind==='opening_reversal')) {
      return {ok:false,error:'Cette écriture est incompatible avec la date ou l’ouverture du cycle'};
    }
    const isCategory=treasuryLedger.CATEGORIES.some(function(category){return category.id===input.category;});
    if (!isCategory) return {ok:false,error:'Poste de dépense invalide'};
    if (input.kind==='allocation') {
      const monthDistance=(Number(input.month.slice(0,4))-Number(currentMonth.slice(0,4)))*12
        +Number(input.month.slice(5))-Number(currentMonth.slice(5));
      if (role!=='fondateur'||monthDistance<0||monthDistance>12) {
        return {ok:false,error:'Seul le Fondateur peut allouer un budget du mois courant ou futur'};
      }
      if (input.date!==(input.month===currentMonth?today:input.month+'-01')) return {ok:false,error:'Date de dotation invalide'};
    } else if (input.kind==='opening') {
      if (role!=='fondateur'||input.month!==currentMonth||input.date!==input.month+'-01'||input.category==='security') {
        return {ok:false,error:'Consommé d’ouverture réservé au Fondateur pour un poste du mois courant'};
      }
      if (existing.some(function(event){
        return event.kind==='opening'&&event.month===input.month&&event.category===input.category
          &&!existing.some(function(reversal){return reversal.kind==='opening_reversal'&&reversal.linkedId===event.id;});
      })) {
        return {ok:false,status:409,error:'Le consommé d’ouverture de ce poste est déjà enregistré'};
      }
    } else if (input.kind==='expense') {
      if (!['fondateur','rga'].includes(role)||input.month!==currentMonth||input.date>today||input.category==='security') {
        return {ok:false,error:'Dépense indisponible : poste, date ou rôle invalide'};
      }
      if (input.reason&&input.reason.trim().length>300) return {ok:false,error:'Commentaire trop long'};
    } else if (input.kind==='reversal'||input.kind==='allocation_reversal'||input.kind==='opening_reversal') {
      if (role!=='fondateur'||typeof input.linkedId!=='string'||!input.linkedId||!input.reason||input.reason.trim().length<3) {
        return {ok:false,error:'Annulation réservée au Fondateur avec un motif obligatoire'};
      }
      const original=existing.find(function(event){return event.id===input.linkedId;});
      const expectedKind=input.kind==='reversal'?'expense':input.kind==='allocation_reversal'?'allocation':'opening';
      const alreadyReversed=existing.some(function(event){return (event.kind==='reversal'||event.kind==='allocation_reversal'||event.kind==='opening_reversal')&&event.linkedId===input.linkedId;});
      if (!original||original.kind!==expectedKind||alreadyReversed||original.month!==input.month||original.date!==input.date
        ||original.category!==input.category||original.amount!==input.amount) {
        return {ok:false,status:409,error:'Écriture à annuler absente, déjà annulée ou différente'};
      }
    } else return {ok:false,error:'Type d’écriture inconnu'};
    staged.push({id:input.id,kind:input.kind,date:input.date,enteredAt:now,role:role,month:input.month,
      category:input.category,amount:Number(input.amount),label:input.label.trim(),reason:String(input.reason||'').trim(),
      linkedId:String(input.linkedId||'')});
  }
  if (!staged.length) return {ok:true,duplicate:true};
  const next=existing.concat(staged);
  const projection=cycleMode?treasuryLedger.replayCycle(opening,next,currentMonth):treasuryLedger.replay(next,currentMonth);
  if (!projection.ok) return {ok:false,status:409,error:projection.error};
  const result=await appendSheetRows(sid,cycleMode?'Tresorerie_Operations!A:L':'Tresorerie!A:K',staged.map(function(event){
    const row=[event.id,event.kind,event.date,event.enteredAt,event.role,event.month,event.category,event.amount,event.label,event.reason,event.linkedId];
    if (cycleMode) row.push(cycleKey);
    return row;
  }),headers);
  return result.ok?{ok:true}:result;
}

async function appendFounderSavingsUnlocked(sid,input,headers) {
  if (!input||typeof input!=='object'||Array.isArray(input)
    ||!/^[a-zA-Z0-9_-]{16,80}$/.test(String(input.id||''))
    ||!['opening','add','consume'].includes(input.kind)
    ||!treasuryLedger.isDay(input.date)||input.date>dakarToday()
    ||!treasuryLedger.SAVINGS_CATEGORIES.some(function(category){return category.id===input.category;})
    ||!treasuryLedger.safeAmount(input.amount)||typeof input.label!=='string'||!input.label.trim()||input.label.length>120) {
    return {ok:false,error:'Écriture d’épargne invalide'};
  }
  let rows,events;
  try {
    rows=await readInternalSheetRows(sid,'Epargne_Fondateur!A2:I10000',headers);
  } catch (error) { return {ok:false,status:409,error:'Initialise d’abord le journal depuis le compte Fondateur'}; }
  try { events=treasuryLedger.savingsFromRows(rows); }
  catch (error) { return {ok:false,status:409,error:'Journal d’épargne invalide : '+error.message}; }
  const duplicate=events.find(function(event){return event.id===input.id;});
  if (duplicate) {
    return duplicate.kind===input.kind&&duplicate.category===input.category&&duplicate.amount===Number(input.amount)
      &&duplicate.date===input.date&&duplicate.label===input.label.trim()
      ? {ok:true,duplicate:true} : {ok:false,status:409,error:'Identifiant d’épargne déjà utilisé'};
  }
  const sameCategory=events.filter(function(event){return event.category===input.category;});
  if (input.kind==='opening'&&sameCategory.length) return {ok:false,status:409,error:'Le montant initial de cette épargne est déjà enregistré'};
  if (input.kind!=='opening'&&!sameCategory.some(function(event){return event.kind==='opening';})) {
    return {ok:false,status:409,error:'Enregistre d’abord le montant initial de cette épargne'};
  }
  let balance;
  try { balance=treasuryLedger.savingsBalances(events)[input.category].balance; }
  catch (error) { return {ok:false,status:409,error:'Journal d’épargne invalide : '+error.message}; }
  if (input.kind==='consume'&&Number(input.amount)>balance) return {ok:false,status:409,error:'Solde d’épargne insuffisant'};
  const event={id:input.id,kind:input.kind,date:input.date,enteredAt:new Date().toISOString(),role:'fondateur',
    category:input.category,amount:Number(input.amount),label:input.label.trim(),linkedId:''};
  try { treasuryLedger.savingsBalances(events.concat([event])); }
  catch (error) { return {ok:false,status:409,error:error.message||'Mouvement d’épargne invalide'}; }
  const result=await appendSheetRows(sid,'Epargne_Fondateur!A:I',[[event.id,event.kind,event.date,event.enteredAt,
    event.role,event.category,event.amount,event.label,event.linkedId]],headers);
  return result.ok?{ok:true}:result;
}

async function appendTreasuryEvents(sid,role,requested,headers,cycleMode) {
  return withFinancialLock(sid,'Tresorerie',function(){
    return appendTreasuryEventsUnlocked(sid,role,requested,headers,cycleMode);
  });
}

function validTreasuryAssignment(event) {
  return event&&typeof event==='object'&&!Array.isArray(event)
    &&Object.keys(event).length===5
    &&Object.keys(event).every(function(key){return ['id','action','openingId','cycleStart','cycleNumber'].indexOf(key)>=0;})
    &&typeof event.id==='string'&&/^[a-zA-Z0-9_-]{16,80}$/.test(event.id)
    &&['assign','revoke','exclude','unexclude'].indexOf(event.action)>=0
    &&typeof event.openingId==='string'&&/^[a-zA-Z0-9_-]{16,80}$/.test(event.openingId)
    &&treasuryLedger.isDay(event.cycleStart)
    &&Number.isSafeInteger(event.cycleNumber)&&event.cycleNumber>0&&event.cycleNumber<=999999;
}

function sameTreasuryAssignment(a,b) {
  return a.id===b.id&&a.action===b.action&&a.openingId===b.openingId
    &&a.cycleStart===b.cycleStart&&a.cycleNumber===b.cycleNumber;
}

async function appendTreasuryAssignmentsUnlocked(sid,requested,headers) {
  if (!Array.isArray(requested)||!requested.length||requested.length>20) {
    return {ok:false,error:'Attributions de trésorerie invalides'};
  }
  const requestedIds=new Set();
  for (const event of requested) {
    if (!validTreasuryAssignment(event)||requestedIds.has(event.id)) return {ok:false,error:'Attribution de trésorerie invalide ou ID répété'};
    requestedIds.add(event.id);
  }
  let sources;
  try {
    sources=await Promise.all([
      readInternalSheetRows(sid,'Tresorerie!A1:K10000',headers),
      readInternalSheetRows(sid,'Tresorerie_Cycles!A1:F10000',headers),
      readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers)
    ]);
  } catch (error) {
    return {ok:false,status:502,error:'Lecture des journaux ou de la configuration du cycle impossible'};
  }
  const treasuryRows=sources[0],assignmentRows=sources[1];
  if (JSON.stringify(treasuryRows[0]||[])!==JSON.stringify(TREASURY_HEADERS)
    ||JSON.stringify(assignmentRows[0]||[])!==JSON.stringify(TREASURY_ASSIGNMENT_HEADERS)) {
    return {ok:false,status:409,error:'En-têtes financiers absents ou inattendus; initialisation requise'};
  }
  let treasury;
  try { treasury=treasuryLedger.eventsFromRows(treasuryRows.slice(1)); }
  catch (error) { return {ok:false,status:409,error:'Journal de trésorerie invalide : '+error.message}; }
  const history=new Map(),active=new Map(),excluded=new Map();
  for (const row of assignmentRows.slice(1)) {
    if (Array.isArray(row)&&row.every(function(cell){return cell===''||cell===null||cell===undefined;})) continue;
    if (!Array.isArray(row)||row.length!==6
      ||!(typeof row[4]==='number'||(typeof row[4]==='string'&&/^[1-9]\d{0,5}$/.test(row[4])))
      ||typeof row[5]!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(row[5])||!Number.isFinite(Date.parse(row[5]))) {
      return {ok:false,status:409,error:'Journal des attributions invalide'};
    }
    const event={id:row[0],action:row[1],openingId:row[2],cycleStart:row[3],cycleNumber:Number(row[4])};
    if (!validTreasuryAssignment(event)||history.has(event.id)) return {ok:false,status:409,error:'Journal des attributions invalide'};
    const source=treasury.find(entry=>entry.id===event.openingId);
    if (!source||!['opening','expense'].includes(source.kind)
      ||(['exclude','unexclude'].includes(event.action)&&source.kind!=='expense')) {
      return {ok:false,status:409,error:'Journal des attributions invalide'};
    }
    const previous=active.get(event.openingId);
    const exclusionKey=event.openingId+'|'+event.cycleStart+'#'+event.cycleNumber;
    if (event.action==='assign') {
      if (previous||excluded.has(exclusionKey)) return {ok:false,status:409,error:'Journal des attributions contradictoire'};
      active.set(event.openingId,event);
    } else if (event.action==='revoke') {
      if (!previous||previous.cycleStart!==event.cycleStart||previous.cycleNumber!==event.cycleNumber) {
        return {ok:false,status:409,error:'Journal des attributions contradictoire'};
      }
      active.delete(event.openingId);
    } else if (event.action==='exclude') {
      if (excluded.has(exclusionKey)||(previous&&previous.cycleStart===event.cycleStart&&previous.cycleNumber===event.cycleNumber)) {
        return {ok:false,status:409,error:'Journal des attributions contradictoire'};
      }
      excluded.set(exclusionKey,event);
    } else {
      if (!excluded.has(exclusionKey)) return {ok:false,status:409,error:'Journal des attributions contradictoire'};
      excluded.delete(exclusionKey);
    }
    history.set(event.id,event);
  }
  const staged=[];
  let archivedCycles=null;
  for (const event of requested) {
    const previous=history.get(event.id);
    if (previous) {
      if (!sameTreasuryAssignment(previous,event)) return {ok:false,status:409,error:'Identifiant d’attribution déjà utilisé'};
      continue;
    }
    const config=sources[2][0]||[];
    const configNumber=config[18]===''||config[18]===undefined||config[18]===null?1:Number(config[18]);
    if (!projectionModule.normalizeSheetDay(config[0])||!Number.isSafeInteger(configNumber)||configNumber<1||configNumber>999999) {
      return {ok:false,status:409,error:'Configuration du cycle invalide'};
    }
    const currentCycle=projectionModule.normalizeSheetDay(config[0])===event.cycleStart&&configNumber===event.cycleNumber;
    const openings=treasury.filter(function(entry){return entry.id===event.openingId;});
    if (openings.length!==1||!['opening','expense'].includes(openings[0].kind)
      ||(['exclude','unexclude'].includes(event.action)&&openings[0].kind!=='expense')
      ||treasury.some(function(entry){return ['opening_reversal','reversal'].includes(entry.kind)&&entry.linkedId===event.openingId;})) {
      return {ok:false,status:409,error:'Écriture financière absente ou annulée'};
    }
    let cycleEnd=dakarToday();
    if (!currentCycle) {
      if (openings[0].kind!=='expense') return {ok:false,status:409,error:'Rattachement historique réservé aux dépenses'};
      if (archivedCycles===null) {
        try {archivedCycles=await readInternalSheetRows(sid,'Historique_Cycles!A2:AC',headers);}
        catch (error) {return {ok:false,status:502,error:'Lecture des cycles archivés impossible'};}
      }
      const sameStart=archivedCycles.filter(function(row){return projectionModule.normalizeSheetDay(row&&row[0])===event.cycleStart;});
      if (sameStart.some(function(row){const n=Number(row[27]);return !Number.isSafeInteger(n)||n<1||n>999999;})) {
        return {ok:false,status:409,error:'Identité de cycle archivé invalide : vérification nécessaire'};
      }
      const candidates=sameStart.filter(function(row){return Number(row[27])===event.cycleNumber;});
      if (candidates.length!==1||!projectionModule.normalizeSheetDay(candidates[0][1])
        ||projectionModule.normalizeSheetDay(candidates[0][1])<event.cycleStart) {
        return {ok:false,status:409,error:'Cycle archivé absent, dupliqué ou invalide'};
      }
      const archiveId=event.cycleStart+'|'+event.cycleNumber;
      const snapshotMatches=archivedCycles.filter(function(row){
        try {const saved=JSON.parse(row&&row[28]);return saved&&saved.id===archiveId;} catch (error) {return false;}
      });
      if (snapshotMatches.length!==1||snapshotMatches[0]!==candidates[0]) {
        return {ok:false,status:409,error:'Identité du snapshot archivé absente ou dupliquée'};
      }
      cycleEnd=projectionModule.normalizeSheetDay(candidates[0][1]);
      let snapshot;
      try {snapshot=JSON.parse(candidates[0][28]);} catch (error) {
        return {ok:false,status:409,error:'Snapshot du cycle archivé invalide'};
      }
      if (!snapshot||snapshot.id!==archiveId
        ||!snapshot.snapshot||projectionModule.normalizeSheetDay(snapshot.snapshot.dateDebut)!==event.cycleStart
        ||projectionModule.normalizeSheetDay(snapshot.snapshot.dateFin)!==cycleEnd
        ||Number(snapshot.snapshot.numCycle||1)!==event.cycleNumber) {
        return {ok:false,status:409,error:'Snapshot du cycle archivé incohérent'};
      }
    }
    if (openings[0].kind==='expense'
      && ((event.action==='assign'&&(openings[0].date<event.cycleStart||(!currentCycle&&openings[0].date>cycleEnd)))
        || (['exclude','unexclude'].includes(event.action)&&openings[0].date!==event.cycleStart
          &&(currentCycle||openings[0].date!==cycleEnd)))) {
      return {ok:false,status:409,error:'Date de dépense incompatible avec ce cycle'};
    }
    const current=active.get(event.openingId);
    const exclusionKey=event.openingId+'|'+event.cycleStart+'#'+event.cycleNumber;
    if (event.action==='assign') {
      if (current||excluded.has(exclusionKey)) return {ok:false,status:409,error:'Écriture déjà affectée ou exclue de ce cycle'};
      active.set(event.openingId,event);
    } else if (event.action==='revoke') {
      if (!current||current.cycleStart!==event.cycleStart||current.cycleNumber!==event.cycleNumber) {
        return {ok:false,status:409,error:'Attribution active exacte introuvable'};
      }
      active.delete(event.openingId);
    } else if (event.action==='exclude') {
      if (excluded.has(exclusionKey)||(current&&current.cycleStart===event.cycleStart&&current.cycleNumber===event.cycleNumber)) {
        return {ok:false,status:409,error:'Écriture déjà affectée ou exclue de ce cycle'};
      }
      excluded.set(exclusionKey,event);
    } else {
      if (!excluded.has(exclusionKey)) return {ok:false,status:409,error:'Exclusion active introuvable'};
      excluded.delete(exclusionKey);
    }
    history.set(event.id,event);
    staged.push(event);
  }
  if (!staged.length) return {ok:true,duplicate:true};
  if (assignmentRows.length+staged.length>10000||treasuryRows.length>=10000) {
    return {ok:false,status:409,error:'Limite de lecture du journal financier atteinte'};
  }
  const now=new Date().toISOString();
  try {
    const result=await appendSheetRows(sid,'Tresorerie_Cycles!A:F',staged.map(function(event){
      return [event.id,event.action,event.openingId,event.cycleStart,event.cycleNumber,now];
    }),headers);
    if (result.ok) return {ok:true};
  } catch (error) { /* The append may have succeeded despite a lost response. */ }
  return {ok:false,status:502,error:'Écriture des attributions non confirmée; réessaie avec les mêmes identifiants'};
}

async function appendTreasuryAssignments(sid,requested,headers) {
  return withFinancialLock(sid,'Tresorerie',function(){
    return appendTreasuryAssignmentsUnlocked(sid,requested,headers);
  });
}

async function readTreasuryAssignments(sid,baseUrl,headers) {
  try {
    const response=await fetch(baseUrl+'?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING',{headers});
    const result=await response.json();
    if (response.ok&&result&&!result.error) return {ok:true,values:result.values||[]};
  } catch (error) { /* Verify the sheet really is absent before using the compatibility fallback. */ }
  try {
    const response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title)`,{headers});
    const metadata=await response.json();
    if (response.ok&&metadata&&!metadata.error&&Array.isArray(metadata.sheets)&&metadata.sheets.length>0
      &&metadata.sheets.every(function(sheet){return sheet&&sheet.properties&&typeof sheet.properties.title==='string';})
      &&!metadata.sheets.some(function(sheet){return sheet.properties.title==='Tresorerie_Cycles';})) {
      return {ok:true,values:[TREASURY_ASSIGNMENT_HEADERS]};
    }
  } catch (error) { /* A metadata failure is not proof of absence. */ }
  return {ok:false,error:'Lecture du journal des attributions impossible'};
}

async function appendFounderSavings(sid,input,headers) {
  return withFinancialLock(sid,'Epargne_Fondateur',function(){
    return appendFounderSavingsUnlocked(sid,input,headers);
  });
}

export default async function handler(req, res) {
  const reqOrigin = req.headers.origin || '';
  const originOk = isAllowedOrigin(reqOrigin);
  if (!originOk) {
    return res.status(403).json({ error: 'Origin non autorise' });
  }

  if (reqOrigin) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Token');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const sessionToken = req.headers['x-session-token'];
  const sessionPayload = verifySession(sessionToken);
  if (!sessionPayload) {
    return res.status(401).json({ error: 'Session invalide' });
  }

  let { action, sid, range, values, data, requests, updates, events } = req.body || {};
  const configAppSync=action==='syncConfigApp';
  const configAppMutation=isConfigAppMutation(action,range,data);
  let configObjectiveUpdates=null;
  if (configAppSync) {
    if (['fondateur','rga'].indexOf(normalizeRole(sessionPayload.role))<0||String(sid)!==String(process.env.SID_FONDATEUR)
      ||range!=='Config_App!A:B') {
      return res.status(403).json({ok:false,error:'Synchronisation de configuration non autorisée'});
    }
    const expected=req.body.expectedConfigApp;
    if (!Array.isArray(values)||!values.length||values.length>200
      ||values.some(function(row){return !Array.isArray(row)||row.length!==2
        ||typeof row[0]!=='string'||!row[0]||typeof row[1]!=='string';})
      ||new Set(values.map(function(row){return row[0];})).size!==values.length
      ||!Array.isArray(expected)||expected.length>200
      ||!Array.isArray(req.body.baselineConfigApp)||!Array.isArray(req.body.baselineLocalConfigApp)) {
      return res.status(400).json({ok:false,error:'Configuration à synchroniser invalide'});
    }
    if (normalizeRole(sessionPayload.role)==='rga') {
      try {
        configObjectiveUpdates=Object.fromEntries(values.map(function(row){return [row[0],JSON.parse(row[1])];}));
      } catch (error) {
        return res.status(400).json({ok:false,error:'Objectifs à synchroniser invalides'});
      }
    }
    action='batchUpdateValues';
    data=[{range:'Config_App!A1',values:values}];
  }
  if (!action || !sid || !range) {
    if (['batchUpdateSpreadsheet', 'batchUpdateValues', 'updateObjectives', 'ensureHistoryGrid', 'ensureCycleFicheGrid'].indexOf(action) === -1) {
      return res.status(400).json({ error: 'Paramètres manquants' });
    }
  }

  if (['read', 'readCommercialHistory', 'append', 'appendTableRow', 'write', 'clear', 'batchUpdateSpreadsheet', 'batchUpdateValues', 'beginCycleTransition', 'updateObjectives', 'syncSopProjection', 'ensureHistoryGrid', 'ensureCycleFicheGrid', 'appendParcoursJournal', 'readRgaContact',
    'ensureTreasury', 'readTreasury', 'appendTreasuryEvents', 'readTreasuryAssignments', 'appendTreasuryAssignments', 'readFounderSavings', 'appendFounderSavings',
    'readCycleOpening', 'recordCycleOpening', 'readCycleTreasury', 'appendCycleTreasuryEvents',
    'saveParcoursQuarantine', 'readParcoursQuarantine', 'readParcoursDecisions', 'saveStandaloneDeathReport', 'decideParcoursDeath'].indexOf(action) === -1) {
    return res.status(400).json({ error: 'Action inconnue' });
  }

  var auth = configObjectiveUpdates
    ? authorizeSheetsAccess(sessionPayload,sid,'','updateObjectives',{updates:configObjectiveUpdates})
    : action==='appendTableRow'
    ? authorizeTableRowAppend(sessionPayload,sid,range,values)
    : authorizeSheetsAccess(sessionPayload, sid, range, action, { data: data, requests: requests, updates: updates, values: values, events: events });
  if (!auth.ok) {
    return res.status(403).json({ error: auth.err || 'Accès refusé' });
  }
  if (action==='write'&&['Pesees','Pesees_Suivi'].indexOf(String(range||'').split('!')[0])>=0
    &&range!=='Pesees_Suivi!A1') {
    return res.status(403).json({ok:false,error:'Les pesées passent par l’allocation serveur. Actualise l’application.'});
  }
  if (action==='clear'&&['Pesees','Pesees_Suivi'].indexOf(String(range||'').split('!')[0])>=0) {
    return res.status(403).json({ok:false,error:'L’historique des pesées ne peut pas être effacé par une écriture générique'});
  }
  if (action==='write'&&String(range||'').split('!')[0]==='Sante_Mortalite') {
    return res.status(403).json({ok:false,error:'Les soins passent par l’allocation serveur. Actualise l’application.'});
  }
  const appendTableSheet=action==='append'&&tableRowWriteModule.TABLES[String(range||'').split('!')[0]];
  if (appendTableSheet&&!(String(range)==='Stock_Nourriture!A:G'
    &&normalizeRole(sessionPayload.role)==='gerant')) {
    return res.status(403).json({ok:false,error:'Les tableaux formatés doivent passer par l’allocation serveur'});
  }

  let configAppQueueStore=null,configAppQueueKey=null,configAppQueueTicket=null,configAppQueueAcquired=false;
  if (configAppMutation) {
    try {
      configAppQueueStore=createSheetsIdempotencyStore();
      configAppQueueKey='boanr:config-app:queue:'+encodeURIComponent(process.env.SID_FONDATEUR||'');
      configAppQueueTicket='config:'+randomUUID();
      if (!await configAppQueueStore.enqueueOrdered(configAppQueueKey,configAppQueueTicket,600,180)) {
        return res.status(503).json({ok:false,error:'File de configuration indisponible; aucune écriture effectuée'});
      }
    } catch (error) {
      return res.status(503).json({ok:false,error:'File de configuration indisponible; aucune écriture effectuée'});
    }
  }

  let token;
  try {
    token = await getGoogleToken();
  } catch (e) {
    if (configAppQueueTicket) await finishConfigAppQueue(configAppQueueStore,configAppQueueKey,configAppQueueTicket,false);
    return res.status(502).json({ error: 'Service Google indisponible' });
  }
  if (!token) {
    if (configAppQueueTicket) await finishConfigAppQueue(configAppQueueStore,configAppQueueKey,configAppQueueTicket,false);
    return res.status(502).json({ error: 'Service Google indisponible' });
  }

  // ⚠️ Encoder UNIQUEMENT le nom de la feuille, pas la plage A1
  // encodeURIComponent(':') = '%3A' → Sheets API rejette avec "unable to parse range"
  const parts = String(range || '').split('!');
  const valueInputOption = parts[0] === 'Contacts_Refs' ? 'RAW' : 'USER_ENTERED';
  const enc = encodeURIComponent(parts[0] || '') + (parts[1] ? '!' + parts[1] : '');
  const baseUrl = enc ? `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${enc}` : '';
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  let cycleMutationLease=null,cycleTransitionStore=null,cycleTransitionMutationAuthorized=false,
    configAppExpectedResult=null,configAppNextBaseline=null;
  try {
    let response, responseData;
    if (action==='beginCycleTransition') {
      const transitionId=req.body.cycleTransitionId;
      if (normalizeRole(sessionPayload.role)!=='fondateur'
        ||typeof transitionId!=='string'||!/^([a-zA-Z0-9_-]){16,80}$/.test(transitionId)
        ||!Array.isArray(values)||values.length!==19) {
        return res.status(400).json({ok:false,error:'Identité de transition invalide'});
      }
      const day=projectionModule.normalizeSheetDay(values[0]),number=Number(values[18]||1);
      if (!day||!Number.isInteger(number)||number<1||number>999999||typeof values[13]!=='string') {
        return res.status(400).json({ok:false,error:'Configuration du nouveau cycle invalide'});
      }
      let animals;
      try {animals=JSON.parse(values[13]);}
      catch (error) {return res.status(400).json({ok:false,error:'Registre des bêtes du nouveau cycle invalide'});}
      if (!Array.isArray(animals)) return res.status(400).json({ok:false,error:'Registre des bêtes du nouveau cycle invalide'});
      cycleMutationLease=await acquireParcoursCycleLease(process.env.SID_FONDATEUR);
      if (!cycleMutationLease.ok) return res.status(cycleMutationLease.status).json({ok:false,error:cycleMutationLease.error});
      const transitionState=await readCycleTransition(cycleMutationLease.store);
      if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
      const targetIdentity=cycleIdentityFingerprint(values);
      if (transitionState.active) {
        if (transitionState.active.id===transitionId&&transitionState.active.value.row===targetIdentity) {
          return res.status(200).json({ok:true,resumed:true});
        }
        return res.status(409).json({ok:false,error:'Une autre transition de cycle est déjà en cours'});
      }
      if (req.body.cycleLedgerVersion!==1) {
        return res.status(409).json({ok:false,error:'Actualise l’application et renseigne l’ouverture financière avant une nouvelle transition'});
      }
      const cycleSids=[process.env.SID_FONDATEUR,process.env.SID_GERANT]
        .filter(function(target,index,all){return target&&all.indexOf(target)===index;});
      let currentRows,incidentCopies,archivedRows,firstFicheRows;
      try {
        currentRows=await Promise.all(cycleSids.map(function(target){
          return readInternalSheetRows(target,'Config_Cycle!A1:S1',headers);
        }));
        incidentCopies=await Promise.all(cycleSids.map(function(target){
          return readInternalSheetRows(target,'Incidents!A5:G500',headers);
        }));
        archivedRows=await readArchivedCycleRows(process.env.SID_FONDATEUR,headers);
        firstFicheRows=await Promise.all(cycleSids.map(function(target){
          return readTableRowsStrict(target,'Fiche_Quotidienne',4,4,'Z',headers);
        }));
      } catch (error) {
        return res.status(502).json({ok:false,error:'Cycle, archives, signalements ou ligne 4 des fiches impossibles à vérifier; archivage non commencé'});
      }
      if (firstFicheRows.some(function(rows){
        return rows.length>1||rows.some(function(row){
          return !Array.isArray(row)||row.length>26||row.some(function(cell){
            return cell!==null&&['string','number','boolean'].indexOf(typeof cell)<0;
          });
        });
      })) {
        return res.status(502).json({ok:false,error:'Lecture de la ligne 4 des fiches invalide; archivage non commencé'});
      }
      const occupiedFicheIndex=firstFicheRows.findIndex(function(rows){
        return rows.some(function(row){return row.some(function(cell){
          return cell!==null&&cell!==undefined&&cell!=='';
        });});
      });
      if (occupiedFicheIndex>=0) {
        const workbook=cycleSids[occupiedFicheIndex]===process.env.SID_FONDATEUR?'Fondateur':'Gérant';
        return res.status(409).json({ok:false,error:'Fiche_Quotidienne ligne 4 non vide dans le classeur '+workbook+
          ' : cette ligne est hors nettoyage et archive. Vérifie son contenu avant de démarrer le cycle.'});
      }
      const currentIdentities=currentRows.map(function(rows){
        const row=rows[0]||[];
        if (!row.some(function(cell){return cell!==''&&cell!==null&&cell!==undefined;})) return '';
        const currentDay=projectionModule.normalizeSheetDay(row[0]),currentNumber=Number(row[18]||1);
        return currentDay&&Number.isInteger(currentNumber)&&currentNumber>=1&&currentNumber<=999999
          ?currentDay+'#'+currentNumber:null;
      });
      if (currentIdentities.some(function(identity){return identity===null||identity!==currentIdentities[0];})) {
        return res.status(409).json({ok:false,error:'Cycles actuels illisibles ou différents entre les classeurs; vérification requise'});
      }
      if (currentRows.some(function(rows){
        const row=Array.isArray(rows)&&rows[0],currentDay=row&&projectionModule.normalizeSheetDay(row[0]);
        const currentNumber=Number(row&&row[18]||1);
        return currentDay===day&&Number.isInteger(currentNumber)&&currentNumber===number;
      })) {
        return res.status(409).json({ok:false,error:'La date et le numéro du cycle sont déjà actifs dans un classeur'});
      }
      for (const row of archivedRows) {
        if (!row.length||row.every(function(cell){return cell===''||cell===null||cell===undefined;})) continue;
        const archivedDay=projectionModule.normalizeSheetDay(row[0]);
        if (row.length<=15) {
          return res.status(409).json({ok:false,error:'Une archive courte peut être ancienne ou tronquée; vérification requise avant la transition'});
        }
        const archivedNumber=Number(row[27]);
        if (!archivedDay||!Number.isInteger(archivedNumber)||archivedNumber<1||archivedNumber>999999) {
          return res.status(409).json({ok:false,error:'Une archive de cycle est illisible ou sans numéro; vérification requise avant la transition'});
        }
        if (archivedDay===day&&archivedNumber===number) {
          return res.status(409).json({ok:false,error:'La date et le numéro sont déjà utilisés par un cycle archivé'});
        }
      }
      if (incidentCopies.some(function(rows){
        return !Array.isArray(rows)||rows.some(function(row){
          return row&&String(row[2]||'').trim().toLowerCase()==='décès à confirmer'
            &&String(row[6]||'').trim().toUpperCase()!=='OUI';
        });
      })) return res.status(409).json({ok:false,error:'Décision RGA requise avant de modifier le cycle'});
      let reservation;
      try {
        reservation=await cycleMutationLease.store.reserve(cycleTransitionKey(),{
          status:'pending',eventId:'cycle-transition:'+transitionId,row:targetIdentity,openingRequired:true
        },0);
      } catch (error) {
        return res.status(503).json({ok:false,error:'Transition du cycle impossible à enregistrer; archivage non commencé'});
      }
      if (!reservation||reservation.state!=='reserved') {
        return res.status(409).json({ok:false,error:'Une autre transition de cycle est déjà en cours'});
      }
      return res.status(200).json({ok:true,resumed:false});
    }

    const configUpdates=cycleConfigUpdates(action,range,values,data);
    if (configUpdates.length) {
      cycleMutationLease=await acquireParcoursCycleLease(process.env.SID_FONDATEUR);
      if (!cycleMutationLease.ok) return res.status(cycleMutationLease.status).json({ok:false,error:cycleMutationLease.error});
      const transitionState=await readCycleTransition(cycleMutationLease.store);
      if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
      const requestedTransitionId=req.body.cycleTransitionId;
      if (transitionState.active&&requestedTransitionId!==transitionState.active.id) {
        return res.status(409).json({ok:false,error:'Un changement de cycle est en cours; reprends sa synchronisation'});
      }
      let currentRows;
      try {currentRows=await readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers);}
      catch (error) {return res.status(502).json({ok:false,error:'Configuration du cycle impossible à vérifier; aucune écriture effectuée'});}
      const current=currentRows[0]||[];
      if (req.body.expectedCycle!==undefined) {
        const currentCycle=projectionModule.normalizeSheetDay(current[0])+'#'+Number(current[18]||1);
        if (!/^\d{4}-\d{2}-\d{2}#[1-9]\d{0,5}$/.test(String(req.body.expectedCycle))
          ||req.body.expectedCycle!==currentCycle) {
          return res.status(409).json({ok:false,error:'Cycle modifié; aucune écriture effectuée'});
        }
      }
      if (req.body.expectedCycleConfig!==undefined) {
        const expectedConfig=req.body.expectedCycleConfig;
        const projectedKeys={G:'objectifPrix',P:'dureeMois',R:'prixAlim'};
        if (typeof req.body.expectedCycle!=='string'||!expectedConfig||typeof expectedConfig!=='object'||Array.isArray(expectedConfig)
          ||configUpdates.some(function(update){
            return !/^Config_Cycle![GMPQR]1$/.test(update.range)
              ||!Array.isArray(update.values)||update.values.length!==1||!Array.isArray(update.values[0])
              ||update.values[0].length!==1;
          })
          ||Object.keys(expectedConfig).some(function(key){
            return ['objectifPrix','dureeMois','prixAlim'].indexOf(key)<0||typeof expectedConfig[key]!=='string';
          })) return res.status(400).json({ok:false,error:'Référence du cycle invalide'});
        const projected=configUpdates.filter(function(update){
          return /^Config_Cycle![GPR]1$/.test(update.range);
        });
        if (projected.some(function(update){
          const key=projectedKeys[update.range.split('!')[1][0]];
          return !Array.isArray(update.values)||update.values.length!==1||!Array.isArray(update.values[0])
            ||update.values[0].length!==1||!Object.prototype.hasOwnProperty.call(expectedConfig,key)
            ||!configAppValuesEqual(expectedConfig[key],JSON.stringify(update.values[0][0]));
        })||Object.keys(expectedConfig).length!==projected.length) {
          return res.status(400).json({ok:false,error:'Référence du cycle invalide'});
        }
        if (projected.length) {
          let appRows;
          try {appRows=await readConfigAppRows(process.env.SID_FONDATEUR,headers);}
          catch (error) {return res.status(502).json({ok:false,error:'Configuration impossible à vérifier; aucune écriture effectuée'});}
          const app=new Map(appRows.map(function(row){return [row[0],row[1]];}));
          if (Object.keys(expectedConfig).some(function(key){
            return !app.has(key)||!configAppValuesEqual(app.get(key),expectedConfig[key]);
          })) return res.status(409).json({ok:false,error:'Réglage modifié ailleurs; copie du cycle non écrite'});
        }
      }
      let identityChanged=false,candidateCycle=current.slice();
      for (const update of configUpdates) {
        const match=/^Config_Cycle!([A-Z]+)1(?::([A-Z]+)1)?$/.exec(update.range);
        const matrix=update.values;
        if (!match||!Array.isArray(matrix)||matrix.length!==1||!Array.isArray(matrix[0])) {
          return res.status(400).json({ok:false,error:'Mise à jour de cycle invalide'});
        }
        const startColumn=columnNumber(match[1]);
        matrix[0].forEach(function(value,index){candidateCycle[startColumn-1+index]=value;});
        if (projectionModule.normalizeSheetDay(current[0])!==projectionModule.normalizeSheetDay(candidateCycle[0])
          ||Number(current[18]||1)!==Number(candidateCycle[18]||1)
          ||String(current[13]||'')!==String(candidateCycle[13]||'')) identityChanged=true;
      }
      const requestedIdentity=cycleIdentityFingerprint(candidateCycle);
      if (identityChanged) {
        if (normalizeRole(sessionPayload.role)!=='fondateur'
          ||typeof requestedTransitionId!=='string'||!/^([a-zA-Z0-9_-]){16,80}$/.test(requestedTransitionId)) {
          return res.status(403).json({ok:false,error:'Un changement de cycle doit passer par la transition sécurisée du fondateur'});
        }
        if (!transitionState.active) {
          return res.status(409).json({ok:false,error:'La transition doit être démarrée avant de modifier le cycle'});
        }
        if (transitionState.active.value.row!==requestedIdentity) {
          return res.status(409).json({ok:false,error:'Une transition différente est déjà en cours'});
        }
        const cycleSids=[process.env.SID_FONDATEUR,process.env.SID_GERANT]
          .filter(function(target,index,all){return target&&all.indexOf(target)===index;});
        let incidentCopies;
        try {
          incidentCopies=await Promise.all(cycleSids.map(function(target){
            return readInternalSheetRows(target,'Incidents!A5:G500',headers);
          }));
        } catch (error) {return res.status(502).json({ok:false,error:'Signalements impossibles à vérifier; cycle non modifié'});}
        const unresolved=incidentCopies.some(function(rows){
          return !Array.isArray(rows)||rows.some(function(row){
            return row&&String(row[2]||'').trim().toLowerCase()==='décès à confirmer'
              &&String(row[6]||'').trim().toUpperCase()!=='OUI';
          });
        });
        if (unresolved) return res.status(409).json({ok:false,error:'Décision RGA requise avant de modifier le cycle'});
      } else if (transitionState.active&&transitionState.active.value.row!==requestedIdentity) {
        return res.status(409).json({ok:false,error:'Écriture refusée pendant une transition de cycle'});
      }
    }

    if (action==='saveStandaloneDeathReport') {
      const managerSid=process.env.SID_GERANT;
      if (!managerSid) return res.status(503).json({ok:false,error:'Classeur du gérant non configuré; signalement conservé sur le téléphone'});
      const directConfig=process.env.UPSTASH_REDIS_REST_URL||process.env.UPSTASH_REDIS_REST_TOKEN;
      let store;
      try {
        store=createIdempotencyStore({
          url:directConfig?process.env.UPSTASH_REDIS_REST_URL:process.env.KV_REST_API_URL,
          token:directConfig?process.env.UPSTASH_REDIS_REST_TOKEN:process.env.KV_REST_API_TOKEN,
          fetch:fetch
        });
      } catch (error) {
        return res.status(503).json({ok:false,error:'Protection indisponible; signalement conservé sur le téléphone'});
      }
      const result=await deathReportModule.save({
        founderSid:sid,managerSid:managerSid,store:store,fetch:fetch,headers:headers,fingerprintKey:process.env.SESSION_SECRET,
        prepareHealthStorage:function(target){return prepareCycleStorageColumn(target,headers,'Sante_Mortalite');},
        prepareIncidentStorage:function(target){return prepareCycleStorageColumn(target,headers,'Incidents');},
        readSales:function(){
          return commercialHistory.readHistory('Ventes_Betes',process.env,function(source,sourceRange){
            return readInternalSheetRows(source,sourceRange,headers);
          });
        }
      },values);
      return res.status(result.status||200).json(result);
    }

    if (action==='decideParcoursDeath') {
      const managerSid=process.env.SID_GERANT;
      if (!managerSid) return res.status(503).json({ok:false,error:'Classeur du gérant non configuré; aucune décision effectuée'});
      const directConfig=process.env.UPSTASH_REDIS_REST_URL||process.env.UPSTASH_REDIS_REST_TOKEN;
      let store;
      try {
        store=createIdempotencyStore({
          url:directConfig?process.env.UPSTASH_REDIS_REST_URL:process.env.KV_REST_API_URL,
          token:directConfig?process.env.UPSTASH_REDIS_REST_TOKEN:process.env.KV_REST_API_TOKEN,
          fetch:fetch
        });
      } catch (error) {
        return res.status(503).json({ok:false,error:'Protection indisponible; aucune décision effectuée'});
      }
      const result=await deathReportModule.decide({
        founderSid:sid,managerSid:managerSid,store:store,fetch:fetch,headers:headers,fingerprintKey:process.env.SESSION_SECRET,
        prepareHealthStorage:function(target){return prepareCycleStorageColumn(target,headers,'Sante_Mortalite');},
        prepareIncidentStorage:function(target){return prepareCycleStorageColumn(target,headers,'Incidents');}
      },values);
      return res.status(result.status||200).json(result);
    }

    if (action==='saveParcoursQuarantine' || action==='readParcoursQuarantine' || action==='readParcoursDecisions') {
      const options={sid:sid,fetch:fetch,headers:headers};
      let result;
      if (action==='readParcoursQuarantine') {
        result=await quarantineModule.list(options,values);
      } else if (action==='readParcoursDecisions') {
        try { options.store=createSheetsIdempotencyStore(); }
        catch (error) { return res.status(503).json({ok:false,error:'Protection indisponible; décisions non vérifiées'}); }
        result=await quarantineModule.findDecisions(options,values);
      } else {
        if (values.cycle) {
          const managerSid=process.env.SID_GERANT;
          if (!managerSid) return res.status(503).json({ok:false,error:'Cycle impossible à vérifier; copie non transmise'});
          let cycles;
          try {
            cycles=await Promise.all([sid,managerSid].filter(function(target,index,all){return all.indexOf(target)===index;})
              .map(function(target){return readInternalSheetRows(target,'Config_Cycle!A1:S1',headers);}));
          } catch (error) {
            return res.status(502).json({ok:false,error:'Cycle impossible à vérifier; copie non transmise'});
          }
          const keys=cycles.map(function(rows){
            const row=rows[0],day=row&&projectionModule.normalizeSheetDay(row[0]),number=row&&Number(row[18]||1);
            return day&&Number.isInteger(number)&&number>=1&&number<=999999?day+'#'+number:'';
          });
          if (keys.some(function(key){return !key||key!==keys[0];})) {
            return res.status(409).json({ok:false,error:'Cycles illisibles ou différents; copie non transmise'});
          }
          if (['conflit','decision','correction'].indexOf(values.kind)>=0 && values.cycle!==keys[0]) {
            return res.status(409).json({ok:false,error:'Le cycle a changé; copie non transmise'});
          }
          if (['conflit','decision','correction'].indexOf(values.kind)<0 && values.cycle===keys[0]) {
            return res.status(409).json({ok:false,error:'Cette saisie appartient au cycle actuel; copie en quarantaine refusée'});
          }
        }
        let decisionLease=null;
        if (['decision','correction'].includes(values.kind)) {
          decisionLease=await acquireParcoursCycleLease(sid);
          if (!decisionLease.ok) return res.status(decisionLease.status).json({ok:false,error:decisionLease.error});
        }
        try {
        if (['decision','correction'].includes(values.kind)) {
          try {
            const transition=await readCycleTransition(decisionLease.store);
            if (!transition.ok) return res.status(transition.status).json({ok:false,error:transition.error});
            if (transition.active) return res.status(409).json({ok:false,error:'Cycle en cours de modification; réessayez'});
            const managerSid=process.env.SID_GERANT;
            const targets=[sid,managerSid].filter(function(target,index,all){return target&&all.indexOf(target)===index;});
            if (!managerSid) throw new Error('Classeur du gérant indisponible');
            const cycles=await Promise.all(targets.map(function(target){
              return readParcoursCycleRows(target,target===managerSid&&target!==sid?'gerant':'fondateur',headers);
            }));
            if (cycles.some(function(rows){
              const row=rows[0],day=row&&projectionModule.normalizeSheetDay(row[0]),number=row&&Number(row[18]||1);
              return !day || !Number.isInteger(number) || day+'#'+number!==values.cycle;
            })) throw new Error('Le cycle a changé; actualisez avant de choisir.');
            const journalRows=await readInternalSheetRows(sid,'Parcours_Gerant!A1:E50000',headers);
            options.store=decisionLease.store;
            options.fingerprintKey=process.env.SESSION_SECRET;
            const recovery=await quarantineModule.recoverReview(options,values);
            if (recovery) return res.status(recovery.status||200).json(recovery);
            if (values.kind==='correction') {
              await quarantineModule.verifyCorrection(options,values,journalRows);
            } else {
              await quarantineModule.verifyDecision(options,values,journalRows);
            }
            options.journalRows=journalRows;
          } catch (error) {
            return res.status(409).json({ok:false,error:error&&error.message||'Versions impossibles à vérifier'});
          }
        }
        try {
          const directConfig=process.env.UPSTASH_REDIS_REST_URL||process.env.UPSTASH_REDIS_REST_TOKEN;
          options.store=createIdempotencyStore({
            url:directConfig?process.env.UPSTASH_REDIS_REST_URL:process.env.KV_REST_API_URL,
            token:directConfig?process.env.UPSTASH_REDIS_REST_TOKEN:process.env.KV_REST_API_TOKEN,
            fetch:fetch
          });
        } catch (error) {
          return res.status(503).json({ok:false,error:'Protection indisponible; aucune copie en quarantaine'});
        }
        options.fingerprintKey=process.env.SESSION_SECRET;
        result=await quarantineModule.save(options,values);
        } finally { if (decisionLease) await releaseParcoursCycleLease(decisionLease); }
      }
      return res.status(result.status||200).json(result);
    }

    if (action==='appendTableRow') {
      const parsed=tableRowWriteModule.parseRange(range);
      if (!parsed) return res.status(400).json({ok:false,error:'Plage de tableau invalide'});
      const input={sid:sid,range:range,values:values,operationId:req.body.operationId,targetLine:req.body.targetLine};
      let store;
      if (parsed.table.cycleScoped) {
        const cycleParts=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(String(req.body.cycle||''));
        const day=cycleParts&&projectionModule.normalizeSheetDay(cycleParts[1]);
        const cycleSids=[process.env.SID_FONDATEUR,process.env.SID_GERANT]
          .filter(function(target,index,all){return target&&all.indexOf(target)===index;});
        if (!cycleParts||day!==cycleParts[1]||cycleSids.indexOf(String(sid))<0||!process.env.SID_FONDATEUR) {
          return res.status(409).json({ok:false,error:'Cycle de la saisie invalide; elle reste en attente'});
        }
        cycleMutationLease=await acquireParcoursCycleLease(process.env.SID_FONDATEUR);
        if (!cycleMutationLease.ok) return res.status(cycleMutationLease.status).json({ok:false,error:cycleMutationLease.error});
        store=cycleMutationLease.store;
        const transitionState=await readCycleTransition(store);
        if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
        if (transitionState.active) {
          return res.status(409).json({ok:false,error:'Le nouveau cycle est en cours de préparation; saisie conservée'});
        }
        let cycles;
        try {
          cycles=await Promise.all(cycleSids.map(function(target){
            return readInternalSheetRows(target,'Config_Cycle!A1:S1',headers);
          }));
        } catch (error) {
          return res.status(502).json({ok:false,error:'Cycle impossible à vérifier; saisie conservée'});
        }
        const expected=req.body.cycle;
        const matches=cycles.every(function(rows){
          const row=rows[0],cycleDay=row&&projectionModule.normalizeSheetDay(row[0]),number=row&&Number(row[18]||1);
          return cycleDay===cycleParts[1]&&number===Number(cycleParts[2]);
        });
        if (!matches) return res.status(409).json({ok:false,error:'Cycle différent ou illisible; saisie conservée pour vérification'});
        input.cycle=expected;
      } else {
        try {store=createSheetsIdempotencyStore();}
        catch (error) {return res.status(503).json({ok:false,error:'Protection des écritures indisponible; saisie conservée'});}
      }
      if (!parsed.table.cycleScoped) {
        const transitionState=await readCycleTransition(store);
        if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
        if (transitionState.active&&!(parsed.sheet==='Historique_Cycles'
          &&normalizeRole(sessionPayload.role)==='fondateur'&&String(sid)===String(process.env.SID_FONDATEUR)
          &&req.body.cycleTransitionId===transitionState.active.id)) {
          return res.status(409).json({ok:false,error:'Écriture différée pendant la transition du cycle'});
        }
      }
      const result=await tableRowWriteModule.append({
        store:store,
        fingerprintKey:process.env.SESSION_SECRET,
        prepareStorage:function(target,sheet){return prepareCycleStorageColumn(target,headers,sheet);},
        readRows:function(target,sheet,start,end,lastColumn){
          return readTableRowsStrict(target,sheet,start,end,lastColumn,headers);
        },
        readCapacity:function(target){return readTrackedGrid(target,headers,parsed.sheet,tableRowWriteModule.columnNumber(parsed.table.lastColumn));},
        growCapacity:function(target,capacity){return growTrackedGrid(target,capacity,headers,parsed.sheet,tableRowWriteModule.columnNumber(parsed.table.lastColumn));},
        readRow:async function(target,sheet,line,lastColumn){
          const rows=await readTableRowsStrict(target,sheet,line,line,lastColumn,headers);
          return rows[0]||[];
        },
        writeRow:async function(target,sheet,line,lastColumn,rowValues){
          const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(target)
            +'/values/'+encodeURIComponent(sheet)+'!A'+line+':'+lastColumn+line
            +'?valueInputOption='+(sheet==='Contacts_Refs'?'RAW':'USER_ENTERED');
          const response=await fetch(url,{method:'PUT',headers:headers,body:JSON.stringify({values:[rowValues]})});
          const data=await response.json();
          if (!response.ok||!data||data.error||data.updatedRows!==1) throw new Error('Écriture de ligne impossible');
        },
        authorize:async function(rowRange,rowValues){
          const deathGuard=await guardDeathSheetMutation('write',sid,rowRange,rowValues,undefined,headers);
          if (!deathGuard.ok) return {ok:false,status:deathGuard.status,error:deathGuard.error};
          if (parsed.sheet==='Stock_Nourriture'&&normalizeRole(sessionPayload.role)==='gerant') {
            return authorizeSheetsAccess(sessionPayload,sid,'Stock_Nourriture!A:G','append',{values:rowValues});
          }
          const rowAuth=authorizeSheetsAccess(sessionPayload,sid,rowRange,'write',{values:rowValues});
          return rowAuth.ok?rowAuth:{ok:false,status:403,error:rowAuth.err};
        }
      },input);
      return res.status(result.status||200).json(result);
    }

    const deathMutationGuard=await guardDeathSheetMutation(action,sid,range,values,data,headers);
    if (!deathMutationGuard.ok) {
      return res.status(deathMutationGuard.status||403).json({ok:false,error:deathMutationGuard.error});
    }

    if (['append','write','clear','batchUpdateValues','batchUpdateSpreadsheet','ensureCycleFicheGrid','ensureHistoryGrid',
      'appendTreasuryEvents','appendCycleTreasuryEvents','appendTreasuryAssignments','appendFounderSavings','recordCycleOpening','updateObjectives','syncSopProjection'].indexOf(action)>=0
      &&isCycleTransitionScopedMutation(action,range,data,requests)) {
      if (configAppQueueTicket) {
        configAppQueueAcquired=await configAppQueueStore.acquireOrdered(configAppQueueKey,configAppQueueTicket,10000,180);
        if (!configAppQueueAcquired) {
          return res.status(503).json({ok:false,error:'Synchronisation Config_App occupée; réessaie sans fermer la page'});
        }
      }
      if (!cycleMutationLease) {
        if (configAppMutation) {
          const deadline=Date.now()+10000;
          do {
            cycleMutationLease=await acquireParcoursCycleLease(process.env.SID_FONDATEUR);
            if (cycleMutationLease.ok||cycleMutationLease.status!==409) break;
            await new Promise(function(resolve){setTimeout(resolve,50);});
          } while (Date.now()<deadline);
          if (!cycleMutationLease.ok&&cycleMutationLease.status===409) {
            return res.status(503).json({ok:false,error:'Configuration occupée; réessaie sans fermer la page'});
          }
        } else {
          cycleMutationLease=await acquireParcoursCycleLease(process.env.SID_FONDATEUR);
        }
        if (!cycleMutationLease.ok) return res.status(cycleMutationLease.status).json({ok:false,error:cycleMutationLease.error});
      }
      cycleTransitionStore=cycleMutationLease.store;
      const transitionState=await readCycleTransition(cycleTransitionStore);
      if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
      if (transitionState.active) {
        cycleTransitionMutationAuthorized=cycleTransitionMutationAllowed(
          action,sid,range,values,data,requests,req.body,transitionState.active,normalizeRole(sessionPayload.role)
        );
        if (!cycleTransitionMutationAuthorized) {
          return res.status(409).json({ok:false,error:'Un nouveau cycle est en cours de préparation; écriture différée'});
        }
      }
    }

    if (action==='syncSopProjection') {
      const expected=req.body.expectedSopConfig;
      const expectedCycle=req.body.expectedCycle;
      if (typeof expectedCycle!=='string'||!/^\d{4}-\d{2}-\d{2}#[1-9]\d{0,5}$/.test(expectedCycle)
        ||!expected||typeof expected!=='object'||Array.isArray(expected)
        ||Object.keys(expected).length!==2||typeof expected.sopProtocol!=='string'
        ||typeof expected.sopResetAt!=='string'||expected.sopProtocol.length>45000
        ||!Array.isArray(data)||data.length>51||data.some(function(row){
          return !Array.isArray(row)||row.length!==7||row.some(function(cell){
            return cell!==null&&['string','number','boolean'].indexOf(typeof cell)<0;
          });
        })) return res.status(400).json({ok:false,error:'Projection SOP invalide'});
      let protocol,resetAt;
      try {protocol=JSON.parse(expected.sopProtocol);resetAt=JSON.parse(expected.sopResetAt);}
      catch (error) {return res.status(400).json({ok:false,error:'Référence SOP invalide'});}
      if ((protocol!==null&&!Array.isArray(protocol))||typeof resetAt!=='string') {
        return res.status(400).json({ok:false,error:'Référence SOP invalide'});
      }
      const projectedProtocol=protocol===null?sopProtocolDefault:protocol;
      if (projectedProtocol.length!==data.length||projectedProtocol.some(function(item,index){
        const type=item&&item.type==='pesee'?'pesee':'sante';
        const fields=[parseInt(item&&item.j)||1,String(item&&item.label||'Étape'),
          type==='pesee'?'Pesée':'Santé',item&&item.ico||(type==='pesee'?'\u2696\ufe0f':'\ud83d\udc89'),
          String(item&&item.note||'')];
        return JSON.stringify(fields)!==JSON.stringify(data[index].slice(0,5));
      })) return res.status(400).json({ok:false,error:'Projection incompatible avec le protocole fourni'});
      let cycles,appRows;
      try {
        cycles=await Promise.all([process.env.SID_FONDATEUR,sid].filter(function(target,index,all){
          return target&&all.indexOf(target)===index;
        }).map(function(target){return readInternalSheetRows(target,'Config_Cycle!A1:S1',headers);}));
        appRows=await readConfigAppRows(process.env.SID_FONDATEUR,headers);
      } catch (error) {
        return res.status(502).json({ok:false,error:'Cycle ou protocole impossible à vérifier; projection non écrite'});
      }
      if (cycles.some(function(rows){
        const row=rows[0]||[];
        return projectionModule.normalizeSheetDay(row[0])+'#'+Number(row[18]||1)!==expectedCycle;
      })) return res.status(409).json({ok:false,error:'Cycle modifié; projection SOP non écrite'});
      const app=new Map(appRows.map(function(row){return [row[0],row[1]];}));
      let confirmedProtocol,confirmedReset;
      try {
        confirmedProtocol=normalizeSopReference(JSON.parse(app.has('sopProtocol')?app.get('sopProtocol'):'null'));
        confirmedReset=JSON.parse(app.has('sopResetAt')?app.get('sopResetAt'):'""')||'';
      } catch (error) {
        return res.status(409).json({ok:false,error:'Configuration SOP enregistrée invalide; projection non écrite'});
      }
      if (JSON.stringify(confirmedProtocol)!==JSON.stringify(normalizeSopReference(protocol))
        ||confirmedReset!==resetAt) {
        return res.status(409).json({ok:false,error:'Protocole modifié ou non enregistré; projection SOP non écrite'});
      }
      const rows=data.map(function(row){return row.slice();});
      while (rows.length<51) rows.push(['','','','','','','']);
      data=[
        {range:'SOP_Protocol!A1',values:[['PROTOCOLE SOP VÉTÉRINAIRE — BOAN','','','','','Cycle '+expectedCycle.split('#')[1],'Généré auto']]},
        {range:'SOP_Protocol!A3',values:[['J+','Libellé','Type','Icône','Note protocole','Statut','Date réalisation']]},
        {range:'SOP_Protocol!A5:G55',values:rows}
      ];
    }

    if (configAppSync) {
      const expected=normalizeConfigAppRows(req.body.expectedConfigApp);
      const baseRemote=normalizeConfigAppRows(req.body.baselineConfigApp);
      const baseLocal=normalizeConfigAppRows(req.body.baselineLocalConfigApp);
      if (!expected||!baseRemote||!baseLocal) return res.status(400).json({ok:false,error:'Configuration de référence invalide'});
      let existing;
      try {existing=await readConfigAppRows(sid,headers);}
      catch (error) {return res.status(502).json({ok:false,error:'Configuration existante impossible à vérifier; aucune écriture effectuée'});}
      function keyed(rows) {
        return new Map(rows.filter(function(row){return row[0];}).map(function(row){
          return [row[0],row.length>1?row[1]:''];
        }));
      }
      const remote=keyed(existing),priorLocal=keyed(baseLocal);
      if (req.body.cycleTransitionId&&JSON.stringify(existing)!==JSON.stringify(expected)) {
        return res.status(409).json({ok:false,error:'Configuration modifiée pendant la transition; recharge avant de synchroniser'});
      }
      const merged=existing.map(function(row){return row.slice();});
      const changed=[];
      for (const row of values) {
        const key=row[0],desired=row[1],current=remote.get(key);
        const localChanged=!priorLocal.has(key)||!configAppValuesEqual(priorLocal.get(key),desired);
        if (!req.body.cycleTransitionId&&!localChanged) continue;
        const alreadyApplied=remote.has(key)&&configAppValuesEqual(current,desired);
        if (alreadyApplied) continue;
        const index=merged.findIndex(function(current){return current[0]===row[0];});
        if (index<0) merged.push(row.slice()); else merged[index]=row.slice();
        changed.push(row);
      }
      if (merged.length>200) return res.status(409).json({ok:false,error:'Config_App est pleine; aucune écriture effectuée'});
      configAppExpectedResult=normalizeConfigAppRows(merged);
      configAppNextBaseline=normalizeConfigAppRows(merged);
      if (!changed.length) {
        if (!req.body.cycleTransitionId) return res.status(200).json({
          ok:true,baselineRows:configAppNextBaseline,configRows:configAppExpectedResult
        });
        const unchanged=values.find(function(row){
          return remote.has(row[0])&&configAppValuesEqual(remote.get(row[0]),row[1]);
        });
        if (!unchanged) return res.status(409).json({ok:false,error:'Configuration du cycle à vérifier avant de terminer la transition'});
        changed.push(unchanged);
      }
      data=changed.map(function(row){
        const index=merged.findIndex(function(current){return current[0]===row[0];})+1;
        return {range:'Config_App!A'+index+':B'+index,values:[row]};
      });
    }

    const genericRowTargets=genericTableRowUpdates(action,range,values,data);
    if (genericRowTargets.some(function(target){return target.invalid;})&&!cycleTransitionMutationAuthorized) {
      return res.status(400).json({ok:false,error:'Les écritures génériques doivent viser une seule ligne de tableau'});
    }
    if (genericRowTargets.length&&!cycleTransitionMutationAuthorized) {
      const needsCycleLease=genericRowTargets.some(function(target){
        return target.cycleScoped||target.sheet==='Historique_Cycles';
      });
      if (needsCycleLease&&!cycleMutationLease) {
        cycleMutationLease=await acquireParcoursCycleLease(process.env.SID_FONDATEUR);
        if (!cycleMutationLease.ok) return res.status(cycleMutationLease.status).json({ok:false,error:cycleMutationLease.error});
      }
      if (needsCycleLease) {
        const transitionState=await readCycleTransition(cycleMutationLease.store);
        if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
        if (transitionState.active) {
          if (!cycleTransitionMutationAllowed(action,sid,range,values,data,requests,req.body,
            transitionState.active,normalizeRole(sessionPayload.role))) {
            return res.status(409).json({ok:false,error:'Écriture différée pendant la transition du cycle'});
          }
        } else {
          for (const target of genericRowTargets) {
            let rows;
            try {rows=await readTableRowsStrict(sid,target.sheet,target.row,target.row,target.lastColumn,headers);}
            catch (error) {return res.status(502).json({ok:false,error:'Ligne existante impossible à vérifier; aucune écriture effectuée'});}
            const existing=rows[0]||[];
            if (!existing.some(function(cell){return cell!==''&&cell!==null&&cell!==undefined;})) {
              return res.status(409).json({ok:false,error:'Une nouvelle ligne doit passer par l’allocation serveur'});
            }
          }
        }
      } else {
        for (const target of genericRowTargets) {
          let rows;
          try {rows=await readTableRowsStrict(sid,target.sheet,target.row,target.row,target.lastColumn,headers);}
          catch (error) {return res.status(502).json({ok:false,error:'Ligne existante impossible à vérifier; aucune écriture effectuée'});}
          const existing=rows[0]||[];
          if (!existing.some(function(cell){return cell!==''&&cell!==null&&cell!==undefined;})) {
            return res.status(409).json({ok:false,error:'Une nouvelle ligne doit passer par l’allocation serveur'});
          }
        }
      }
    }

    if (normalizeRole(sessionPayload.role)==='gerant' && (action==='write'||action==='batchUpdateValues')) {
      const ranges=action==='write'?[range]:(data||[]).map(function(item){return item.range;});
      const incidentRows=ranges.filter(function(item){return extractSheetName(item)==='Incidents';}).map(function(item){
        const match=/^Incidents!A(\d+)(?::[A-Z]+\d+)?$/.exec(item);
        return match?Number(match[1]):null;
      });
      if (incidentRows.some(function(row){return row===null;})||new Set(incidentRows).size!==incidentRows.length) {
        return res.status(400).json({ok:false,error:'Plages d’incidents répétées ou invalides'});
      }
      let existingRows;
      try {
        existingRows=await Promise.all(incidentRows.map(async function(row){
          const url=`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/Incidents!A${row}:G${row}?valueRenderOption=UNFORMATTED_VALUE`;
          const readResponse=await fetch(url,{headers});
          const result=await readResponse.json();
          const expectedRange=new RegExp("^'?Incidents'?!A"+row+":G"+row+"$");
          if (!readResponse.ok||!result||result.error||typeof result.range!=='string'||!expectedRange.test(result.range)
            ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')
            ||(result.values!==undefined&&(!Array.isArray(result.values)||result.values.length>1
              ||result.values.some(function(value){return !Array.isArray(value)||value.length>7
                ||value.some(function(cell){return !['string','number','boolean'].includes(typeof cell);});})))) {
            throw new Error('Lecture des incidents impossible');
          }
          return result.values&&result.values[0]||[];
        }));
      } catch (error) {
        return res.status(502).json({ok:false,error:'Incident existant impossible à vérifier; aucune écriture effectuée'});
      }
      if (existingRows.some(function(row){return String(row[2]||'').trim().toLowerCase()==='décès à confirmer';})) {
        return res.status(403).json({ok:false,error:'Ce signalement de décès doit être traité par la RGA'});
      }
    }

    if (action === 'ensureHistoryGrid') {
      const result = await ensureHistoryGridCapacity(sid, [{ range, values: [] }], headers);
      return res.status(result.ok ? 200 : 502).json(result);

    } else if (action === 'ensureCycleFicheGrid') {
      const result = await ensureCycleFicheGrid(sid, headers);
      return res.status(result.ok ? 200 : 502).json(result);

    } else if (action === 'ensureTreasury') {
      const result = await ensureTreasurySheets(sid, headers);
      return res.status(result.ok ? 200 : 502).json(result);

    } else if (action === 'readCycleOpening') {
      try {return res.status(200).json({ok:true,openings:await readCycleOpenings(sid,headers,false)});}
      catch (error) {return res.status(502).json({ok:false,error:error.message||'Lecture des ouvertures impossible'});}

    } else if (action === 'readCycleTreasury') {
      try {
        const openings=await readCycleOpenings(sid,headers,false);
        return res.status(200).json({ok:true,events:await readCycleTreasuryEvents(sid,headers,openings,false)});
      } catch (error) {return res.status(502).json({ok:false,error:error.message||'Lecture des mouvements par cycle impossible'});}

    } else if (action === 'recordCycleOpening') {
      const state=await readCycleTransition(cycleTransitionStore);
      if (!state.ok) return res.status(state.status).json({ok:false,error:state.error});
      if (!state.active||state.active.id!==req.body.cycleTransitionId) {
        return res.status(409).json({ok:false,error:'Transition de cycle requise pour l’ouverture financière'});
      }
      const result=await recordCycleOpening(sid,headers,values,state.active);
      return res.status(result.ok?200:result.status||502).json(result);

    } else if (action === 'readTreasuryAssignments') {
      const result = await readTreasuryAssignments(sid, baseUrl, headers);
      return res.status(result.ok ? 200 : 502).json(result);

    } else if (action === 'readTreasury' || action === 'readFounderSavings') {
      if (action==='readTreasury'&&req.body.cycleLedgerVersion!==1) {
        let current,openings;
        try {
          current=(await readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers))[0]||[];
          openings=await readCycleOpenings(sid,headers,false);
        } catch (error) {
          return res.status(502).json({ok:false,error:'Version financière impossible à vérifier'});
        }
        const key=projectionModule.normalizeSheetDay(current[0])+'#'+Number(current[18]||1);
        if (openings.some(function(item){return item.date+'#'+item.number===key;})) {
          return res.status(409).json({ok:false,error:'Actualise l’application pour consulter le budget du cycle actif'});
        }
      }
      response = await fetch(baseUrl + '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING', { headers });
      responseData = await response.json();
      if (!response.ok || !responseData || responseData.error) {
        return res.status(502).json({ok:false,error:'Lecture du journal financier impossible'});
      }
      return res.status(200).json({ok:true,values:responseData.values || []});

    } else if (action === 'appendTreasuryEvents' || action === 'appendCycleTreasuryEvents') {
      const result = await appendTreasuryEvents(sid, sessionPayload.role, events, headers,action==='appendCycleTreasuryEvents');
      return res.status(result.ok ? 200 : result.status || 400).json(result);

    } else if (action === 'appendTreasuryAssignments') {
      const result = await appendTreasuryAssignments(sid, events, headers);
      return res.status(result.ok ? 200 : result.status || 400).json(result);

    } else if (action === 'appendFounderSavings') {
      const result = await appendFounderSavings(sid, values, headers);
      return res.status(result.ok ? 200 : result.status || 400).json(result);

    } else if (action === 'updateObjectives') {
      const configUrl = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/Config_App!A1:B200?valueRenderOption=UNFORMATTED_VALUE`;
      response = await fetch(configUrl, { headers });
      responseData = await response.json();
      if (!response.ok || responseData.error) {
        return res.status(502).json({ ok:false, error:responseData.error?.message || 'Lecture Config_App impossible' });
      }

      const rows = responseData.values || [];
      const updatesByKey = updates || {};
      const updateRows = [];
      const usedRows = {};
      const serializedUpdates = {};
      const existingKeys = {};
      Object.keys(updatesByKey).forEach((key) => {
        const serialized = JSON.stringify(updatesByKey[key]);
        serializedUpdates[key] = serialized;
      });
      const invalidKeys = Object.keys(serializedUpdates).filter((key) => typeof serializedUpdates[key] !== 'string');
      if (invalidKeys.length) {
        return res.status(400).json({ ok:false, error:`Valeur d'objectif invalide: ${invalidKeys.join(', ')}` });
      }
      Object.keys(updatesByKey).forEach((key) => {
        rows.forEach((row, index) => {
          if (row && row[0] === key) {
            const rowNumber = index + 1;
            usedRows[rowNumber] = true;
            existingKeys[key] = true;
            updateRows.push({ range:`Config_App!A${rowNumber}:B${rowNumber}`, values:[[key, serializedUpdates[key]]] });
          }
        });
      });

      let nextBlankRow = 1;
      const missingKeys = [];
      Object.keys(updatesByKey).forEach((key) => {
        if (existingKeys[key]) return;
        while (nextBlankRow <= 200 && (
          usedRows[nextBlankRow]
          || (rows[nextBlankRow - 1] || []).slice(0, 2).some((cell) => cell !== null && cell !== undefined && cell !== '')
        )) {
          nextBlankRow++;
        }
        if (nextBlankRow > 200) {
          missingKeys.push(key);
          return;
        }
        usedRows[nextBlankRow] = true;
        updateRows.push({ range:`Config_App!A${nextBlankRow}:B${nextBlankRow}`, values:[[key, serializedUpdates[key]]] });
        nextBlankRow++;
      });
      if (missingKeys.length) {
        return res.status(400).json({ ok:false, error:`Config_App est pleine; clés manquantes: ${missingKeys.join(', ')}` });
      }
      if (!updateRows.length) {
        return res.status(400).json({ ok:false, error:'Aucun objectif à synchroniser' });
      }

      response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values:batchUpdate?valueInputOption=RAW`, {
        method:'POST', headers,
        body:JSON.stringify({ data:updateRows }),
      });
      responseData = await response.json();
      return res.status(response.ok && !responseData.error ? 200 : 502).json({
        ok:response.ok && !responseData.error,
        error:responseData.error?.message,
      });

    } else if (action === 'readCommercialHistory') {
      try {
        const rows=await commercialHistory.readHistory(parts[0],process.env,function(source,sourceRange){
          return readInternalSheetRows(source,sourceRange,headers);
        });
        return res.status(200).json({ok:true,values:projectReadValues(normalizeRole(sessionPayload.role),parts[0],rows)});
      } catch (error) {return res.status(502).json({ok:false,error:error.message});}

    } else if (action === 'readRgaContact') {
      response = await fetch(baseUrl + '?valueRenderOption=UNFORMATTED_VALUE', {headers});
      responseData = await response.json();
      if (!response.ok || !responseData || responseData.error) {
        return res.status(502).json({ok:false,error:'Contact RGA indisponible'});
      }
      return res.status(200).json({ok:true,contact:selectRgaContact(responseData.values || [])});

    } else if (action === 'appendParcoursJournal') {
      const cycleLease=await acquireParcoursCycleLease(sid);
      if (!cycleLease.ok) return res.status(cycleLease.status).json({ok:false,error:cycleLease.error});
      try {
      const transitionState=await readCycleTransition(cycleLease.store);
      if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
      if (transitionState.active) return res.status(409).json({ok:false,error:'Le nouveau cycle est en cours de préparation; réponses conservées sur le téléphone'});
      const event=values;
      let projections=[];
      if (event[3]==='termine') {
        try { projections=parseParcoursEntry(event); }
        catch (error) { return res.status(400).json({ok:false,error:error.message||'Fiche terminée incomplète'}); }
      } else if (event[3]==='brouillon') {
        try { projections=parsePendingDeathEntry(event); }
        catch (error) { return res.status(400).json({ok:false,error:error.message||'Signalement incomplet'}); }
      }
      {
        const managerSid=process.env.SID_GERANT;
        if (!managerSid) return res.status(503).json({ok:false,error:'Classeur du gérant non configuré; réponses conservées sur le téléphone'});
        const cycleParts=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(event[1]);
        let cycles;
        try {
          cycles=await Promise.all([sid,managerSid].filter(function(target,index,all){return all.indexOf(target)===index;})
            .map(function(target){return readParcoursCycleRows(target,target===managerSid&&target!==sid?'gerant':'fondateur',headers);}));
        } catch (error) {
          return res.status(502).json({ok:false,error:'Cycle impossible à vérifier; réponses conservées sur le téléphone'});
        }
        if (cycles.some(function(rows){
          const row=rows[0];
          return !Array.isArray(row)||!projectionModule.normalizeSheetDay(row[0])
            ||!Number.isInteger(Number(row[18]||1))||Number(row[18]||1)<1;
        })) return res.status(502).json({ok:false,error:'Cycle illisible; réponses conservées sur le téléphone'});
        if (cycles.some(function(rows){
          return !cycleParts||projectionModule.normalizeSheetDay(rows[0][0])!==cycleParts[1]||Number(rows[0][18]||1)!==Number(cycleParts[2]);
        })) return res.status(409).json({ok:false,error:'Le cycle a changé ou les classeurs diffèrent; réponses conservées sur le téléphone, prévenir la direction'});
      }
      const serializedRow=JSON.stringify(event);
      const journalReadUrl=`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/Parcours_Gerant!A1:E50000?valueRenderOption=UNFORMATTED_VALUE`;
      let journalRows;
      try {
        const journalResponse=await fetch(journalReadUrl,{headers});
        const journalData=await journalResponse.json();
        if (!journalResponse.ok||!journalData||journalData.error) {
          if (!isMissingParcoursJournal(journalData,range)) return res.status(502).json({ok:false,error:'Lecture du journal impossible'});
          const setup=await ensureParcoursJournalSheet(sid,headers);
          if (!setup.ok) return res.status(502).json({ok:false,error:setup.error||'Création du journal impossible'});
          journalRows=[];
        } else journalRows=journalData.values||[];
      } catch (error) { return res.status(502).json({ok:false,error:'Lecture du journal impossible'}); }
      const sameId=journalRows.filter(function(row){return row&&row[0]===event[0];});
      if (sameId.some(function(row){return JSON.stringify(row.slice(0,5))!==serializedRow;})) {
        return res.status(409).json({ok:false,error:'Identifiant d’événement déjà utilisé'});
      }
      let verifiedJournal;
      try {
        verifiedJournal=await quarantineModule.verifyReviewedAppend({sid:sid,fetch:fetch,headers:headers,store:cycleLease.store},
          journalRows,event,req.body.reviewedCopies===undefined?[]:req.body.reviewedCopies);
      } catch (error) {
        return res.status(409).json({ok:false,error:error&&error.message||'Conflit du parcours à vérifier'});
      }
      const journalAlreadyHasEvent=sameId.length>0;
      const currentDay=verifiedJournal.days[event[1]+'|'+event[2]];
      const completedDay=currentDay && ['termine','incertain'].indexOf(currentDay.status)>=0;
      if (completedDay&&!journalAlreadyHasEvent) return res.status(409).json({ok:false,error:'Cette journée est déjà terminée'});
      let manualCorrections;
      try {
        const correctionOptions={sid:sid,fetch:fetch,headers:headers,store:cycleLease.store};
        manualCorrections=await quarantineModule.findManualCorrections(correctionOptions,event[1],event[2]);
        const draftCorrections=manualCorrections.filter(function(choice){return choice.publiee[3]==='brouillon';});
        if (draftCorrections.length) {
          const copies=(req.body.reviewedCopies||[]).concat(draftCorrections.map(function(choice){return choice.copie;}));
          await quarantineModule.verifyReviewedAppend(correctionOptions,journalRows,event,copies);
        }
      } catch (error) {
        return res.status(409).json({ok:false,error:'Corrections manuelles impossibles à vérifier; fiches non modifiées'});
      }
      if (projections.length) {
        if (manualCorrections.some(function(choice){return choice.publiee[3]!=='brouillon';})) {
          if (journalAlreadyHasEvent && currentDay && currentDay.id===event[0]) {
            return res.status(200).json({ok:true,duplicate:true,manualCorrection:true});
          }
          return res.status(409).json({ok:false,error:'Cette fiche a été corrigée manuellement; projection automatique refusée'});
        }
      }
      if (event[3]==='termine') {
        try {
          const payloadData=JSON.parse(event[4]);
          if (payloadData.reward&&payloadData.reward.cycleTotal!==undefined) {
            const reward=payloadData.reward,submittedRanges=reward.scoreExemptRanges||[];
            projectionModule.expectedCycleTotal(event,journalRows,projectionModule.scoreActivationDay,submittedRanges);
            let authoritativeRanges=[];
            {
              let sources;
              try {
                sources=await Promise.all([
                  readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers),
                  readInternalSheetRows(sid,'Incidents!A5:H200',headers),
                  readInternalSheetRows(sid,'Sante_Mortalite!A5:L200',headers),
                  commercialHistory.readHistory('Ventes_Betes',process.env,function(source,sourceRange){
                    return readInternalSheetRows(source,sourceRange,headers);
                  }),
                  readCycleColumnMarker(sid,headers,'Sante_Mortalite','L'),
                  readCycleColumnMarker(sid,headers,'Incidents','H')
                ]);
              } catch (error) {return res.status(502).json({ok:false,error:'Données du troupeau indisponibles pour vérifier le score : '+error.message});}
              const cycleParts=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(event[1]);
              const cycleRow=sources[0][0];
              if (!cycleParts||!cycleRow||projectionModule.normalizeSheetDay(cycleRow[0])!==cycleParts[1]||Number(cycleRow[18]||1)!==Number(cycleParts[2])) {
                return res.status(409).json({ok:false,error:'Configuration du cycle différente; score non confirmé'});
              }
              if (!cycleMarkerMatches(sources[2],sources[4],11)||!cycleMarkerMatches(sources[1],sources[5],7)) {
                return res.status(409).json({ok:false,error:'Colonne de cycle non réservée; score non confirmé'});
              }
              try {
                authoritativeRanges=projectionModule.noHerdExemptRanges({cycleStart:cycleParts[1],endDay:event[2],cycleRow:cycleRow,
                  incidentRows:sources[1],healthRows:sources[2],saleRows:sources[3]});
              } catch (error) {
                return res.status(409).json({ok:false,error:'Score non confirmé : '+error.message});
              }
            }
            if (JSON.stringify(submittedRanges)!==JSON.stringify(authoritativeRanges)) {
              return res.status(409).json({ok:false,error:'Les exemptions de score ne correspondent pas aux feuilles du cycle'});
            }
            const expected=projectionModule.expectedCycleTotal(event,journalRows,projectionModule.scoreActivationDay,authoritativeRanges);
            if (payloadData.reward.cycleTotal!==expected) return res.status(409).json({ok:false,error:'Le total de points du cycle ne correspond pas au journal'});
          }
        } catch (error) { return res.status(400).json({ok:false,error:'Total de points du cycle invalide'}); }
      }
      if (projections.length) {
        const managerSid=process.env.SID_GERANT;
        if (!managerSid) return res.status(503).json({ok:false,error:'Classeur du gérant non configuré; fiches non confirmées'});
        const targets=[managerSid,sid].filter(function(target,index,all){return all.indexOf(target)===index;});
        for (const target of targets) {
          const projectionResult=await writeParcoursProjections({
            sid:target,cycle:event[1],projections:projections,fetch:fetch,headers:headers,
            replaceDailyFiche:event[3]==='termine',
            mergeWeeklyFiche:event[3]==='termine',
            prepareIncidentStorage:function(targetSid){return prepareCycleStorageColumn(targetSid,headers,'Incidents');},
            authorize:function(range,rowValues,action){return authorizeSheetsAccess(sessionPayload,target,range,action||'append',{values:[rowValues]});}
          });
          if (!projectionResult.ok) return res.status(projectionResult.status||502).json({
            ok:false,error:(target===sid?'Classeur Fondateur : ':'Classeur Gérant : ')+(projectionResult.error||'Fiche non confirmée')
          });
        }
      }

      if (!journalAlreadyHasEvent) {
        response = await fetch(`${baseUrl}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
          method:'POST', headers,
          body:JSON.stringify({values:[values]}),
        });
        responseData = await response.json();
        if (!response.ok || !responseData || responseData.error || !responseData.updates || responseData.updates.updatedRows !== 1) {
          return res.status(502).json({ok:false,error:'Enregistrement du parcours impossible'});
        }
      }

      return res.status(200).json({ok:true,duplicate:journalAlreadyHasEvent});
      } finally {await releaseParcoursCycleLease(cycleLease);}

    } else if (action === 'read') {
      if (range==='Ventes_CNAAS!A4:I') {
        try {
          const before=await readCnaasGrid(sid,headers);
          const rows=before.rowCount>=4?await readTableRowsStrict(sid,'Ventes_CNAAS',4,before.rowCount,'I',headers):[];
          if (rows.length>Math.max(0,before.rowCount-3)||rows.some(function(row){
            return !Array.isArray(row)||row.length>9||row.some(function(value){
              return value!==null&&['string','number','boolean'].indexOf(typeof value)<0;
            });
          })) throw new Error('Lignes CNAAS invalides');
          const after=await readCnaasGrid(sid,headers);
          if (before.sheetId!==after.sheetId||before.rowCount!==after.rowCount||before.columnCount!==after.columnCount) {
            throw new Error('Dimensions CNAAS modifiées pendant la lecture');
          }
          return res.status(200).json({ok:true,values:projectReadValues(normalizeRole(sessionPayload.role),'Ventes_CNAAS',rows)});
        } catch (error) {
          console.error('[sheets] lecture CNAAS impossible',error);
          return res.status(502).json({ok:false,error:'Lecture CNAAS impossible; réessaie'});
        }
      }
      response = await fetch(baseUrl + '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING', { headers });
      responseData = await response.json();
      if (!response.ok || !responseData || responseData.error) {
        const missingTyped=responseData&&responseData.error&&typeof responseData.error.message==='string'
          && range==='Pesees_Suivi!A4:J500' && /Unable to parse range:\s*'?Pesees_Suivi'?!/i.test(responseData.error.message);
        if (missingTyped) return res.status(200).json({ok:true,values:[]});
        if (range==='Parcours_Gerant!A1:E50000'&&isMissingParcoursJournal(responseData,range)) {
          const setup=await ensureParcoursJournalSheet(sid,headers);
          if (setup.ok) return res.status(200).json({ok:true,values:[]});
        }
        return res.status(502).json({ ok:false, error:'Lecture Google Sheets impossible' });
      }
      const archiveSourceRanges=['Config_Cycle!A1:S1','Fiche_Quotidienne!A4:Z4','Fiche_Quotidienne!A5:Z9999','SOP_Check!A4:Z200',
        'Stock_Nourriture!A5:Z500','Hebdomadaire!A4:Z200','KPI_Mensuels!A4:Z50','KPI_Hebdo!A4:Z50'];
      if (archiveSourceRanges.indexOf(range)>=0
        && ((responseData.majorDimension!==undefined&&responseData.majorDimension!=='ROWS')
          ||typeof responseData.range!=='string'
          ||responseData.range.replace(/^'([^']+)'!/,'$1!')!==range
          ||(responseData.values!==undefined&&(!Array.isArray(responseData.values)
            ||responseData.values.some(function(row){
              return !Array.isArray(row)||row.length>(range==='Config_Cycle!A1:S1'?19:26)||row.some(function(cell){
                return cell!==null&&['string','number','boolean'].indexOf(typeof cell)<0;
              });
            }))))) {
        return res.status(502).json({ok:false,error:'Lecture des données à archiver invalide'});
      }
      if (['Incidents','Sante_Mortalite'].indexOf(parts[0])>=0
        && ((responseData.majorDimension!==undefined&&responseData.majorDimension!=='ROWS')
          || (responseData.range!==undefined&&(typeof responseData.range!=='string'
            ||responseData.range.replace(/^'([^']+)'!/,'$1!').split('!')[0]!==parts[0]
            ||(/^[^!]+![A-Z]+\d+:[A-Z]+\d+$/.test(range)
              &&responseData.range.replace(/^'([^']+)'!/,'$1!')!==range)))
          || (responseData.values===undefined&&(typeof responseData.range!=='string'||!responseData.range))
          || (responseData.values!==undefined&&(!Array.isArray(responseData.values)
            ||responseData.values.some(function(row){return !Array.isArray(row);}))))) {
        return res.status(502).json({ok:false,error:'Lecture des incidents ou décès invalide'});
      }
      if (range==='Sante_Mortalite!A5:L200'||['Incidents!A5:H200','Incidents!A5:H500'].indexOf(range)>=0) {
        try {
          const health=parts[0]==='Sante_Mortalite',marked=await readCycleColumnMarker(sid,headers,parts[0],health?'L':'H');
          if (!cycleMarkerMatches(responseData.values,marked,health?11:7)) throw new Error('Colonne de cycle non réservée');
        } catch (error) {
          return res.status(409).json({ok:false,error:'Identité des données du cycle non confirmée : '+error.message});
        }
      }
      return res.status(200).json({
        ok: true,
        values: projectReadValues(normalizeRole(sessionPayload.role), parts[0] || '', responseData.values || []),
      });
    } else if (action === 'append') {
      if (parts[0]==='Stock_Nourriture' && values[6]==='INVENTAIRE_SOIR') {
        const inventoryResult=await writeParcoursProjections({
          sid:sid,cycle:'inventory',fetch:fetch,headers:headers,
          projections:[{sheet:'Stock_Nourriture',key:JSON.stringify([values[0],values[1],values[6]]),values:values}],
          authorize:function(unused,rowValues){
            return authorizeSheetsAccess(sessionPayload,sid,'Stock_Nourriture!A:G','append',{values:rowValues});
          }
        });
        return res.status(inventoryResult.ok?200:inventoryResult.status||502).json(inventoryResult);
      }
      if (commercialHistory.ranges[parts[0]]) {
        const transitionState=await readCycleTransition(cycleMutationLease.store);
        if (!transitionState.ok) return res.status(transitionState.status).json({ok:false,error:transitionState.error});
        if (transitionState.active) {
          return res.status(409).json({ok:false,error:'Écriture commerciale différée pendant la transition du cycle'});
        }
        if (parts[0]==='Ventes_Betes') {
          let cycleRows,expectedCycle;
          try {
            cycleRows=await readInternalSheetRows(process.env.SID_FONDATEUR,'Config_Cycle!A1:S1',headers);
            const config=cycleRows[0]||[];
            expectedCycle=cycleSales.identity(projectionModule.normalizeSheetDay(config[0]),config[18]||1);
            cycleSales.parseIdentity(values[11]);
          } catch (error) {
            return res.status(409).json({ok:false,error:'Cycle de vente impossible à vérifier; aucune vente enregistrée'});
          }
          if (values[11]!==expectedCycle||!cycleSales.day(values[0])||cycleSales.day(values[0])<expectedCycle.slice(0,10)) {
            return res.status(409).json({ok:false,error:'Cycle de vente différent ou date invalide; actualise avant de réessayer'});
          }
        }
        let history;
        try {
          history=await commercialHistory.readHistory(parts[0],process.env,function(source,sourceRange){
            return readInternalSheetRows(source,sourceRange,headers);
          });
          const merged=commercialHistory.mergeHistory(parts[0],[history,[values]]);
          if (merged.length===history.length) return res.status(200).json({ok:true,duplicate:true});
        } catch (error) {return res.status(502).json({ok:false,error:error.message});}
        response=await fetch(`${baseUrl}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,{
          method:'POST',headers,body:JSON.stringify({values:[values]})
        });
        responseData=await response.json();
        const confirmed=response.ok&&responseData&&!responseData.error&&responseData.updates&&responseData.updates.updatedRows===1;
        return res.status(confirmed?200:502).json({ok:!!confirmed,error:confirmed?undefined:'Ajout commercial non confirmé; relire l’historique avant de réessayer'});
      }
      response = await fetch(`${baseUrl}:append?valueInputOption=${valueInputOption}&insertDataOption=INSERT_ROWS`, {
        method: 'POST', headers,
        body: JSON.stringify({ values: [values] }),
      });
      responseData = await response.json();
      return res.status(200).json({ ok: !responseData.error, error: responseData.error?.message });

    } else if (action === 'write') {
      response = await fetch(`${baseUrl}?valueInputOption=${valueInputOption}`, {
        method: 'PUT', headers,
        body: JSON.stringify({ values: [values] }),
      });
      responseData = await response.json();
      if ((!response.ok || (responseData && responseData.error)) && isHistoryGridLimitError(responseData)) {
        const repair = await ensureHistoryGridCapacity(sid, [{ range, values: [values] }], headers);
        if (repair.ok) {
          response = await fetch(`${baseUrl}?valueInputOption=${valueInputOption}`, {
            method: 'PUT', headers,
            body: JSON.stringify({ values: [values] }),
          });
          responseData = await response.json();
        } else {
          responseData = responseData || {};
          responseData.error = responseData.error || {};
          responseData.error = { message: `${responseData.error?.message || 'Écriture Historique_Cycles échouée'}; ${repair.error}` };
        }
      }
      return res.status(200).json({
        ok: response.ok && !(responseData && responseData.error),
        error: responseData && responseData.error && responseData.error.message,
      });

    } else if (action === 'clear') {
      response = await fetch(`${baseUrl}:clear`, {
        method: 'POST', headers,
        body: '{}',
      });
      responseData = await response.json();
      return res.status(200).json({
        ok: response.ok && !(responseData && responseData.error),
        error: responseData?.error?.message || (!response.ok ? 'Effacement Google non confirmé' : undefined),
      });

    } else if (action === 'batchUpdateValues'||action==='syncSopProjection') {
      const batchUrl = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values:batchUpdate?valueInputOption=${configAppSync||action==='syncSopProjection'?'RAW':'USER_ENTERED'}`;
      const batchBody = JSON.stringify({ data: data || [] });
      try {
        response = await fetch(batchUrl, {
          method: 'POST', headers,
          body: batchBody,
        });
        responseData = await response.json();
      } catch (error) {
        if (configAppSync) return res.status(503).json({ok:false,error:'Configuration non confirmée; recharge et vérifie avant de réessayer'});
        throw error;
      }
      if ((!response.ok || (responseData && responseData.error)) && isGridLimitError(responseData)) {
        const repair = isMissingConfigCycleRange(responseData)
          ? await ensureConfigCycleSheet(sid, headers)
          : isHistoryGridLimitError(responseData)
            ? await ensureHistoryGridCapacity(sid, data || [], headers)
            : { ok: false, error: 'Aucune réparation automatique disponible pour cette plage' };
        if (!repair.ok) {
          return res.status(200).json({
            ok: false,
            error: `${responseData.error?.message || 'Écriture Config_Cycle échouée'}; ${repair.error}`,
          });
        }
        response = await fetch(batchUrl, {
          method: 'POST', headers,
          body: batchBody,
        });
        responseData = await response.json();
      }
      const batchSucceeded=response.ok&&!(responseData&&responseData.error);
      if (configAppSync&&!batchSucceeded) {
        return res.status(502).json({ok:false,error:'Configuration non confirmée; recharge et vérifie avant de réessayer'});
      }
      if (configAppSync&&batchSucceeded) {
        let confirmed;
        try {confirmed=await readConfigAppRows(sid,headers);}
        catch (error) {return res.status(503).json({ok:false,error:'Configuration écrite mais relecture impossible; vérifie avant de réessayer'});}
        if (JSON.stringify(confirmed)!==JSON.stringify(configAppExpectedResult)) {
          return res.status(409).json({ok:false,error:'Configuration écrite mais non confirmée; recharge et vérifie'});
        }
      }
      if (batchSucceeded&&req.body.cycleTransitionId&&(configAppSync||(data||[]).some(function(update){
        return update&&update.range==='Config_App!A1';
      }))) {
        const transitionState=await readCycleTransition(cycleTransitionStore);
        if (!transitionState.ok) return res.status(503).json({ok:false,error:'Configuration écrite; verrou de transition à confirmer'});
        if (transitionState.active&&transitionState.active.id===req.body.cycleTransitionId) {
          const configUpdates=(data||[]).filter(function(update){return update&&update.range==='Config_App!A1';});
          const configUpdate=configAppSync?true:(configUpdates.length===1?configUpdates[0]:null);
          let currentCycles,currentAppRows;
          const cycleSids=[process.env.SID_FONDATEUR,process.env.SID_GERANT]
            .filter(function(target,index,all){return target&&all.indexOf(target)===index;});
          try {
            currentCycles=await Promise.all(cycleSids.map(function(target){
              return readInternalSheetRows(target,'Config_Cycle!A1:S1',headers);
            }));
            currentAppRows=await readInternalSheetRows(process.env.SID_FONDATEUR,'Config_App!A1:B200',headers);
          } catch (error) {
            return res.status(503).json({ok:false,error:'Configuration écrite; classeurs du cycle à vérifier, verrou maintenu'});
          }
          function configValue(key) {
            const rows=Array.isArray(currentAppRows)?currentAppRows.filter(function(row){
              return Array.isArray(row)&&row[0]===key&&row.length===2;
            }):[];
            if(rows.length!==1) return undefined;
            try {return typeof rows[0][1]==='string'?JSON.parse(rows[0][1]):rows[0][1];}
            catch (error) {return rows[0][1];}
          }
          const cycleRows=currentCycles.map(function(rows){return Array.isArray(rows)&&rows[0]||[];});
          const targetDay=cycleRows[0]&&projectionModule.normalizeSheetDay(cycleRows[0][0]);
          const targetNumber=Number(cycleRows[0]&&cycleRows[0][18]||1);
          const cycleRowsMatch=cycleRows.length>0&&cycleRows.every(function(row){
            return cycleIdentityFingerprint(row)===transitionState.active.value.row;
          });
          if (!configUpdate||!cycleRowsMatch||!targetDay||!Number.isInteger(targetNumber)
            ||projectionModule.normalizeSheetDay(configValue('cycleDebut'))!==targetDay
            ||Number(configValue('numCycle'))!==targetNumber) {
            return res.status(409).json({ok:false,error:'Config_App ne confirme pas le cycle des deux classeurs; verrou maintenu'});
          }
          if (transitionState.active.value.openingRequired===true) {
            let openings;
            try {openings=await readCycleOpenings(process.env.SID_FONDATEUR,headers,false);}
            catch (error) {return res.status(503).json({ok:false,error:'Ouverture financière impossible à vérifier; verrou maintenu'});}
            if (!openings.some(function(opening){
              return opening.id===transitionState.active.id&&opening.date===targetDay&&opening.number===targetNumber;
            })) return res.status(409).json({ok:false,error:'Ouverture financière du cycle non confirmée; verrou maintenu'});
          }
          let released=false;
          try {released=await cycleTransitionStore.release(cycleTransitionKey(),transitionState.active.raw);}
          catch (error) {return res.status(503).json({ok:false,error:'Configuration écrite; verrou de transition à confirmer'});}
          if (!released) return res.status(503).json({ok:false,error:'Configuration écrite; verrou de transition à confirmer'});
        }
      }
      return res.status(200).json({
        ok: batchSucceeded,
        error: responseData && responseData.error && responseData.error.message,
        ...(configAppSync&&batchSucceeded?{baselineRows:configAppNextBaseline,configRows:configAppExpectedResult}:{}),
      });

    } else if (action === 'batchUpdateSpreadsheet') {
      response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}:batchUpdate`, {
        method: 'POST', headers,
        body: JSON.stringify({ requests: requests || [] }),
      });
      responseData = await response.json();
      return res.status(200).json({ ok: !responseData.error, error: responseData.error?.message });

    }
  } catch (e) {
    return res.status(502).json({ error: 'Service Google indisponible' });
  } finally {
    if (cycleMutationLease&&cycleMutationLease.ok) await releaseParcoursCycleLease(cycleMutationLease);
    if (configAppQueueTicket) await finishConfigAppQueue(
      configAppQueueStore,configAppQueueKey,configAppQueueTicket,configAppQueueAcquired
    );
  }
}

function selectRgaContact(rows) {
  function timestamp(value) {
    var match = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?$/.exec(String(value || ''));
    return match ? Date.UTC(Number(match[3]),Number(match[2])-1,Number(match[1]),Number(match[4]||0),Number(match[5]||0)) : 0;
  }
  var latest = null;
  var latestTime = -1;
  (rows || []).forEach(function(row){
    if (!Array.isArray(row) || String(row[1]||'').trim().toUpperCase() !== 'RGA'
      || String(row[11]||'OUI').trim().toUpperCase() === 'NON') return;
    var updated = timestamp(row[13]);
    if (updated >= latestTime) { latest=row; latestTime=updated; }
  });
  return latest ? {name:String(latest[3]||''),phone:String(latest[5]||latest[6]||''),whatsapp:String(latest[7]||'')} : null;
}

function isMissingConfigCycleRange(responseData) {
  const message = responseData && responseData.error && responseData.error.message;
  return typeof message === 'string'
    && /Unable to parse range:\s*'?Config_Cycle!/i.test(message);
}

function isGridLimitError(responseData) {
  const message = responseData && responseData.error && responseData.error.message;
  return typeof message === 'string' && /exceeds grid limits/i.test(message);
}

function isHistoryGridLimitError(responseData) {
  const message = responseData && responseData.error && responseData.error.message;
  return isGridLimitError(responseData)
    && typeof message === 'string'
    && /Historique_Cycles!/i.test(message);
}

function columnNumber(letters) {
  return letters.split('').reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
}

function ensureHistoryGridCapacity(sid, updates, headers) {
  const requirements = (updates || []).reduce((required, update) => {
    const match = String(update && update.range || '').match(/^'?Historique_Cycles'?!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i);
    if (!match) return required;
    const startColumn = columnNumber(match[1].toUpperCase());
    const startRow = Number(match[2]);
    const endColumn = match[3] ? columnNumber(match[3].toUpperCase()) : startColumn;
    const endRow = match[4] ? Number(match[4]) : startRow;
    const values = update.values || [];
    return {
      columns: Math.max(required.columns, endColumn, startColumn + values.reduce((max, row) => Math.max(max, (row || []).length), 0) - 1),
      rows: Math.max(required.rows, endRow, startRow + values.length - 1),
    };
  }, { columns: 0, rows: 0 });
  if (!requirements.columns || !requirements.rows) {
    return Promise.resolve({ ok: false, error: 'Plage Historique_Cycles impossible à analyser' });
  }

  const spreadsheetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`;
  return fetch(spreadsheetUrl, { headers }).then((metadataResponse) => metadataResponse.json().then((metadata) => {
    if (!metadataResponse.ok || metadata.error) {
      return { ok: false, error: `Vérification de la grille Historique_Cycles impossible: ${metadata.error?.message || 'erreur Google Sheets'}` };
    }
    const sheet = (metadata.sheets || []).find((entry) => entry.properties && entry.properties.title === 'Historique_Cycles');
    if (!sheet) return { ok: false, error: 'Onglet Historique_Cycles introuvable dans le classeur Fondateur' };
    const properties = sheet.properties;
    const grid = properties.gridProperties || {};
    const nextGrid = {};
    if ((grid.columnCount || 0) < requirements.columns) nextGrid.columnCount = requirements.columns;
    if ((grid.rowCount || 0) < requirements.rows) nextGrid.rowCount = requirements.rows;
    if (!Object.keys(nextGrid).length) {
      return { ok: true, changed: false };
    }
    return fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requests: [{
          updateSheetProperties: {
            properties: { sheetId: properties.sheetId, gridProperties: nextGrid },
            fields: Object.keys(nextGrid).map((key) => `gridProperties.${key}`).join(','),
          },
        }],
      }),
    }).then((resizeResponse) => resizeResponse.json().then((result) => {
      if (!resizeResponse.ok || result.error) {
        return { ok: false, error: `Extension de la grille Historique_Cycles impossible: ${result.error?.message || 'erreur Google Sheets'}` };
      }
      return { ok: true };
    }));
  })).catch((error) => ({ ok: false, error: error.message || 'Erreur lors de la réparation de la grille Historique_Cycles' }));
}

function ensureCycleFicheGrid(sid, headers) {
  const spreadsheetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`;
  return fetch(spreadsheetUrl, { headers }).then((metadataResponse) => metadataResponse.json().then((metadata) => {
    if (!metadataResponse.ok || metadata.error) {
      return { ok: false, error: `Vérification de la grille Fiche_Quotidienne impossible: ${metadata.error?.message || 'erreur Google Sheets'}` };
    }
    const sheet = (metadata.sheets || []).find((entry) => entry.properties && entry.properties.title === 'Fiche_Quotidienne');
    if (!sheet) return { ok: false, error: 'Onglet Fiche_Quotidienne introuvable' };
    const properties = sheet.properties;
    const grid = properties.gridProperties || {};
    const nextGrid = {};
    if ((grid.columnCount || 0) < 26) nextGrid.columnCount = 26;
    if ((grid.rowCount || 0) < 9999) nextGrid.rowCount = 9999;
    if (!Object.keys(nextGrid).length) return { ok: true, changed: false };
    return fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requests: [{
          updateSheetProperties: {
            properties: { sheetId: properties.sheetId, gridProperties: nextGrid },
            fields: Object.keys(nextGrid).map((key) => `gridProperties.${key}`).join(','),
          },
        }],
      }),
    }).then((resizeResponse) => resizeResponse.json().then((result) => {
      if (!resizeResponse.ok || result.error) {
        return { ok: false, error: `Extension de la grille Fiche_Quotidienne impossible: ${result.error?.message || 'erreur Google Sheets'}` };
      }
      return { ok: true, changed: true };
    }));
  })).catch((error) => ({ ok: false, error: error.message || 'Erreur lors de la préparation de la grille Fiche_Quotidienne' }));
}

async function ensureConfigCycleSheet(sid, headers) {
  const spreadsheetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title)`;
  const metadataResponse = await fetch(spreadsheetUrl, { headers });
  const metadata = await metadataResponse.json();
  if (!metadataResponse.ok || metadata.error) {
    return {
      ok: false,
      error: `Vérification du classeur impossible: ${metadata.error?.message || 'erreur Google Sheets'}`,
    };
  }
  const hasConfigCycle = (metadata.sheets || []).some(
    (sheet) => sheet.properties && sheet.properties.title === 'Config_Cycle',
  );
  if (hasConfigCycle) {
    return { ok: false, error: 'L’onglet Config_Cycle existe; la plage A1 reste invalide.' };
  }

  const addResponse = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'Config_Cycle' } } }] }),
  });
  const addResult = await addResponse.json();
  if (addResponse.ok && !addResult.error) return { ok: true };

  const verifyResponse = await fetch(spreadsheetUrl, { headers });
  const verifyResult = await verifyResponse.json();
  if (verifyResponse.ok && !verifyResult.error && (verifyResult.sheets || []).some(
    (sheet) => sheet.properties && sheet.properties.title === 'Config_Cycle',
  )) {
    return { ok: true };
  }
  return {
    ok: false,
    error: `Création de l’onglet Config_Cycle impossible: ${addResult.error?.message || 'erreur Google Sheets'}`,
  };
}

// ── Google Token ──
let _tokenCache = { token: null, exp: 0 };
async function getGoogleToken() {
  if (_tokenCache.token && Date.now() < _tokenCache.exp - 60000) return _tokenCache.token;
  const pk = process.env.SA_PRIVATE_KEY;
  if (!pk) return null;
  const privateKey = pk.replace(/\\n/g, '\n');
  const clientEmail = process.env.SA_CLIENT_EMAIL;
  if (!clientEmail) return null;
  const now = Math.floor(Date.now() / 1000);
  const header  = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64u(JSON.stringify({ iss:clientEmail, scope:'https://www.googleapis.com/auth/spreadsheets', aud:'https://oauth2.googleapis.com/token', exp:now+3600, iat:now }));
  const sign = createSign('RSA-SHA256');
  sign.update(header+'.'+payload);
  const sig = sign.sign(privateKey,'base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const jwt = header+'.'+payload+'.'+sig;
  const r = await fetch('https://oauth2.googleapis.com/token', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}` });
  const d = await r.json();
  if (d.access_token) { _tokenCache = { token:d.access_token, exp:Date.now()+(d.expires_in*1000) }; return d.access_token; }
  return null;
}

function b64u(str) { return Buffer.from(str).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,''); }

function verifySession(token) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  if (!token) return null;
  try {
    const [payloadB64, hmac] = token.split('.');
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString());
    if (payload.exp < Date.now()) return null;
    const expected = createHmac('sha256', secret)
      .update(JSON.stringify(payload)).digest('hex');
    try {
      if (!timingSafeEqual(Buffer.from(hmac), Buffer.from(expected))) return null;
    } catch {
      if (hmac !== expected) return null;
    }
    return payload;
  } catch {
    return null;
  }
}

var KNOWN_SHEETS = [
  'Config_Cycle', 'Config_App', 'Config_Passwords',
  'Fiche_Quotidienne', 'SOP_Check', 'Stock_Nourriture', 'Incidents', 'Pesees', 'Pesees_Suivi', 'Sante_Mortalite',
  'Hebdomadaire', 'KPI_Mensuels', 'KPI_Hebdo', 'Historique_Cycles', 'SOP_Protocol',
  'Ventes_Betes', 'Ventes_CNAAS', 'Contacts_Refs', 'Suivi_Marche', 'Suivi_Aliments', 'Parcours_Gerant',
  'Tresorerie', 'Epargne_Fondateur'
];

var ROLE_WRITABLE_SHEETS = {
  fondateur: ['*'],
  gerant: ['Fiche_Quotidienne', 'SOP_Check', 'Incidents', 'Pesees', 'Pesees_Suivi', 'Sante_Mortalite', 'Hebdomadaire', 'KPI_Mensuels', 'KPI_Hebdo'],
  rga: ['SOP_Check', 'Incidents', 'Sante_Mortalite', 'Hebdomadaire', 'Config_Cycle', 'Ventes_CNAAS', 'Contacts_Refs'],
  fallou: ['Suivi_Marche', 'Suivi_Aliments', 'Ventes_Betes', 'Ventes_CNAAS']
};
var ROLE_READABLE_SHEETS = {
  fondateur: ['*'],
  gerant: ['Config_Cycle', 'Config_App', 'Fiche_Quotidienne', 'SOP_Check', 'Stock_Nourriture', 'Incidents', 'Pesees', 'Pesees_Suivi', 'Sante_Mortalite', 'Hebdomadaire', 'Ventes_Betes', 'KPI_Mensuels', 'KPI_Hebdo'],
  rga: ['*'],
  fallou: ['Config_Cycle', 'Config_App', 'Pesees', 'Pesees_Suivi', 'Stock_Nourriture', 'Sante_Mortalite', 'Ventes_Betes', 'Suivi_Marche', 'Suivi_Aliments', 'Ventes_CNAAS']
};

function normalizeRole(role) {
  if (role === 'commerciale') return 'fallou';
  return role;
}

function getAllowedSidsForRole(role) {
  var r = normalizeRole(role);
  if (r === 'fondateur') {
    return [process.env.SID_FONDATEUR, process.env.SID_GERANT].filter(Boolean);
  }
  if (r === 'gerant') {
    return [process.env.SID_GERANT, process.env.SID_FONDATEUR].filter(Boolean);
  }
  if (r === 'rga') {
    return [process.env.SID_GERANT, process.env.SID_FONDATEUR].filter(Boolean);
  }
  if (r === 'fallou') {
    return [process.env.SID_FONDATEUR].filter(Boolean);
  }
  return [];
}

function extractSheetName(range) {
  var s = String(range || '');
  var parts = s.split('!');
  return (parts[0] || '').trim();
}

function canWriteSheet(role, sheet) {
  if (sheet === 'Config_Passwords') return false;
  var writable = ROLE_WRITABLE_SHEETS[role] || [];
  return writable.indexOf('*') >= 0 || writable.indexOf(sheet) >= 0;
}
function canReadSheet(role, sheet, range) {
  if (sheet === 'Config_Passwords') return false;
  var readable = ROLE_READABLE_SHEETS[role] || [];
  if (readable.indexOf('*') < 0 && readable.indexOf(sheet) < 0) return false;
  if (role === 'gerant' && sheet === 'KPI_Mensuels') return range === 'KPI_Mensuels!A4:A50';
  if (role === 'gerant' && sheet === 'KPI_Hebdo') return range === 'KPI_Hebdo!A4:A50';
  if (role === 'fallou' && sheet === 'Ventes_CNAAS') return range === 'Ventes_CNAAS!A4:A500';
  if (sheet === 'Sante_Mortalite') return range === 'Sante_Mortalite!A5:L200';
  if (sheet === 'Incidents') return range === 'Incidents!A5:H200'||range === 'Incidents!A5:H500';
  if (role === 'gerant' && sheet === 'Ventes_Betes') return range === 'Ventes_Betes!A4:K200';
  return true;
}
function projectReadValues(role, sheet, values) {
  role = normalizeRole(role);
  if (role === 'fallou' && sheet === 'Sante_Mortalite') {
    return (values || []).map(function(row){
      row = row || [];
      return [row[0] || '', row[1] || '', '', '', '', '', row[6] || '', '', '', '', '', row[11] || ''];
    });
  }
  if (role === 'fallou' && sheet === 'Pesees_Suivi') {
    return (values || []).map(function(row){
      row = row || [];
      return [row[0] || '', row[1] || '', row[2] || '', row[3] || '', row[4] || '', '', '', '', row[8] || '', row[9] || ''];
    });
  }
  if (role === 'gerant' && sheet === 'Ventes_Betes') {
    return (values || []).map(function(row){
      row = row || [];
      if (!row[11]) return [row[0] || '', row[1] || ''];
      var projected=Array(12).fill('');
      projected[0]=row[0]||'';projected[1]=row[1]||'';projected[11]=row[11];
      return projected;
    });
  }
  return values || [];
}
function parseAddSheetRequests(reqs) {
  return (reqs || []).map(function(r) {
    return r && r.addSheet && r.addSheet.properties && r.addSheet.properties.title;
  }).filter(Boolean);
}

function authorizeSheetsAccess(payload, sid, range, action, extra) {
  extra = extra || {};
var DATA_ROW_RULES = {
  Fiche_Quotidienne:{start:5,columns:7},
  SOP_Check:{start:4,columns:4},
  Stock_Nourriture:{start:5,columns:7},
  Incidents:{start:5,columns:7},
  Pesees:{start:4,columns:9},
  Pesees_Suivi:{start:4,columns:9},
  Sante_Mortalite:{start:5,columns:11},
  Hebdomadaire:{start:4,columns:8},
  KPI_Mensuels:{start:4,columns:11},
  KPI_Hebdo:{start:4,columns:10},
  Ventes_Betes:{start:4,columns:11},
  Ventes_CNAAS:{start:4,columns:9},
  Contacts_Refs:{start:4,columns:14},
  Suivi_Marche:{start:4,columns:5},
  Suivi_Aliments:{start:4,columns:3},
  Historique_Cycles:{start:2,columns:29}
};
function isSingleDataRowRange(sheet, range, values) {
  var rule=DATA_ROW_RULES[sheet];
  var escaped=String(sheet||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  var match=String(range||'').match(new RegExp('^'+escaped+'!A(\\d+)(?::([A-Z]+)(\\d+))?$'));
  if(!rule||!match) return false;
  var startRow=Number(match[1]);
  var endRow=match[3]?Number(match[3]):startRow;
  if(startRow<rule.start||endRow!==startRow) return false;
  var rows=Array.isArray(values)&&Array.isArray(values[0])?values:[values];
  if(rows.length!==1||!Array.isArray(rows[0])||!rows[0].length) return false;
  var endColumn=match[2]?columnNumber(match[2]):rows[0].length;
  return endColumn<=rule.columns&&rows[0].length<=rule.columns;
}
function canWriteDataValues(role, sheet, values) {
  var row=Array.isArray(values)&&Array.isArray(values[0])
    ? (values.length===1?values[0]:null)
    : values;
  if (sheet==='Pesees_Suivi') {
    if (!Array.isArray(row)||row.length!==9
      || !/^\d{2}\/\d{2}\/\d{4}$/.test(String(row[0]||''))
      || typeof row[2]!=='string'||!row[2].trim()
      || !isFinite(Number(row[4]))||Number(row[4])<=0
      || (row[7]!==''&&typeof row[7]!=='string')
      || (row[8]!==''&&!/^\d{4}-\d{2}-\d{2}$/.test(String(row[8])))) return false;
    if (row[3]==='RÉELLE') {
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(row[1]||''))
        && (row[5]===''||row[5]===null||row[5]===undefined)
        && (row[6]===''||row[6]===null||row[6]===undefined);
    }
    if (row[3]==='ESTIMÉE') {
      var chestGirth=Number(row[5]),bodyLength=Number(row[6]);
      return (row[1]===''||row[1]===null||row[1]===undefined)
        && isFinite(chestGirth)&&chestGirth>=20&&chestGirth<=400
        && isFinite(bodyLength)&&bodyLength>=20&&bodyLength<=400;
    }
    return false;
  }
  if(role!=='gerant') return true;
  if(!Array.isArray(row)) return false;
  if(sheet==='Sante_Mortalite' && String(row[6]||'').trim().toUpperCase()==='OUI') return false;
  if(sheet==='Incidents' && String(row[2]||'').trim().toLowerCase()==='décès à confirmer'
    && String(row[6]||'').trim().toUpperCase()==='OUI') return false;
  function onlyColumns(columns){
    return row.every(function(value,index){
      return columns.indexOf(index)>=0||value===''||value===null||value===undefined;
    });
  }
  if(sheet==='Hebdomadaire') return row[3]===''||row[3]===null||row[3]===undefined
    ? onlyColumns([0,1,2,4,5,6,7]) : false;
  if(sheet==='KPI_Hebdo') {
    var isYesNoValue=function(value){return value===''||value===null||value==='OUI'||value==='NON';};
    return /^S\d+$/.test(String(row[0]||''))
      && isFinite(Number(row[1]))&&Number(row[1])>=0
      && (row[2]===''||row[2]===null||row[2]===undefined)
      && isYesNoValue(row[5])&&isYesNoValue(row[7])
      && (row[9]===''||row[9]===null||typeof row[9]==='string')
      && onlyColumns([0,1,5,7,9]);
  }
  if(sheet!=='KPI_Mensuels') return true;
  if(sheet==='KPI_Mensuels') {
    if(!/^\d{2}\/\d{2}\/\d{4}$/.test(String(row[0]||''))) return false;
    if(row[1]==='DECES') {
      return false;
    }
    if(row[1]!==''&&row[1]!==null&&row[1]!==undefined) return false;
    if((Number(row[8])===0||Number(row[8])===1)
      && (row[10]===''||row[10]===null||/^Incident G[23]$/.test(String(row[10])))
      && onlyColumns([0,8,10])) return true;
    return Number(row[6])>0&&onlyColumns([0,6]);
  }
  return false;
}
function isPeseesSuiviHeader(role, range, values) {
  if ((role !== 'fondateur' && role !== 'gerant') || range !== 'Pesees_Suivi!A1') return false;
  var row=Array.isArray(values)&&Array.isArray(values[0])
    ? (values.length===1?values[0]:null)
    : values;
  return Array.isArray(row)
    && JSON.stringify(row)===JSON.stringify(['Date','Heure','Bete ID','Type','Poids kg','TP cm','LC cm','Observation','Cycle debut']);
}
function canWriteBatchRange(role, sid, sheet, range, values) {
  if (sheet==='Config_Cycle'
    && (!/^Config_Cycle![A-Z]+1(?::[A-Z]+1)?$/.test(range)
      || !Array.isArray(values) || values.length!==1 || !Array.isArray(values[0]))) return false;
  if(role==='fondateur') return true;
  if(role==='rga'&&String(sid)===String(process.env.SID_FONDATEUR)) {
    if(sheet==='Config_Cycle'&&['Config_Cycle!A1','Config_Cycle!G1','Config_Cycle!M1',
      'Config_Cycle!P1','Config_Cycle!Q1','Config_Cycle!R1'].indexOf(range)>=0) return true;
    if(sheet==='SOP_Protocol'&&['SOP_Protocol!A1','SOP_Protocol!A3','SOP_Protocol!A5'].indexOf(range)>=0) return true;
    if(sheet==='Contacts_Refs'&&['Contacts_Refs!A1','Contacts_Refs!A3'].indexOf(range)>=0) return true;
  }
  if(role==='fallou'&&sheet==='Ventes_CNAAS'&&['Ventes_CNAAS!A1','Ventes_CNAAS!A3'].indexOf(range)>=0) return true;
  return isSingleDataRowRange(sheet,range,values)&&canWriteDataValues(role,sheet,values);
}
  var role = normalizeRole(payload && payload.role);
  if (!role) return { ok: false, err: 'Session sans rôle' };

  var allowedSids = getAllowedSidsForRole(role);
  if (allowedSids.indexOf(String(sid)) === -1) {
    return { ok: false, err: 'SID non autorisé pour ce rôle' };
  }

  if (action==='syncSopProjection') {
    return range==='SOP_Protocol!A5:G55'
      &&(role==='fondateur'||(role==='rga'&&String(sid)===String(process.env.SID_FONDATEUR)))
      ? {ok:true} : {ok:false,err:'Projection SOP non autorisée'};
  }

  if (action==='beginCycleTransition') {
    return role==='fondateur'&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Config_Cycle!A1:S1'&&Array.isArray(extra.values)&&extra.values.length===19
      ?{ok:true}:{ok:false,err:'Transition de cycle réservée au Fondateur'};
  }

  if (action === 'ensureTreasury') {
    return role==='fondateur'&&String(sid)===String(process.env.SID_FONDATEUR)&&range==='Tresorerie!A1:K1'
      ? {ok:true} : {ok:false,err:'Initialisation de la trésorerie réservée au Fondateur'};
  }
  if (action === 'readTreasury') {
    return ['fondateur','rga'].indexOf(role)>=0&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Tresorerie!A1:K10000'
      ? {ok:true} : {ok:false,err:'Lecture de la trésorerie non autorisée'};
  }
  if (action === 'readCycleOpening') {
    return ['fondateur','rga'].indexOf(role)>=0&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Tresorerie_Ouvertures!A1:L10000'
      ? {ok:true} : {ok:false,err:'Lecture des ouvertures financières non autorisée'};
  }
  if (action === 'readCycleTreasury' || action === 'appendCycleTreasuryEvents') {
    const read=action==='readCycleTreasury';
    return ['fondateur','rga'].indexOf(role)>=0&&String(sid)===String(process.env.SID_FONDATEUR)
      &&(read?range==='Tresorerie_Operations!A1:L10000'
        :range==='Tresorerie_Operations!A:L'&&Array.isArray(extra.events)&&extra.events.length>0&&extra.events.length<=20)
      ? {ok:true} : {ok:false,err:'Accès aux mouvements financiers par cycle non autorisé'};
  }
  if (action === 'recordCycleOpening') {
    return role==='fondateur'&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Tresorerie_Ouvertures!A:L'&&extra.values&&typeof extra.values==='object'&&!Array.isArray(extra.values)
      ? {ok:true} : {ok:false,err:'Ouverture financière réservée au Fondateur'};
  }
  if (action === 'appendTreasuryEvents') {
    return ['fondateur','rga'].indexOf(role)>=0&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Tresorerie!A:K'&&Array.isArray(extra.events)&&extra.events.length>0&&extra.events.length<=20
      ? {ok:true} : {ok:false,err:'Écriture de trésorerie non autorisée'};
  }
  if (action === 'readTreasuryAssignments') {
    return ['fondateur','rga'].indexOf(role)>=0&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Tresorerie_Cycles!A1:F10000'
      ? {ok:true} : {ok:false,err:'Lecture des attributions de trésorerie non autorisée'};
  }
  if (action === 'appendTreasuryAssignments') {
    return role==='fondateur'&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Tresorerie_Cycles!A:F'&&Array.isArray(extra.events)&&extra.events.length>0&&extra.events.length<=20
      ? {ok:true} : {ok:false,err:'Écriture des attributions de trésorerie non autorisée'};
  }
  if (action === 'readFounderSavings') {
    return role==='fondateur'&&String(sid)===String(process.env.SID_FONDATEUR)&&range==='Epargne_Fondateur!A1:I10000'
      ? {ok:true} : {ok:false,err:'Lecture des épargnes réservée au Fondateur'};
  }
  if (action === 'appendFounderSavings') {
    return role==='fondateur'&&String(sid)===String(process.env.SID_FONDATEUR)&&range==='Epargne_Fondateur!A:I'
      ? {ok:true} : {ok:false,err:'Écriture des épargnes réservée au Fondateur'};
  }

  if (action === 'readCommercialHistory') {
    var historySheet=extractSheetName(range);
    if (historySheet==='Ventes_Betes'&&range==='Ventes_Betes!A4:K') {
      return {ok:false,err:'Version de l’application trop ancienne pour lire les ventes par cycle. Actualise l’application.'};
    }
    var permittedHistory=(historySheet==='Ventes_Betes'&&range==='Ventes_Betes!A4:L'
      && ['fondateur','rga','gerant','fallou'].indexOf(role)>=0)
      || (historySheet==='Suivi_Aliments'&&range==='Suivi_Aliments!A4:C'
        && ['fondateur','rga','fallou'].indexOf(role)>=0);
    return String(sid)===String(process.env.SID_FONDATEUR)&&permittedHistory
      ? {ok:true} : {ok:false,err:'Lecture commerciale non autorisée'};
  }

  if (action === 'readRgaContact') {
    return ['gerant','fondateur'].indexOf(role) >= 0 && String(sid) === String(process.env.SID_FONDATEUR)
      && range === 'Contacts_Refs!A4:N500'
      ? {ok:true} : {ok:false,err:'Accès au contact RGA non autorisé'};
  }

  if (action === 'saveParcoursQuarantine') {
    return ['gerant','fondateur'].indexOf(role)>=0 && String(sid)===String(process.env.SID_FONDATEUR)
      && range==='Quarantaine_Parcours!A:D'
      && (extra.values && !['decision','correction'].includes(extra.values.kind) || role==='fondateur')
      && quarantineModule.validate(extra.values,[String(process.env.SID_FONDATEUR||''),String(process.env.SID_GERANT||'')])
      ? {ok:true} : {ok:false,err:'Copie en quarantaine non autorisée ou invalide'};
  }
  if (action === 'saveStandaloneDeathReport') {
    return role==='gerant'&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Incidents!A:G'&&deathReportModule.validate(extra.values)
      ? {ok:true} : {ok:false,err:'Signalement autonome non autorisé ou invalide'};
  }
  if (action === 'decideParcoursDeath') {
    return role==='rga'&&String(sid)===String(process.env.SID_FONDATEUR)
      &&range==='Incidents!A:G'&&deathReportModule.validateDecision(extra.values)
      ? {ok:true} : {ok:false,err:'Décision de décès non autorisée ou invalide'};
  }
  if (action === 'readParcoursQuarantine') {
    return role==='fondateur' && String(sid)===String(process.env.SID_FONDATEUR)
      && range==='Quarantaine_Parcours!A:D' && Number.isInteger(extra.values) && extra.values>=0
      ? {ok:true} : {ok:false,err:'Lecture de la quarantaine réservée au Fondateur'};
  }
  if (action === 'readParcoursDecisions') {
    return role==='gerant' && String(sid)===String(process.env.SID_FONDATEUR)
      && range==='Quarantaine_Parcours!A:D' && quarantineModule.validDecisionLookup(extra.values)
      ? {ok:true} : {ok:false,err:'Lecture des décisions non autorisée ou invalide'};
  }

  if (action === 'appendParcoursJournal') {
    var entry = extra.values;
    var cycleParts = Array.isArray(entry) && typeof entry[1] === 'string'
      ? /^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(entry[1]) : null;
    function validJournalDay(value) {
      var text = String(value || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
      if (Number(text.slice(0,4)) < 100) return false;
      var date = new Date(text + 'T00:00:00Z');
      return isFinite(date.getTime()) && date.toISOString().slice(0,10) === text;
    }
    if (['gerant','fondateur'].indexOf(role) < 0 || String(sid) !== String(process.env.SID_FONDATEUR)
      || range !== 'Parcours_Gerant!A:E' || !Array.isArray(entry) || entry.length !== 5
      || typeof entry[0] !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(entry[0])
      || !cycleParts || !validJournalDay(cycleParts[1]) || !validJournalDay(entry[2])
      || String(entry[2]) < cycleParts[1]
      || ['brouillon','termine','incertain'].indexOf(entry[3]) === -1
      || typeof entry[4] !== 'string' || entry[4].length > 12000) {
      return {ok:false,err:'Événement de parcours invalide ou non autorisé'};
    }
    try {
      var payloadData = JSON.parse(entry[4]);
      if (!payloadData || typeof payloadData !== 'object' || Array.isArray(payloadData)) throw new Error('Invalid payload');
      if (entry[3] === 'termine' && payloadData.reward) {
        var reward=payloadData.reward;
        var expectedPoints=reward.status==='complete'?4:reward.status==='complete_late'?2:null;
        if (!payloadData.answers || typeof payloadData.answers !== 'object' || Array.isArray(payloadData.answers)
          || expectedPoints===null || reward.points!==expectedPoints
          || (reward.cycleTotal!==undefined&&(!Number.isSafeInteger(reward.cycleTotal)||reward.cycleTotal<0))
          || (reward.scoreExemptRanges!==undefined&&(!Array.isArray(reward.scoreExemptRanges)||reward.scoreExemptRanges.length>3660))) throw new Error('Invalid reward');
      }
      if (entry[3] === 'incertain' && (!payloadData.answers || typeof payloadData.answers !== 'object' || Array.isArray(payloadData.answers)
        || typeof payloadData.unknownQuestion !== 'string' || !/^[a-zA-Z_]{1,80}$/.test(payloadData.unknownQuestion)
        || (['weighing','protocol'].indexOf(payloadData.unknownQuestion)>=0 && (typeof payloadData.unknownAnimal!=='string' || !payloadData.unknownAnimal.trim() || payloadData.unknownAnimal.length>128))
        || (payloadData.unknownQuestion==='protocol' && (typeof payloadData.unknownAct!=='string' || !payloadData.unknownAct.trim() || payloadData.unknownAct.length>128)))) throw new Error('Invalid unknown question');
    } catch (error) {
      return {ok:false,err:'Données de parcours invalides'};
    }
    return {ok:true};
  }

  if (action === 'updateObjectives') {
    if (['fondateur', 'rga'].indexOf(role) === -1 || String(sid) !== String(process.env.SID_FONDATEUR)) {
      return { ok:false, err:'Mise à jour des objectifs non autorisée pour ce rôle ou ce classeur' };
    }
    var objectiveKeys = [
      'gmqCible', 'gmqWarn', 'poidsCible', 'poidsVenteMin', 'tauxMortMax',
      'coutRevientMax', 'margeParBeteMin', 'alerteSeuilTreso', 'prixAlim',
      'objectifPrix',       '_mktUpdated', 'sopProtocol', 'sopResetAt'
    ];
    var objectiveUpdates = extra.updates;
    if (!objectiveUpdates || typeof objectiveUpdates !== 'object' || Array.isArray(objectiveUpdates)) {
      return { ok:false, err:'Objectifs à synchroniser invalides' };
    }
    var requestedKeys = Object.keys(objectiveUpdates);
    if (!requestedKeys.length || requestedKeys.some(function(key) { return objectiveKeys.indexOf(key) === -1; })) {
      return { ok:false, err:'Clé de configuration non autorisée' };
    }
    if (JSON.stringify(objectiveUpdates).length > 45000) {
      return { ok:false, err:'Configuration des objectifs trop volumineuse' };
    }
    return { ok:true };
  }

  if (action === 'ensureHistoryGrid') {
    if (role !== 'fondateur'
      || String(sid) !== String(process.env.SID_FONDATEUR)
      || range !== 'Historique_Cycles!A1:AC2') {
      return { ok:false, err:'Extension de la grille Historique_Cycles non autorisée' };
    }
    return { ok:true };
  }

  if (action === 'ensureCycleFicheGrid') {
    var cycleFicheSids = [process.env.SID_FONDATEUR, process.env.SID_GERANT].filter(Boolean);
    if (role !== 'fondateur'
      || cycleFicheSids.indexOf(String(sid)) === -1
      || range !== 'Fiche_Quotidienne!A5:Z9999') {
      return {ok:false,err:'Préparation de la grille Fiche_Quotidienne non autorisée'};
    }
    return {ok:true};
  }

  if (action === 'batchUpdateSpreadsheet') {
    if (!Array.isArray(extra.requests) || !extra.requests.length || extra.requests.some(function(request){
      if (!request || Object.keys(request).length !== 1 || !request.addSheet) return true;
      var addSheet = request.addSheet;
      if (Object.keys(addSheet).length !== 1 || !addSheet.properties) return true;
      var properties = addSheet.properties;
      return Object.keys(properties).length !== 1 || !properties.title || typeof properties.title !== 'string';
    })) return {ok:false,err:'Seule la création explicite d’onglets est autorisée'};
    var addTitles = parseAddSheetRequests(extra.requests);
    if (!addTitles.length) return { ok: false, err: 'batchUpdate non autorisé' };
    for (var i = 0; i < addTitles.length; i++) {
      var t = addTitles[i];
      if (KNOWN_SHEETS.indexOf(t) === -1) return { ok: false, err: 'Feuille non autorisée' };
      var rgaProtocolCreation = role === 'rga'
        && String(sid) === String(process.env.SID_FONDATEUR)
        && addTitles.length === 1
        && Array.isArray(extra.requests)
        && extra.requests.length === 1
        && t === 'SOP_Protocol';
      if (!canWriteSheet(role, t) && !rgaProtocolCreation) return { ok: false, err: 'Écriture non autorisée pour ce rôle' };
    }
    return { ok: true };
  }

  if (action === 'batchUpdateValues') {
    var arr = extra.data || [];
    if (!arr.length) return { ok: false, err: 'Données batch manquantes' };
    for (var j = 0; j < arr.length; j++) {
      var rg = arr[j] && arr[j].range;
      var sh = extractSheetName(rg);
      if (!sh || KNOWN_SHEETS.indexOf(sh) === -1) return { ok: false, err: 'Feuille non autorisée' };
      if (sh==='SOP_Protocol') return {ok:false,err:'Actualise l’application pour synchroniser le protocole SOP'};
      if (sh==='Pesees'||sh==='Pesees_Suivi'||sh==='Sante_Mortalite') return {ok:false,err:'Ces écritures passent par l’allocation serveur'};
      if (sh==='Ventes_Betes'||sh==='Suivi_Aliments') return {ok:false,err:'Historique commercial protégé : ajout uniquement dans Fondateur'};
      if (sh === 'Parcours_Gerant') return { ok:false,err:'Journal du parcours en lecture seule' };
      var rgaProtocolRange = role === 'rga'
        && String(sid) === String(process.env.SID_FONDATEUR)
        && sh === 'SOP_Protocol'
        && ['SOP_Protocol!A1', 'SOP_Protocol!A3', 'SOP_Protocol!A5'].indexOf(rg) >= 0;
      if (!canWriteSheet(role, sh) && !rgaProtocolRange) return { ok: false, err: 'Écriture non autorisée pour ce rôle' };
      if (!canWriteBatchRange(role,String(sid),sh,rg,arr[j].values)) return {ok:false,err:'Plage batch non autorisée pour ce rôle'};
    }
    return { ok: true };
  }

  var sheet = extractSheetName(range);
  if (!sheet || KNOWN_SHEETS.indexOf(sheet) === -1) {
    return { ok: false, err: 'Feuille non autorisée' };
  }
  if (sheet==='SOP_Protocol'&&action!=='read') {
    return {ok:false,err:'Actualise l’application pour synchroniser le protocole SOP'};
  }
  if (role==='gerant' && sheet==='Stock_Nourriture' && action!=='read') {
    var inventory=extra.values;
    var inventoryDate=Array.isArray(inventory)?projectionModule.normalizeSheetDay(inventory[0]):'';
    var today=new Date().toISOString().slice(0,10);
    return action==='append' && range==='Stock_Nourriture!A:G'
      && Array.isArray(inventory) && inventory.length===7
      && inventoryDate && inventoryDate<=today
      && typeof inventory[1]==='string' && inventory[1].trim() && inventory[1].length<=100
      && typeof inventory[2]==='number' && Number.isFinite(inventory[2]) && inventory[2]>=0 && inventory[2]<=10000000
      && inventory.slice(3,6).every(function(value){return value==='';}) && inventory[6]==='INVENTAIRE_SOIR'
      ? {ok:true} : {ok:false,err:'Seul le relevé de stock après les repas est autorisé pour le Gérant'};
  }
  if (['Tresorerie','Epargne_Fondateur'].indexOf(sheet)>=0) {
    return {ok:false,err:'Utilisez l’action financière dédiée pour ce journal'};
  }

  if ((sheet==='Ventes_Betes'||sheet==='Suivi_Aliments')&&action!=='read') {
    if (sheet==='Ventes_Betes'&&action==='append'&&range==='Ventes_Betes!A4:K') {
      return {ok:false,err:'Version de l’application trop ancienne pour enregistrer une vente. Actualise l’application.'};
    }
    var commercialRange=sheet==='Ventes_Betes'?'Ventes_Betes!A4:L':'Suivi_Aliments!A4:C';
    var width=sheet==='Ventes_Betes'?12:3;
    return action==='append'&&String(sid)===String(process.env.SID_FONDATEUR)
      && ['fondateur','fallou'].indexOf(role)>=0&&range===commercialRange
      && Array.isArray(extra.values)&&extra.values.length===width&&!extra.values.some(Array.isArray)
      ? {ok:true} : {ok:false,err:'Historique commercial protégé : ajout uniquement dans Fondateur'};
  }

  if (sheet === 'Parcours_Gerant') {
    return action === 'read' && ['fondateur','gerant','rga'].indexOf(role) >= 0
      && String(sid) === String(process.env.SID_FONDATEUR) && range === 'Parcours_Gerant!A1:E50000'
      ? {ok:true} : {ok:false,err:'Accès au journal du parcours non autorisé'};
  }

  if (action==='read'&&['Pesees_Suivi!A4:I500','Pesees!A4:I200'].indexOf(range)>=0) {
    return {ok:false,err:'Version de l’application trop ancienne pour lire les pesées par cycle. Actualise l’application.'};
  }

  if (action === 'read' && !canReadSheet(role, sheet, range)) {
    return {ok:false,err:'Lecture non autorisée pour ce rôle ou cette plage'};
  }

  if (action === 'clear') {
    if (sheet==='Config_Cycle') {
      return {ok:false,err:'La configuration du cycle ne peut pas être effacée'};
    }
    var allowedRgaProtocolClear = role === 'rga'
      && String(sid) === String(process.env.SID_FONDATEUR)
      && range === 'SOP_Protocol!A5:G55';
    if (role !== 'fondateur' && !allowedRgaProtocolClear) {
      return {ok:false,err:'Effacement non autorisé pour ce rôle'};
    }
  }

  if ((action === 'append' || action === 'write')
    && !isPeseesSuiviHeader(role,range,extra.values)
    && (!isSingleDataRowRange(sheet,range,extra.values)||!canWriteDataValues(role,sheet,extra.values))) {
    return {ok:false,err:'Écriture limitée à une ligne de données autorisée'};
  }

  if (action === 'append' || action === 'write' || action === 'clear') {
    var rgaProtocolClear = action === 'clear'
      && role === 'rga'
      && String(sid) === String(process.env.SID_FONDATEUR)
      && range === 'SOP_Protocol!A5:G55';
    if (!canWriteSheet(role, sheet) && !rgaProtocolClear) return { ok: false, err: 'Écriture non autorisée pour ce rôle' };
  }

  return { ok: true };
}
