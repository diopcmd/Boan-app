// api/change-password.js — Vercel Serverless Function
// Permet au fondateur de changer le mot de passe de n'importe quel acteur

import { createSign, createHmac, timingSafeEqual } from 'node:crypto';
import passwordHash from './password-hash.cjs';

const { hashPassword, verifyPassword } = passwordHash;
import { isAllowedOrigin } from './_security.js';

export default async function handler(req, res) {
  const reqOrigin = req.headers.origin || '';
  const originOk = isAllowedOrigin(reqOrigin);
  if (!originOk) {
    return res.status(403).json({ error: 'Origin non autorise' });
  }

  if (reqOrigin) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Token');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // 1. Vérifier session token
  const sessionToken = req.headers['x-session-token'];
  const sessionPayload = verifySession(sessionToken);
  if (!sessionPayload || (sessionPayload.login !== 'fondateur' && sessionPayload.role !== 'fondateur')) {
    return res.status(403).json({ error: 'Réservé au fondateur' });
  }

  const { founderPassword, role, newPassword, newLogin } = req.body || {};

  // 2. Vérifier champs
  const roleAlias = { commerciale: 'fallou' };
  const normalizedRole = roleAlias[role] || role;
  const validRoles = ['fondateur', 'gerant', 'rga', 'fallou'];
  if (!normalizedRole || !validRoles.includes(normalizedRole)) return res.status(400).json({ error: 'Rôle invalide' });
  if (!newPassword && !newLogin) return res.status(400).json({ error: 'Saisir un nouvel identifiant et/ou un nouveau mot de passe' });
  if (newPassword && (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 1024)) return res.status(400).json({ error: 'Nouveau mot de passe invalide (6 à 1024 caractères)' });
  if (newLogin && (typeof newLogin !== 'string' || newLogin.length > 64 || !/^[a-z0-9_]{3,}$/.test(newLogin))) return res.status(400).json({ error: 'Identifiant invalide (3 à 64 caractères, minuscules/chiffres/_)' });
  if (typeof founderPassword !== 'string' || !founderPassword || founderPassword.length > 1024) return res.status(400).json({ error: 'Mot de passe fondateur requis ou trop long' });

  let writeStarted = false;
  try {
    const token = await getGoogleToken();
    const SID_FONDATEUR = process.env.SID_FONDATEUR;
    if (!token || !SID_FONDATEUR) {
      return res.status(503).json({ error: 'Service des accès indisponible ; aucune modification effectuée' });
    }
    const sheetEnc = encodeURIComponent('Config_Passwords');
    const sheetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${SID_FONDATEUR}/values/${sheetEnc}!A:D`;
    const headers = { Authorization: `Bearer ${token}` };
    const writeHeaders = { ...headers, 'Content-Type': 'application/json' };

    async function readRows() {
      const response = await fetch(sheetUrl, { headers });
      const result = await response.json();
      if (!response.ok || !result || result.error
        || (result.values !== undefined && (!Array.isArray(result.values) || result.values.some(row => !Array.isArray(row))))) {
        throw new Error('Lecture des accès impossible');
      }
      return result.values || [];
    }

    const metaRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SID_FONDATEUR}?fields=sheets.properties.title`, { headers });
    const meta = await metaRes.json();
    if (!metaRes.ok || !meta || meta.error || !Array.isArray(meta.sheets)
      || meta.sheets.some(s => !s || !s.properties || typeof s.properties.title !== 'string')) {
      return res.status(502).json({ error: 'Vérification des accès impossible ; aucune modification effectuée' });
    }
    const sheetExists = meta.sheets.some(s => s.properties.title === 'Config_Passwords');
    let rows = sheetExists ? await readRows() : [];
    const founderOverrides = rows.filter(row => row[0] === 'fondateur');
    if (founderOverrides.length > 1) {
      return res.status(409).json({ error: 'Accès fondateur en double ; vérification manuelle nécessaire' });
    }
    const founderOverride = founderOverrides[0];
    const founderExpected = founderOverride && founderOverride[1] ? founderOverride[1] : process.env.PWD_FONDATEUR || '';
    if (!founderExpected || !verifyPassword(founderPassword, founderExpected, !!(founderOverride && founderOverride[1]))) {
      return res.status(401).json({ error: 'Mot de passe fondateur incorrect' });
    }

    if (!sheetExists) {
      writeStarted = true;
      const createRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SID_FONDATEUR}:batchUpdate`, {
        method: 'POST', headers: writeHeaders,
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'Config_Passwords' } } }] }),
      });
      const created = await createRes.json();
      if (!createRes.ok || !created || created.error) throw new Error('Création de la feuille impossible');
      const headerRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SID_FONDATEUR}/values/${sheetEnc}!A1:D1?valueInputOption=RAW`, {
        method: 'PUT', headers: writeHeaders,
        body: JSON.stringify({ values: [['role', 'pwd_hash', 'updated_at', 'login_override']] }),
      });
      const headerResult = await headerRes.json();
      if (!headerRes.ok || !headerResult || headerResult.error) throw new Error('Création de l’en-tête impossible');
      rows = await readRows();
    }

    const matchingRows = rows.map((row, index) => ({ row, index })).filter(item => item.row[0] === normalizedRole);
    if (matchingRows.length > 1) {
      return res.status(409).json({ error: 'Accès en double ; vérification manuelle nécessaire' });
    }
    const existing = matchingRows[0];
    const targetSheetRow = existing ? existing.index + 1 : -1;
    const existingPwdHash = existing ? existing.row[1] || '' : '';
    const existingLoginOverride = existing ? existing.row[3] || '' : '';

    const timestamp = new Date().toISOString();
    const pwdEncoded = newPassword ? hashPassword(newPassword) : existingPwdHash;
    const loginOverride = newLogin !== undefined ? newLogin : existingLoginOverride;
    const rowData = [normalizedRole, pwdEncoded, timestamp, loginOverride];

    writeStarted = true;
    let writeRes;
    if (targetSheetRow >= 0) {
      writeRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SID_FONDATEUR}/values/${sheetEnc}!A${targetSheetRow}:D${targetSheetRow}?valueInputOption=RAW`, {
        method: 'PUT',
        headers: writeHeaders,
        body: JSON.stringify({ values: [rowData] }),
      });
    } else {
      writeRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${SID_FONDATEUR}/values/${sheetEnc}!A:D:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
        method: 'POST',
        headers: writeHeaders,
        body: JSON.stringify({ values: [rowData] }),
      });
    }
    const writeResult = await writeRes.json();
    if (!writeRes.ok || !writeResult || writeResult.error) throw new Error('Écriture des accès non confirmée');
    const confirmedRows = (await readRows()).filter(row => row[0] === normalizedRole);
    if (confirmedRows.length !== 1 || rowData.some((value, index) => String(confirmedRows[0][index] || '') !== String(value))) {
      throw new Error('Relecture des accès non concordante');
    }

    const parts = [];
    if (newPassword) parts.push('mot de passe mis à jour');
    if (newLogin)    parts.push(`identifiant → ${newLogin}`);
    return res.status(200).json({ ok: true, message: `${normalizedRole} : ${parts.join(' + ')}` });

  } catch (e) {
    return res.status(502).json({ error: writeStarted
      ? 'Modification non confirmée ; vérifie les accès avant de réessayer'
      : 'Service des accès indisponible ; aucune modification effectuée' });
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
  const h = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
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

function b64u(s) { return Buffer.from(s).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,''); }

function verifySession(token) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  if (!token) return null;
  try {
    const [payloadB64, hmac] = token.split('.');
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString());
    if (payload.exp < Date.now()) return null;
    const expected = createHmac('sha256', secret)
      .update(JSON.stringify(payload)).digest('hex');
    try { if (!timingSafeEqual(Buffer.from(hmac), Buffer.from(expected))) return null; }
    catch { if (hmac !== expected) return null; }
    return payload;
  } catch { return null; }
}
