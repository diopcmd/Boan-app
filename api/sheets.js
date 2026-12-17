// api/sheets.js — Vercel Serverless Function
// Proxy Google Sheets : lit et écrit via la SA sécurisée côté serveur

import { createSign, createHmac, timingSafeEqual } from 'node:crypto';
import { isAllowedOrigin } from './_security.js';
import projectionModule from './parcours-projection.cjs';
import sheetWriterModule from './parcours-sheet-writer.cjs';
import commercialHistory from './commercial-history.cjs';

const {parseEntry:parseParcoursEntry,parsePendingDeathEntry:parsePendingDeathEntry}=projectionModule;
const {writeProjections:writeParcoursProjections}=sheetWriterModule;

function isMissingParcoursJournal(responseData, range) {
  const message=responseData&&responseData.error&&responseData.error.message;
  return range==='Parcours_Gerant!A1:E50000'&&typeof message==='string'
    && /Unable to parse range:\s*'?Parcours_Gerant'?!/i.test(message);
}

async function readInternalSheetRows(sid, range, headers) {
  const parts=String(range||'').split('!');
  if (parts.length!==2) throw new Error('Plage interne invalide');
  const encoded=encodeURIComponent(parts[0])+'!'+parts[1];
  const response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${encoded}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,{headers:headers});
  const result=await response.json();
  if (!response.ok||!result||result.error) throw new Error('Lecture interne impossible');
  return Array.isArray(result.values)?result.values:[];
}

