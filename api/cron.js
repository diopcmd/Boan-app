// api/cron.js - Protected cron entrypoint for scheduled jobs

import { createSign } from 'node:crypto';
import { isAuthorizedCronCall } from './_security.js';
import projectionModule from './parcours-projection.cjs';
import {
  isSendGridConfigured,
  resolveNotificationRecipients,
  sendSendGridMail
} from './_notify.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, X-Cron-Secret');
    return res.status(200).end();
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!isAuthorizedCronCall(req)) {
    return res.status(401).json({ error: 'Unauthorized cron call' });
  }

  try {
    var jobResult = await runCnaasReminderJob();
    if (!jobResult || jobResult.ok !== true) {
      return res.status(500).json({
        ok: false,
        error: 'Cron failure',
        job: jobResult
      });
    }
    return res.status(200).json({
      ok: true,
      message: 'Cron executed',
      at: new Date().toISOString(),
      job: jobResult
    });
  } catch (e) {
    console.error('[cron] rappel CNAAS impossible', e && e.message || 'Erreur inconnue');
    return res.status(500).json({
      ok: false,
      error: 'Cron failure'
    });
  }
}


async function runCnaasReminderJob() {
  var sid = String(process.env.SID_FONDATEUR || '');
  if (!sid) {
    return { ok: true, skipped: true, reason: 'sid_fondateur_missing' };
  }

  var token = await getGoogleToken();
  if (!token) {
    return { ok: false, reason: 'google_token_unavailable' };
  }

  var lastRow = await readCnaasRowCount(sid, token);
  var rows = lastRow >= 4 ? await readSheetRows(sid, 'Ventes_CNAAS!A4:I' + lastRow, token) : [];
  if (await readCnaasRowCount(sid, token) !== lastRow) throw new Error('Dimensions CNAAS modifiées pendant la lecture');
  var missingIds = [];
  var allTasks = rows.map(function(row, idx) {
    var task = rowToTask(row, idx + 4);
    if (!task.id && row.some(function(cell) {
      return cell !== null && cell !== undefined && String(cell).trim() !== '';
    })) missingIds.push(task);
    return task;
  }).filter(function(t) {
    return !!t.id;
  });

  var pending = allTasks.filter(function(t) {
    return String(t.status || 'PENDING').toUpperCase() !== 'DONE';
  });

  var overdue = pending.filter(function(t) {
    return t.ageHours !== null && t.ageHours >= 24;
  });
  var invalidDates = pending.filter(function(t) {
    return t.ageHours === null;
  });
  var futureDates = pending.filter(function(t) {
    return t.ageHours !== null && t.ageHours < 0;
  });
  var outOfCycleDates = pending.filter(function(t) {
    var cycleStart = parseBoanDate(t.cycleDebut);
    var saleDate = parseBoanDate(t.dateVente);
    return cycleStart && saleDate && saleDate.getTime() < cycleStart.getTime();
  });
  var invalidCycleDates = pending.filter(function(t) {
    return !parseBoanDate(t.cycleDebut);
  });
  var hasCalendarAnomalies = futureDates.length || outOfCycleDates.length || invalidCycleDates.length;

  if (!overdue.length && !invalidDates.length && !futureDates.length
    && !outOfCycleDates.length && !invalidCycleDates.length && !missingIds.length) {
    return {
      ok: true,
      sent: false,
      pendingCount: pending.length,
      overdueCount: 0,
      invalidCycleDateCount: 0
    };
  }

  var recipients = resolveNotificationRecipients();
  if (!recipients.length) {
    if (invalidDates.length || hasCalendarAnomalies || missingIds.length) return {
      ok: false, sent: false,
      reason: invalidDates.length && !hasCalendarAnomalies
        ? 'invalid_dates_no_recipients'
        : hasCalendarAnomalies
          ? 'date_anomalies_no_recipients' : 'missing_ids_no_recipients',
      pendingCount: pending.length, overdueCount: overdue.length,
      invalidDateCount: invalidDates.length, futureDateCount: futureDates.length,
      outOfCycleDateCount: outOfCycleDates.length, invalidCycleDateCount: invalidCycleDates.length,
      missingIdCount: missingIds.length
    };
    return {
      ok: true,
      sent: false,
      simulated: true,
      reason: 'no_recipients',
      pendingCount: pending.length,
      overdueCount: overdue.length
    };
  }

  if (!isSendGridConfigured()) {
    if (invalidDates.length || hasCalendarAnomalies || missingIds.length) return {
      ok: false, sent: false,
      reason: invalidDates.length && !hasCalendarAnomalies
        ? 'invalid_dates_sendgrid_not_configured'
        : hasCalendarAnomalies
          ? 'date_anomalies_sendgrid_not_configured' : 'missing_ids_sendgrid_not_configured',
      pendingCount: pending.length, overdueCount: overdue.length,
      invalidDateCount: invalidDates.length, futureDateCount: futureDates.length,
      outOfCycleDateCount: outOfCycleDates.length, invalidCycleDateCount: invalidCycleDates.length,
      missingIdCount: missingIds.length
    };
    return {
      ok: true,
      sent: false,
      simulated: true,
      reason: 'sendgrid_not_configured',
      pendingCount: pending.length,
      overdueCount: overdue.length,
      recipients: recipients.length
    };
  }

  var built = buildOverdueDigest(overdue, pending.length, invalidDates, missingIds, futureDates, outOfCycleDates, invalidCycleDates);
  var sent = await sendSendGridMail({
    to: recipients,
    subject: built.subject,
    text: built.text,
    html: built.html
  });

  if (!sent.ok) {
    return {
      ok: false,
      sent: false,
      reason: sent.error || sent.reason || 'sendgrid_error',
      pendingCount: pending.length,
      overdueCount: overdue.length,
      invalidDateCount: invalidDates.length,
      futureDateCount: futureDates.length,
      outOfCycleDateCount: outOfCycleDates.length,
      invalidCycleDateCount: invalidCycleDates.length,
      missingIdCount: missingIds.length
    };
  }

  return {
    ok: true,
    sent: true,
    pendingCount: pending.length,
    overdueCount: overdue.length,
    invalidDateCount: invalidDates.length,
    missingIdCount: missingIds.length,
    futureDateCount: futureDates.length,
    outOfCycleDateCount: outOfCycleDates.length,
    invalidCycleDateCount: invalidCycleDates.length,
    warning: invalidDates.length ? 'invalid_pending_dates'
      : futureDates.length ? 'future_pending_dates'
      : outOfCycleDates.length ? 'out_of_cycle_pending_dates'
      : invalidCycleDates.length ? 'invalid_cycle_dates'
      : missingIds.length ? 'missing_task_ids' : undefined,
    warnings: (invalidDates.length ? ['invalid_pending_dates'] : [])
      .concat(futureDates.length ? ['future_pending_dates'] : [])
      .concat(outOfCycleDates.length ? ['out_of_cycle_pending_dates'] : [])
      .concat(invalidCycleDates.length ? ['invalid_cycle_dates'] : [])
      .concat(missingIds.length ? ['missing_task_ids'] : []),
    recipients: recipients.length,
    providerStatus: sent.providerStatus || 202
  };
}

