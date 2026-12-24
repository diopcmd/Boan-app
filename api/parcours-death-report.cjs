'use strict';

const {createHmac,randomUUID}=require('node:crypto');
const cycleSales=require('../services/cycle-sales.js');
const SHEET='Incidents';
const FIRST_ROW=5;
const LAST_ROW=500;
const HEALTH_FIELDS=['treatment','cost','result','bodyCondition','mucosa','sopLabel','sopId'];

function validate(report) {
  if (!report||typeof report!=='object'||Array.isArray(report)
    ||typeof report.id!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(report.id)
    ||typeof report.cycle!=='string'||!/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.test(report.cycle)
    ||typeof report.day!=='string'||typeof report.animalId!=='string'||!report.animalId.trim()
    ||report.animalId.length>128||report.animalId.trim()==='__tous__'
    ||typeof report.description!=='string'||!report.description.trim()||report.description.length>500
    ||!report.health||typeof report.health!=='object'||Array.isArray(report.health)
    ||Object.keys(report.health).some(function(key){return HEALTH_FIELDS.indexOf(key)<0;})
    ||HEALTH_FIELDS.some(function(key){return typeof report.health[key]!=='string'||report.health[key].length>500;})) return false;
  const match=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(report.cycle);
  const date=new Date(report.day+'T00:00:00Z');
  const start=new Date(match[1]+'T00:00:00Z');
  return isFinite(date.getTime())&&date.toISOString().slice(0,10)===report.day
    &&isFinite(start.getTime())&&start.toISOString().slice(0,10)===match[1]
    &&report.day>=match[1]&&HEALTH_FIELDS.every(function(key){return Object.prototype.hasOwnProperty.call(report.health,key);})
    &&JSON.stringify(report).length<=12000;
}

function validateDecision(decision) {
  if (!decision||typeof decision!=='object'||Array.isArray(decision)
    ||typeof decision.cycle!=='string'||!/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.test(decision.cycle)
    ||typeof decision.animalId!=='string'||!decision.animalId.trim()||decision.animalId.length>128
    ||typeof decision.date!=='string'||!normalizeDay(decision.date)
    ||typeof decision.gravity!=='string'||['1','2','3'].indexOf(decision.gravity)<0
    ||typeof decision.description!=='string'||decision.description.length>4000
    ||typeof decision.confirmed!=='boolean'||typeof decision.decisionDate!=='string'
    ||!normalizeDay(decision.decisionDate)) return false;
  return normalizeDay(decision.date)>=decision.cycle.slice(0,10);
}

function rowFor(report) {
  const details=[
    report.description.trim(),
    report.health.treatment.trim()?'Soin : '+report.health.treatment.trim():'',
    report.health.cost.trim()?'Coût déclaré : '+report.health.cost.trim():'',
    report.health.result.trim()?'Évolution : '+report.health.result.trim():'',
    report.health.bodyCondition.trim()?'État corporel : '+report.health.bodyCondition.trim():'',
    report.health.mucosa.trim()?'Muqueuses : '+report.health.mucosa.trim():'',
    report.health.sopLabel.trim()?'Protocole : '+report.health.sopLabel.trim():'',
    report.health.sopId.trim()?'ID protocole : '+report.health.sopId.trim():''
  ].filter(Boolean).join('\n');
  return [report.day.split('-').reverse().join('/'),report.animalId,'Décès à confirmer','3',details,
    'Signalement autonome '+report.id,'NON'];
}

function normalizeDay(value) {
  const text=String(value||'').trim();
  const match=/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(text);
  const iso=match?match[3]+'-'+('0'+match[2]).slice(-2)+'-'+('0'+match[1]).slice(-2):text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const date=new Date(iso+'T00:00:00Z');
  return isFinite(date.getTime())&&date.toISOString().slice(0,10)===iso?iso:'';
}

