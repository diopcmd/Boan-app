// api/auth.js — Vercel Serverless Function v2
// Vérifie les credentials et retourne les infos du rôle

import { createHmac, createSign, randomUUID } from 'node:crypto';
import passwordHash from './password-hash.cjs';
import { isAllowedOrigin } from './_security.js';

const { verifyPassword } = passwordHash;

export default async function handler(req, res) {
  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) {
    return res.status(500).json({ ok: false, error: 'SESSION_SECRET manquant ou trop court (>=32)' });
  }

  const USERS = {
    fondateur: { name:'Direction',      pwd: process.env.PWD_FONDATEUR, tabs:['dashboard','saisie','livrables','marche','rapports','guide','calendrier'], sid: process.env.SID_FONDATEUR },
    gerant:    { name:'Gerant terrain', pwd: process.env.PWD_GERANT,    tabs:['dashboard','saisie','guide'],                                            sid: process.env.SID_GERANT    },
    rga:       { name:'RGA',            pwd: process.env.PWD_RGA,       tabs:['dashboard','livrables','rapports','guide','calendrier'],                   sid: process.env.SID_FONDATEUR },
    fallou:    { name:'Commerciale',    pwd: process.env.PWD_FALLOU,    tabs:['dashboard','marche','guide','calendrier'],                                 sid: process.env.SID_FONDATEUR },
  };

  function normalizeRoleKey(v) {
    if (!v) return v;
    var k = String(v).trim().toLowerCase();
    return (k === 'commerciale') ? 'fallou' : k;
  }

  // R-03 : restreindre CORS — autoriser les domaines Vercel légitimes + localhost dev
  // Les appels same-origin (depuis le front Vercel vers /api/auth) n'ont pas de header Origin
  // Les previews Vercel utilisent *.vercel.app — on autorise tous les sous-domaines vercel.app
  const reqOrigin = req.headers.origin || '';
  const originOk = isAllowedOrigin(reqOrigin);
  if (!originOk) {
    return res.status(403).json({ ok: false, error: 'Origin non autorisé' });
  }
  if (reqOrigin) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok:false, error: 'Method not allowed' });

  try {
    const { login, password } = req.body || {};
    if (typeof login !== 'string' || typeof password !== 'string' || !login.trim() || !password) {
      return res.status(400).json({ ok:false, error: 'Identifiants manquants' });
    }
    if (login.length > 128 || password.length > 1024) {
      return res.status(400).json({ ok:false, error: 'Identifiants trop longs' });
    }

    const loginKey = normalizeRoleKey(login);
    let role = loginKey;
    let user = USERS[loginKey];
    let expectedPwd = user ? user.pwd : null;
    let passwordIsOverride = false;

    // Lire Config_Passwords (overrides login + password)
    try {
      const token = await getGoogleToken();
      if (token && process.env.SID_FONDATEUR) {
        const sheetName = 'Config_Passwords';
        const enc = encodeURIComponent(sheetName);
        const url = `https://sheets.googleapis.com/v4/spreadsheets/${process.env.SID_FONDATEUR}/values/${enc}!A:D`;
        const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        const d = await r.json();
        const rows = (d.values || []).filter(row => row[0] && row[0] !== 'role');

        if (!user) {
          const overrideRow = rows.find(row => row[3] && normalizeRoleKey(row[3]) === loginKey);
          if (overrideRow) {
            role = normalizeRoleKey(overrideRow[0]);
            user = USERS[role];
            expectedPwd = user ? user.pwd : null;
            if (user && overrideRow[1]) {
              expectedPwd = overrideRow[1];
              passwordIsOverride = true;
            }
          }
        } else {
          const override = rows.find(row => normalizeRoleKey(row[0]) === loginKey);
          if (override && override[1]) {
            expectedPwd = override[1];
            passwordIsOverride = true;
          }
        }
      }
    } catch(e) {
      // Fallback silencieux sur env vars
    }

    if (user && !user.pwd && !expectedPwd) {
      const missing = ['FONDATEUR','GERANT','RGA','FALLOU'].filter(k => !process.env['PWD_'+k]);
      return res.status(500).json({ ok:false, error: 'Config serveur manquante — variables manquantes : PWD_' + (missing.join(', PWD_') || '?') });
    }

    const accountKey = createHmac('sha256', sessionSecret).update('account|' + (user ? role : loginKey)).digest('hex');
    const attemptId = randomUUID();
    const limit = await authAttempt(accountKey, attemptId, 'start');
    if (limit === null) return res.status(503).json({ ok:false, error:'Protection des connexions indisponible. Réessaie plus tard.' });
    if (limit === 0) return res.status(429).json({ ok:false, error:'Trop de tentatives. Contactez le Fondateur ou réessayez dans 15 minutes.' });
    if (limit === 2) return res.status(429).json({ ok:false, error:'Des tentatives de connexion sont déjà en cours. Réessayez dans quelques instants.' });

    const pwdMatch = !!user && verifyPassword(password, expectedPwd || user.pwd, passwordIsOverride);
    const completed = await authAttempt(accountKey, attemptId, pwdMatch ? 'success' : 'failure');
    if (completed === null || completed === -1) {
      return res.status(503).json({ ok:false, error:'Protection des connexions indisponible. Réessaie plus tard.' });
    }
    if (!pwdMatch) {
      if (completed >= 5) return res.status(429).json({ok:false,error:'Trop de tentatives. Contactez le Fondateur ou réessayez dans 15 minutes.'});
      return res.status(401).json({ok:false,error:'Identifiant ou mot de passe incorrect'});
    }

    // Générer session token
    const payload = JSON.stringify({ login: loginKey, role, exp: Date.now() + 8 * 3600 * 1000 });
    const hmac = createHmac('sha256', sessionSecret)
      .update(payload).digest('hex');
    const sessionToken = Buffer.from(payload).toString('base64') + '.' + hmac;

    // Construire l'objet SID selon le rôle — chaque rôle reçoit les SIDs nécessaires
    let sid;
    if (role === 'fondateur') {
      sid = {
        fondateur: process.env.SID_FONDATEUR,
        gerant:    process.env.SID_GERANT,
      };
    } else if (role === 'rga') {
      sid = {
        gerant:    process.env.SID_GERANT,
        fondateur: process.env.SID_FONDATEUR,
      };
    } else if (role === 'fallou') {
      sid = {
        fondateur:   process.env.SID_FONDATEUR,
      };
    } else {
      // gerant → reçoit aussi SID_FONDATEUR pour que writeAll synchronise les 2 sheets
      // (toutes les saisies terrain sont censées atterrir dans la sheet fondateur)
      sid = {
        gerant:    process.env.SID_GERANT,
        fondateur: process.env.SID_FONDATEUR,
      };
    }

    // Mapper rôle interne fallou → commerciale (clé front-end)
    const returnRole = role === 'fallou' ? 'commerciale' : role;
    return res.status(200).json({
      ok: true,
      sessionToken,
      user: { login: loginKey, role: returnRole, name: user.name, tabs: user.tabs },
      sid,
    });

  } catch(e) {
    return res.status(500).json({ ok:false, error: 'Erreur serveur' });
  }
}

