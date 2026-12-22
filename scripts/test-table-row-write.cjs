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

  const cnaasRows=Array.from({length:497},(_,index)=>['existing-'+index]);
  let capacity=500,growths=0,failGrowth=false,loseGrowth=false;
  const cnaasOptions={
    store:new FixtureStore(),fingerprintKey:options.fingerprintKey,
    readCapacity:async()=>({rowCount:capacity}),
    growCapacity:async()=>{
      if (failGrowth) {failGrowth=false;throw new Error('simulated growth failure');}
      capacity+=100;growths++;
      if (loseGrowth) {loseGrowth=false;throw new Error('simulated lost growth response');}
      return {rowCount:capacity};
    },
    readRows:async(sid,sheet,start,end)=>Array.from({length:end-start+1},(_,index)=>cnaasRows[index]||[]),
    readRow:async(sid,sheet,line)=>cnaasRows[line-4]||[],
    writeRow:async(sid,sheet,line,column,values)=>{cnaasRows[line-4]=values.slice();},
    authorize:async()=>({ok:true})
  };
  const cnaas=(operationId)=>({sid:'F',range:'Ventes_CNAAS!A:I',operationId:operationId,values:[operationId]});
  failGrowth=true;
  assert.equal((await tableRows.append(cnaasOptions,cnaas('grow-failed'))).ok,false);
  assert.equal(capacity,500,'A failed extension does not write or allocate a row');
  loseGrowth=true;
  assert.equal((await tableRows.append(cnaasOptions,cnaas('grow-lost'))).ok,false);
  assert.equal(capacity,600);
  const recoveredGrowth=await tableRows.append(cnaasOptions,cnaas('grow-lost'));
  assert.equal(recoveredGrowth.row,501,'An extension with a lost response is reused on retry');
  assert.equal(growths,1);
  assert.equal((await tableRows.append(cnaasOptions,cnaas('grow-lost'))).duplicate,true);
  const competing=await Promise.all([
    tableRows.append(cnaasOptions,cnaas('grow-concurrent-a')),
    tableRows.append(cnaasOptions,cnaas('grow-concurrent-b'))
  ]);
  assert.equal(competing.filter(result=>result.ok).length,1);
  assert.equal(competing.filter(result=>result.retryable).length,1);
  assert.equal(cnaasRows[496][0],'existing-496','The former last row is preserved');
  capacity=2;cnaasRows.length=0;
  const shortGrid=await tableRows.append(cnaasOptions,cnaas('grow-short-grid'));
  assert.equal(shortGrid.row,4,'A grid shorter than the first data row grows before allocation');
}

main().then(()=>console.log('PASS: locked table-row allocation, retry and uncertain-write recovery'))
  .catch(error=>{console.error(error);process.exitCode=1;});
