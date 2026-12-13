'use strict';

const parcours=require('../services/gerant-parcours.js');

function parseEntry(entry) {
  if (!Array.isArray(entry)||entry.length!==5||entry[3]!=='termine') return [];
  var cycle=String(entry[1]||'');
  var cycleStart=cycle.split('#')[0];
  var payload;
  try { payload=JSON.parse(entry[4]); } catch (error) { throw new Error('Données du formulaire invalides'); }
  if (!payload||!payload.answers||typeof payload.answers!=='object') throw new Error('Réponses du formulaire manquantes');
  var answers=payload.answers, day=entry[2], projected=[];
  projected.push({sheet:'Fiche_Quotidienne',range:'Fiche_Quotidienne!A:G',key:day,values:parcours.dailyFicheRow(day,answers)});
  if (parcours.scheduledChecks(day).weekly) {
    projected.push({sheet:'Hebdomadaire',range:'Hebdomadaire!A:H',key:'Semaine '+parcours.cycleWeekNumber(cycleStart,day),
      values:parcours.weeklyFicheRow(day,answers,cycleStart)});
  }
  if (parcours.scheduledChecks(day).facilities) {
    projected.push({sheet:'SOP_Check',range:'SOP_Check!A:H',key:parcours.monthlySopRow(day,answers)[0],
      values:parcours.monthlySopRow(day,answers)});
  }
  var incident=parcours.incidentFicheRow(day,answers);
  if (incident) projected.push({sheet:'Incidents',range:'Incidents!A:G',key:JSON.stringify([incident[0],incident[1],incident[2]]),values:incident});
  return projected;
}

module.exports={parseEntry:parseEntry};