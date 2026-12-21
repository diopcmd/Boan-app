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

  return {get:get,reserve:reserve,complete:complete,replace:replace,release:release};
}

module.exports={createIdempotencyStore:createIdempotencyStore};