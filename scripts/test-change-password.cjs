'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const passwordHash = require('../api/password-hash.cjs');

async function main() {
  const secret = 'fixture-session-secret-longer-than-thirty-two-characters';
  const founderHash = passwordHash.hashPassword('founder-current');
  const oldHash = passwordHash.hashPassword('manager-old');
  const source = fs.readFileSync(path.join(__dirname, '..', 'api', 'change-password.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace('export default async function handler', 'async function handler');
  const payload = JSON.stringify({ login:'fondateur', role:'fondateur', exp:Date.now()+3600000 });
  const session = Buffer.from(payload).toString('base64') + '.'
    + crypto.createHmac('sha256', secret).update(payload).digest('hex');

  function fixture(options = {}) {
    let rows = options.rows || [['role','pwd_hash','updated_at','login_override'],
      ['fondateur',founderHash,'old',''], [], ['gerant',oldHash,'old','manager']];
    let exists = options.exists !== false;
    let reads = 0, writes = 0, loseResponse = !!options.lostResponse;
    const calls = [];
    const context = vm.createContext({
      Buffer, createHmac:crypto.createHmac, timingSafeEqual:crypto.timingSafeEqual,
      createSign:() => ({ update(){}, sign(){return 'fixture-signature';} }),
      passwordHash, isAllowedOrigin:() => true,
      process:{env:{SESSION_SECRET:secret, SID_FONDATEUR:'SIM', PWD_FONDATEUR:'environment-password',
        SA_PRIVATE_KEY:'fixture-key', SA_CLIENT_EMAIL:'fixture@example.invalid'}},
      fetch:async (url, request = {}) => {
        url = String(url);
        calls.push(url);
        if (url.includes('oauth2.googleapis.com')) return {ok:true,json:async()=>({access_token:'fixture',expires_in:3600})};
        if (url.includes('?fields=')) {
          if (options.metadataFailure) return {ok:false,json:async()=>({error:{message:'failure'}})};
          return {ok:true,json:async()=>({sheets:exists?[{properties:{title:'Config_Passwords'}}]:[]})};
        }
        if (url.endsWith(':batchUpdate')) {
          writes++;
          if (options.createFailure) return {ok:false,json:async()=>({error:{message:'failure'}})};
          exists=true; rows=[];
          return {ok:true,json:async()=>({replies:[{}]})};
        }
        if (request.method === 'PUT' || request.method === 'POST') {
          writes++;
          if (options.writeFailure) return {ok:false,json:async()=>({error:{message:'failure'}})};
          const row = JSON.parse(request.body).values[0];
          if (url.includes(':append')) rows.push(row);
          else {
            const match = url.match(/!A(\d+):D\d+/);
            assert.ok(match, url);
            rows[Number(match[1])-1] = row;
          }
          if (loseResponse && !url.includes('!A1:D1')) {
            loseResponse=false;
            throw new Error('simulated lost response');
          }
          return {ok:true,json:async()=>({updatedRows:1})};
        }
        reads++;
        if (options.readFailure || (options.confirmFailure && reads > 1)) {
          return {ok:false,json:async()=>({error:{message:'failure'}})};
        }
        const values = rows.map(row=>row.slice());
        if (options.confirmMismatch && reads > 1) values[3][3]='different';
        return {ok:true,json:async()=>({values})};
      }
    });
    new vm.Script(source+'\nglobalThis.handler=handler;').runInContext(context);
    async function change(body = {}) {
      let status, result;
      const res = {setHeader(){},status(code){status=code;return this;},json(data){result=data;return this;}};
      await context.handler({method:'POST',headers:{origin:'https://example.invalid','x-session-token':session},
        body:{founderPassword:options.exists === false?'environment-password':'founder-current',
          role:'gerant',newPassword:'manager-new',...body}},res);
      return {status,body:result};
    }
    return {change, calls, rows:()=>rows, writes:()=>writes};
  }

  const success=fixture();
  assert.equal((await success.change()).status,200);
  assert.equal(success.rows()[2].length,0,'Blank rows retain their position');
  assert.equal(success.rows()[3][0],'gerant');
  assert.equal(success.rows()[3][3],'manager','A password-only change preserves the login');
  assert.equal(passwordHash.verifyPassword('manager-new',success.rows()[3][1],true),true);

  const loginOnly=fixture();
  assert.equal((await loginOnly.change({newPassword:undefined,newLogin:'nouveau_login'})).status,200);
  assert.equal(loginOnly.rows()[3][1],oldHash,'A login-only change preserves the existing password');
  assert.equal(loginOnly.rows()[3][3],'nouveau_login');

  const initial=fixture({exists:false});
  assert.equal((await initial.change()).status,200,'A missing sheet is initialized and verified');
  assert.equal(initial.rows()[0][0],'role');
  assert.equal(initial.rows()[1][0],'gerant');

  for (const option of ['metadataFailure','readFailure']) {
    const f=fixture({[option]:true});
    assert.equal((await f.change()).status,502,option);
    assert.equal(f.writes(),0,'A failed precondition cannot trigger a write');
  }
  const wrong=fixture();
  assert.equal((await wrong.change({founderPassword:'environment-password'})).status,401,
    'An existing founder override must not fall back to the environment password');
  assert.equal(wrong.writes(),0);
  const duplicate=fixture({rows:[['role'],['fondateur',founderHash],['gerant',oldHash],['gerant',oldHash]]});
  assert.equal((await duplicate.change()).status,409);
  assert.equal(duplicate.writes(),0);

  for (const option of ['writeFailure','lostResponse','confirmFailure','confirmMismatch']) {
    const f=fixture({[option]:true});
    const result=await f.change();
    assert.equal(result.status,502,option);
    assert.match(result.body.error,/non confirmée/,option);
  }
  const createFailure=fixture({exists:false,createFailure:true});
  assert.equal((await createFailure.change()).status,502);
  const retry=fixture({lostResponse:true,rows:[['role'],['fondateur',founderHash]]});
  assert.equal((await retry.change()).status,502);
  assert.equal((await retry.change()).status,200,'A retry after a lost append response updates the existing role');
  assert.equal(retry.rows().filter(row=>row[0]==='gerant').length,1);
  console.log('PASS: password changes require successful writes and matching readback');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
