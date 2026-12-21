'use strict';

const assert=require('node:assert/strict');
const tableRows=require('../api/table-row-write.cjs');

class FixtureStore {
  constructor() {this.values=new Map();}
  async reserve(key,record) {
    const value=JSON.stringify(record),existing=this.values.get(key);
    if (!existing) {this.values.set(key,value);return {state:'reserved',value:value};}
    let parsed;
    try {parsed=JSON.parse(existing);} catch (error) {return {state:'conflict',value:existing};}
    if (parsed.eventId!==record.eventId||parsed.row!==record.row) return {state:'conflict',value:existing};
    return {state:parsed.status==='complete'?'complete':'pending',value:existing};
  }
  async replace(key,previous,record) {
    if (this.values.get(key)!==previous) return null;
    const value=JSON.stringify(record);this.values.set(key,value);return value;
  }
  async complete(key,previous,record) {
    if (this.values.get(key)!==previous) return false;
    this.values.set(key,JSON.stringify(Object.assign({},record,{status:'complete'})));return true;
  }
  async release(key,previous) {
    if (this.values.get(key)!==previous) return false;
    this.values.delete(key);return true;
  }
}

async function main() {
  const store=new FixtureStore(),sheets={F:[]};
  let writes=0,loseNextResponse=false;
  const options={
    store:store,fingerprintKey:'fixture-table-row-fingerprint-key-at-least-32',
    readRows:async(sid,sheet,start,end)=>{
      return Array.from({length:end-start+1},function(unused,index){return sheets[sid][index]||[];});
    },
    readRow:async(sid,sheet,line)=>sheets[sid][line-5]||[],
    writeRow:async(sid,sheet,line,lastColumn,values)=>{
      writes++;sheets[sid][line-5]=values.slice();
      if (loseNextResponse) {loseNextResponse=false;throw new Error('simulated lost response');}
    },
    authorize:async()=>({ok:true})
  };
  const range='Fiche_Quotidienne!A:G';
  const first={sid:'F',range:range,operationId:'fixture-row-device-a',values:['2026-12-20','1','OUI']};
  const second={sid:'F',range:range,operationId:'fixture-row-device-b',values:['2026-12-20','2','NON']};
  const simultaneous=await Promise.all([tableRows.append(options,first),tableRows.append(options,second)]);
  assert.equal(simultaneous.filter(function(result){return result.ok;}).length,1);
  const blockedIndex=simultaneous.findIndex(function(result){return result.retryable;});
  assert.notEqual(blockedIndex,-1,'The competing writer receives a retryable lock conflict');
  assert.equal(sheets.F.filter(function(row){return row&&row.length;}).length,1);
  assert.equal((await tableRows.append(options,[first,second][blockedIndex])).ok,true,
    'Retry after lock release allocates another empty row');
  assert.equal(sheets.F.filter(function(row){return row&&row.length;}).length,2);
  assert.equal((await tableRows.append(options,first)).duplicate,true,'A completed retry is idempotent');
  assert.equal(writes,2);

  const uncertain={sid:'F',range:range,operationId:'fixture-row-response-lost',values:['2026-12-21','3','OUI']};
  loseNextResponse=true;
  assert.equal((await tableRows.append(options,uncertain)).ok,false);
  const afterUncertain=writes;
  assert.equal((await tableRows.append(options,uncertain)).duplicate,true,
    'A lost response is confirmed from the checkpointed row without another write');
  assert.equal(writes,afterUncertain);

  const occupied={sid:'F',range:range,operationId:'fixture-row-stale-target',targetLine:5,values:['different']};
  const conflict=await tableRows.append(options,occupied);
  assert.equal(conflict.status,409);
  assert.equal(conflict.requiresReview,true);
  assert.equal(sheets.F[0][0],'2026-12-20','A stale target never overwrites an occupied row');
  assert.equal(tableRows.parseRange('Fiche_Quotidienne!A:G').table.start,5);
  assert.equal(tableRows.parseRange('Fiche_Quotidienne!A1:G9999'),null);
}

main().then(()=>console.log('PASS: locked table-row allocation, retry and uncertain-write recovery'))
  .catch(error=>{console.error(error);process.exitCode=1;});
