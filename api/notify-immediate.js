// api/notify-immediate.js - Immediate event notifications

import { createHash, createHmac, createSign, timingSafeEqual } from 'node:crypto';
import {
  isSendGridConfigured,
  resolveNotificationRecipients,
  sendSendGridMail
} from './_notify.js';
import { isAllowedOrigin, isAllowedImmediateNotification } from './_security.js';
import commercialHistory from './commercial-history.cjs';
import projectionModule from './parcours-projection.cjs';
import idempotencyModule from './parcours-idempotency.cjs';

const {createIdempotencyStore}=idempotencyModule;

export default async function handler(req, res) {
  var reqOrigin = req.headers.origin || '';
  var originOk = isAllowedOrigin(reqOrigin);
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

  var sessionPayload = verifySession(req.headers['x-session-token']);
  if (!sessionPayload) {
    return res.status(401).json({ error: 'Session invalide' });
  }

  try {
    var body = req.body || {};
    var eventType = String(body.eventType || '').trim();
    var payload = body.payload || {};

    if (!eventType) {
      return res.status(400).json({ error: 'eventType manquant' });
    }
    if (!isAllowedImmediateNotification(sessionPayload.role, eventType)) {
      return res.status(403).json({ error: 'Notification réservée aux événements de vente autorisés' });
    }

    var sale;
    try {
      sale=await readVerifiedSale(payload);
    } catch (error) {
      console.error('[notify] vérification de vente impossible',error);
      return res.status(503).json({ok:false,error:'Vente impossible à vérifier; notification non envoyée'});
    }
    if (!sale) {
      return res.status(409).json({ok:false,error:'Vente ou cycle non confirmé; notification non envoyée'});
    }

    var message = buildMessage(eventType, sale, sessionPayload);
    if (!message) {
      return res.status(400).json({ error: 'eventType non supporte' });
    }

    var recipients = resolveNotificationRecipients();
    if (!recipients.length) {
      return res.status(200).json({
        ok: true,
        simulated: true,
        reason: 'no_recipients',
        eventType: eventType
      });
    }

    if (!isSendGridConfigured()) {
      return res.status(200).json({
        ok: true,
        simulated: true,
        reason: 'sendgrid_not_configured',
        eventType: eventType,
        recipients: recipients.length
      });
    }

    var notificationKey='boanr:notify:immediate:sale:'+createHash('sha256')
      .update([sale.cycleDebut,sale.cycleNumber,sale.dateKey,sale.id].join('\0')).digest('hex');
    var notificationRecord={
      status:'pending',
      eventId:notificationKey,
      row:JSON.stringify([sale.cycleDebut,sale.cycleNumber,sale.dateKey,sale.id,sale.total])
    };
    var notificationStore,reservation;
    try {
      var directConfig=process.env.UPSTASH_REDIS_REST_URL||process.env.UPSTASH_REDIS_REST_TOKEN;
      notificationStore=createIdempotencyStore({
        url:directConfig?process.env.UPSTASH_REDIS_REST_URL:process.env.KV_REST_API_URL,
        token:directConfig?process.env.UPSTASH_REDIS_REST_TOKEN:process.env.KV_REST_API_TOKEN,
        fetch:fetch
      });
      reservation=await notificationStore.reserve(notificationKey,notificationRecord,0);
    } catch (error) {
      console.error('[notify] réservation anti-doublon indisponible',error);
      return res.status(503).json({ok:false,error:'Protection anti-doublon indisponible; notification non envoyée'});
    }
    if (reservation.state==='complete') {
      return res.status(200).json({ok:true,eventType:eventType,duplicate:true});
    }
    if (reservation.state!=='reserved') {
      return res.status(409).json({ok:false,error:'Notification déjà en cours ou résultat à vérifier'});
    }

    var sendRes;
    try {
      sendRes=await sendSendGridMail({
        to:recipients,
        subject:message.subject,
        text:message.text,
        html:message.html
      });
    } catch (error) {
      console.error('[notify] résultat SendGrid incertain',error);
      return res.status(502).json({ok:false,error:'Résultat SendGrid incertain; notification à vérifier avant reprise'});
    }

    if (!sendRes.ok) {
      var rejected=sendRes.skipped||(Number.isInteger(sendRes.providerStatus)
        &&sendRes.providerStatus>=400&&sendRes.providerStatus<500&&sendRes.providerStatus!==408);
      if (!rejected) {
        return res.status(502).json({ok:false,error:'Résultat SendGrid incertain; notification à vérifier avant reprise'});
      }
      try {
        if (!await notificationStore.release(notificationKey,reservation.value)) {
          return res.status(503).json({ok:false,error:'Échec SendGrid; état anti-doublon à vérifier'});
        }
      } catch (error) {
        return res.status(503).json({ok:false,error:'Échec SendGrid; état anti-doublon à vérifier'});
      }
      return res.status(502).json({
        ok: false,
        error: 'Echec envoi SendGrid'
      });
    }

    try {
      if (!await notificationStore.complete(notificationKey,reservation.value,notificationRecord)) {
        return res.status(503).json({ok:false,error:'Notification envoyée, confirmation anti-doublon impossible; vérification requise'});
      }
    } catch (error) {
      return res.status(503).json({ok:false,error:'Notification envoyée, confirmation anti-doublon impossible; vérification requise'});
    }

    return res.status(200).json({
      ok: true,
      eventType: eventType,
      recipients: recipients.length,
      providerStatus: sendRes.providerStatus || 202
    });
  } catch (e) {
    return res.status(500).json({ error: 'Erreur interne de notification' });
  }
}