async function ensureParcoursJournalSheet(sid, headers) {
  const spreadsheetUrl=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title)`;
  try {
    const metadataResponse=await fetch(spreadsheetUrl,{headers});
    const metadata=await metadataResponse.json();
    if (!metadataResponse.ok||!metadata||metadata.error) return {ok:false,error:'Vérification du classeur impossible'};
    if ((metadata.sheets||[]).some(function(sheet){return sheet.properties&&sheet.properties.title==='Parcours_Gerant';})) {
      return {ok:false,error:'L’onglet du parcours existe mais reste illisible'};
    }
    const addResponse=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`,{
      method:'POST',headers,body:JSON.stringify({requests:[{addSheet:{properties:{title:'Parcours_Gerant'}}}]})
    });
    const addResult=await addResponse.json();
    if (addResponse.ok&&!addResult.error) return {ok:true};
    const verifyResponse=await fetch(spreadsheetUrl,{headers});
    const verify=await verifyResponse.json();
    if (verifyResponse.ok&&!verify.error&&(verify.sheets||[]).some(function(sheet){return sheet.properties&&sheet.properties.title==='Parcours_Gerant';})) return {ok:true};
    return {ok:false,error:'Création de l’onglet du parcours impossible'};
  } catch (error) { return {ok:false,error:'Création de l’onglet du parcours impossible'}; }
}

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

  const sessionToken = req.headers['x-session-token'];
  const sessionPayload = verifySession(sessionToken);
  if (!sessionPayload) {
    return res.status(401).json({ error: 'Session invalide' });
  }

  const { action, sid, range, values, data, requests, updates } = req.body || {};
  if (!action || !sid || !range) {
    if (['batchUpdateSpreadsheet', 'batchUpdateValues', 'updateObjectives', 'ensureHistoryGrid'].indexOf(action) === -1) {
      return res.status(400).json({ error: 'Paramètres manquants' });
    }
  }

  if (['read', 'readCommercialHistory', 'append', 'write', 'clear', 'batchUpdateSpreadsheet', 'batchUpdateValues', 'updateObjectives', 'ensureHistoryGrid', 'appendParcoursJournal', 'readRgaContact'].indexOf(action) === -1) {
    return res.status(400).json({ error: 'Action inconnue' });
  }

  var auth = authorizeSheetsAccess(sessionPayload, sid, range, action, { data: data, requests: requests, updates: updates, values: values });
  if (!auth.ok) {
    return res.status(403).json({ error: auth.err || 'Accès refusé' });
  }

  let token;
  try {
    token = await getGoogleToken();
  } catch (e) {
    return res.status(502).json({ error: 'Service Google indisponible' });
  }
  if (!token) return res.status(502).json({ error: 'Service Google indisponible' });

  // ⚠️ Encoder UNIQUEMENT le nom de la feuille, pas la plage A1
  // encodeURIComponent(':') = '%3A' → Sheets API rejette avec "unable to parse range"
  const parts = String(range || '').split('!');
  const valueInputOption = parts[0] === 'Contacts_Refs' ? 'RAW' : 'USER_ENTERED';
  const enc = encodeURIComponent(parts[0] || '') + (parts[1] ? '!' + parts[1] : '');
  const baseUrl = enc ? `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/${enc}` : '';
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  try {
    let response, responseData;

    if (action === 'ensureHistoryGrid') {
      const result = await ensureHistoryGridCapacity(sid, [{ range, values: [] }], headers);
      return res.status(result.ok ? 200 : 502).json(result);

    } else if (action === 'updateObjectives') {
      const configUrl = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/Config_App!A1:B200?valueRenderOption=UNFORMATTED_VALUE`;
      response = await fetch(configUrl, { headers });
      responseData = await response.json();
      if (!response.ok || responseData.error) {
        return res.status(502).json({ ok:false, error:responseData.error?.message || 'Lecture Config_App impossible' });
      }

      const rows = responseData.values || [];
      const updatesByKey = updates || {};
      const updateRows = [];
      const usedRows = {};
      const serializedUpdates = {};
      const existingKeys = {};
      Object.keys(updatesByKey).forEach((key) => {
        const serialized = JSON.stringify(updatesByKey[key]);
        serializedUpdates[key] = serialized;
      });
      const invalidKeys = Object.keys(serializedUpdates).filter((key) => typeof serializedUpdates[key] !== 'string');
      if (invalidKeys.length) {
        return res.status(400).json({ ok:false, error:`Valeur d'objectif invalide: ${invalidKeys.join(', ')}` });
      }
      Object.keys(updatesByKey).forEach((key) => {
        rows.forEach((row, index) => {
          if (row && row[0] === key) {
            const rowNumber = index + 1;
            usedRows[rowNumber] = true;
            existingKeys[key] = true;
            updateRows.push({ range:`Config_App!A${rowNumber}:B${rowNumber}`, values:[[key, serializedUpdates[key]]] });
          }
        });
      });

      let nextBlankRow = 1;
      const missingKeys = [];
      Object.keys(updatesByKey).forEach((key) => {
        if (existingKeys[key]) return;
        while (nextBlankRow <= 200 && (
          usedRows[nextBlankRow]
          || (rows[nextBlankRow - 1] || []).slice(0, 2).some((cell) => cell !== null && cell !== undefined && cell !== '')
        )) {
          nextBlankRow++;
        }
        if (nextBlankRow > 200) {
          missingKeys.push(key);
          return;
        }
        usedRows[nextBlankRow] = true;
        updateRows.push({ range:`Config_App!A${nextBlankRow}:B${nextBlankRow}`, values:[[key, serializedUpdates[key]]] });
        nextBlankRow++;
      });
      if (missingKeys.length) {
        return res.status(400).json({ ok:false, error:`Config_App est pleine; clés manquantes: ${missingKeys.join(', ')}` });
      }
      if (!updateRows.length) {
        return res.status(400).json({ ok:false, error:'Aucun objectif à synchroniser' });
      }

      response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values:batchUpdate?valueInputOption=RAW`, {
        method:'POST', headers,
        body:JSON.stringify({ data:updateRows }),
      });
      responseData = await response.json();
      return res.status(response.ok && !responseData.error ? 200 : 502).json({
        ok:response.ok && !responseData.error,
        error:responseData.error?.message,
      });

    } else if (action === 'readCommercialHistory') {
      try {
        const rows=await commercialHistory.readHistory(parts[0],process.env,function(source,sourceRange){
          return readInternalSheetRows(source,sourceRange,headers);
        });
        return res.status(200).json({ok:true,values:projectReadValues(normalizeRole(sessionPayload.role),parts[0],rows)});
      } catch (error) {return res.status(502).json({ok:false,error:error.message});}

    } else if (action === 'readRgaContact') {
      response = await fetch(baseUrl + '?valueRenderOption=UNFORMATTED_VALUE', {headers});
      responseData = await response.json();
      if (!response.ok || !responseData || responseData.error) {
        return res.status(502).json({ok:false,error:'Contact RGA indisponible'});
      }
      return res.status(200).json({ok:true,contact:selectRgaContact(responseData.values || [])});

    } else if (action === 'appendParcoursJournal') {
      const event=values;
      let projections=[];
      if (event[3]==='termine') {
        try { projections=parseParcoursEntry(event); }
        catch (error) { return res.status(400).json({ok:false,error:error.message||'Fiche terminée incomplète'}); }
      } else if (event[3]==='brouillon') {
        try { projections=parsePendingDeathEntry(event); }
        catch (error) { return res.status(400).json({ok:false,error:error.message||'Signalement incomplet'}); }
      }
      const serializedRow=JSON.stringify(event);
      const journalReadUrl=`https://sheets.googleapis.com/v4/spreadsheets/${sid}/values/Parcours_Gerant!A1:E50000?valueRenderOption=UNFORMATTED_VALUE`;
      let journalRows;
      try {
        const journalResponse=await fetch(journalReadUrl,{headers});
        const journalData=await journalResponse.json();
        if (!journalResponse.ok||!journalData||journalData.error) {
          if (!isMissingParcoursJournal(journalData,range)) return res.status(502).json({ok:false,error:'Lecture du journal impossible'});
          const setup=await ensureParcoursJournalSheet(sid,headers);
          if (!setup.ok) return res.status(502).json({ok:false,error:setup.error||'Création du journal impossible'});
          journalRows=[];
        } else journalRows=journalData.values||[];
      } catch (error) { return res.status(502).json({ok:false,error:'Lecture du journal impossible'}); }
      const sameId=journalRows.filter(function(row){return row&&row[0]===event[0];});
      if (sameId.some(function(row){return JSON.stringify(row.slice(0,5))!==serializedRow;})) {
        return res.status(409).json({ok:false,error:'Identifiant d’événement déjà utilisé'});
      }
      const journalAlreadyHasEvent=sameId.length>0;
      const completedDay=event[3]==='termine'&&journalRows.some(function(row){
        return row&&row[1]===event[1]&&row[2]===event[2]&&row[3]==='termine';
      });
      if (completedDay&&!journalAlreadyHasEvent) return res.status(409).json({ok:false,error:'Cette journée est déjà terminée'});
      if (event[3]==='termine') {
        try {
          const payloadData=JSON.parse(event[4]);
          if (payloadData.reward&&payloadData.reward.cycleTotal!==undefined) {
            const reward=payloadData.reward,submittedRanges=reward.scoreExemptRanges||[];
            projectionModule.expectedCycleTotal(event,journalRows,projectionModule.scoreActivationDay,submittedRanges);
            let authoritativeRanges=[];
            {
              let sources;
              try {
                sources=await Promise.all([
                  readInternalSheetRows(sid,'Config_Cycle!A1:S1',headers),
                  readInternalSheetRows(sid,'Incidents!A5:G200',headers),
                  readInternalSheetRows(sid,'Sante_Mortalite!A5:K200',headers),
                  commercialHistory.readHistory('Ventes_Betes',process.env,function(source,sourceRange){
                    return readInternalSheetRows(source,sourceRange,headers);
                  })
                ]);
              } catch (error) {return res.status(502).json({ok:false,error:'Données du troupeau indisponibles pour vérifier le score : '+error.message});}
              const cycleParts=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(event[1]);
              const cycleRow=sources[0][0];
              if (!cycleParts||!cycleRow||projectionModule.normalizeSheetDay(cycleRow[0])!==cycleParts[1]||Number(cycleRow[18]||1)!==Number(cycleParts[2])) {
                return res.status(409).json({ok:false,error:'Configuration du cycle différente; score non confirmé'});
              }
              authoritativeRanges=projectionModule.noHerdExemptRanges({cycleStart:cycleParts[1],endDay:event[2],cycleRow:cycleRow,
                incidentRows:sources[1],healthRows:sources[2],saleRows:sources[3]});
            }
            if (JSON.stringify(submittedRanges)!==JSON.stringify(authoritativeRanges)) {
              return res.status(409).json({ok:false,error:'Les exemptions de score ne correspondent pas aux feuilles du cycle'});
            }
            const expected=projectionModule.expectedCycleTotal(event,journalRows,projectionModule.scoreActivationDay,authoritativeRanges);
            if (payloadData.reward.cycleTotal!==expected) return res.status(409).json({ok:false,error:'Le total de points du cycle ne correspond pas au journal'});
          }
        } catch (error) { return res.status(400).json({ok:false,error:'Total de points du cycle invalide'}); }
      }
      if (projections.length) {
        const managerSid=process.env.SID_GERANT;
        if (!managerSid) return res.status(503).json({ok:false,error:'Classeur du gérant non configuré; fiches non confirmées'});
        const targets=[managerSid,sid].filter(function(target,index,all){return all.indexOf(target)===index;});
        for (const target of targets) {
          const projectionResult=await writeParcoursProjections({
            sid:target,cycle:event[1],projections:projections,fetch:fetch,headers:headers,
            replaceDailyFiche:event[3]==='termine',
            mergeWeeklyFiche:event[3]==='termine',
            authorize:function(range,rowValues,action){return authorizeSheetsAccess(sessionPayload,target,range,action||'append',{values:[rowValues]});}
          });
          if (!projectionResult.ok) return res.status(projectionResult.status||502).json({
            ok:false,error:(target===sid?'Classeur Fondateur : ':'Classeur Gérant : ')+(projectionResult.error||'Fiche non confirmée')
          });
        }
      }

      if (!journalAlreadyHasEvent) {
        response = await fetch(`${baseUrl}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
          method:'POST', headers,
          body:JSON.stringify({values:[values]}),
        });
        responseData = await response.json();
        if (!response.ok || !responseData || responseData.error || !responseData.updates || responseData.updates.updatedRows !== 1) {
          return res.status(502).json({ok:false,error:'Enregistrement du parcours impossible'});
        }
      }

      return res.status(200).json({ok:true,duplicate:journalAlreadyHasEvent});

    } else if (action === 'read') {
      response = await fetch(baseUrl + '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING', { headers });
      responseData = await response.json();
      if (!response.ok || !responseData || responseData.error) {
        const missingTyped=responseData&&responseData.error&&typeof responseData.error.message==='string'
          && range==='Pesees_Suivi!A4:I500' && /Unable to parse range:\s*'?Pesees_Suivi'?!/i.test(responseData.error.message);
        if (missingTyped) return res.status(200).json({ok:true,values:[]});
        if (range==='Parcours_Gerant!A1:E50000'&&isMissingParcoursJournal(responseData,range)) {
          const setup=await ensureParcoursJournalSheet(sid,headers);
          if (setup.ok) return res.status(200).json({ok:true,values:[]});
        }
        return res.status(502).json({ ok:false, error:'Lecture Google Sheets impossible' });
      }
      return res.status(200).json({
        ok: true,
        values: projectReadValues(normalizeRole(sessionPayload.role), parts[0] || '', responseData.values || []),
      });
    } else if (action === 'append') {
      if (commercialHistory.ranges[parts[0]]) {
        let history;
        try {
          history=await commercialHistory.readHistory(parts[0],process.env,function(source,sourceRange){
            return readInternalSheetRows(source,sourceRange,headers);
          });
          const merged=commercialHistory.mergeHistory(parts[0],[history,[values]]);
          if (merged.length===history.length) return res.status(200).json({ok:true,duplicate:true});
        } catch (error) {return res.status(502).json({ok:false,error:error.message});}
        response=await fetch(`${baseUrl}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,{
          method:'POST',headers,body:JSON.stringify({values:[values]})
        });
        responseData=await response.json();
        const confirmed=response.ok&&responseData&&!responseData.error&&responseData.updates&&responseData.updates.updatedRows===1;
        return res.status(confirmed?200:502).json({ok:!!confirmed,error:confirmed?undefined:'Ajout commercial non confirmé; relire l’historique avant de réessayer'});
      }
      response = await fetch(`${baseUrl}:append?valueInputOption=${valueInputOption}&insertDataOption=INSERT_ROWS`, {
        method: 'POST', headers,
        body: JSON.stringify({ values: [values] }),
      });
      responseData = await response.json();
      return res.status(200).json({ ok: !responseData.error, error: responseData.error?.message });

    } else if (action === 'write') {
      response = await fetch(`${baseUrl}?valueInputOption=${valueInputOption}`, {
        method: 'PUT', headers,
        body: JSON.stringify({ values: [values] }),
      });
      responseData = await response.json();
      if ((!response.ok || (responseData && responseData.error)) && isHistoryGridLimitError(responseData)) {
        const repair = await ensureHistoryGridCapacity(sid, [{ range, values: [values] }], headers);
        if (repair.ok) {
          response = await fetch(`${baseUrl}?valueInputOption=${valueInputOption}`, {
            method: 'PUT', headers,
            body: JSON.stringify({ values: [values] }),
          });
          responseData = await response.json();
        } else {
          responseData = responseData || {};
          responseData.error = responseData.error || {};
          responseData.error = { message: `${responseData.error?.message || 'Écriture Historique_Cycles échouée'}; ${repair.error}` };
        }
      }
      return res.status(200).json({
        ok: response.ok && !(responseData && responseData.error),
        error: responseData && responseData.error && responseData.error.message,
      });

    } else if (action === 'clear') {
      response = await fetch(`${baseUrl}:clear`, {
        method: 'POST', headers,
        body: '{}',
      });
      responseData = await response.json();
      return res.status(200).json({ ok: !responseData.error, error: responseData.error?.message });

    } else if (action === 'batchUpdateValues') {
      const batchUrl = `https://sheets.googleapis.com/v4/spreadsheets/${sid}/values:batchUpdate?valueInputOption=USER_ENTERED`;
      const batchBody = JSON.stringify({ data: data || [] });
      response = await fetch(batchUrl, {
        method: 'POST', headers,
        body: batchBody,
      });
      responseData = await response.json();
      if ((!response.ok || (responseData && responseData.error)) && isGridLimitError(responseData)) {
        const repair = isMissingConfigCycleRange(responseData)
          ? await ensureConfigCycleSheet(sid, headers)
          : isHistoryGridLimitError(responseData)
            ? await ensureHistoryGridCapacity(sid, data || [], headers)
            : { ok: false, error: 'Aucune réparation automatique disponible pour cette plage' };
        if (!repair.ok) {
          return res.status(200).json({
            ok: false,
            error: `${responseData.error?.message || 'Écriture Config_Cycle échouée'}; ${repair.error}`,
          });
        }
        response = await fetch(batchUrl, {
          method: 'POST', headers,
          body: batchBody,
        });
        responseData = await response.json();
      }
      return res.status(200).json({
        ok: response.ok && !(responseData && responseData.error),
        error: responseData && responseData.error && responseData.error.message,
      });

    } else if (action === 'batchUpdateSpreadsheet') {
      response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sid}:batchUpdate`, {
        method: 'POST', headers,
        body: JSON.stringify({ requests: requests || [] }),
      });
      responseData = await response.json();
      return res.status(200).json({ ok: !responseData.error, error: responseData.error?.message });

    }
  } catch (e) {
    return res.status(502).json({ error: 'Service Google indisponible' });
  }
}

function selectRgaContact(rows) {
  function timestamp(value) {
    var match = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?$/.exec(String(value || ''));
    return match ? Date.UTC(Number(match[3]),Number(match[2])-1,Number(match[1]),Number(match[4]||0),Number(match[5]||0)) : 0;
  }
  var latest = null;
  var latestTime = -1;
  (rows || []).forEach(function(row){
    if (!Array.isArray(row) || String(row[1]||'').trim().toUpperCase() !== 'RGA'
      || String(row[11]||'OUI').trim().toUpperCase() === 'NON') return;
    var updated = timestamp(row[13]);
    if (updated >= latestTime) { latest=row; latestTime=updated; }
  });
  return latest ? {name:String(latest[3]||''),phone:String(latest[5]||latest[6]||''),whatsapp:String(latest[7]||'')} : null;
}

function isMissingConfigCycleRange(responseData) {
  const message = responseData && responseData.error && responseData.error.message;
  return typeof message === 'string'
    && /Unable to parse range:\s*'?Config_Cycle!/i.test(message);
}

function isGridLimitError(responseData) {
  const message = responseData && responseData.error && responseData.error.message;
  return typeof message === 'string' && /exceeds grid limits/i.test(message);
}

function isHistoryGridLimitError(responseData) {
  const message = responseData && responseData.error && responseData.error.message;
  return isGridLimitError(responseData)
    && typeof message === 'string'
    && /Historique_Cycles!/i.test(message);
}

function columnNumber(letters) {
  return letters.split('').reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
}

function ensureHistoryGridCapacity(sid, updates, headers) {
  const requirements = (updates || []).reduce((required, update) => {
    const match = String(update && update.range || '').match(/^'?Historique_Cycles'?!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i);
    if (!match) return required;
    const startColumn = columnNumber(match[1].toUpperCase());
    const startRow = Number(match[2]);
    const endColumn = match[3] ? columnNumber(match[3].toUpperCase()) : startColumn;
    const endRow = match[4] ? Number(match[4]) : startRow;
    const values = update.values || [];
    return {
      columns: Math.max(required.columns, endColumn, startColumn + values.reduce((max, row) => Math.max(max, (row || []).length), 0) - 1),
      rows: Math.max(required.rows, endRow, startRow + values.length - 1),
    };
  }, { columns: 0, rows: 0 });
  if (!requirements.columns || !requirements.rows) {
    return Promise.resolve({ ok: false, error: 'Plage Historique_Cycles impossible à analyser' });
  }

  const spreadsheetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`;
  return fetch(spreadsheetUrl, { headers }).then((metadataResponse) => metadataResponse.json().then((metadata) => {
    if (!metadataResponse.ok || metadata.error) {
      return { ok: false, error: `Vérification de la grille Historique_Cycles impossible: ${metadata.error?.message || 'erreur Google Sheets'}` };
    }
    const sheet = (metadata.sheets || []).find((entry) => entry.properties && entry.properties.title === 'Historique_Cycles');
    if (!sheet) return { ok: false, error: 'Onglet Historique_Cycles introuvable dans le classeur Fondateur' };
    const properties = sheet.properties;
    const grid = properties.gridProperties || {};
    const nextGrid = {};
    if ((grid.columnCount || 0) < requirements.columns) nextGrid.columnCount = requirements.columns;
    if ((grid.rowCount || 0) < requirements.rows) nextGrid.rowCount = requirements.rows;
    if (!Object.keys(nextGrid).length) {
      return { ok: true, changed: false };
    }
    return fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requests: [{
          updateSheetProperties: {
            properties: { sheetId: properties.sheetId, gridProperties: nextGrid },
            fields: Object.keys(nextGrid).map((key) => `gridProperties.${key}`).join(','),
          },
        }],
      }),
    }).then((resizeResponse) => resizeResponse.json().then((result) => {
      if (!resizeResponse.ok || result.error) {
        return { ok: false, error: `Extension de la grille Historique_Cycles impossible: ${result.error?.message || 'erreur Google Sheets'}` };
      }
      return { ok: true };
    }));
  })).catch((error) => ({ ok: false, error: error.message || 'Erreur lors de la réparation de la grille Historique_Cycles' }));
}