function rowToTask(row, rowIndex) {
  row = row || [];
  var dateVente = String(row[0] || '');
  var dt = parseBoanDate(dateVente);
  var ageHours = dt ? Math.floor((Date.now() - dt.getTime()) / 3600000) : null;
  return {
    rowIndex: rowIndex,
    dateVente: dateVente,
    id: String(row[1] === null || row[1] === undefined ? '' : row[1]).trim(),
    race: String(row[2] || ''),
    acheteur: String(row[3] || ''),
    total: Number(row[4] || 0) || 0,
    status: String(row[5] || 'PENDING'),
    cnaasCalledAt: String(row[6] || ''),
    cnaasAgent: String(row[7] || ''),
    cycleDebut: String(row[8] || ''),
    ageHours: ageHours
  };
}

function parseBoanDate(value) {
  var day = projectionModule.normalizeSheetDay(value);
  return day ? new Date(day + 'T00:00:00Z') : null;
}

function buildOverdueDigest(overdue, pendingCount, invalidDates, missingIds, futureDates, outOfCycleDates, invalidCycleDates) {
  var list = overdue.slice(0, 25);
  var invalidList = invalidDates.slice(0, 25);
  var missingIdList = missingIds.slice(0, 25);
  var textLines = [
    '[BOAN] Rappel CNAAS',
    'Ventes CNAAS en retard (>=24h): ' + overdue.length,
    'Total ventes CNAAS en attente: ' + pendingCount,
    'Âge calculé depuis minuit UTC à la date de vente, pas depuis l’heure réelle.',
    ''
  ];
  var htmlRows = [];

  list.forEach(function(t) {
    var totalText = Number(t.total || 0).toLocaleString('fr-FR');
    textLines.push('- ' + t.id + ' | ' + t.dateVente + ' | ' + t.acheteur + ' | ' + totalText + ' FCFA | ' + t.ageHours + 'h');
    htmlRows.push(
      '<tr>' +
      '<td style="padding:6px;border:1px solid #dcdcdc">' + esc(t.id) + '</td>' +
      '<td style="padding:6px;border:1px solid #dcdcdc">' + esc(t.dateVente) + '</td>' +
      '<td style="padding:6px;border:1px solid #dcdcdc">' + esc(t.acheteur) + '</td>' +
      '<td style="padding:6px;border:1px solid #dcdcdc;text-align:right">' + esc(totalText) + ' FCFA</td>' +
      '<td style="padding:6px;border:1px solid #dcdcdc;text-align:right">' + esc(String(t.ageHours)) + 'h</td>' +
      '</tr>'
    );
  });

  if (overdue.length > list.length) {
    textLines.push('... +' + (overdue.length - list.length) + ' vente(s) en retard à consulter dans Ventes_CNAAS');
  }
  var invalidRows = [];
  if (invalidDates.length) {
    textLines.push('', 'Dates de vente à vérifier (retard inconnu) : ' + invalidDates.length);
    invalidList.forEach(function(t) {
      textLines.push('- Ligne ' + t.rowIndex + ' | ' + t.id + ' | ' + (t.dateVente || '(date absente)'));
      invalidRows.push('<li>Ligne ' + esc(String(t.rowIndex)) + ' — ' + esc(t.id)
        + ' — ' + esc(t.dateVente || '(date absente)') + '</li>');
    });
    if (invalidDates.length > invalidList.length) {
      textLines.push('... +' + (invalidDates.length - invalidList.length) + ' autres éléments');
      invalidRows.push('<li>... +' + esc(String(invalidDates.length - invalidList.length)) + ' autres éléments</li>');
    }
  }
  var dateAnomalyRows = [];
  var dateAnomalies = mergeTasksByRow(futureDates, outOfCycleDates);
  if (dateAnomalies.length) {
    textLines.push('', 'Dates futures ou hors cycle à vérifier : ' + dateAnomalies.length);
    dateAnomalies.slice(0, 25).forEach(function(t) {
      var reasons = [];
      if (futureDates.indexOf(t) >= 0) reasons.push('future');
      if (outOfCycleDates.indexOf(t) >= 0) reasons.push('hors cycle');
      var reason = reasons.join(', ');
      textLines.push('- Ligne ' + t.rowIndex + ' | ' + t.id + ' | ' + t.dateVente + ' | ' + reason);
      dateAnomalyRows.push('<li>Ligne ' + esc(String(t.rowIndex)) + ' — ' + esc(t.id)
        + ' — ' + esc(t.dateVente) + ' — ' + esc(reason) + '</li>');
    });
    if (dateAnomalies.length > 25) {
      textLines.push('... +' + (dateAnomalies.length - 25) + ' autres éléments');
      dateAnomalyRows.push('<li>... +' + esc(String(dateAnomalies.length - 25)) + ' autres éléments</li>');
    }
  }
  var missingIdRows = [];
  if (missingIds.length) {
    textLines.push('', 'Lignes CNAAS à vérifier (identifiant absent) : ' + missingIds.length);
    missingIdList.forEach(function(t) {
      textLines.push('- Ligne ' + t.rowIndex);
      missingIdRows.push('<li>Ligne ' + esc(String(t.rowIndex)) + '</li>');
    });
    if (missingIds.length > missingIdList.length) {
      textLines.push('... +' + (missingIds.length - missingIdList.length) + ' autres lignes');
      missingIdRows.push('<li>... +' + esc(String(missingIds.length - missingIdList.length)) + ' autres lignes</li>');
    }
  }
  var invalidCycleRows = [];
  if (invalidCycleDates.length) {
    textLines.push('', 'Dates de début de cycle à vérifier : ' + invalidCycleDates.length);
    invalidCycleDates.slice(0, 25).forEach(function(t) {
      textLines.push('- Ligne ' + t.rowIndex + ' | ' + t.id + ' | ' + (t.cycleDebut || '(date absente)'));
      invalidCycleRows.push('<li>Ligne ' + esc(String(t.rowIndex)) + ' — ' + esc(t.id)
        + ' — ' + esc(t.cycleDebut || '(date absente)') + '</li>');
    });
    if (invalidCycleDates.length > 25) {
      textLines.push('... +' + (invalidCycleDates.length - 25) + ' autres éléments');
      invalidCycleRows.push('<li>... +' + esc(String(invalidCycleDates.length - 25)) + ' autres éléments</li>');
    }
  }

  var subject = '[BOAN] CNAAS - ' + overdue.length + ' vente(s) en retard'
    + (invalidDates.length ? ' - ' + invalidDates.length + ' date(s) à vérifier' : '')
    + (dateAnomalies.length ? ' - ' + dateAnomalies.length + ' date(s) hors calendrier' : '')
    + (invalidCycleDates.length ? ' - ' + invalidCycleDates.length + ' cycle(s) à vérifier' : '')
    + (missingIds.length ? ' - ' + missingIds.length + ' ligne(s) sans identifiant' : '');
  var text = textLines.join('\n');
  var html = [
    '<h3>[BOAN] Rappel CNAAS</h3>',
    '<p><strong>Ventes CNAAS en retard (>=24h):</strong> ' + esc(String(overdue.length)) + '</p>',
    '<p><strong>Total ventes en attente:</strong> ' + esc(String(pendingCount)) + '</p>',
    '<p>Âge calculé depuis minuit UTC à la date de vente, pas depuis l’heure réelle.</p>',
    '<table style="border-collapse:collapse;width:100%;max-width:760px">',
    '<thead><tr>',
    '<th style="padding:6px;border:1px solid #dcdcdc;text-align:left">ID</th>',
    '<th style="padding:6px;border:1px solid #dcdcdc;text-align:left">Date vente</th>',
    '<th style="padding:6px;border:1px solid #dcdcdc;text-align:left">Acheteur</th>',
    '<th style="padding:6px;border:1px solid #dcdcdc;text-align:right">Montant</th>',
    '<th style="padding:6px;border:1px solid #dcdcdc;text-align:right">Retard</th>',
    '</tr></thead>',
    '<tbody>' + htmlRows.join('') + '</tbody>',
    '</table>',
    overdue.length > list.length
      ? '<p>+' + esc(String(overdue.length - list.length)) + ' vente(s) en retard à consulter dans Ventes_CNAAS.</p>'
      : '',
    invalidDates.length
      ? '<p><strong>Dates de vente à vérifier (retard inconnu) : ' + esc(String(invalidDates.length)) + '</strong></p><ul>'
        + invalidRows.join('') + '</ul>'
      : '',
    missingIds.length
      ? '<p><strong>Lignes CNAAS à vérifier (identifiant absent) : ' + esc(String(missingIds.length)) + '</strong></p><ul>'
        + missingIdRows.join('') + '</ul>'
      : '',
    dateAnomalies.length
      ? '<p><strong>Dates futures ou hors cycle à vérifier : ' + esc(String(dateAnomalies.length)) + '</strong></p><ul>'
        + dateAnomalyRows.join('') + '</ul>'
      : '',
    invalidCycleDates.length
      ? '<p><strong>Dates de début de cycle à vérifier : ' + esc(String(invalidCycleDates.length)) + '</strong></p><ul>'
        + invalidCycleRows.join('') + '</ul>'
      : ''
  ].join('');

  return { subject: subject, text: text, html: html };
}