async function readVerifiedSale(payload) {
  var id=String(payload&&payload.id||'').trim();
  var dateKey=projectionModule.normalizeSheetDay(payload&&payload.dateVente);
  var cycleDebut=projectionModule.normalizeSheetDay(payload&&payload.cycleDebut);
  var cycleNumber=Number(payload&&payload.cycleNumber);
  if (!id||id.length>128||/[\u0000-\u001f\u007f]/.test(id)||!dateKey||!cycleDebut||!Number.isInteger(cycleNumber)
    ||cycleNumber<1||cycleNumber>999999||!process.env.SID_FONDATEUR) return null;

  var token=await getGoogleToken();
  if (!token) throw new Error('Google token indisponible');
  var sales=await commercialHistory.readHistory('Ventes_Betes',process.env,function(sid,range) {
    return readSheetRows(sid,range,token);
  });
  var cycleRows=await readSheetRows(process.env.SID_FONDATEUR,'Config_Cycle!A1:S1',token);
  var cycle=cycleRows[0]||[];
  var currentCycleStart=projectionModule.normalizeSheetDay(cycle[0]);
  var currentCycleNumber=Number(cycle[18]||1);
  if (cycleDebut!==currentCycleStart||cycleNumber!==currentCycleNumber||dateKey<cycleDebut) return null;

  var row=sales.find(function(candidate){
    return String(candidate[1]||'').trim()===id
      &&projectionModule.normalizeSheetDay(candidate[0])===dateKey
      &&candidate[11]===cycleDebut+'#'+cycleNumber;
  });
  if (!row) return null;
  var total=Number(row[5]);
  if (!Number.isFinite(total)||total<=0) return null;
  return {
    id:id,
    dateVente:row[0],
    dateKey:dateKey,
    cycleDebut:cycleDebut,
    cycleNumber:cycleNumber,
    acheteur:String(row[6]||'').replace(/[\u0000-\u001f\u007f]/g,' ').trim(),
    total:total
  };
}

async function readSheetRows(sid,range,token) {
  var parts=String(range).split('!');
  var encoded=encodeURIComponent(parts[0])+'!'+parts[1];
  var response=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'
    +encodeURIComponent(sid)+'/values/'+encoded
    +'?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING',{
      headers:{Authorization:'Bearer '+token}
    });
  var data=await response.json();
  if (!response.ok||!data||data.error
    ||(range==='Ventes_Betes!L1:L3'&&(!/^'?Ventes_Betes'?!L1:L3$/.test(String(data.range||''))
      ||(data.majorDimension!==undefined&&data.majorDimension!=='ROWS')))
    ||(data.values===undefined&&(typeof data.range!=='string'||!data.range))
    ||(data.values!==undefined&&(!Array.isArray(data.values)||data.values.some(function(row){return !Array.isArray(row);})))) {
    throw new Error('Lecture Sheets impossible');
  }
  return data.values||[];
}

