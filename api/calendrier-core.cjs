'use strict';

const CATEGORIES = Object.freeze({
  'Réunion': '#2b7cd3',
  'Formation': '#8a5cc2',
  'Client': '#d9822b',
  'Interne': '#2f9e6e'
});
const ROLES = ['fondateur', 'gerant', 'rga', 'fallou'];
const ATTENDEE_ROLES = ['fondateur', 'gerant', 'rga', 'fallou', 'cnaas', 'veto', 'autre'];
const RESPONDENT_ROLES = ['fondateur', 'gerant', 'rga', 'fallou'];
const RECURRENCES = ['', 'weekly', 'weekly-2', 'weekly-3', 'monthly'];
const HEADERS = [
  'ID', 'Type', 'ID série', 'Date occurrence d’origine', 'Titre', 'Date',
  'Début', 'Fin', 'Catégorie', 'Répétition', 'Annulé', 'Rôle créateur',
  'Modifié le', 'Version', 'Supprimé', 'Participants', 'Réponses', 'Lien Google Meet',
  'Rôles concernés'
];

function utcDate(year, month, day) {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parts = value.split('-').map(Number);
  const date = utcDate(parts[0], parts[1] - 1, parts[2]);
  return date.getUTCFullYear() === parts[0]
    && date.getUTCMonth() === parts[1] - 1
    && date.getUTCDate() === parts[2];
}

function isTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function normalizeRole(role) {
  return role === 'commerciale' ? 'fallou' : role;
}

function normalizeAttendees(value) {
  if (!Array.isArray(value) || value.length > ATTENDEE_ROLES.length) return null;
  const selected = new Set();
  for (const candidate of value) {
    const role = typeof candidate === 'string' ? normalizeRole(candidate) : '';
    if (ATTENDEE_ROLES.indexOf(role) < 0 || selected.has(role)) return null;
    selected.add(role);
  }
  return ATTENDEE_ROLES.filter(function(role) { return selected.has(role); });
}

function normalizeConcernedRoles(value) {
  if (!Array.isArray(value) || value.length > ROLES.length) return null;
  const selected = new Set();
  for (const candidate of value) {
    const role = typeof candidate === 'string' ? normalizeRole(candidate) : '';
    if (ROLES.indexOf(role) < 0 || selected.has(role)) return null;
    selected.add(role);
  }
  return ROLES.filter(function(role) { return selected.has(role); });
}

function validateMeetUrl(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: '' };
  if (typeof value !== 'string' || value.length > 300) {
    return { ok: false, error: 'Le lien Meet doit être une URL valide de 300 caractères maximum.' };
  }
  const input = value.trim();
  if (!input) return { ok: true, value: '' };
  let url;
  try { url = new URL(input); }
  catch (error) { return { ok: false, error: 'Le lien doit être une URL Google Meet valide.' }; }
  if (url.protocol !== 'https:' || url.hostname !== 'meet.google.com' || url.port
    || url.username || url.password || url.pathname === '/') {
    return { ok: false, error: 'Le lien doit provenir de meet.google.com en HTTPS.' };
  }
  return { ok: true, value: url.toString() };
}

function readJsonCell(value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  try { return JSON.parse(String(value)); }
  catch (error) { throw new Error('Champ ' + label + ' invalide dans la feuille Calendrier.'); }
}

function normalizeResponses(value, attendees) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  const keys = Object.keys(value);
  for (const key of keys) {
    const role = normalizeRole(key);
    if (RESPONDENT_ROLES.indexOf(role) < 0 || attendees.indexOf(role) < 0
      || Object.prototype.hasOwnProperty.call(result, role)
      || ['confirmed', 'tentative', 'unavailable'].indexOf(value[key]) < 0) return null;
    result[role] = value[key];
  }
  return result;
}

function validateEvent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Événement invalide' };
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > 120 || /[\u0000-\u001f]/.test(title)) {
    return { ok: false, error: 'Le titre est requis et doit contenir au plus 120 caractères' };
  }
  if (!isDate(input.date)) return { ok: false, error: 'Date invalide' };
  if (!isTime(input.start) || !isTime(input.end)
    || (input.end !== '00:00' && input.end <= input.start)) {
    return { ok: false, error: 'La fin doit être après le début, au plus tard à minuit' };
  }
  if (!Object.prototype.hasOwnProperty.call(CATEGORIES, input.category)) {
    return { ok: false, error: 'Catégorie invalide' };
  }
  if (RECURRENCES.indexOf(input.recurrence) < 0) {
    return { ok: false, error: 'Répétition invalide' };
  }
  const attendees = normalizeAttendees(input.attendees === undefined ? [] : input.attendees);
  if (!attendees) return { ok: false, error: 'La liste des participants est invalide.' };
  const concernedRoles = normalizeConcernedRoles(input.concernedRoles === undefined ? [] : input.concernedRoles);
  if (!concernedRoles) return { ok: false, error: 'La liste des rôles concernés est invalide.' };
  const meetUrl = validateMeetUrl(input.meetUrl);
  if (!meetUrl.ok) return { ok: false, error: meetUrl.error };
  return {
    ok: true,
    event: {
      title: title,
      date: input.date,
      start: input.start,
      end: input.end,
      category: input.category,
      recurrence: input.recurrence,
      attendees: attendees,
      concernedRoles: concernedRoles,
      meetUrl: meetUrl.value
    }
  };
}