function mergeTasksByRow() {
  var byRow = new Map();
  Array.prototype.slice.call(arguments).forEach(function(list) {
    (list || []).forEach(function(task) {
      if (!byRow.has(task.rowIndex)) byRow.set(task.rowIndex, task);
    });
  });
  return Array.from(byRow.values());
}

async function readSheetRows(sid, range, token) {
  var parts = String(range || '').split('!');
  var bounds = /^Ventes_CNAAS!A4:I([1-9]\d*)$/.exec(String(range || ''));
  if (!bounds || !Number.isSafeInteger(Number(bounds[1])) || Number(bounds[1]) < 4) throw new Error('Plage CNAAS invalide');
  var enc = encodeURIComponent(parts[0]) + (parts[1] ? '!' + parts[1] : '');
  var url = 'https://sheets.googleapis.com/v4/spreadsheets/' + sid
    + '/values/' + enc
    + '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING';
  var response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token }
  });
  var data = await response.json();
  if (!response.ok || !data || data.error || typeof data.range !== 'string'
    || data.range.replace(/^'([^']+)'!/,'$1!') !== range
    || (data.values !== undefined && (!Array.isArray(data.values) || data.values.length > Number(bounds[1]) - 3 || data.values.some(function(row) {
      return !Array.isArray(row) || row.length > 9 || row.some(function(cell) {
        return cell !== null && ['string','number','boolean'].indexOf(typeof cell) < 0;
      });
    })))) {
    throw new Error(data && data.error && data.error.message || 'Sheets read error');
  }
  return data.values || [];
}