function validCycleRow(row,cycle) {
  const parts=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(cycle);
  if (!parts||!row||normalizeDay(row[0])!==parts[1]||Number(row[18]||1)!==Number(parts[2])) return false;
  let registry;
  try {registry=JSON.parse(row[13]||'[]');} catch (error) {return false;}
  return Array.isArray(registry)&&registry.some(function(animal){
    return animal&&String(animal.id||'').trim();
  });
}

async function read(options,sid,range,maxRows,maxColumns) {
  const parts=range.split('!');
  const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)+'/values/'
    +encodeURIComponent(parts[0])+'!'+parts[1]+'?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING';
  const response=await options.fetch(url,{headers:options.headers});
  const result=await response.json();
  if (!response.ok||!result||result.error||typeof result.range!=='string'
    ||result.range.replace(/^'([^']+)'!/,'$1!')!==range
    ||(result.majorDimension!==undefined&&result.majorDimension!=='ROWS')
    ||(result.range!==undefined&&(typeof result.range!=='string'
      ||result.range.replace(/^'([^']+)'!/,'$1!').split('!')[0]!==parts[0]))
    ||(result.values!==undefined&&(!Array.isArray(result.values)||result.values.length>maxRows
      ||result.values.some(function(row){return !Array.isArray(row)||row.length>maxColumns
        ||row.some(function(cell){return cell!==null&&['string','number','boolean'].indexOf(typeof cell)<0;});})))) {
    throw new Error('Données du signalement impossibles à vérifier');
  }
  return result.values||[];
}

async function writeRange(options,sid,range,row) {
  const parts=range.split('!');
  const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sid)+'/values/'
    +encodeURIComponent(parts[0])+'!'+parts[1]+'?valueInputOption=RAW';
  const response=await options.fetch(url,{method:'PUT',headers:options.headers,body:JSON.stringify({values:[row]})});
  const result=await response.json();
  if (!response.ok||!result||result.error||result.updatedRows!==1) throw new Error('Écriture du signalement à vérifier');
}

async function checkpoint(options,key,operation,pending,field,sid,rowNumber) {
  const targets=Object.assign({},pending[field]||{});
  targets[sid]=rowNumber;
  const next=Object.assign({},pending,{[field]:targets});
  const value=await options.store.replace(key,operation,next);
  if (!value) throw new Error('Protection de la décision à vérifier');
  return {value:value,pending:next};
}