async function authAttempt(accountKey, attemptId, action) {
  const redisUrl=process.env.UPSTASH_REDIS_REST_URL||process.env.KV_REST_API_URL;
  const redisToken=process.env.UPSTASH_REDIS_REST_TOKEN||process.env.KV_REST_API_TOKEN;
  if (!redisUrl||!redisToken) return null;
  const script="local t=redis.call('TIME'); local now=t[1]*1000+math.floor(t[2]/1000); "
    +"redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf',now); "
    +"if ARGV[1]=='start' then "
    +"local failures=tonumber(redis.call('GET',KEYS[1]) or '0'); "
    +"if failures>=5 then return 0 end; "
    +"if failures+redis.call('ZCARD',KEYS[2])>=5 then return 2 end; "
    +"redis.call('ZADD',KEYS[2],now+120000,ARGV[2]); redis.call('PEXPIRE',KEYS[2],120000); return 1; "
    +"end; "
    +"if redis.call('ZREM',KEYS[2],ARGV[2])~=1 then return -1 end; "
    +"if ARGV[1]=='success' then redis.call('DEL',KEYS[1]); return 1 end; "
    +"local failures=redis.call('INCR',KEYS[1]); "
    +"if failures==1 or failures>=5 then redis.call('EXPIRE',KEYS[1],900) end; return failures";
  try {
    const response=await fetch(redisUrl,{method:'POST',
      headers:{Authorization:'Bearer '+redisToken,'Content-Type':'application/json'},
      body:JSON.stringify(['EVAL',script,'2','boan:auth-fail:{'+accountKey+'}',
        'boan:auth-pending:{'+accountKey+'}',action,attemptId])});
    const data=await response.json();
    if (!response.ok||!data||data.error||!Number.isInteger(data.result)
      || (action === 'start' && ![0,1,2].includes(data.result))
      || (action !== 'start' && (data.result < -1 || data.result === 0 || data.result > 5))) {
      console.error('Réponse invalide de la protection des connexions');
      return null;
    }
    return data.result;
  } catch (error) {
    console.error('Protection des connexions indisponible');
    return null;
  }
}

// ── Google Token ──
let _tokenCache = { token: null, exp: 0 };
async function getGoogleToken() {
  if (_tokenCache.token && Date.now() < _tokenCache.exp - 60000) return _tokenCache.token;
  const pk = process.env.SA_PRIVATE_KEY;
  if (!pk) return null;
  const privateKey = pk.replace(/\\n/g, '\n');
  const clientEmail = process.env.SA_CLIENT_EMAIL;
  if (!clientEmail) return null;
  const now = Math.floor(Date.now() / 1000);
  const b64u = s => Buffer.from(s).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const h = b64u(JSON.stringify({ alg:'RS256', typ:'JWT' }));
  const p = b64u(JSON.stringify({ iss:clientEmail, scope:'https://www.googleapis.com/auth/spreadsheets', aud:'https://oauth2.googleapis.com/token', exp:now+3600, iat:now }));
  const sign = createSign('RSA-SHA256');
  sign.update(h+'.'+p);
  const sig = sign.sign(privateKey,'base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const jwt = h+'.'+p+'.'+sig;
  const r = await fetch('https://oauth2.googleapis.com/token', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}` });
  const d = await r.json();
  if (d.access_token) { _tokenCache = { token:d.access_token, exp:Date.now()+(d.expires_in*1000) }; return d.access_token; }
  return null;
}
