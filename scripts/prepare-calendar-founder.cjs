'use strict';

const { createSign } = require('node:crypto');
const core = require('../api/calendrier-core.cjs');

async function main() {
  const env = process.env;
  if (env.CALENDAR_TEST_MODE === '1') {
    throw new Error('Désactivez CALENDAR_TEST_MODE pour préparer le classeur Fondateur.');
  }
  if (env.CALENDAR_FOUNDER_CONFIRM !== 'CREATE_OR_CHECK_FOUNDER_CALENDAR_SHEET') {
    throw new Error('Définissez CALENDAR_FOUNDER_CONFIRM=CREATE_OR_CHECK_FOUNDER_CALENDAR_SHEET pour autoriser cette préparation.');
  }
  const spreadsheetId = String(env.SID_FONDATEUR || '');
  const privateKey = String(env.SA_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  const clientEmail = String(env.SA_CLIENT_EMAIL || '');
  if (!spreadsheetId || !privateKey || !clientEmail) {
    throw new Error('Configuration du classeur Fondateur ou identifiants Google manquants.');
  }

  const issued = Math.floor(Date.now() / 1000);
  const b64 = function(value) {
    return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  };
  const header = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64(JSON.stringify({
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    exp: issued + 3600,
    iat: issued
  }));
  const signer = createSign('RSA-SHA256');
  signer.update(header + '.' + payload);
  const assertion = header + '.' + payload + '.'
    + signer.sign(privateKey, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion='
      + encodeURIComponent(assertion)
  });
  const tokenData = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenData || !tokenData.access_token) {
    throw new Error('Jeton Google indisponible.');
  }

  const root = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(spreadsheetId);
  const headers = { Authorization: 'Bearer ' + tokenData.access_token, 'Content-Type': 'application/json' };
  const metadataResponse = await fetch(root + '?fields=sheets.properties(title)', { headers: headers });
  const metadata = await metadataResponse.json();
  if (!metadataResponse.ok || !metadata || metadata.error) {
    throw new Error('Classeur Fondateur illisible.');
  }
  const exists = (metadata.sheets || []).some(function(sheet) {
    return sheet.properties && sheet.properties.title === 'Calendrier';
  });
  let writeHeader = true;
  let extendHeader = 0;

  if (!exists) {
    const createResponse = await fetch(root + ':batchUpdate', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'Calendrier' } } }] })
    });
    const created = await createResponse.json();
    if (!createResponse.ok || !created || created.error) {
      throw new Error('Création de la feuille Calendrier impossible.');
    }
  } else {
    const headerResponse = await fetch(root + '/values/Calendrier!A:S?valueRenderOption=UNFORMATTED_VALUE', {
      headers: headers
    });
    const headerData = await headerResponse.json();
    if (!headerResponse.ok || !headerData || headerData.error) {
      throw new Error('Contenu de la feuille Calendrier illisible.');
    }
    if (headerData.values && headerData.values.length) {
      const firstRow = headerData.values[0] || [];
      const hasHeader = firstRow.some(function(value) { return value !== '' && value != null; });
      if (hasHeader) {
        if (core.HEADERS.every(function(value, index) { return firstRow[index] === value; })) {
          writeHeader = false;
        } else if ([15, 18].indexOf(firstRow.length) >= 0 && core.HEADERS.slice(0, firstRow.length)
          .every(function(value, index) { return firstRow[index] === value; })) {
          if (headerData.values.slice(1).some(function(row) {
            return row.slice(firstRow.length).some(function(value) { return value !== '' && value != null; });
          })) throw new Error('Colonnes Calendrier supplémentaires occupées; aucune cellule n’a été modifiée.');
          writeHeader = false;
          extendHeader = firstRow.length;
        } else {
          throw new Error('La feuille Calendrier existe avec un en-tête différent; aucune cellule n’a été modifiée.');
        }
      } else if (headerData.values.slice(1).some(function(row) {
        return row.some(function(value) { return value !== '' && value != null; });
      })) {
        throw new Error('La feuille Calendrier contient des données sans en-tête; aucune cellule n’a été modifiée.');
      }
    }
  }

  if (writeHeader) {
    const writeResponse = await fetch(root + '/values:batchUpdate?valueInputOption=RAW', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: [{ range: 'Calendrier!A1:S1', values: [core.HEADERS] }]
      })
    });
    const written = await writeResponse.json();
    if (!writeResponse.ok || !written || written.error) {
      throw new Error('Écriture de l’en-tête Calendrier impossible.');
    }
  }
  if (extendHeader) {
    const writeResponse = await fetch(root + '/values:batchUpdate?valueInputOption=RAW', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: [{ range: 'Calendrier!' + (extendHeader === 15 ? 'P' : 'S') + '1:S1', values: [core.HEADERS.slice(extendHeader)] }]
      })
    });
    const written = await writeResponse.json();
    if (!writeResponse.ok || !written || written.error) {
      throw new Error('Extension de l’en-tête Calendrier impossible.');
    }
  }
  console.log('Feuille Calendrier vérifiée ou préparée dans le classeur Fondateur.');
}

main().catch(function(error) {
  console.error(error.message || error);
  process.exitCode = 1;
});