async function save(options,report) {
  if (!validate(report)) return {ok:false,status:400,error:'Signalement autonome invalide'};
  if (!options||!options.store||typeof options.store.reserve!=='function'
    ||typeof options.store.replace!=='function'||typeof options.store.release!=='function'
    ||typeof options.founderSid!=='string'||!options.founderSid
    ||typeof options.managerSid!=='string'||!options.managerSid||typeof options.fingerprintKey!=='string'
    ||options.fingerprintKey.length<32||typeof options.fetch!=='function'||typeof options.readSales!=='function') {
    return {ok:false,status:503,error:'Protection ou classeurs indisponibles; signalement conservé sur le téléphone'};
  }
  const cycleParts=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(report.cycle);
  const sids=[options.founderSid,options.managerSid].filter(function(sid,index,all){return all.indexOf(sid)===index;});
  let lease,cycleLease,operation,keepOperationLock=false;
  const leaseKey='boanr:parcours-death:lease:'+encodeURIComponent(report.animalId);
  const cycleLeaseKey='boanr:parcours-death:cycle:'+encodeURIComponent(options.founderSid);
  const eventKey='boanr:parcours-death:event:'+encodeURIComponent(report.id);
  const expected=rowFor(report).concat([report.cycle]),marker=expected[5];
  const fingerprint=createHmac('sha256',options.fingerprintKey).update(JSON.stringify([report.cycle,expected.slice(0,7)])).digest('hex');
  try {
    cycleLease=await options.store.reserve(cycleLeaseKey,{status:'pending',eventId:randomUUID(),row:'cycle'},120);
    if (!cycleLease||cycleLease.state!=='reserved') return {ok:false,status:409,error:'Une décision ou un changement de cycle est en cours; réessaie'};
    if (typeof options.store.get!=='function') return {ok:false,status:503,error:'État de transition du cycle indisponible; signalement conservé'};
    if (await options.store.get('boanr:cycle-transition:'+encodeURIComponent(options.founderSid))) {
      return {ok:false,status:409,error:'Le nouveau cycle est en cours de préparation; signalement conservé sur le téléphone'};
    }
    lease=await options.store.reserve(leaseKey,{status:'pending',eventId:randomUUID(),row:'death-case'},120);
    if (!lease||lease.state!=='reserved') return {ok:false,status:409,error:'Un signalement ou une décision est en cours pour cette bête; réessaie'};
    let cycles;
    try {cycles=await Promise.all(sids.map(function(sid){return read(options,sid,'Config_Cycle!A1:S1',1,19);}));}
    catch (error) {return {ok:false,status:502,error:'Cycle impossible à vérifier; signalement conservé sur le téléphone'};}
    if (cycles.some(function(rows){return !validCycleRow(rows[0],report.cycle)
      ||!JSON.parse(rows[0][13]||'[]').some(function(animal){return animal&&String(animal.id||'').trim()===report.animalId;});})) {
      return {ok:false,status:409,error:'Cycle différent ou bête absente du registre; signalement conservé sur le téléphone'};
    }
    let sales;
    try {sales=await options.readSales();}
    catch (error) {return {ok:false,status:502,error:'Historique des ventes impossible à vérifier; signalement conservé sur le téléphone'};}
    if (!Array.isArray(sales)||sales.some(function(row){
      return !Array.isArray(row);
    })) return {ok:false,status:502,error:'Historique des ventes invalide; signalement conservé sur le téléphone'};
    try {sales=cycleSales.scope(sales,cycleParts[1],Number(cycleParts[2]));}
    catch (error) {return {ok:false,status:409,error:error.message+'; signalement conservé sur le téléphone'};}
    if (sales.some(function(row){
      const soldDay=normalizeDay(row[0]);
      return String(row[1]||'').trim()===report.animalId&&soldDay&&soldDay>=cycleParts[1];
    })) return {ok:false,status:409,error:'Cette bête est déjà vendue dans le cycle'};

    if (typeof options.prepareIncidentStorage!=='function') return {ok:false,status:503,error:'Protection des incidents indisponible'};
    for (const sid of sids) {
      const prepared=await options.prepareIncidentStorage(sid);
      if (!prepared||!prepared.ok) return prepared||{ok:false,status:503,error:'Colonne de cycle des incidents indisponible'};
    }
    let reservation=await options.store.reserve(eventKey,{status:'pending',eventId:'death:'+report.id,row:fingerprint},0);
    if (!reservation||reservation.state==='conflict') {
      return {ok:false,status:409,error:'Identifiant de signalement déjà utilisé ou copie à vérifier'};
    }
    if (reservation.state==='complete') {
      const checks=await Promise.all(sids.map(function(sid){return read(options,sid,SHEET+'!A'+FIRST_ROW+':H'+LAST_ROW,LAST_ROW-FIRST_ROW+1,8);}));
      const present=checks.every(function(rows){
        return rows.filter(function(row){return row&&row[1]===expected[1]&&row[2]===expected[2]
          &&row[3]===expected[3]&&row[7]===report.cycle&&String(row[5]||'').indexOf(report.id)>=0;}).length===1;
      });
      if (present) return {ok:true,confirmed:true,duplicate:true};
      return {ok:false,status:409,error:'Signalement déjà transmis mais ligne modifiée; vérification nécessaire'};
    }
    let pending;
    try {pending=JSON.parse(reservation.value);}
    catch (error) {return {ok:false,status:409,error:'Protection du signalement à vérifier'};}
    operation=reservation.value;
    keepOperationLock=reservation.state==='pending';
    const targets=pending.targets&&typeof pending.targets==='object'?pending.targets:{};
    for (const sid of sids) {
      const rows=await read(options,sid,SHEET+'!A'+FIRST_ROW+':H'+LAST_ROW,LAST_ROW-FIRST_ROW+1,8);
      let cycleIncidents;
      try {cycleIncidents=cycleSales.scopeIncidents(rows.filter(function(row){return row&&row.some(function(value){return value!==''&&value!==null&&value!==undefined;});}),
        cycleParts[1],Number(cycleParts[2]));}
      catch (error) {return {ok:false,status:409,error:'Incidents non confirmés : '+error.message};}
      const marked=rows.map(function(row,index){return {row:row,index:index};}).filter(function(item){return item.row&&item.row[5]===marker;});
      if (marked.length>1) return {ok:false,status:409,error:'Signalement présent plusieurs fois; vérification manuelle requise'};
      const competing=cycleIncidents.some(function(row){
        return row&&String(row[1]||'').trim()===report.animalId
          &&String(row[2]||'').trim().toLowerCase()==='décès à confirmer'
          &&String(row[6]||'').trim().toUpperCase()!=='OUI'&&row[5]!==marker;
      });
      if (competing) return {ok:false,status:409,error:'Un autre décès attend déjà une décision pour cette bête'};
      if (typeof options.prepareHealthStorage!=='function') return {ok:false,status:503,error:'Protection du cycle de santé indisponible'};
      const prepared=await options.prepareHealthStorage(sid);
      if (!prepared||!prepared.ok) return prepared||{ok:false,status:503,error:'Colonne de cycle de santé indisponible'};
      const healthRows=await read(options,sid,'Sante_Mortalite!A5:L200',196,12);
      let mortality;
      try {mortality=cycleSales.scopeHealth(healthRows.filter(function(row){return row&&row.some(function(value){return value!==''&&value!==null&&value!==undefined;});}),
        cycleParts[1],Number(cycleParts[2]));}
      catch (error) {return {ok:false,status:409,error:'Santé non confirmée : '+error.message};}
      const alreadyDead=mortality.some(function(row){
        if (!row||String(row[1]||'').trim()!==report.animalId||String(row[6]||'').trim().toUpperCase()!=='OUI') return false;
        const deathDay=normalizeDay(row[0]);
        return !deathDay||deathDay>=cycleParts[1];
      });
      if (alreadyDead) return {ok:false,status:409,error:'Cette bête est déjà déclarée morte dans le cycle'};
      let rowNumber=targets[sid];
      if (rowNumber!==undefined&&(!Number.isInteger(rowNumber)||rowNumber<FIRST_ROW||rowNumber>LAST_ROW)) {
        return {ok:false,status:409,error:'Ligne cible du signalement invalide; vérification manuelle requise'};
      }
      if (marked.length===1) {
        if (JSON.stringify(marked[0].row)!==JSON.stringify(expected)
          ||(rowNumber&&rowNumber!==FIRST_ROW+marked[0].index)) {
          return {ok:false,status:409,error:'Signalement modifié; vérification manuelle requise'};
        }
        rowNumber=FIRST_ROW+marked[0].index;
      } else if (rowNumber) {
        const target=rows[rowNumber-FIRST_ROW]||[];
        if (target.some(function(value){return value!==''&&value!==null&&value!==undefined;})) {
          return {ok:false,status:409,error:'Ligne cible du signalement modifiée; vérification manuelle requise'};
        }
      } else {
        let free=-1;
        for (let index=0;index<LAST_ROW-FIRST_ROW+1;index++) {
          if (!rows[index]||!rows[index].some(function(value){return value!==''&&value!==null&&value!==undefined;})) {
            free=index;break;
          }
        }
        if (free<0) return {ok:false,status:409,error:'Onglet Incidents complet; contacte la direction'};
        rowNumber=FIRST_ROW+free;
        targets[sid]=rowNumber;
        const checkpoint=await options.store.replace(eventKey,operation,Object.assign({},pending,{targets:targets}));
        if (!checkpoint) return {ok:false,status:409,error:'Protection du signalement à vérifier'};
        operation=checkpoint;pending=Object.assign({},pending,{targets:targets});keepOperationLock=true;
      }
      if (!marked.length) {
        try {
          await writeRange(options,sid,SHEET+'!A'+rowNumber+':H'+rowNumber,expected);
          const verified=await read(options,sid,SHEET+'!A'+rowNumber+':H'+rowNumber,1,8);
          if (!verified.length||JSON.stringify(verified[0])!==JSON.stringify(expected)) throw new Error('Écriture non confirmée');
        } catch (error) {
          keepOperationLock=true;
          return {ok:false,status:409,error:'Signalement en cours de vérification; il reste sur le téléphone'};
        }
      }
    }
    const complete=await options.store.replace(eventKey,operation,Object.assign({},pending,{status:'complete',targets:targets}));
    if (!complete) {keepOperationLock=true;return {ok:false,status:503,error:'Signalement transmis mais confirmation à vérifier'};}
    operation=complete;keepOperationLock=true;
    operation=null;
    return {ok:true,confirmed:true};
  } catch (error) {
    if (operation) keepOperationLock=true;
    return {ok:false,status:502,error:keepOperationLock
      ? 'Signalement en cours de vérification; il reste sur le téléphone'
      : 'Signalement non transmis; il reste sur le téléphone'};
  } finally {
    if (lease&&lease.state==='reserved') {
      try {await options.store.release(leaseKey,lease.value);}
      catch (error) {console.error('[parcours] libération du verrou de signalement impossible',error);}
    }
    if (cycleLease&&cycleLease.state==='reserved') {
      try {await options.store.release(cycleLeaseKey,cycleLease.value);}
      catch (error) {console.error('[parcours] libération du verrou du cycle impossible',error);}
    }
    if (operation&&!keepOperationLock) {
      try {await options.store.release(eventKey,operation);}
      catch (error) {console.error('[parcours] libération de la protection du signalement impossible',error);}
    }
  }
}