async function ensureConfigCycleSheet(sid, headers) {
  const spreadsheetUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}?fields=sheets.properties(sheetId,title)`;
  const metadataResponse = await fetch(spreadsheetUrl, { headers });
  const metadata = await metadataResponse.json();
  if (!metadataResponse.ok || metadata.error) {
    return {
      ok: false,
      error: `Vérification du classeur impossible: ${metadata.error?.message || 'erreur Google Sheets'}`,
    };
  }
  const hasConfigCycle = (metadata.sheets || []).some(
    (sheet) => sheet.properties && sheet.properties.title === 'Config_Cycle',
  );
  if (hasConfigCycle) {
    return { ok: false, error: 'L’onglet Config_Cycle existe; la plage A1 reste invalide.' };
  }

  const addResponse = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sid)}:batchUpdate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'Config_Cycle' } } }] }),
  });
  const addResult = await addResponse.json();
  if (addResponse.ok && !addResult.error) return { ok: true };

  const verifyResponse = await fetch(spreadsheetUrl, { headers });
  const verifyResult = await verifyResponse.json();
  if (verifyResponse.ok && !verifyResult.error && (verifyResult.sheets || []).some(
    (sheet) => sheet.properties && sheet.properties.title === 'Config_Cycle',
  )) {
    return { ok: true };
  }
  return {
    ok: false,
    error: `Création de l’onglet Config_Cycle impossible: ${addResult.error?.message || 'erreur Google Sheets'}`,
  };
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
  const header  = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64u(JSON.stringify({ iss:clientEmail, scope:'https://www.googleapis.com/auth/spreadsheets', aud:'https://oauth2.googleapis.com/token', exp:now+3600, iat:now }));
  const sign = createSign('RSA-SHA256');
  sign.update(header+'.'+payload);
  const sig = sign.sign(privateKey,'base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
  const jwt = header+'.'+payload+'.'+sig;
  const r = await fetch('https://oauth2.googleapis.com/token', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}` });
  const d = await r.json();
  if (d.access_token) { _tokenCache = { token:d.access_token, exp:Date.now()+(d.expires_in*1000) }; return d.access_token; }
  return null;
}

