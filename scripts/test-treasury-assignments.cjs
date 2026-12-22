'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const path=require('node:path');

async function main() {
  const env={SID_FONDATEUR:'F',SID_GERANT:'G',SESSION_SECRET:'fictional-secret-at-least-32-characters',
    SA_PRIVATE_KEY:'fictional-key',SA_CLIENT_EMAIL:'fixture@example.invalid',
    UPSTASH_REDIS_REST_URL:'https://redis.invalid',UPSTASH_REDIS_REST_TOKEN:'fictional'};
  const treasuryHeader=['ID','Type','Date réelle','Saisi le','Rôle','Mois','Poste','Montant FCFA','Libellé','Motif','Écriture liée'];
  const savingsHeader=['ID','Type','Date','Saisi le','Rôle','Épargne','Montant FCFA','Libellé','Écriture liée'];
  const assignmentHeader=['ID','Action','ID ouverture','Début cycle','Numéro cycle','Saisi le'];
  const openingId='opening_fixture_0001',otherId='opening_fixture_0002';
  const opening=id=>[id,'opening','2026-12-01','2026-12-01T10:00:00.000Z','fondateur','2026-12','food',100,'Ouverture','',''];
  const cycle=Array(19).fill(''); cycle[0]='13/12/2026';cycle[18]=2;
  const sheets={Tresorerie:[treasuryHeader,opening(openingId),opening(otherId)],
    Epargne_Fondateur:[savingsHeader],Config_Cycle:[cycle]};
  const locks=new Map();
  let failRead='',throwRead='',failMetadata=false,invalidMetadata=false,failAppend=false,uncertainAppend=false,throwAfterAppend=false,
    appendCount=0,headerWrites=0,sheetCreations=0,holdRead=null,readStarted=null;
  const reply=(ok,data)=>({ok,json:async()=>data});
  const source=fs.readFileSync(path.join(__dirname,'..','api','sheets.js'),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default async function handler','async function handler');
  const context=vm.createContext({
    Buffer,createHmac:crypto.createHmac,timingSafeEqual:crypto.timingSafeEqual,randomUUID:crypto.randomUUID,
    createSign:()=>({update(){},sign:()=> 'signature'}),process:{env},isAllowedOrigin:()=>true,
    projectionModule:require('../api/parcours-projection.cjs'),
    sheetWriterModule:require('../api/parcours-sheet-writer.cjs'),
    commercialHistory:require('../api/commercial-history.cjs'),
    treasuryLedger:require('../services/treasury-ledger.js'),
    idempotencyModule:require('../api/parcours-idempotency.cjs'),
    financialLockModule:require('../api/financial-lock.cjs'),
    fetch:async(url,options={})=>{
      if (url.startsWith('https://redis.invalid')) {
        const command=JSON.parse(options.body);
        if (command[0]==='SET') {
          if (command.indexOf('NX')>=0&&locks.has(command[1])) return reply(true,{result:null});
          locks.set(command[1],command[2]);return reply(true,{result:'OK'});
        }
        if (command[0]==='GET') return reply(true,{result:locks.get(command[1])||null});
        if (command[0]==='EVAL') {
          const key=command[3],matches=locks.get(key)===command[4];
          if (matches) {
            if (command[1].indexOf("'DEL'")>=0) locks.delete(key);
            else locks.set(key,command[5]);
          }
          return reply(true,{result:matches?1:0});
        }
        throw Error('Commande Redis inattendue');
      }
      if (url.includes('oauth2.googleapis.com')) return reply(true,{access_token:'fictional',expires_in:3600});
      assert.match(url,/spreadsheets\/F/);
      if (url.includes('?fields=sheets.properties')) {
        if (failMetadata) return reply(false,{error:{message:'Panne métadonnées'}});
        if (invalidMetadata) return reply(true,{sheets:[{}]});
        return reply(true,{sheets:Object.keys(sheets).map(title=>({properties:{title}}))});
      }
      if (url.includes(':batchUpdate')&&!url.includes('/values:')) {
        sheetCreations++;
        for (const request of JSON.parse(options.body).requests) sheets[request.addSheet.properties.title]=[];
        return reply(true,{});
      }
      if (url.includes('/values:batchUpdate')) {
        headerWrites++;
        for (const item of JSON.parse(options.body).data) sheets[item.range.split('!')[0]][0]=item.values[0];
        return reply(true,{});
      }
      const match=/\/values\/([^?]+)/.exec(url);
      assert.ok(match,url);
      const range=decodeURIComponent(match[1]),sheet=range.split('!')[0];
      if (sheet===throwRead) throw Error('Réseau indisponible');
      if (!sheets[sheet]||sheet===failRead) return reply(false,{error:{message:'Panne simulée'}});
      if (options.method==='POST') {
        assert.equal(range,'Tresorerie_Cycles!A:F:append');
        assert.match(url,/valueInputOption=RAW&insertDataOption=INSERT_ROWS/);
        appendCount++;
        if (failAppend) return reply(false,{error:{message:'Échec simulé'}});
        const values=JSON.parse(options.body).values;
        sheets[sheet].push(...values);
        if (throwAfterAppend) {throwAfterAppend=false;throw Error('Connexion interrompue');}
        if (uncertainAppend) {uncertainAppend=false;return reply(false,{error:{message:'Réponse perdue'}});}
        return reply(true,{updates:{updatedRows:values.length}});
      }
      if (sheet==='Tresorerie'&&holdRead) {
        if (readStarted) readStarted();
        await holdRead;
      }
      const data=sheets[sheet];
      if (/!A1:[A-Z]+1$/.test(range)) return reply(true,{values:data.slice(0,1)});
      if (/!A1:[A-Z]+10000$/.test(range)) return reply(true,{values:data.slice(0,10000)});
      if (range==='Config_Cycle!A1:S1') return reply(true,{values:data.slice(0,1)});
      throw Error('Plage inattendue '+range);
    }
  });
  new vm.Script(source).runInContext(context);
  async function call(role,action,range,extra={},sid='F') {
    const payload=JSON.stringify({role,exp:Date.now()+3600000});
    const token=Buffer.from(payload).toString('base64')+'.'+crypto.createHmac('sha256',env.SESSION_SECRET).update(payload).digest('hex');
    let status,body;
    const res={setHeader(){},status(value){status=value;return this;},json(value){body=value;return this;}};
    await context.handler({method:'POST',headers:{'x-session-token':token},body:{action,sid,range,...extra}},res);
    return {status,body};
  }
  const read=(role='fondateur',sid='F',range='Tresorerie_Cycles!A1:F10000')=>call(role,'readTreasuryAssignments',range,{},sid);
  const append=(events,role='fondateur',sid='F',range='Tresorerie_Cycles!A:F')=>call(role,'appendTreasuryAssignments',range,{events},sid);
  const make=(id,action='assign',opening=openingId,start='2026-12-13',number=2)=>
    ({id,action,openingId:opening,cycleStart:start,cycleNumber:number});
  const a=make('assignment_id_00001'),r=make('assignment_id_00002','revoke'),a2=make('assignment_id_00003');

  for (const role of ['fondateur','rga']) {
    const result=await read(role);
    assert.equal(result.status,200);
    assert.deepEqual(JSON.parse(JSON.stringify(result.body.values)),[assignmentHeader]);
  }
  assert.equal(sheetCreations,0,'La lecture RGA ne crée jamais l’onglet');
  throwRead='Tresorerie_Cycles';
  assert.equal((await read('rga')).status,200,'La panne réseau est vérifiée par métadonnées');
  failMetadata=true;
  assert.equal((await read('rga')).status,502,'Une métadonnée inaccessible ne prouve pas l’absence');
  failMetadata=false;invalidMetadata=true;
  assert.equal((await read('rga')).status,502,'Des métadonnées invalides ne prouvent pas l’absence');
  invalidMetadata=false;throwRead='';
  assert.equal((await call('rga','ensureTreasury','Tresorerie!A1:K1')).status,403);
  assert.equal((await call('fondateur','ensureTreasury','Tresorerie!A1:K1')).status,200);
  assert.deepEqual(sheets.Tresorerie_Cycles,[assignmentHeader]);
  const writes=headerWrites;
  assert.equal((await call('fondateur','ensureTreasury','Tresorerie!A1:K1')).status,200);
  assert.equal(headerWrites,writes);
  sheets.Tresorerie_Cycles[0]=['incorrect'];
  assert.equal((await call('fondateur','ensureTreasury','Tresorerie!A1:K1')).status,502);
  assert.deepEqual(sheets.Tresorerie_Cycles[0],['incorrect']);
  sheets.Tresorerie_Cycles[0]=assignmentHeader;

  for (const role of ['fondateur','rga']) assert.equal((await read(role)).status,200);
  for (const role of ['gerant','fallou']) assert.equal((await read(role)).status,403);
  for (const role of ['rga','gerant','fallou']) assert.equal((await append([a],role)).status,403);
  assert.equal((await read('fondateur','G')).status,403);
  assert.equal((await read('fondateur','F','Tresorerie_Cycles!A1:F9999')).status,403);
  assert.equal((await append([a],'fondateur','G')).status,403);
  assert.equal((await append([a],'fondateur','F','Tresorerie_Cycles!A:E')).status,403);
  for (const action of ['read','write','append','clear']) {
    assert.equal((await call('fondateur',action,'Tresorerie_Cycles!A1',{values:['x']})).status,403);
  }
  assert.equal((await call('fondateur','batchUpdateValues','',{data:[{range:'Tresorerie_Cycles!A1',values:[['x']]}]})).status,403);
  assert.equal((await call('fondateur','batchUpdateSpreadsheet','',{requests:[{addSheet:{properties:{title:'Tresorerie_Cycles'}}}]})).status,403);
  assert.deepEqual(JSON.parse(JSON.stringify((await read()).body.values)),[assignmentHeader]);

  for (const invalid of [
    {...a,id:'short'},{...a,openingId:'bad'},{...a,action:'other'},{...a,cycleStart:'2026-02-30'},
    {...a,cycleNumber:'2'},{...a,cycleNumber:0},{...a,cycleNumber:1.5},{...a,extra:'inattendu'}
  ]) {
    const invalidResult=await append([invalid]);
    assert.equal(invalidResult.status,400,JSON.stringify(invalidResult.body));
  }
  assert.equal((await append([a,a])).status,400);
  assert.equal((await append(Array(21).fill(a))).status,403);
  assert.equal((await append([make('assignment_id_00004','assign','missing_opening_0001')])).status,409);
  assert.equal((await append([make('assignment_id_00004','assign',openingId,'2026-12-14')])).status,409);
  assert.equal((await append([make('assignment_id_00004','assign',openingId,'2026-12-13',1)])).status,409);
  assert.equal((await append([r])).status,409);
  assert.equal((await append([a,make('assignment_id_00004','revoke',otherId)])).status,409);
  assert.equal(sheets.Tresorerie_Cycles.length,1,'Un batch invalide ne laisse aucune écriture partielle');

  uncertainAppend=true;
  assert.equal((await append([a])).status,502);
  assert.equal(sheets.Tresorerie_Cycles.length,2);
  assert.equal((await append([a])).body.duplicate,true);
  assert.equal((await append([{...a,cycleNumber:1}])).status,409);
  assert.equal((await append([make('assignment_id_00005')])).status,409);
  assert.equal((await append([r])).status,200);
  assert.equal((await append([a2])).status,200);
  assert.equal((await append([r])).body.duplicate,true,'Un ancien revoke ne touche pas la réassignation');
  assert.equal((await append([make('assignment_id_00006')])).status,409);

  const r2=make('assignment_id_00007','revoke'),a3=make('assignment_id_00008');
  assert.equal((await append([r2,a3])).status,200);
  assert.equal((await append([r2,a3])).body.duplicate,true);
  assert.equal((await append([a3,{...r2,cycleNumber:1}])).status,409);
  assert.equal(sheets.Tresorerie_Cycles.length,6);
  const mixed=make('assignment_id_00012','assign',otherId);
  assert.equal((await append([a3,mixed])).status,200,'Un batch mixte ne réécrit pas le doublon');
  assert.equal(sheets.Tresorerie_Cycles.length,7);
  const mixedRevoke=make('assignment_id_00013','revoke',otherId);
  throwAfterAppend=true;
  const lostResponse=await append([mixedRevoke]);
  assert.equal(lostResponse.status,502);
  assert.match(lostResponse.body.error,/mêmes identifiants/);
  assert.equal((await append([mixedRevoke])).body.duplicate,true);
  cycle[0]='2027-01-01';cycle[18]=3;
  assert.equal((await append([r2])).body.duplicate,true,'Un ancien doublon survit au changement de cycle');
  const wrongCycle=make('assignment_id_00009','revoke',openingId,'2027-01-01',3);
  assert.equal((await append([wrongCycle])).status,409,'Révocation uniquement pour le cycle exact');
  cycle[0]='13/12/2026';cycle[18]=2;
  const reversal=['reversal_fixture_0001','opening_reversal','2026-12-01','2026-12-02T10:00:00.000Z',
    'fondateur','2026-12','food',100,'Annulation','Erreur',otherId];
  sheets.Tresorerie.push(reversal);
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,409);
  assert.equal((await append([mixed])).body.duplicate,true,'Un doublon reste confirmé après annulation de l’ouverture');
  assert.equal((await append([a3])).body.duplicate,true);
  sheets.Tresorerie.pop();

  failRead='Config_Cycle';
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,502);
  failRead='Tresorerie_Cycles';
  assert.equal((await read()).status,502);
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,502);
  failRead='';
  failAppend=true;
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,502);
  failAppend=false;
  const snapshot=JSON.stringify(sheets.Tresorerie_Cycles);
  sheets.Tresorerie_Cycles.push(['broken']);
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,409);
  sheets.Tresorerie_Cycles=JSON.parse(snapshot);
  const badHeader=sheets.Tresorerie_Cycles[0];
  sheets.Tresorerie_Cycles[0]=['wrong'];
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,409);
  sheets.Tresorerie_Cycles[0]=badHeader;
  const badCycle=cycle[18];cycle[18]='not-a-number';
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,409);
  cycle[18]=badCycle;
  const savedToken=env.UPSTASH_REDIS_REST_TOKEN;delete env.UPSTASH_REDIS_REST_TOKEN;
  assert.equal((await append([make('assignment_id_00010','assign',otherId)])).status,503);
  env.UPSTASH_REDIS_REST_TOKEN=savedToken;

  let resume,started;
  holdRead=new Promise(resolve=>{resume=resolve;});
  const startedPromise=new Promise(resolve=>{started=resolve;});
  readStarted=started;
  const pending=append([make('assignment_id_00010','assign',otherId)]);
  await startedPromise;
  assert.equal((await append([make('assignment_id_00011','assign',otherId)])).status,409);
  assert.equal((await call('fondateur','appendTreasuryEvents','Tresorerie!A:K',{events:[{}]})).status,409,
    'Les deux opérations partagent le verrou Tresorerie');
  resume();assert.equal((await pending).status,200);holdRead=null;
  assert.equal((await append([make('assignment_id_00011','assign',otherId)])).status,409);
  assert.equal(locks.size,0);
  assert.ok(appendCount>=1);
  assert.equal((await read('rga')).body.values.length,sheets.Tresorerie_Cycles.length);
  const normalAssignments=sheets.Tresorerie_Cycles;
  sheets.Tresorerie_Cycles=normalAssignments.concat(Array.from({length:10000-normalAssignments.length},()=>[]));
  assert.equal((await append([r])).body.duplicate,true);
  assert.equal((await append([make('assignment_id_00014','revoke',otherId)])).status,409,
    'La limite de lecture interdit les nouveaux événements sans casser les doublons');
  sheets.Tresorerie_Cycles=normalAssignments;
  assert.deepEqual(sheets.Tresorerie,[treasuryHeader,opening(openingId),opening(otherId)],
    'Le journal financier existant reste inchangé');
  console.log('Treasury assignments: all tests passed');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
