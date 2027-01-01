'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const passwordHash = require('../api/password-hash.cjs');

const source = fs.readFileSync(path.join(__dirname, '..', 'api', 'auth.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace('export default async function handler', 'async function handler');

function fixture() {
  let now = 0;
  let outage = false;
  let finishFailure = false;
  const states = new Map();
  const env = {
    SESSION_SECRET:'fixture-session-secret-longer-than-thirty-two-characters',
    PWD_FONDATEUR:'founder', PWD_GERANT:'manager', PWD_RGA:'rga', PWD_FALLOU:'sales',
    SID_FONDATEUR:'fixture', SA_PRIVATE_KEY:'fixture', SA_CLIENT_EMAIL:'fixture@example.invalid',
    UPSTASH_REDIS_REST_URL:'https://redis.example.invalid', UPSTASH_REDIS_REST_TOKEN:'fixture'
  };
  const context = vm.createContext({
    Buffer, process:{env}, passwordHash, console,
    createHmac:crypto.createHmac, randomUUID:crypto.randomUUID,
    createSign:() => ({update(){},sign(){return 'fixture';}}),
    isAllowedOrigin:() => true,
    fetch:async (url, request = {}) => {
      if (String(url).includes('oauth2.googleapis.com')) {
        return {ok:true,json:async()=>({access_token:'fixture',expires_in:3600})};
      }
      if (String(url).includes('sheets.googleapis.com')) {
        return {ok:true,json:async()=>({values:[['role'],['gerant','','','manager_alias']]})};
      }
      assert.equal(url, env.UPSTASH_REDIS_REST_URL);
      const command = JSON.parse(request.body);
      assert.equal(command[0], 'EVAL');
      const [key, pendingKey, action, id] = command.slice(3);
      assert.match(key, /^boan:auth-fail:\{[0-9a-f]{64}\}$/);
      assert.equal(pendingKey, key.replace('auth-fail:', 'auth-pending:'));
      if (outage || (finishFailure && action !== 'start')) return {ok:false,json:async()=>({error:'unavailable'})};
      const state = states.get(key) || { failures:0, expires:0, pending:new Map() };
      states.set(key, state);
      if (state.expires <= now) state.failures = 0;
      for (const [pendingId, expires] of state.pending) if (expires <= now) state.pending.delete(pendingId);
      let result;
      if (action === 'start') {
        result = state.failures >= 5 ? 0 : state.failures + state.pending.size >= 5 ? 2 : 1;
        if (result === 1) state.pending.set(id, now + 120000);
      } else if (!state.pending.delete(id)) result = -1;
      else if (action === 'success') { state.failures = 0; result = 1; }
      else {
        result = ++state.failures;
        if (result === 1 || result >= 5) state.expires = now + 900000;
      }
      return {ok:true,json:async()=>({result})};
    }
  });
  new vm.Script(source + '\nglobalThis.handler=handler;').runInContext(context);
  async function login(name, password) {
    let status, body;
    const response = {setHeader(){},status(code){status=code;return this;},json(data){body=data;return this;}};
    await context.handler({method:'POST',headers:{},body:{login:name,password}},response);
    return {status,body};
  }
  return {
    login, env, advance(ms){now += ms;}, outage(value){outage=value;},
    failFinish(value){finishFailure=value;}
  };
}

async function main() {
  const f = fixture();
  for (let i=0;i<4;i++) assert.equal((await f.login('gerant','wrong')).status,401);
  const blocked = await f.login('manager_alias','wrong');
  assert.equal(blocked.status,429);
  assert.match(blocked.body.error,/Fondateur.*15 minutes/);
  assert.equal((await f.login('gerant','manager')).status,429,'The correct password cannot bypass the lock');
  assert.equal((await f.login('rga','rga')).status,200,'Another account is not blocked');
  f.advance(899999);
  assert.equal((await f.login('manager_alias','manager')).status,429);
  f.advance(1);
  assert.equal((await f.login('gerant','manager')).status,200,'The account unlocks after 15 minutes');

  const reset = fixture();
  for (let i=0;i<4;i++) assert.equal((await reset.login('gerant','wrong')).status,401);
  assert.equal((await reset.login('gerant','manager')).status,200);
  assert.equal((await reset.login('gerant','wrong')).status,401,'Successful login resets previous failures');

  const late = fixture();
  for (let i=0;i<4;i++) assert.equal((await late.login('gerant','wrong')).status,401);
  late.advance(14*60000);
  assert.equal((await late.login('gerant','wrong')).status,429);
  late.advance(60000);
  assert.equal((await late.login('gerant','manager')).status,429,'Lockout lasts 15 minutes from the fifth failure');
  late.advance(14*60000);
  assert.equal((await late.login('gerant','manager')).status,200);

  const concurrent = fixture();
  const results = await Promise.all(Array.from({length:6},()=>concurrent.login('gerant','wrong')));
  assert.equal(results.filter(result=>result.status===401).length,4);
  assert.equal(results.filter(result=>result.status===429).length,2);
  assert.equal((await concurrent.login('manager_alias','manager')).status,429);

  const offline = fixture();
  delete offline.env.UPSTASH_REDIS_REST_URL;
  assert.equal((await offline.login('gerant','manager')).status,503);
  offline.env.UPSTASH_REDIS_REST_URL='https://redis.example.invalid';
  offline.outage(true);
  assert.equal((await offline.login('gerant','manager')).status,503);
  offline.outage(false);
  offline.failFinish(true);
  const unconfirmed = await offline.login('gerant','manager');
  assert.equal(unconfirmed.status,503);
  assert.equal(unconfirmed.body.sessionToken,undefined);
  offline.failFinish(false);
  assert.equal((await offline.login('gerant','manager')).status,200);
  console.log('PASS: account rate limiting, aliases, concurrency and Redis failures');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