function b64u(str) { return Buffer.from(str).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,''); }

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
    try {
      if (!timingSafeEqual(Buffer.from(hmac), Buffer.from(expected))) return null;
    } catch {
      if (hmac !== expected) return null;
    }
    return payload;
  } catch {
    return null;
  }
}

var KNOWN_SHEETS = [
  'Config_Cycle', 'Config_App', 'Config_Passwords',
  'Fiche_Quotidienne', 'SOP_Check', 'Stock_Nourriture', 'Incidents', 'Pesees', 'Pesees_Suivi', 'Sante_Mortalite',
  'Hebdomadaire', 'KPI_Mensuels', 'KPI_Hebdo', 'Historique_Cycles', 'SOP_Protocol',
  'Ventes_Betes', 'Ventes_CNAAS', 'Contacts_Refs', 'Suivi_Marche', 'Suivi_Aliments', 'Parcours_Gerant'
];

var ROLE_WRITABLE_SHEETS = {
  fondateur: ['*'],
  gerant: ['Fiche_Quotidienne', 'SOP_Check', 'Incidents', 'Pesees', 'Pesees_Suivi', 'Sante_Mortalite', 'Hebdomadaire', 'KPI_Mensuels', 'KPI_Hebdo'],
  rga: ['SOP_Check', 'Incidents', 'Sante_Mortalite', 'Hebdomadaire', 'Config_Cycle', 'Ventes_CNAAS', 'Contacts_Refs'],
  fallou: ['Suivi_Marche', 'Suivi_Aliments', 'Ventes_Betes', 'Ventes_CNAAS']
};
var ROLE_READABLE_SHEETS = {
  fondateur: ['*'],
  gerant: ['Config_Cycle', 'Config_App', 'Fiche_Quotidienne', 'SOP_Check', 'Stock_Nourriture', 'Incidents', 'Pesees', 'Pesees_Suivi', 'Sante_Mortalite', 'Hebdomadaire', 'Ventes_Betes', 'KPI_Mensuels', 'KPI_Hebdo'],
  rga: ['*'],
  fallou: ['Config_Cycle', 'Config_App', 'Pesees', 'Pesees_Suivi', 'Stock_Nourriture', 'Sante_Mortalite', 'Ventes_Betes', 'Suivi_Marche', 'Suivi_Aliments', 'Ventes_CNAAS']
};

