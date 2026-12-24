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

  const scoped={sid:'F',range:range,operationId:'fixture-same-day-cycle',
    cycle:'2026-12-20#1',values:['2026-12-20','4','OUI']};
  assert.equal((await tableRows.append(options,scoped)).ok,true);
  const afterScoped=writes;
  const differentCycle=await tableRows.append(options,{...scoped,cycle:'2026-12-20#2'});
  assert.equal(differentCycle.requiresReview,true,'An operation ID cannot confirm a different cycle');
  assert.equal(writes,afterScoped);
  assert.equal((await tableRows.append(options,scoped)).duplicate,true,'A conflicting retry must not erase the original reservation');
  const operationKey='boanr:table-row:event:F:Fiche_Quotidienne:fixture-same-day-cycle';
  const legacyRecord=JSON.parse(store.values.get(operationKey));
  delete legacyRecord.cycle;
  store.values.set(operationKey,JSON.stringify(legacyRecord));
  assert.equal((await tableRows.append(options,scoped)).requiresReview,true,
    'An older reservation without a recorded cycle cannot prove which cycle was written');
  assert.ok(store.values.has(operationKey),'An ambiguous legacy reservation must remain available for review');

  const uncertain={sid:'F',range:range,operationId:'fixture-row-response-lost',cycle:'2026-12-20#1',values:['2026-12-21','3','OUI']};
  loseNextResponse=true;
  assert.equal((await tableRows.append(options,uncertain)).ok,false);
  const afterUncertain=writes;
  assert.equal((await tableRows.append(options,{...uncertain,cycle:'2026-12-20#2'})).requiresReview,true,
    'A response lost in the first cycle cannot be recovered as an operation from another cycle');
  assert.equal((await tableRows.append(options,uncertain)).duplicate,true,
    'A lost response is confirmed from the checkpointed row without another write');
  assert.equal(writes,afterUncertain);

  const typedRows=[],typedStore=new FixtureStore();
  let typedWrites=0,storageCompatible=true;
  const typedOptions={
    store:typedStore,fingerprintKey:options.fingerprintKey,
    prepareStorage:async()=>storageCompatible?{ok:true}:{ok:false,status:409,error:'Colonne incompatible'},
    readRows:async(sid,sheet,start,end,column)=>{
      assert.equal(column,'J');
      return Array.from({length:end-start+1},(_,index)=>typedRows[index]||[]);
    },
    readRow:async(sid,sheet,line,column)=>{assert.equal(column,'J');return typedRows[line-4]||[];},
    writeRow:async(sid,sheet,line,column,values)=>{
      assert.equal(column,'J');typedWrites++;typedRows[line-4]=values.slice();
    },
    authorize:async(range,values)=>{
      assert.match(range,/^Pesees_Suivi!A\d+:I\d+$/);
      assert.equal(values.length,9);
      return {ok:true};
    }
  };
  const typed={sid:'F',range:'Pesees_Suivi!A:I',operationId:'fixture-typed-cycle-1',cycle:'2026-10-01#1',
    values:['01/10/2026','10:00','SIM01','RÉELLE',300,'','','','2026-10-01']};
  storageCompatible=false;
  assert.equal((await tableRows.append(typedOptions,typed)).ok,false);
  assert.equal(typedWrites,0,'An incompatible storage column is never written');
  storageCompatible=true;
  assert.equal((await tableRows.append(typedOptions,typed)).ok,true);
  assert.equal(typedRows[0][9],'2026-10-01#1','A saved weighing records its complete cycle identity');
  assert.equal((await tableRows.append(typedOptions,typed)).duplicate,true);
  assert.equal(typedWrites,1);
  assert.equal((await tableRows.append(typedOptions,{...typed,operationId:'missing-cycle',cycle:''})).ok,false,
    'A typed weighing without cycle identity cannot be written');

  const legacyRows=[],legacyOptions={...typedOptions,store:new FixtureStore(),
    readRows:async(sid,sheet,start,end,column)=>{
      assert.equal(column,'J');
      return Array.from({length:end-start+1},(_,index)=>legacyRows[index]||[]);
    },
    readRow:async(sid,sheet,line,column)=>{assert.equal(column,'J');return legacyRows[line-4]||[];},
    writeRow:async(sid,sheet,line,column,values)=>{assert.equal(column,'J');legacyRows[line-4]=values.slice();},
    authorize:async(range,values)=>{assert.match(range,/^Pesees!A\d+:I\d+$/);assert.equal(values.length,9);return {ok:true};}
  };
  const legacy={sid:'F',range:'Pesees!A:I',operationId:'legacy-cycle-1',cycle:'2026-10-01#1',
    values:['01/10/2026','SIM01','Gobra',300,'','','','','']};
  assert.equal((await tableRows.append(legacyOptions,legacy)).ok,true);
  assert.equal(legacyRows[0][9],'2026-10-01#1','A standard weighing stores its cycle identity');
  assert.equal((await tableRows.append(legacyOptions,legacy)).duplicate,true);
  assert.equal((await tableRows.append(legacyOptions,{...legacy,operationId:'legacy-missing-cycle',cycle:''})).ok,false);

  const healthRows=[],healthOptions={...typedOptions,store:new FixtureStore(),
    readRows:async(sid,sheet,start,end,column)=>{
      assert.equal(column,'L');
      return Array.from({length:end-start+1},(_,index)=>healthRows[index]||[]);
    },
    readRow:async(sid,sheet,line,column)=>{assert.equal(column,'L');return healthRows[line-5]||[];},
    writeRow:async(sid,sheet,line,column,values)=>{assert.equal(column,'L');healthRows[line-5]=values.slice();},
    authorize:async(range,values)=>{assert.match(range,/^Sante_Mortalite!A\d+:K\d+$/);assert.equal(values.length,11);return {ok:true};}
  };
  const health={sid:'F',range:'Sante_Mortalite!A:K',operationId:'health-cycle-1',cycle:'2026-10-01#1',
    values:['01/10/2026','SIM01','Soin','','','','','','','','']};
  assert.equal((await tableRows.append(healthOptions,health)).ok,true);
  assert.equal(healthRows[0][11],'2026-10-01#1');
  assert.equal((await tableRows.append(healthOptions,health)).duplicate,true);
  assert.equal((await tableRows.append(healthOptions,{...health,operationId:'health-missing-cycle',cycle:''})).ok,false);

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