function canAct(role, creatorRole, action) {
  role = normalizeRole(role);
  creatorRole = normalizeRole(creatorRole);
  if (ROLES.indexOf(role) < 0) return false;
  if (role === 'fondateur') return true;
  if (role === 'gerant') return false;
  if (role === creatorRole) return ['update', 'cancel', 'delete'].indexOf(action) >= 0;
  return false;
}

function isVisibleToRole(event, role) {
  role = normalizeRole(role);
  if (!event || ROLES.indexOf(role) < 0) return false;
  const invited = Array.isArray(event.attendees) && event.attendees.indexOf(role) >= 0;
  if (role === 'gerant') return invited;
  return normalizeRole(event.creatorRole) === role || invited
    || (Array.isArray(event.concernedRoles) && event.concernedRoles.indexOf(role) >= 0);
}

function rowToRecord(row) {
  if (!Array.isArray(row) || !row[0]) return null;
  const attendees = normalizeAttendees(readJsonCell(row[15], [], 'participants'));
  if (!attendees) throw new Error('Liste des participants invalide dans la feuille Calendrier.');
  const responses = normalizeResponses(readJsonCell(row[16], {}, 'réponses'), attendees);
  if (!responses) throw new Error('Réponses des participants invalides dans la feuille Calendrier.');
  const meetUrl = validateMeetUrl(row[17] || '');
  if (!meetUrl.ok) throw new Error(meetUrl.error);
  const concernedRoles = normalizeConcernedRoles(readJsonCell(row[18], ROLES, 'rôles concernés'));
  if (!concernedRoles) throw new Error('Liste des rôles concernés invalide dans la feuille Calendrier.');
  return {
    id: String(row[0]),
    kind: String(row[1] || ''),
    seriesId: String(row[2] || ''),
    occurrenceDate: String(row[3] || ''),
    title: String(row[4] || ''),
    date: String(row[5] || ''),
    start: String(row[6] || ''),
    end: String(row[7] || ''),
    category: String(row[8] || ''),
    recurrence: String(row[9] || ''),
    cancelled: String(row[10]).toLowerCase() === 'true',
    creatorRole: normalizeRole(String(row[11] || '')),
    modifiedAt: String(row[12] || ''),
    version: Number(row[13]) || 1,
    deleted: String(row[14]).toLowerCase() === 'true',
    attendees: attendees,
    concernedRoles: concernedRoles,
    responses: responses,
    meetUrl: meetUrl.value
  };
}

function recordToRow(record) {
  return [
    record.id, record.kind, record.seriesId, record.occurrenceDate, record.title,
    record.date, record.start, record.end, record.category, record.recurrence,
    record.cancelled ? 'TRUE' : 'FALSE', record.creatorRole, record.modifiedAt,
    String(record.version), record.deleted ? 'TRUE' : 'FALSE',
    JSON.stringify(record.attendees || []), JSON.stringify(record.responses || {}), record.meetUrl || '',
    JSON.stringify(record.concernedRoles === undefined ? ROLES : record.concernedRoles)
  ];
}

function addDays(date, count) {
  const parts = date.split('-').map(Number);
  const value = utcDate(parts[0], parts[1] - 1, parts[2]);
  value.setUTCDate(value.getUTCDate() + count);
  return value.getUTCFullYear() + '-'
    + String(value.getUTCMonth() + 1).padStart(2, '0') + '-'
    + String(value.getUTCDate()).padStart(2, '0');
}

function dayOfWeek(date) {
  const parts = date.split('-').map(Number);
  return utcDate(parts[0], parts[1] - 1, parts[2]).getUTCDay();
}