function normalizeRole(role) {
  if (role === 'commerciale') return 'fallou';
  return role;
}

function getAllowedSidsForRole(role) {
  var r = normalizeRole(role);
  if (r === 'fondateur') {
    return [process.env.SID_FONDATEUR, process.env.SID_GERANT, process.env.SID_FALLOU].filter(Boolean);
  }
  if (r === 'gerant') {
    return [process.env.SID_GERANT, process.env.SID_FONDATEUR].filter(Boolean);
  }
  if (r === 'rga') {
    return [process.env.SID_RGA, process.env.SID_GERANT, process.env.SID_FONDATEUR].filter(Boolean);
  }
  if (r === 'fallou') {
    return [process.env.SID_FALLOU, process.env.SID_FONDATEUR].filter(Boolean);
  }
  return [];
}

function extractSheetName(range) {
  var s = String(range || '');
  var parts = s.split('!');
  return (parts[0] || '').trim();
}

function canWriteSheet(role, sheet) {
  if (sheet === 'Config_Passwords') return false;
  var writable = ROLE_WRITABLE_SHEETS[role] || [];
  return writable.indexOf('*') >= 0 || writable.indexOf(sheet) >= 0;
}
function canReadSheet(role, sheet, range) {
  if (sheet === 'Config_Passwords') return false;
  var readable = ROLE_READABLE_SHEETS[role] || [];
  if (readable.indexOf('*') < 0 && readable.indexOf(sheet) < 0) return false;
  if (role === 'gerant' && sheet === 'KPI_Mensuels') return range === 'KPI_Mensuels!A4:A50';
  if (role === 'gerant' && sheet === 'KPI_Hebdo') return range === 'KPI_Hebdo!A4:A50';
  if (role === 'fallou' && sheet === 'Ventes_CNAAS') return range === 'Ventes_CNAAS!A4:A500';
  if (role === 'fallou' && sheet === 'Sante_Mortalite') return range === 'Sante_Mortalite!A5:K200';
  if (role === 'gerant' && sheet === 'Ventes_Betes') return range === 'Ventes_Betes!A4:K200';
  return true;
}
function projectReadValues(role, sheet, values) {
  role = normalizeRole(role);
  if (role === 'fallou' && sheet === 'Sante_Mortalite') {
    return (values || []).map(function(row){
      row = row || [];
      return [row[0] || '', row[1] || '', '', '', '', '', row[6] || ''];
    });
  }
  if (role === 'fallou' && sheet === 'Pesees_Suivi') {
    return (values || []).map(function(row){
      row = row || [];
      return [row[0] || '', row[1] || '', row[2] || '', row[3] || '', row[4] || '', '', '', '', row[8] || ''];
    });
  }
  if (role === 'gerant' && sheet === 'Ventes_Betes') {
    return (values || []).map(function(row){
      row = row || [];
      return [row[0] || '', row[1] || ''];
    });
  }
  return values || [];
}
function parseAddSheetRequests(reqs) {
  return (reqs || []).map(function(r) {
    return r && r.addSheet && r.addSheet.properties && r.addSheet.properties.title;
  }).filter(Boolean);
}