var _tokenCache={token:null,exp:0};
async function getGoogleToken() {
  if (_tokenCache.token&&Date.now()<_tokenCache.exp-60000) return _tokenCache.token;
  var privateKey=process.env.SA_PRIVATE_KEY;
  var clientEmail=process.env.SA_CLIENT_EMAIL;
  if (!privateKey||!clientEmail) return null;
  var now=Math.floor(Date.now()/1000);
  var header=b64u(JSON.stringify({alg:'RS256',typ:'JWT'}));
  var payload=b64u(JSON.stringify({
    iss:clientEmail,
    scope:'https://www.googleapis.com/auth/spreadsheets.readonly',
    aud:'https://oauth2.googleapis.com/token',
    exp:now+3600,
    iat:now
  }));
  var signer=createSign('RSA-SHA256');
  signer.update(header+'.'+payload);
  var signature=signer.sign(privateKey.replace(/\\n/g,'\n'),'base64')
    .replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  var response=await fetch('https://oauth2.googleapis.com/token',{
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:'grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion='+header+'.'+payload+'.'+signature
  });
  var data=await response.json();
  if (!response.ok||!data||!data.access_token) return null;
  _tokenCache={token:data.access_token,exp:Date.now()+Number(data.expires_in||3600)*1000};
  return _tokenCache.token;
}

function b64u(value) {
  return Buffer.from(value).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
}

function buildMessage(eventType, payload, actor) {
  var ts = new Date().toISOString();
  if (eventType === 'vente_bete') {
    var id = String(payload.id || 'N/A');
    var dateVente = String(payload.dateVente || 'N/A');
    var acheteur = String(payload.acheteur || 'N/A');
    var total = Number(payload.total || 0);
    var totalText = isFinite(total) ? Math.round(total).toLocaleString('fr-FR') : String(payload.total || '0');
    var actorText = String((actor && (actor.login || actor.role)) || 'inconnu');

    var subject = '[BOAN] Vente ' + id + ' - appel CNAAS requis';
    var text = [
      'Vente enregistree: ' + id,
      'Date: ' + dateVente,
      'Acheteur: ' + acheteur,
      'Montant: ' + totalText + ' FCFA',
      'Action: la RGA doit appeler la CNAAS pour cloture de garantie.',
      'Declencheur: ' + actorText,
      'Horodatage: ' + ts
    ].join('\n');

    var html = [
      '<h3>[BOAN] Vente ' + esc(id) + ' - appel CNAAS requis</h3>',
      '<p><strong>Date:</strong> ' + esc(dateVente) + '</p>',
      '<p><strong>Acheteur:</strong> ' + esc(acheteur) + '</p>',
      '<p><strong>Montant:</strong> ' + esc(totalText) + ' FCFA</p>',
      '<p><strong>Action:</strong> la RGA doit appeler la CNAAS pour cloture de garantie.</p>',
      '<p><strong>Declencheur:</strong> ' + esc(actorText) + '</p>',
      '<p><small>Horodatage: ' + esc(ts) + '</small></p>'
    ].join('');

    return { subject: subject, text: text, html: html };
  }
  return null;
}

function verifySession(token) {
  var secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  if (!token) return null;
  try {
    var parts = String(token).split('.');
    var payloadB64 = parts[0] || '';
    var hmac = parts[1] || '';
    var payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString());
    if (payload.exp < Date.now()) return null;
    var expected = createHmac('sha256', secret)
      .update(JSON.stringify(payload)).digest('hex');
    try {
      if (!timingSafeEqual(Buffer.from(hmac), Buffer.from(expected))) return null;
    } catch (_) {
      if (hmac !== expected) return null;
    }
    return payload;
  } catch (_) {
    return null;
  }
}


function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
