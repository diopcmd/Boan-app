const {normalizeSheetDay}=require('./parcours-projection.cjs');
const cycleSales=require('../services/cycle-sales.js');

const ranges={Ventes_Betes:'Ventes_Betes!A4:L',Suivi_Aliments:'Suivi_Aliments!A4:C'};

function mergeHistory(sheet,rowSets) {
  if (!ranges[sheet]) throw new Error('Historique commercial non autorisé');
  const sales=sheet==='Ventes_Betes',width=sales?12:3,seen=new Map(),identities=new Map(),merged=[];
  (rowSets||[]).forEach(function(rows){
    (rows||[]).forEach(function(row){
      if (!Array.isArray(row)||!row.some(cell=>cell!==''&&cell!==null&&cell!==undefined)) return;
      const day=normalizeSheetDay(row[0]),id=String(row[1]||'').trim();
      if (!day||!id) throw new Error(sheet+' : date ou identifiant historique invalide');
      const normalized=Array.from({length:width},(_,index)=>String(row[index]===undefined||row[index]===null?'':row[index]));
      normalized[0]=day;
      normalized[1]=id;
      if (sales&&normalized[11]) {
        cycleSales.parseIdentity(normalized[11]);
        if (day<normalized[11].slice(0,10)) throw new Error('Ventes_Betes : date antérieure au cycle');
      }
      (sales?[3,4,5]:[2]).forEach(function(index){
        if (normalized[index].trim()==='') {
          if (!sales) throw new Error('Suivi_Aliments : prix historique manquant');
          return;
        }
        if (!Number.isFinite(Number(normalized[index]))) throw new Error(sheet+' : montant historique invalide');
        normalized[index]=String(Number(normalized[index]));
      });
      const signature=JSON.stringify(normalized),baseKey=JSON.stringify([day,id]);
      const cycle=sales?normalized[11]:'';
      const previous=identities.get(baseKey)||[];
      if (sales&&previous.some(value=>value!==cycle)) {
        throw new Error('Ventes_Betes : même date et identifiant dans plusieurs cycles; vérification requise');
      }
      if (previous.indexOf(cycle)<0) {previous.push(cycle);identities.set(baseKey,previous);}
      const key=baseKey;
      if (seen.has(key)) {
        if (seen.get(key)!==signature) throw new Error(sales
          ? 'Ventes_Betes : ventes contradictoires pour une même date/ID; vérification requise'
          : 'Suivi_Aliments : prix contradictoires pour une même date/type; vérification requise');
        return;
      }
      seen.set(key,signature);
      const output=normalized.slice();
      output[0]=day.slice(8,10)+'/'+day.slice(5,7)+'/'+day.slice(0,4);
      (sales?[3,4,5]:[2]).forEach(function(index){if (output[index]!=='') output[index]=Number(output[index]);});
      merged.push({day,row:output,order:merged.length});
    });
  });
  return merged.sort((a,b)=>a.day.localeCompare(b.day)||a.order-b.order).map(item=>item.row);
}

async function readHistory(sheet,env,readRows) {
  if (!ranges[sheet]) throw new Error('Historique commercial non autorisé');
  if (!env.SID_FONDATEUR) throw new Error('Classeur Fondateur non configuré : '+sheet+' indisponible');
  let rows,header;
  try {
    if (sheet==='Ventes_Betes') header=await readRows(env.SID_FONDATEUR,'Ventes_Betes!L1:L3');
    rows=await readRows(env.SID_FONDATEUR,ranges[sheet]);
    if (!Array.isArray(rows)||(sheet==='Ventes_Betes'&&(!Array.isArray(header)||header.length>3
      ||header.some(row=>!Array.isArray(row)||row.length>1)))) throw new Error('Lecture invalide');
  } catch (error) {throw new Error('Classeur Fondateur : '+sheet+' indisponible');}
  if (sheet==='Ventes_Betes'&&header.some(row=>row.some(cell=>
    cell!==''&&cell!==null&&cell!==undefined&&cell!=='BOAN_CYCLE_ID'))) {
    throw new Error('Ventes_Betes : colonne L incompatible; vérification nécessaire');
  }
  return mergeHistory(sheet,[rows]);
}

module.exports={ranges,mergeHistory,readHistory};