function authorizeSheetsAccess(payload, sid, range, action, extra) {
  extra = extra || {};
var DATA_ROW_RULES = {
  Fiche_Quotidienne:{start:4,columns:7},
  SOP_Check:{start:4,columns:8},
  Stock_Nourriture:{start:5,columns:7},
  Incidents:{start:5,columns:7},
  Pesees:{start:4,columns:9},
  Pesees_Suivi:{start:4,columns:9},
  Sante_Mortalite:{start:5,columns:11},
  Hebdomadaire:{start:4,columns:8},
  KPI_Mensuels:{start:4,columns:11},
  KPI_Hebdo:{start:4,columns:10},
  Ventes_Betes:{start:4,columns:11},
  Ventes_CNAAS:{start:4,columns:9},
  Contacts_Refs:{start:4,columns:14},
  Suivi_Marche:{start:4,columns:5},
  Suivi_Aliments:{start:4,columns:3},
  Historique_Cycles:{start:2,columns:29}
};
function isSingleDataRowRange(sheet, range, values) {
  var rule=DATA_ROW_RULES[sheet];
  var escaped=String(sheet||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  var match=String(range||'').match(new RegExp('^'+escaped+'!A(\\d+)(?::([A-Z]+)(\\d+))?$'));
  if(!rule||!match) return false;
  var startRow=Number(match[1]);
  var endRow=match[3]?Number(match[3]):startRow;
  if(startRow<rule.start||endRow!==startRow) return false;
  var rows=Array.isArray(values)&&Array.isArray(values[0])?values:[values];
  if(rows.length!==1||!Array.isArray(rows[0])||!rows[0].length) return false;
  var endColumn=match[2]?columnNumber(match[2]):rows[0].length;
  return endColumn<=rule.columns&&rows[0].length<=rule.columns;
}
function canWriteDataValues(role, sheet, values) {
  var row=Array.isArray(values)&&Array.isArray(values[0])
    ? (values.length===1?values[0]:null)
    : values;
  if (sheet==='Pesees_Suivi') {
    if (!Array.isArray(row)||row.length!==9
      || !/^\d{2}\/\d{2}\/\d{4}$/.test(String(row[0]||''))
      || typeof row[2]!=='string'||!row[2].trim()
      || !isFinite(Number(row[4]))||Number(row[4])<=0
      || (row[7]!==''&&typeof row[7]!=='string')
      || (row[8]!==''&&!/^\d{4}-\d{2}-\d{2}$/.test(String(row[8])))) return false;
    if (row[3]==='RÉELLE') {
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(row[1]||''))
        && (row[5]===''||row[5]===null||row[5]===undefined)
        && (row[6]===''||row[6]===null||row[6]===undefined);
    }
    if (row[3]==='ESTIMÉE') {
      var chestGirth=Number(row[5]),bodyLength=Number(row[6]);
      return (row[1]===''||row[1]===null||row[1]===undefined)
        && isFinite(chestGirth)&&chestGirth>=20&&chestGirth<=400
        && isFinite(bodyLength)&&bodyLength>=20&&bodyLength<=400;
    }
    return false;
  }
  if(role!=='gerant') return true;
  if(!Array.isArray(row)) return false;
  function onlyColumns(columns){
    return row.every(function(value,index){
      return columns.indexOf(index)>=0||value===''||value===null||value===undefined;
    });
  }
  if(sheet==='Hebdomadaire') return row[3]===''||row[3]===null||row[3]===undefined
    ? onlyColumns([0,1,2,4,5,6,7]) : false;
  if(sheet==='KPI_Hebdo') {
    var isYesNoValue=function(value){return value===''||value===null||value==='OUI'||value==='NON';};
    return /^S\d+$/.test(String(row[0]||''))
      && isFinite(Number(row[1]))&&Number(row[1])>=0
      && (row[2]===''||row[2]===null||row[2]===undefined)
      && isYesNoValue(row[5])&&isYesNoValue(row[7])
      && (row[9]===''||row[9]===null||typeof row[9]==='string')
      && onlyColumns([0,1,5,7,9]);
  }
  if(sheet!=='KPI_Mensuels') return true;
  if(sheet==='KPI_Mensuels') {
    if(!/^\d{2}\/\d{2}\/\d{4}$/.test(String(row[0]||''))) return false;
    if(row[1]==='DECES') {
      return Number(row[8])===1&&row[10]==='APPELER FONDATEUR'&&onlyColumns([0,1,8,10]);
    }
    if(row[1]!==''&&row[1]!==null&&row[1]!==undefined) return false;
    if((Number(row[8])===0||Number(row[8])===1)
      && (row[10]===''||row[10]===null||/^Incident G[23]$/.test(String(row[10])))
      && onlyColumns([0,8,10])) return true;
    return Number(row[6])>0&&onlyColumns([0,6]);
  }
  return false;
}
function isPeseesSuiviHeader(role, range, values) {
  if ((role !== 'fondateur' && role !== 'gerant') || range !== 'Pesees_Suivi!A1') return false;
  var row=Array.isArray(values)&&Array.isArray(values[0])
    ? (values.length===1?values[0]:null)
    : values;
  return Array.isArray(row)
    && JSON.stringify(row)===JSON.stringify(['Date','Heure','Bete ID','Type','Poids kg','TP cm','LC cm','Observation','Cycle debut']);
}
function canWriteBatchRange(role, sid, sheet, range, values) {
  if(role==='fondateur') return true;
  if(role==='rga'&&String(sid)===String(process.env.SID_FONDATEUR)) {
    if(sheet==='Config_Cycle'&&range==='Config_Cycle!A1') return true;
    if(sheet==='SOP_Protocol'&&['SOP_Protocol!A1','SOP_Protocol!A3','SOP_Protocol!A5'].indexOf(range)>=0) return true;
    if(sheet==='Contacts_Refs'&&['Contacts_Refs!A1','Contacts_Refs!A3'].indexOf(range)>=0) return true;
  }
  if(role==='fallou'&&sheet==='Ventes_CNAAS'&&['Ventes_CNAAS!A1','Ventes_CNAAS!A3'].indexOf(range)>=0) return true;
  return isSingleDataRowRange(sheet,range,values)&&canWriteDataValues(role,sheet,values);
}
  var role = normalizeRole(payload && payload.role);
  if (!role) return { ok: false, err: 'Session sans rôle' };

  var allowedSids = getAllowedSidsForRole(role);
  if (allowedSids.indexOf(String(sid)) === -1) {
    return { ok: false, err: 'SID non autorisé pour ce rôle' };
  }

  if (action === 'readCommercialHistory') {
    var historySheet=extractSheetName(range);
    var permittedHistory=(historySheet==='Ventes_Betes'&&range==='Ventes_Betes!A4:K'
      && ['fondateur','rga','gerant','fallou'].indexOf(role)>=0)
      || (historySheet==='Suivi_Aliments'&&range==='Suivi_Aliments!A4:C'
        && ['fondateur','rga','fallou'].indexOf(role)>=0);
    return String(sid)===String(process.env.SID_FONDATEUR)&&permittedHistory
      ? {ok:true} : {ok:false,err:'Lecture combinée commerciale non autorisée'};
  }

  if (action === 'readRgaContact') {
    return ['gerant','fondateur'].indexOf(role) >= 0 && String(sid) === String(process.env.SID_FONDATEUR)
      && range === 'Contacts_Refs!A4:N500'
      ? {ok:true} : {ok:false,err:'Accès au contact RGA non autorisé'};
  }

  if (action === 'appendParcoursJournal') {
    var entry = extra.values;
    var cycleParts = Array.isArray(entry) && typeof entry[1] === 'string'
      ? /^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(entry[1]) : null;
    function validJournalDay(value) {
      var text = String(value || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
      if (Number(text.slice(0,4)) < 100) return false;
      var date = new Date(text + 'T00:00:00Z');
      return isFinite(date.getTime()) && date.toISOString().slice(0,10) === text;
    }
    if (['gerant','fondateur'].indexOf(role) < 0 || String(sid) !== String(process.env.SID_FONDATEUR)
      || range !== 'Parcours_Gerant!A:E' || !Array.isArray(entry) || entry.length !== 5
      || typeof entry[0] !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(entry[0])
      || !cycleParts || !validJournalDay(cycleParts[1]) || !validJournalDay(entry[2])
      || String(entry[2]) < cycleParts[1]
      || ['brouillon','termine','incertain'].indexOf(entry[3]) === -1
      || typeof entry[4] !== 'string' || entry[4].length > 12000) {
      return {ok:false,err:'Événement de parcours invalide ou non autorisé'};
    }
    try {
      var payloadData = JSON.parse(entry[4]);
      if (!payloadData || typeof payloadData !== 'object' || Array.isArray(payloadData)) throw new Error('Invalid payload');
      if (entry[3] === 'termine' && payloadData.reward) {
        var reward=payloadData.reward;
        var expectedPoints=reward.status==='complete'?4:reward.status==='complete_late'?2:null;
        if (!payloadData.answers || typeof payloadData.answers !== 'object' || Array.isArray(payloadData.answers)
          || expectedPoints===null || reward.points!==expectedPoints
          || (reward.cycleTotal!==undefined&&(!Number.isSafeInteger(reward.cycleTotal)||reward.cycleTotal<0))
          || (reward.scoreExemptRanges!==undefined&&(!Array.isArray(reward.scoreExemptRanges)||reward.scoreExemptRanges.length>3660))) throw new Error('Invalid reward');
      }
      if (entry[3] === 'incertain' && (!payloadData.answers || typeof payloadData.answers !== 'object' || Array.isArray(payloadData.answers)
        || typeof payloadData.unknownQuestion !== 'string' || !/^[a-zA-Z_]{1,80}$/.test(payloadData.unknownQuestion)
        || (['weighing','protocol'].indexOf(payloadData.unknownQuestion)>=0 && (typeof payloadData.unknownAnimal!=='string' || !payloadData.unknownAnimal.trim() || payloadData.unknownAnimal.length>128))
        || (payloadData.unknownQuestion==='protocol' && (typeof payloadData.unknownAct!=='string' || !payloadData.unknownAct.trim() || payloadData.unknownAct.length>128)))) throw new Error('Invalid unknown question');
    } catch (error) {
      return {ok:false,err:'Données de parcours invalides'};
    }
    return {ok:true};
  }

  if (action === 'updateObjectives') {
    if (['fondateur', 'rga'].indexOf(role) === -1 || String(sid) !== String(process.env.SID_FONDATEUR)) {
      return { ok:false, err:'Mise à jour des objectifs non autorisée pour ce rôle ou ce classeur' };
    }
    var objectiveKeys = [
      'gmqCible', 'gmqWarn', 'poidsCible', 'poidsVenteMin', 'tauxMortMax',
      'coutRevientMax', 'margeParBeteMin', 'alerteSeuilTreso', 'prixAlim',
      'objectifPrix',       '_mktUpdated', 'sopProtocol', 'sopResetAt'
    ];
    var objectiveUpdates = extra.updates;
    if (!objectiveUpdates || typeof objectiveUpdates !== 'object' || Array.isArray(objectiveUpdates)) {
      return { ok:false, err:'Objectifs à synchroniser invalides' };
    }
    var requestedKeys = Object.keys(objectiveUpdates);
    if (!requestedKeys.length || requestedKeys.some(function(key) { return objectiveKeys.indexOf(key) === -1; })) {
      return { ok:false, err:'Clé de configuration non autorisée' };
    }
    if (JSON.stringify(objectiveUpdates).length > 45000) {
      return { ok:false, err:'Configuration des objectifs trop volumineuse' };
    }
    return { ok:true };
  }

  if (action === 'ensureHistoryGrid') {
    if (role !== 'fondateur'
      || String(sid) !== String(process.env.SID_FONDATEUR)
      || range !== 'Historique_Cycles!A1:AC2') {
      return { ok:false, err:'Extension de la grille Historique_Cycles non autorisée' };
    }
    return { ok:true };
  }

  if (action === 'batchUpdateSpreadsheet') {
    if (!Array.isArray(extra.requests) || !extra.requests.length || extra.requests.some(function(request){
      if (!request || Object.keys(request).length !== 1 || !request.addSheet) return true;
      var addSheet = request.addSheet;
      if (Object.keys(addSheet).length !== 1 || !addSheet.properties) return true;
      var properties = addSheet.properties;
      return Object.keys(properties).length !== 1 || !properties.title || typeof properties.title !== 'string';
    })) return {ok:false,err:'Seule la création explicite d’onglets est autorisée'};
    var addTitles = parseAddSheetRequests(extra.requests);
    if (!addTitles.length) return { ok: false, err: 'batchUpdate non autorisé' };
    for (var i = 0; i < addTitles.length; i++) {
      var t = addTitles[i];
      if (KNOWN_SHEETS.indexOf(t) === -1) return { ok: false, err: 'Feuille non autorisée' };
      var rgaProtocolCreation = role === 'rga'
        && String(sid) === String(process.env.SID_FONDATEUR)
        && addTitles.length === 1
        && Array.isArray(extra.requests)
        && extra.requests.length === 1
        && t === 'SOP_Protocol';
      if (!canWriteSheet(role, t) && !rgaProtocolCreation) return { ok: false, err: 'Écriture non autorisée pour ce rôle' };
    }
    return { ok: true };
  }

  if (action === 'batchUpdateValues') {
    var arr = extra.data || [];
    if (!arr.length) return { ok: false, err: 'Données batch manquantes' };
    for (var j = 0; j < arr.length; j++) {
      var rg = arr[j] && arr[j].range;
      var sh = extractSheetName(rg);
      if (!sh || KNOWN_SHEETS.indexOf(sh) === -1) return { ok: false, err: 'Feuille non autorisée' };
      if (sh==='Ventes_Betes'||sh==='Suivi_Aliments') return {ok:false,err:'Historique commercial protégé : ajout uniquement dans Commercial'};
      if (sh === 'Parcours_Gerant') return { ok:false,err:'Journal du parcours en lecture seule' };
      var rgaProtocolRange = role === 'rga'
        && String(sid) === String(process.env.SID_FONDATEUR)
        && sh === 'SOP_Protocol'
        && ['SOP_Protocol!A1', 'SOP_Protocol!A3', 'SOP_Protocol!A5'].indexOf(rg) >= 0;
      if (!canWriteSheet(role, sh) && !rgaProtocolRange) return { ok: false, err: 'Écriture non autorisée pour ce rôle' };
      if (!canWriteBatchRange(role,String(sid),sh,rg,arr[j].values)) return {ok:false,err:'Plage batch non autorisée pour ce rôle'};
    }
    return { ok: true };
  }

  var sheet = extractSheetName(range);
  if (!sheet || KNOWN_SHEETS.indexOf(sheet) === -1) {
    return { ok: false, err: 'Feuille non autorisée' };
  }

  if ((sheet==='Ventes_Betes'||sheet==='Suivi_Aliments')&&action!=='read') {
    var commercialRange=sheet==='Ventes_Betes'?'Ventes_Betes!A4:K':'Suivi_Aliments!A4:C';
    var width=sheet==='Ventes_Betes'?11:3;
    return action==='append'&&String(sid)===String(process.env.SID_FALLOU)
      && ['fondateur','fallou'].indexOf(role)>=0&&range===commercialRange
      && Array.isArray(extra.values)&&extra.values.length===width&&!extra.values.some(Array.isArray)
      ? {ok:true} : {ok:false,err:'Historique commercial protégé : ajout uniquement dans Commercial'};
  }

  if (sheet === 'Parcours_Gerant') {
    return action === 'read' && ['fondateur','gerant','rga'].indexOf(role) >= 0
      && String(sid) === String(process.env.SID_FONDATEUR) && range === 'Parcours_Gerant!A1:E50000'
      ? {ok:true} : {ok:false,err:'Accès au journal du parcours non autorisé'};
  }

  if (action === 'read' && !canReadSheet(role, sheet, range)) {
    return {ok:false,err:'Lecture non autorisée pour ce rôle ou cette plage'};
  }

  if (action === 'clear') {
    var allowedRgaProtocolClear = role === 'rga'
      && String(sid) === String(process.env.SID_FONDATEUR)
      && range === 'SOP_Protocol!A5:G55';
    if (role !== 'fondateur' && !allowedRgaProtocolClear) {
      return {ok:false,err:'Effacement non autorisé pour ce rôle'};
    }
  }

  if ((action === 'append' || action === 'write')
    && !isPeseesSuiviHeader(role,range,extra.values)
    && (!isSingleDataRowRange(sheet,range,extra.values)||!canWriteDataValues(role,sheet,extra.values))) {
    return {ok:false,err:'Écriture limitée à une ligne de données autorisée'};
  }

  if (action === 'append' || action === 'write' || action === 'clear') {
    var rgaProtocolClear = action === 'clear'
      && role === 'rga'
      && String(sid) === String(process.env.SID_FONDATEUR)
      && range === 'SOP_Protocol!A5:G55';
    if (!canWriteSheet(role, sheet) && !rgaProtocolClear) return { ok: false, err: 'Écriture non autorisée pour ce rôle' };
  }

  return { ok: true };
}
