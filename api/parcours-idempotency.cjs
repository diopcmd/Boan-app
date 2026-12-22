'use strict';

function createIdempotencyStore(options) {
  options=options||{};
  var url=String(options.url||'').replace(/\/+$/,'');
  var token=String(options.token||'');
  var request=options.fetch||fetch;
  if (!url||!token||typeof request!=='function') throw new Error('Verrou des fiches indisponible');

  async function command(parts) {
    var response=await request(url,{
      method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(parts)
    });
    var data=await response.json();
    if (!response.ok||!data||data.error) throw new Error('Verrou des fiches indisponible');
    return data.result;
  }

  async function get(key) {
    return command(['GET',key]);
  }

  async function reserve(key, record, ttlSeconds) {
    var value=JSON.stringify(record);
    var reserveCommand=['SET',key,value,'NX'];
    if (ttlSeconds!==0) reserveCommand.push('EX',ttlSeconds||300);
    var result=await command(reserveCommand);
    if (result==='OK') return {state:'reserved',value:value};
    var existing=await command(['GET',key]);
    if (!existing) return reserve(key,record,ttlSeconds);
    var parsed;
    try { parsed=JSON.parse(existing); } catch (error) { return {state:'conflict'}; }
    if (parsed.status==='complete'&&parsed.eventId===record.eventId&&parsed.row===record.row) return {state:'complete',value:existing};
    if (parsed.status==='pending'&&parsed.eventId===record.eventId&&parsed.row===record.row) return {state:'pending',value:existing};
    return {state:'conflict',value:existing};
  }

  async function complete(key, reservedValue, record) {
    var doneValue=JSON.stringify(Object.assign({},record,{status:'complete'}));
    var script="if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end; redis.call('SET', KEYS[1], ARGV[2]); return 1";
    return Number(await command(['EVAL',script,'1',key,reservedValue,doneValue]))===1;
  }

  async function replace(key, reservedValue, record) {
    var value=JSON.stringify(record);
    var script="if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end; redis.call('SET', KEYS[1], ARGV[2]); return 1";
    return Number(await command(['EVAL',script,'1',key,reservedValue,value]))===1 ? value : null;
  }

  async function release(key, reservedValue) {
    var script="if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end; return redis.call('DEL', KEYS[1])";
    return Number(await command(['EVAL',script,'1',key,reservedValue]))===1;
  }

  async function enqueueOrdered(key,ticket,ttlSeconds,leaseSeconds) {
    var script="-- BOAN_CONFIG_QUEUE_ENQUEUE\n"
      +"redis.call('RPUSH', KEYS[1], ARGV[1]); "
      +"redis.call('SET', KEYS[2], '1', 'EX', tonumber(ARGV[2])); "
      +"redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3])); "
      +"return redis.call('LLEN', KEYS[1])";
    return Number(await command(['EVAL',script,'2',key,key+':ticket:'+ticket,ticket,
      String(leaseSeconds||180),String(ttlSeconds||600)]))>0;
  }

  async function acquireOrdered(key,ticket,waitMs,leaseSeconds) {
    var script="-- BOAN_CONFIG_QUEUE_ACQUIRE\n"
      +"local queue=KEYS[1]; local lease=KEYS[2]; local wanted=ARGV[1]; "
      +"local ttl=tonumber(ARGV[2]); "
      +"for i=1,100 do local head=redis.call('LINDEX',queue,0); if not head then return -1 end; "
      +"local owner=redis.call('GET',lease); "
      +"if head==wanted then "
      +"if redis.call('EXISTS',KEYS[3])==0 then return -1 end; "
      +"if owner==wanted then return 1 end; "
      +"if not owner and redis.call('SET',lease,wanted,'NX','EX',ttl) then return 1 end; return 0 end; "
      +"if not owner then local headTicket=head; "
      +"if redis.call('EXISTS',queue..':ticket:'..headTicket)==0 then redis.call('LPOP',queue) else return 0 end "
      +"else return 0 end end; return 0";
    var deadline=Date.now()+(waitMs||10000),leaseKey=key+':lease';
    do {
      var acquired=Number(await command(['EVAL',script,'3',key,leaseKey,key+':ticket:'+ticket,
        ticket,String(leaseSeconds||180)]));
      if (acquired===1) return true;
      if (acquired<0) return false;
      await new Promise(function(resolve){setTimeout(resolve,50);});
    } while (Date.now()<deadline);
    await cancelOrdered(key,ticket);
    return false;
  }

  async function releaseOrdered(key,ticket) {
    var script="-- BOAN_CONFIG_QUEUE_RELEASE\n"
      +"if redis.call('GET',KEYS[2])~=ARGV[1] then return 0 end; "
      +"local head=redis.call('LINDEX',KEYS[1],0); "
      +"if head~=ARGV[1] then return 0 end; "
      +"redis.call('LPOP',KEYS[1]); redis.call('DEL',KEYS[2],KEYS[3]); return 1";
    return Number(await command(['EVAL',script,'3',key,key+':lease',key+':ticket:'+ticket,ticket]))===1;
  }

  async function cancelOrdered(key,ticket) {
    var script="-- BOAN_CONFIG_QUEUE_CANCEL\n"
      +"if redis.call('GET',KEYS[2])==ARGV[1] then return 0 end; "
      +"local count=redis.call('LLEN',KEYS[1]); "
      +"for i=0,count-1 do local entry=redis.call('LINDEX',KEYS[1],i); "
      +"if entry==ARGV[1] then redis.call('LREM',KEYS[1],1,entry); redis.call('DEL',KEYS[3]); return 1 end end; "
      +"redis.call('DEL',KEYS[3]); return 1";
    return Number(await command(['EVAL',script,'3',key,key+':lease',key+':ticket:'+ticket,ticket]))===1;
  }

  return {get:get,reserve:reserve,complete:complete,replace:replace,release:release,
    enqueueOrdered:enqueueOrdered,acquireOrdered:acquireOrdered,releaseOrdered:releaseOrdered,cancelOrdered:cancelOrdered};
}

module.exports={createIdempotencyStore:createIdempotencyStore};