'use strict';

const { createSign } = require('node:crypto');
const core = require('../api/calendrier-core.cjs');

async function main() {
  const env = process.env;
  const spreadsheetId = String(env.CALENDAR_TEST_SPREADSHEET_ID || '');
  const productionSheet = String(env.CALENDAR_PRODUCTION_SPREADSHEET_ID || env.SID_FONDATEUR || '');
  if (!spreadsheetId || spreadsheetId === productionSheet
    || spreadsheetId === String(env.SID_GERANT || '')) {
    throw new Error('Fournissez un classeur de test distinct des classeurs Fondateur et Gérant.');
  }
  if (env.CALENDAR_TEST_CONFIRM !== 'CREATE_OR_CHECK_TEST_SHEET') {
    throw new Error('Définissez CALENDAR_TEST_CONFIRM=CREATE_OR_CHECK_TEST_SHEET pour autoriser cette préparation de test.');
  }
  const privateKey = String(env.SA_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  const clientEmail = String(env.SA_CLIENT_EMAIL || '');
  if (!privateKey || !clientEmail) throw new Error('Identifiants de service Google manquants.');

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
    throw new Error('Jeton Google de test indisponible.');
  }
  const root = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(spreadsheetId);
  const headers = { Authorization: 'Bearer ' + tokenData.access_token, 'Content-Type': 'application/json' };
  const metadataResponse = await fetch(root + '?fields=sheets.properties(title)', { headers: headers });
  const metadata = await metadataResponse.json();
  if (!metadataResponse.ok || !metadata || metadata.error) throw new Error('Classeur de test illisible.');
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
    if (!createResponse.ok || !created || created.error) throw new Error('Création de la feuille de test impossible.');
  } else {
    const headerResponse = await fetch(root + '/values/Calendrier!A:S?valueRenderOption=UNFORMATTED_VALUE', {
      headers: headers
    });
    const headerData = await headerResponse.json();
    if (!headerResponse.ok || !headerData || headerData.error) throw new Error('En-tête de test illisible.');
    if (headerData.values && headerData.values.length) {
      const firstRow = headerData.values[0] || [];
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
    if (!writeResponse.ok || !written || written.error) throw new Error('Écriture de l’en-tête de test impossible.');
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
    if (!writeResponse.ok || !written || written.error) throw new Error('Extension de l’en-tête de test impossible.');
  }
  console.log('Feuille Calendrier préparée uniquement dans le classeur de test fourni.');
}

main().catch(function(error) {
  console.error(error.message || error);
  process.exitCode = 1;
});