async function readCnaasRowCount(sid, token) {
  var url = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sid)
    + '?fields=sheets(properties(title,gridProperties(rowCount,columnCount)))';
  var response = await fetch(url, {headers:{Authorization:'Bearer ' + token}});
  var data = await response.json();
  if (!response.ok || !data || data.error || !Array.isArray(data.sheets)) throw new Error('Métadonnées Sheets illisibles');
  var sheets = data.sheets.filter(function(sheet) {
    return sheet && sheet.properties && sheet.properties.title === 'Ventes_CNAAS';
  });
  var grid = sheets.length === 1 && sheets[0].properties.gridProperties;
  if (!grid || !Number.isSafeInteger(grid.rowCount) || grid.rowCount < 1
    || !Number.isSafeInteger(grid.columnCount) || grid.columnCount < 9) throw new Error('Dimensions Ventes_CNAAS illisibles');
  return grid.rowCount;
}

var _tokenCache = { token: null, exp: 0 };
async function getGoogleToken() {
  if (_tokenCache.token && Date.now() < _tokenCache.exp - 60000) return _tokenCache.token;

  var pk = process.env.SA_PRIVATE_KEY;
  var clientEmail = process.env.SA_CLIENT_EMAIL;
  if (!pk || !clientEmail) return null;

  var privateKey = pk.replace(/\\n/g, '\n');
  var now = Math.floor(Date.now() / 1000);
  var header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  var payload = b64u(JSON.stringify({
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now
  }));

  var sign = createSign('RSA-SHA256');
  sign.update(header + '.' + payload);
  var sig = sign.sign(privateKey, 'base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');

  var jwt = header + '.' + payload + '.' + sig;
  var response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=' + jwt
  });
  var data = await response.json();
  if (!data.access_token) return null;

  _tokenCache = {
    token: data.access_token,
    exp: Date.now() + ((data.expires_in || 3600) * 1000)
  };
  return _tokenCache.token;
}

function b64u(str) {
  return Buffer.from(String(str))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