function isScheduledOccurrence(series, occurrence) {
  if (!isDate(series.date) || !isDate(occurrence) || occurrence < series.date) return false;
  const start = series.date.split('-').map(Number);
  const target = occurrence.split('-').map(Number);
  if (series.recurrence === 'monthly') {
    const lastDay = utcDate(target[0], target[1], 0).getUTCDate();
    return target[2] === Math.min(start[2], lastDay);
  }
  const intervals = { weekly: 7, 'weekly-2': 14, 'weekly-3': 21 };
  const interval = intervals[series.recurrence];
  if (!interval) return false;
  const days = (utcDate(target[0], target[1] - 1, target[2])
    - utcDate(start[0], start[1] - 1, start[2])) / 86400000;
  return days % interval === 0;
}

function validateRange(from, to) {
  if (!isDate(from) || !isDate(to) || to < from) return false;
  const a = from.split('-').map(Number);
  const b = to.split('-').map(Number);
  return (utcDate(b[0], b[1] - 1, b[2]) - utcDate(a[0], a[1] - 1, a[2]))
    / 86400000 <= 62;
}

function expandEvents(records, from, to) {
  const parents = new Map();
  const exceptions = new Map();
  const singles = [];
  records.forEach(function(record) {
    if (!record) return;
    if (record.kind === 'series' && !record.deleted) parents.set(record.id, record);
    else if (record.kind === 'exception') {
      if (!exceptions.has(record.seriesId)) exceptions.set(record.seriesId, new Map());
      exceptions.get(record.seriesId).set(record.occurrenceDate, record);
    } else if (record.kind === 'event' && !record.deleted) singles.push(record);
  });

  const output = [];
  singles.forEach(function(record) {
    if (record.date >= from && record.date <= to) {
      output.push(Object.assign({ occurrenceDate: record.date, recurring: false }, record));
    }
  });

  parents.forEach(function(series) {
    const seriesExceptions = exceptions.get(series.id) || new Map();
    const consumed = new Set();
    if (RECURRENCES.indexOf(series.recurrence) > 0 && series.date <= to) {
      let occurrence = from > series.date ? from : series.date;
      while (occurrence <= to) {
        if (!isScheduledOccurrence(series, occurrence)) {
          if (occurrence === to) break;
          occurrence = addDays(occurrence, 1);
          continue;
        }
        const exception = seriesExceptions.get(occurrence);
        consumed.add(occurrence);
        if (exception) {
          if (!exception.deleted && exception.date >= from && exception.date <= to) {
            output.push(Object.assign({ recurring: true, seriesCancelled: series.cancelled, parentVersion: series.version,
              parentDate: series.date, parentRecurrence: series.recurrence }, exception));
          }
        } else {
          output.push(Object.assign({}, series, {
            date: occurrence,
            occurrenceDate: occurrence,
            recurring: true,
            seriesCancelled: series.cancelled,
            parentVersion: series.version,
            parentDate: series.date,
            parentRecurrence: series.recurrence
          }));
        }
        if (occurrence === to) break;
        occurrence = addDays(occurrence, 1);
      }
    } else if (series.recurrence !== 'weekly' && series.date >= from && series.date <= to) {
      const exception = seriesExceptions.get(series.date);
      consumed.add(series.date);
      if (exception) {
        if (!exception.deleted && exception.date >= from && exception.date <= to) {
          output.push(Object.assign({ recurring: true, seriesCancelled: series.cancelled, parentVersion: series.version,
            parentDate: series.date, parentRecurrence: series.recurrence }, exception));
        }
      } else {
        output.push(Object.assign({}, series, {
          occurrenceDate: series.date,
          recurring: false,
          seriesCancelled: series.cancelled
        }));
      }
    }
    seriesExceptions.forEach(function(exception, occurrenceDate) {
      if (!consumed.has(occurrenceDate) && !exception.deleted
        && exception.date >= from && exception.date <= to) {
        output.push(Object.assign({ recurring: true, seriesCancelled: series.cancelled, parentVersion: series.version }, exception));
      }
    });
  });

  return output.sort(function(a, b) {
    return a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title);
  });
}

module.exports = {
  CATEGORIES: CATEGORIES,
  ROLES: ROLES,
  ATTENDEE_ROLES: ATTENDEE_ROLES,
  HEADERS: HEADERS,
  addDays: addDays,
  canAct: canAct,
  dayOfWeek: dayOfWeek,
  expandEvents: expandEvents,
  isVisibleToRole: isVisibleToRole,
  isDate: isDate,
  isScheduledOccurrence: isScheduledOccurrence,
  normalizeRole: normalizeRole,
  recordToRow: recordToRow,
  rowToRecord: rowToRecord,
  validateEvent: validateEvent,
  validateRange: validateRange
};