async function decide(options,decision) {
  if (!validateDecision(decision)) return {ok:false,status:400,error:'Décision de décès invalide'};
  if (!options||!options.store||typeof options.store.reserve!=='function'
    ||typeof options.store.replace!=='function'||typeof options.store.release!=='function'
    ||typeof options.founderSid!=='string'||!options.founderSid||typeof options.managerSid!=='string'
    ||!options.managerSid||typeof options.fingerprintKey!=='string'||options.fingerprintKey.length<32
    ||typeof options.fetch!=='function') {
    return {ok:false,status:503,error:'Protection ou classeurs indisponibles; aucune décision effectuée'};
  }
  const sids=[options.managerSid,options.founderSid].filter(function(sid,index,all){return sid&&all.indexOf(sid)===index;});
  const day=normalizeDay(decision.date),cycleStart=decision.cycle.slice(0,10);
  const identity=[decision.cycle,day,decision.animalId,decision.gravity,decision.description,decision.confirmed];
  const fingerprint=createHmac('sha256',options.fingerprintKey).update(JSON.stringify(identity)).digest('hex');
  const decisionId=createHmac('sha256',options.fingerprintKey).update(JSON.stringify(identity.slice(0,5))).digest('hex');
  const eventKey='boanr:parcours-death:decision:'+decisionId;
  const leaseKey='boanr:parcours-death:lease:'+encodeURIComponent(decision.animalId);
  let lease,cycleLease,operation,keepOperationLock=false;
  try {
    cycleLease=await options.store.reserve('boanr:parcours-death:cycle:'+encodeURIComponent(options.founderSid),
      {status:'pending',eventId:randomUUID(),row:'cycle'},120);
    if (!cycleLease||cycleLease.state!=='reserved') return {ok:false,status:409,error:'Une décision ou un changement de cycle est en cours; réessaie'};
    if (typeof options.store.get!=='function') return {ok:false,status:503,error:'État de transition du cycle indisponible; aucune décision effectuée'};
    if (await options.store.get('boanr:cycle-transition:'+encodeURIComponent(options.founderSid))) {
      return {ok:false,status:409,error:'Le nouveau cycle est en cours de préparation; aucune décision effectuée'};
    }
    lease=await options.store.reserve(leaseKey,{status:'pending',eventId:randomUUID(),row:'death-case'},120);
    if (!lease||lease.state!=='reserved') return {ok:false,status:409,error:'Un signalement ou une décision est en cours pour cette bête; réessaie'};
    const cycleRows=await Promise.all(sids.map(function(sid){return read(options,sid,'Config_Cycle!A1:S1',1,19);}));
    if (cycleRows.some(function(rows){return !validCycleRow(rows[0],decision.cycle);})) {
      return {ok:false,status:409,error:'Cycle différent ou illisible; aucune décision effectuée'};
    }
    const requested={status:'pending',eventId:'decision:'+decisionId,row:fingerprint,decisionDate:normalizeDay(decision.decisionDate)};
    const reservation=await options.store.reserve(eventKey,requested,0);
    if (!reservation||reservation.state==='conflict') {
      return {ok:false,status:409,error:'Une décision opposée ou concurrente existe déjà pour ce signalement'};
    }
    let pending;
    try {pending=JSON.parse(reservation.value);}
    catch (error) {return {ok:false,status:409,error:'Protection de la décision à vérifier'};}
    operation=reservation.value;keepOperationLock=reservation.state==='pending'||reservation.state==='complete';
    const decisionDate=pending.decisionDate||requested.decisionDate;
    const dateFr=decisionDate.split('-').reverse().join('/');
    const prefix=decision.confirmed?'Décès confirmé le ':'Décès non confirmé le ';
    const proposed=prefix+dateFr+' par la RGA';
    if (typeof options.prepareHealthStorage!=='function'||typeof options.prepareIncidentStorage!=='function') {
      return {ok:false,status:503,error:'Protection des cycles de santé et d’incident indisponible'};
    }
    for (const sid of sids) {
      const prepared=await options.prepareHealthStorage(sid);
      if (!prepared||!prepared.ok) return prepared||{ok:false,status:503,error:'Colonne de cycle de santé indisponible'};
      const preparedIncident=await options.prepareIncidentStorage(sid);
      if (!preparedIncident||!preparedIncident.ok) return preparedIncident||{ok:false,status:503,error:'Colonne de cycle des incidents indisponible'};
    }
    const incidentInputs=await Promise.all(sids.map(function(sid){
      return Promise.all([
        read(options,sid,SHEET+'!A'+FIRST_ROW+':H'+LAST_ROW,LAST_ROW-FIRST_ROW+1,8),
        read(options,sid,'Sante_Mortalite!A5:L200',196,12)
      ]);
    }));
    const scopedHealth=[];
    for (const inputs of incidentInputs) {
      try {scopedHealth.push(cycleSales.scopeHealth(inputs[1].filter(function(row){return row&&row.some(function(value){return value!==''&&value!==null&&value!==undefined;});}),
        cycleStart,Number(decision.cycle.split('#')[1])));
        cycleSales.scopeIncidents(inputs[0].filter(function(row){return row&&row.some(function(value){return value!==''&&value!==null&&value!==undefined;});}),
          cycleStart,Number(decision.cycle.split('#')[1]));}
      catch (error) {return {ok:false,status:409,error:'Données du cycle non confirmées : '+error.message};}
    }
    const matchesBySid=[];
    let autonomousId='';
    for (let index=0;index<sids.length;index++) {
      const incidents=incidentInputs[index][0],matches=[];
      incidents.forEach(function(row,rowIndex){
        if (row&&normalizeDay(row[0])===day&&String(row[1]||'').trim()===decision.animalId
          &&String(row[2]||'').trim()==='Décès à confirmer'
          &&String(row[3]||'').trim()===decision.gravity&&String(row[4]||'').trim()===decision.description.trim()
          &&row[7]===decision.cycle) {
          matches.push({row:row,index:rowIndex});
        }
      });
      if (matches.length!==1) return {ok:false,status:409,error:'Incident absent ou en double; vérification nécessaire'};
      const match=matches[0],action=String(match.row[5]||'');
      if (String(match.row[6]||'').trim().toUpperCase()==='OUI'
        &&action.toLowerCase().indexOf(prefix.toLowerCase())!==0) {
        return {ok:false,status:409,error:'Une décision différente est déjà enregistrée'};
      }
      const marker=/Signalement autonome ([a-zA-Z0-9_-]{16,80})/.exec(action);
      if (marker) {
        if (autonomousId&&autonomousId!==marker[1]) return {ok:false,status:409,error:'Les copies de l’incident diffèrent'};
        autonomousId=marker[1];
      }
      matchesBySid.push(match);
      const mortality=scopedHealth[index].filter(function(row){
        if (!row||String(row[1]||'').trim()!==decision.animalId||String(row[6]||'').trim().toUpperCase()!=='OUI') return false;
        const deathDay=normalizeDay(row[0]);
        if (!deathDay) throw new Error('Date de mortalité illisible');
        return deathDay>=cycleStart;
      });
      if (mortality.length>1||(mortality.length===1&&(!decision.confirmed||normalizeDay(mortality[0][0])!==day))) {
        return {ok:false,status:409,error:'Mortalité existante incompatible; vérification nécessaire'};
      }
      if (!decision.confirmed&&mortality.length) return {ok:false,status:409,error:'Un décès confirmé ne peut pas être refusé'};
    }
    const action=proposed+(autonomousId?'; Signalement autonome '+autonomousId:'');
    const deathRow=[day.split('-').reverse().join('/'),decision.animalId,'Décès confirmé',action,'',action,'OUI','','','','',decision.cycle];
    const mortalityTargets=Object.assign({},pending.mortalityTargets||{});
    if (decision.confirmed) {
      for (let index=0;index<sids.length;index++) {
        const sid=sids[index],mortality=incidentInputs[index][1];
        const existing=mortality.map(function(row,rowIndex){return {row:row,index:rowIndex};}).filter(function(item){
          const row=item.row;
          return row&&String(row[1]||'').trim()===decision.animalId
            &&String(row[6]||'').trim().toUpperCase()==='OUI'&&normalizeDay(row[0])===day&&row[11]===decision.cycle;
        });
        if (existing.length>1) return {ok:false,status:409,error:'Décès en double; vérification nécessaire'};
        let target=mortalityTargets[sid];
        if (existing.length===1) {
          if (JSON.stringify(existing[0].row)!==JSON.stringify(deathRow)
            ||(target!==undefined&&target!==5+existing[0].index)) {
            return {ok:false,status:409,error:'Écriture de mortalité différente; vérification nécessaire'};
          }
          continue;
        }
        if (target!==undefined&&(!Number.isInteger(target)||target<5||target>200)) {
          return {ok:false,status:409,error:'Ligne cible du décès invalide'};
        }
        if (target===undefined) {
          let free=-1;
          for (let rowIndex=0;rowIndex<196;rowIndex++) {
            if (!mortality[rowIndex]||!mortality[rowIndex].some(function(value){return value!==''&&value!==null&&value!==undefined;})) {
              free=rowIndex;break;
            }
          }
          if (free<0) return {ok:false,status:409,error:'Tableau des décès complet; décision non enregistrée'};
          target=5+free;
          const saved=await checkpoint(options,eventKey,operation,pending,'mortalityTargets',sid,target);
          operation=saved.value;pending=saved.pending;keepOperationLock=true;mortalityTargets[sid]=target;
        } else {
          const targetRow=mortality[target-5]||[];
          if (targetRow.some(function(value){return value!==''&&value!==null&&value!==undefined;})) {
            const already=JSON.stringify(targetRow)===JSON.stringify(deathRow);
            if (!already) return {ok:false,status:409,error:'Ligne cible du décès modifiée; vérification nécessaire'};
          }
        }
        const targetRow=mortality[target-5]||[];
        if (JSON.stringify(targetRow)!==JSON.stringify(deathRow)) {
          await writeRange(options,sid,'Sante_Mortalite!A'+target+':L'+target,deathRow);
          const verified=await read(options,sid,'Sante_Mortalite!A'+target+':L'+target,1,12);
          if (!verified.length||JSON.stringify(verified[0])!==JSON.stringify(deathRow)) throw new Error('Décès à vérifier');
        }
      }
    }
    const incidentTargets=Object.assign({},pending.incidentTargets||{});
    for (let index=0;index<sids.length;index++) {
      const sid=sids[index],match=matchesBySid[index];
      let target=incidentTargets[sid];
      if (target!==undefined&&(!Number.isInteger(target)||target<FIRST_ROW||target>LAST_ROW)) {
        return {ok:false,status:409,error:'Ligne cible de l’incident invalide'};
      }
      const currentAction=String(match.row[5]||''),closed=String(match.row[6]||'').trim().toUpperCase()==='OUI';
      if (closed&&currentAction.toLowerCase().indexOf(prefix.toLowerCase())===0) continue;
      if (closed) return {ok:false,status:409,error:'Incident déjà clôturé autrement'};
      const actualRow=FIRST_ROW+match.index;
      if (target!==undefined&&target!==actualRow) return {ok:false,status:409,error:'Ligne cible de l’incident déplacée'};
      if (target===undefined) {
        target=actualRow;
        const saved=await checkpoint(options,eventKey,operation,pending,'incidentTargets',sid,target);
        operation=saved.value;pending=saved.pending;keepOperationLock=true;incidentTargets[sid]=target;
      }
      const row=[day.split('-').reverse().join('/'),decision.animalId,'Décès à confirmer',decision.gravity,
        decision.description,action,'OUI',decision.cycle];
      await writeRange(options,sid,SHEET+'!A'+target+':H'+target,row);
      const verified=await read(options,sid,SHEET+'!A'+target+':H'+target,1,8);
      if (!verified.length||JSON.stringify(verified[0])!==JSON.stringify(row)) throw new Error('Clôture du décès à vérifier');
    }
    const complete=await options.store.replace(eventKey,operation,Object.assign({},pending,{
      status:'complete',decisionDate:decisionDate,mortalityTargets:mortalityTargets,incidentTargets:incidentTargets
    }));
    if (!complete) {keepOperationLock=true;return {ok:false,status:503,error:'Décision écrite mais confirmation à vérifier'};}
    operation=null;keepOperationLock=true;
    return {ok:true,confirmed:true,decision:decision.confirmed?'confirmed':'refused'};
  } catch (error) {
    if (operation) keepOperationLock=true;
    return {ok:false,status:keepOperationLock?409:502,error:keepOperationLock
      ? 'Décision en cours de vérification; reprends la même décision'
      : 'Décision non enregistrée; aucun succès confirmé'};
  } finally {
    if (lease&&lease.state==='reserved') {
      try {await options.store.release(leaseKey,lease.value);}
      catch (error) {console.error('[parcours] libération du verrou de décision impossible',error);}
    }
    if (cycleLease&&cycleLease.state==='reserved') {
      try {await options.store.release('boanr:parcours-death:cycle:'+encodeURIComponent(options.founderSid),cycleLease.value);}
      catch (error) {console.error('[parcours] libération du verrou du cycle impossible',error);}
    }
    if (operation&&!keepOperationLock) {
      try {await options.store.release(eventKey,operation);}
      catch (error) {console.error('[parcours] libération de la réservation de décision impossible',error);}
    }
  }
}

module.exports={validate:validate,validateDecision:validateDecision,rowFor:rowFor,save:save,decide:decide};
