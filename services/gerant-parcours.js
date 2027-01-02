(function(root, factory) {
  var service = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = service;
  } else {
    root.BoanGerantParcours = service;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  var scoreActivationDay='2026-12-13';

  function parseDay(value) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!match) throw new RangeError('Date du questionnaire invalide');
    var year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    var date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      throw new RangeError('Date du questionnaire invalide');
    }
    return date;
  }

  function formatDay(date) {
    return date.getUTCFullYear() + '-' + ('0' + (date.getUTCMonth() + 1)).slice(-2)
      + '-' + ('0' + date.getUTCDate()).slice(-2);
  }

  function cycleKey(day, number) {
    parseDay(day);
    var cycleNumber = Number(number);
    if (!isFinite(cycleNumber) || cycleNumber < 1 || cycleNumber > 999999 || Math.floor(cycleNumber) !== cycleNumber) {
      throw new RangeError('Numéro de cycle invalide');
    }
    return day + '#' + cycleNumber;
  }

  function cycleStart(key) {
    var match = /^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(String(key || ''));
    if (!match) throw new RangeError('Identité du cycle invalide');
    parseDay(match[1]);
    return match[1];
  }

  function questionnaireDay(value) {
    if (value === null || value === undefined || value === '') throw new RangeError('Heure du questionnaire invalide');
    var now = new Date(value);
    if (!isFinite(now.getTime())) throw new RangeError('Heure du questionnaire invalide');
    var hour = now.getUTCHours();
    if (hour >= 18) return formatDay(now);
    if (hour < 2) {
      now.setUTCDate(now.getUTCDate() - 1);
      return formatDay(now);
    }
    return null;
  }

  function scheduledChecks(day, sopDue) {
    var date = parseDay(day);
    return {
      weekly: date.getUTCDay() === 5,
      facilities: sopDue === true
    };
  }

  function sopStatus(day, startDay, dates) {
    var current=parseDay(day), start=parseDay(startDay), latest=null;
    if (current<start || !Array.isArray(dates)) throw new TypeError('Historique SOP invalide');
    dates.forEach(function(value){
      var text=String(value||'').trim();
      if (!text) return;
      var match=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
      var date=parseDay(match?match[3]+'-'+('0'+match[2]).slice(-2)+'-'+('0'+match[1]).slice(-2):text);
      if (date>=start && date<=current && (!latest || date>latest)) latest=date;
    });
    var elapsed=latest ? Math.round((current.getTime()-latest.getTime())/86400000) : null;
    return {due:elapsed===null||elapsed>=14,lastDate:latest?formatDay(latest):'',remaining:elapsed===null?0:Math.max(0,14-elapsed)};
  }

  function sopDue(day, startDay, dates) {
    return sopStatus(day,startDay,dates).due;
  }

  function cycleWeekNumber(startDay, day) {
    var start=parseDay(startDay), current=parseDay(day);
    if (current<start) throw new RangeError('Journée antérieure au cycle');
    var offset=start.getUTCDay()===0?-6:1-start.getUTCDay();
    start.setUTCDate(start.getUTCDate()+offset);
    return Math.floor((current.getTime()-start.getTime())/604800000)+1;
  }

  function previousDraftDay(cycle, day, journal) {
    var start = cycleStart(cycle);
    var previous = parseDay(day);
    previous.setUTCDate(previous.getUTCDate() - 1);
    var previousDay = formatDay(previous);
    if (previousDay < start) return null;
    if (!journal || !journal.days || typeof journal.days !== 'object') throw new TypeError('Journal du parcours invalide');
    var entry = journal.days[cycle + '|' + previousDay];
    return entry && entry.status === 'brouillon' ? previousDay : null;
  }

  function dailyQuestions(answers, animalIds) {
    answers = answers || {};
    if (!Array.isArray(animalIds) || animalIds.some(function(id){ return typeof id !== 'string' || !id.trim(); })) {
      throw new TypeError('Troupeau du parcours invalide');
    }
    var counts = animalIds.map(function(id,index){ return [String(index+1),String(index+1)]; });
    var yesNo = [['OUI','Oui'],['NON','Non'],['NON_VERIFIE','Je n’ai pas vérifié']];
    var questions = animalIds.length ? [
      {key:'headcount',label:'Combien de bêtes as-tu comptées ?',choices:counts},
      {key:'morning',label:'Le repas du matin est donné ?',choices:yesNo},
      {key:'afternoon',label:'Le fourrage de l’après-midi est donné ?',choices:yesNo},
      {key:'evening',label:'Le repas du soir est donné ?',choices:yesNo},
      {key:'water',label:'Les bêtes ont de l’eau ?',choices:yesNo},
      {key:'enclosure',label:'L’enclos est propre ?',choices:yesNo},
      {key:'incident',label:'Il y a un problème ?',choices:yesNo}
    ] : [
      {key:'enclosure',label:'L’enclos est propre ?',choices:yesNo},
      {key:'incident',label:'Il y a un problème ?',choices:yesNo}
    ];
    if (answers.incident === 'OUI') {
      var incidentTypes=[
        ['sante','Bête malade ou blessée'],['absente','Bête absente'],['deces','Bête morte'],['eau','Eau'],
        ['aliment','Alimentation'],['materiel','Enclos ou matériel'],['autre','Autre problème']
      ];
      if (!animalIds.length) incidentTypes=incidentTypes.filter(function(choice){return choice[0]!=='deces';});
      questions.push({key:'incidentType',label:'Quel est le problème ?',choices:incidentTypes});
      var incidentAnimals=animalIds.map(function(id){
        return [id,id];
      });
      if (answers.incidentType!=='deces'||!animalIds.length) incidentAnimals.push(['aucune','Pas de bête précise']);
      questions.push({key:'incidentAnimal',label:'Quelle bête ?',choices:incidentAnimals});
      questions.push({key:'incidentSeverity',label:'C’est urgent ?',choices:[
        ['1','Non, c’est petit'],['2','Oui, important'],['3','Oui, urgence']
      ]});
      questions.push({key:'incidentDescription',type:'text',label:'Décris le problème en quelques mots'});
    }
    return questions;
  }

  function questionsForDay(answers, animalIds, day, dueWeighings, dueProtocols, sopDue) {
    answers = answers || {};
    var questions = dailyQuestions(answers,animalIds);
    var checks = scheduledChecks(day,sopDue);
    var choices = [['OUI','Oui'],['NON','Non'],['NON_VERIFIE','Je n’ai pas vérifié']];
    if (checks.weekly && animalIds.length) {
      questions.push({key:'weeklyFeed',label:'Les bêtes ont reçu leur nourriture tous les jours cette semaine ?',choices:choices});
      questions.push({key:'weeklyIncidents',label:'Il y a eu un problème cette semaine ?',choices:choices});
      if (answers.weeklyIncidents==='OUI') questions.push({key:'weeklyIncidentDescription',type:'text',label:'Décris le problème de la semaine'});
      questions.push({key:'weeklyWeight',label:'Les bêtes ont été pesées cette semaine ?',choices:choices});
    }
    if (checks.facilities) {
      [
        ['waterers','La désinfection a été faite ?'],
        ['equipment','Le stock a été vérifié ?'],
        ['health','La santé des bêtes a été vérifiée ?']
      ].forEach(function(item){
        var key='facility_'+item[0];
        questions.push({key:key,label:item[1],choices:choices});
        if (answers[key]==='NON') questions.push({key:key+'_severity',label:'C’est urgent ?',choices:[
          ['1','Non, c’est petit'],['2','Oui, c’est important'],['3','Oui, urgence']
        ]});
      });
    }
    if (dueWeighings !== undefined && dueWeighings !== null) {
      if (!Array.isArray(dueWeighings) || dueWeighings.some(function(id,index){
        return animalIds.indexOf(id)<0 || dueWeighings.indexOf(id)!==index;
      })) throw new TypeError('Échéances de pesée invalides');
      dueWeighings.forEach(function(id){
        questions.push({key:'weighing',animalId:id,label:id+' a été pesée ?',choices:choices});
      });
    }
    if (dueProtocols !== undefined && dueProtocols !== null) {
      if (!Array.isArray(dueProtocols)) throw new TypeError('Échéances vétérinaires invalides');
      var seenProtocols=Object.create(null);
      dueProtocols.forEach(function(task){
        if (!task || typeof task.id!=='string' || !task.id.trim() || typeof task.label!=='string' || !task.label.trim()
          || !Array.isArray(task.animals)) throw new TypeError('Échéance vétérinaire invalide');
        task.animals.forEach(function(id){
          var key=JSON.stringify([task.id,id]);
          if (animalIds.indexOf(id)<0 || seenProtocols[key]) throw new TypeError('Bête du protocole invalide');
          seenProtocols[key]=true;
          questions.push({key:'protocol',eventId:task.id,animalId:id,eventLabel:task.label,eventNote:String(task.note||''),
            label:id+' : « '+task.label+' », c’est fait ?',choices:choices});
        });
      });
      (Array.isArray(answers.protocols)?answers.protocols:[]).forEach(function(entry){
        if (!entry || entry.value!=='NON_VERIFIE' || entry.resolution==='third_party'
          || typeof entry.eventId!=='string' || !entry.eventId.trim()
          || typeof entry.animalId!=='string' || animalIds.indexOf(entry.animalId)<0) return;
        var key=JSON.stringify([entry.eventId,entry.animalId]);
        if (seenProtocols[key]) return;
        seenProtocols[key]=true;
        var label=typeof entry.label==='string' && entry.label.trim()?entry.label:'Contrôle';
        questions.push({key:'protocol_review',eventId:entry.eventId,animalId:entry.animalId,eventLabel:label,
          label:entry.animalId+' : « '+label+' » n’est plus dans les tâches, mais tu ne l’avais pas vérifié.',
          choices:[['third_party','Confier la vérification à la direction']]});
      });
    }
    return questions;
  }

  function answerForQuestion(answers, question) {
    answers=answers||{};
    if (question && question.key==='protocol_review') return undefined;
    if (question && question.key==='weighing') {
      var entries=Array.isArray(answers.weighings)?answers.weighings:[];
      var entry=entries.filter(function(item){return item && item.id===question.animalId;})[0];
      return entry && entry.value;
    }
    if (question && question.key==='protocol') {
      var acts=Array.isArray(answers.protocols)?answers.protocols:[];
      var act=acts.filter(function(item){return item && item.eventId===question.eventId && item.animalId===question.animalId;})[0];
      return act && act.value;
    }
    return question ? answers[question.key] : undefined;
  }

  function weighingStatus(day, startDay, frequency, animalIds, readings) {
    var current = parseDay(day), start = parseDay(startDay), days = Number(frequency);
    if (current < start || !isFinite(days) || days < 1 || Math.floor(days) !== days) throw new RangeError('Échéance de pesée invalide');
    if (!Array.isArray(animalIds) || animalIds.some(function(id,index){
      return typeof id !== 'string' || !id.trim() || animalIds.indexOf(id)!==index;
    }) || !Array.isArray(readings)) throw new TypeError('Pesées du troupeau invalides');
    var latest = Object.create(null);
    animalIds.forEach(function(id){ latest[id]=start.getTime(); });
    readings.forEach(function(reading){
      if (!reading || animalIds.indexOf(reading.id) < 0 || (reading.cycleStart && reading.cycleStart !== startDay)) return;
      var weight=Number(String(reading.poids === undefined ? reading.weight : reading.poids).replace(',','.'));
      if (!isFinite(weight) || weight <= 0) return;
      var raw=String(reading.date||''), match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
      var iso=match ? match[3]+'-'+match[2]+'-'+match[1] : raw;
      var date;
      try { date=parseDay(iso); } catch (error) { return; }
      var time=date.getTime();
      if (time>=start.getTime() && time<=current.getTime() && time>latest[reading.id]) latest[reading.id]=time;
    });
    var due=animalIds.filter(function(id){ return (current.getTime()-latest[id])/86400000 >= days; });
    return {due:due,total:animalIds.length};
  }

  function protocolWeighingState(day, startDay, animalIds, protocol, readings, resetDay) {
    var current=parseDay(day).getTime(), start=parseDay(startDay).getTime();
    if (current<start || !Array.isArray(animalIds) || !Array.isArray(protocol) || !Array.isArray(readings)
      || animalIds.some(function(id,index){return typeof id!=='string' || !id.trim() || animalIds.indexOf(id)!==index;}))
      throw new TypeError('Échéances de pesée invalides');
    var earliest=resetDay?Math.max(start,parseDay(resetDay).getTime()):start;
    var groups=[];
    protocol.forEach(function(event) {
      if (!event || event.type!=='pesee') return;
      var offset=Number(event.j);
      if (!event.id || !event.label || !isFinite(offset) || offset<1 || Math.floor(offset)!==offset)
        throw new RangeError('Étape de pesée invalide');
      var due=start+offset*86400000;
      var group=groups.filter(function(item){return item.due===due;})[0];
      if (!group) {group={due:due,events:[]};groups.push(group);}
      group.events.push(event);
    });
    groups.sort(function(a,b){return a.due-b.due;});
    var completed=Object.create(null), dueAnimals=[];
    protocol.forEach(function(event){if(event&&event.type==='pesee') completed[event.id]=[];});
    animalIds.forEach(function(animalId) {
      var available=readings.filter(function(reading) {
        var weight=reading && Number(String(reading.poids).replace(',','.'));
        return reading && reading.id===animalId && (!reading.cycleStart || reading.cycleStart===startDay)
          && isFinite(weight) && weight>0;
      }).map(function(reading) {
        var raw=String(reading.date||''), match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
        try {
          return {date:parseDay(match?match[3]+'-'+match[2]+'-'+match[1]:raw).getTime(),
            id:String(reading.sopId||''),label:String(reading.sopLabel||''),used:false};
        } catch (error) { return null; }
      }).filter(function(reading){return reading && reading.date>=earliest && reading.date<=current;})
        .sort(function(a,b){return a.date-b.date;});
      var missing=false;
      groups.forEach(function(group) {
        var missingEvents=group.events.filter(function(event) {
          var linked=available.some(function(reading) {
            return reading.id?reading.id===event.id:!!reading.label && reading.label===event.label;
          });
          if(linked) completed[event.id].push(animalId);
          return !linked;
        });
        if (!missingEvents.length||group.due>current) return;
        var generic=available.filter(function(reading) {
          return !reading.used && !reading.id && !reading.label && reading.date>=Math.max(group.due,earliest);
        })[0];
        if (!generic) {missing=true; return;}
        generic.used=true;
        missingEvents.forEach(function(event){completed[event.id].push(animalId);});
      });
      if(missing && !available.some(function(reading){return reading.date===current;})) dueAnimals.push(animalId);
    });
    return {completed:completed,due:dueAnimals};
  }
  function protocolWeighingDue(day, startDay, animalIds, protocol, readings, resetDay) {
    return protocolWeighingState(day,startDay,animalIds,protocol,readings,resetDay).due;
  }

  function protocolTasks(day, startDay, animalIds, protocol, records, resetDay) {
    var current=parseDay(day), start=parseDay(startDay);
    if (current<start || !Array.isArray(animalIds) || !Array.isArray(protocol) || !Array.isArray(records)
      || animalIds.some(function(id,index){return typeof id!=='string' || !id.trim() || animalIds.indexOf(id)!==index;})) {
      throw new TypeError('Protocole du troupeau invalide');
    }
    var earliest=start.getTime();
    if (resetDay) earliest=Math.max(earliest,parseDay(resetDay).getTime());
    var tasks=[];
    protocol.forEach(function(event){
      if (!event || event.type!=='sante') return;
      var offset=Number(event.j), id=String(event.id||''), label=String(event.label||'');
      if (!id || !label || !isFinite(offset) || offset<1 || Math.floor(offset)!==offset) throw new RangeError('Étape du protocole invalide');
      var dueTime=start.getTime()+offset*86400000;
      if (dueTime>current.getTime()) return;
      var remaining=animalIds.filter(function(animalId){
        return !records.some(function(record){
          if (!record || record.type!=='sante' || (record.id!==animalId && record._id!==animalId
            && record.id!=='__tous__' && record._id!=='__tous__')) return false;
          var raw=String(record.date||''), match=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
          var iso=match ? match[3]+'-'+match[2]+'-'+match[1] : raw;
          var performed;
          try { performed=parseDay(iso).getTime(); } catch (error) { return false; }
          if (performed<earliest || performed>current.getTime()) return false;
          var recordedId=String(record.sopId||'').trim();
          if (recordedId) return recordedId===id;
          return !!record.sopLabel && String(record.sopLabel).trim()===label;
        });
      });
      if (remaining.length) tasks.push({id:id,label:label,note:String(event.note||''),day:formatDay(new Date(dueTime)),animals:remaining});
    });
    return tasks;
  }

  function assessDaily(answers, options) {
    answers = answers || {};
    options = options || {};
    var count = Number(options.activeCount);
    if ((typeof options.activeCount !== 'number' && (typeof options.activeCount !== 'string' || !/^\d+$/.test(options.activeCount)))
      || !isFinite(count) || count < 0 || Math.floor(count) !== count) {
      throw new RangeError('Effectif actif invalide');
    }
    if (count === 0 && options.lastDeathPending !== true) {
      return {state:'suspended',canScore:false,legacy:null,missing:[],outstanding:[],outstandingWeighings:[],outstandingProtocols:[]};
    }
    var missing = [], outstanding = [];
    var waitingForDirection = count === 0 && options.lastDeathPending === true;
    var headcount = Number(answers.headcount);
    if (!waitingForDirection && (!/^\d+$/.test(String(answers.headcount || ''))
      || headcount < 1 || headcount > count)) missing.push('headcount');
    var fields = waitingForDirection ? ['enclosure','incident'] : ['morning','afternoon','evening','water','enclosure','incident'];
    fields.forEach(function(field) {
      if (['OUI','NON','NON_VERIFIE'].indexOf(answers[field]) === -1) missing.push(field);
    });
    if (answers.incident === 'OUI') {
      if (typeof answers.incidentId !== 'string' || !answers.incidentId.trim()) missing.push('incidentId');
      if (['1','2','3'].indexOf(answers.incidentSeverity)<0) missing.push('incidentSeverity');
      if (typeof answers.incidentDescription !== 'string' || !answers.incidentDescription.trim()) missing.push('incidentDescription');
    }
    if (!waitingForDirection) {
      ['morning','afternoon','evening','water','enclosure'].forEach(function(field) {
        var resolution = answers.resolutions && answers.resolutions[field];
        if (answers[field] === 'NON' && resolution !== 'done' && resolution !== 'third_party') outstanding.push(field);
      });
    }
    ['facility_waterers','facility_equipment','facility_health'].forEach(function(field) {
      var resolution = answers.resolutions && answers.resolutions[field];
      if (answers[field] === 'NON' && resolution !== 'done' && resolution !== 'third_party') outstanding.push(field);
    });
    ['weeklyFeed','weeklyWeight'].forEach(function(field) {
      var resolution=answers.resolutions && answers.resolutions[field];
      if (answers[field]==='NON' && resolution!=='done' && resolution!=='third_party') outstanding.push(field);
    });
    var weeklyIncidentResolution=answers.resolutions && answers.resolutions.weeklyIncidents;
    if (answers.weeklyIncidents==='OUI' && weeklyIncidentResolution!=='done' && weeklyIncidentResolution!=='third_party') {
      outstanding.push('weeklyIncidents');
    }
    if (answers.weeklyIncidents==='OUI' && (typeof answers.weeklyIncidentDescription!=='string' || !answers.weeklyIncidentDescription.trim())) {
      missing.push('weeklyIncidentDescription');
    }
    var outstandingWeighings=(Array.isArray(answers.weighings)?answers.weighings:[]).filter(function(item){
      return item && typeof item.id==='string' && item.value==='NON'
        && item.resolution!=='reported_done' && item.resolution!=='third_party';
    }).map(function(item){return item.id;});
    var outstandingProtocols=(Array.isArray(answers.protocols)?answers.protocols:[]).filter(function(item){
      return item && typeof item.eventId==='string' && typeof item.animalId==='string' && item.value==='NON'
        && item.resolution!=='reported_done' && item.resolution!=='third_party';
    }).map(function(item){return {eventId:item.eventId,animalId:item.animalId};});
    var legacy = null;
    if (!waitingForDirection && !missing.length) {
      legacy = {
        nb:String(headcount),
        nourris:['morning','afternoon','evening'].every(function(field){ return answers[field] === 'OUI'; }) ? 'OUI' : 'NON',
        eau:answers.water === 'OUI' ? 'OUI' : 'NON',
        enclos:answers.enclosure === 'OUI' ? 'OUI' : 'NON',
        incident:answers.incident === 'OUI' ? 'OUI' : 'NON'
      };
    }
    return {
      state:missing.length ? 'incomplete' : (outstanding.length || outstandingWeighings.length || outstandingProtocols.length) ? 'actions_pending' : waitingForDirection ? 'awaiting_direction' : 'complete',
      canScore:!missing.length && !outstanding.length && !outstandingWeighings.length && !outstandingProtocols.length,
      legacy:legacy,
      missing:missing,
      outstanding:outstanding,
      outstandingWeighings:outstandingWeighings,
      outstandingProtocols:outstandingProtocols
    };
  }

  function dayPoints(status) {
    if (status === 'complete') return 4;
    if (status === 'complete_late') return 2;
    if (status === 'missed' || status === 'unknown') return -2;
    if (status === 'pending' || status === 'exempt') return 0;
    throw new RangeError('Statut de la journée invalide');
  }

  function completionReward(entry) {
    if (!entry || entry.status !== 'termine' || !entry.payload || !entry.payload.reward) return null;
    var reward=entry.payload.reward;
    if ((reward.status !== 'complete' && reward.status !== 'complete_late')
      || typeof reward.points !== 'number' || reward.points !== dayPoints(reward.status)) return null;
    var result={points:reward.points,message:'Merci pour ton travail.'};
    if (Number.isSafeInteger(reward.cycleTotal)&&reward.cycleTotal>=0) result.cycleTotal=reward.cycleTotal;
    if (Array.isArray(reward.scoreExemptRanges)) {
      try { result.scoreExemptRanges=validateScoreExemptRanges(reward.scoreExemptRanges,cycleStart(entry.cycle),entry.day); }
      catch (error) { return null; }
    }
    return result;
  }

  function cycleScoreArchive(journal) {
    if (!journal||!journal.days||typeof journal.days!=='object') throw new TypeError('Journal du parcours invalide');
    var archived={};
    Object.keys(journal.days).forEach(function(key){
      var split=key.lastIndexOf('|'),cycle=split>=0?key.slice(0,split):'',day=split>=0?key.slice(split+1):'';
      var entry=journal.days[key],reward=completionReward(entry);
      if (!cycle||!reward||!Number.isSafeInteger(reward.cycleTotal)) return;
      if (!archived[cycle]||day>archived[cycle].through) archived[cycle]={cycle:cycle,through:day,points:reward.cycleTotal};
    });
    return Object.keys(archived).map(function(cycle){return archived[cycle];}).sort(function(left,right){return left.cycle.localeCompare(right.cycle);});
  }

  function completionResult(answers, options) {
    options=options||{};
    if (typeof options.day!=='string' || !Array.isArray(options.animals)) throw new TypeError('Contexte de fin invalide');
    var questions=questionsForDay(answers,options.animals,options.day,options.dueWeighings,options.dueProtocols,options.sopDue);
    var assessment=assessDaily(answers,{activeCount:options.animals.length,lastDeathPending:options.lastDeathPending===true});
    var unanswered=questions.some(function(question){
      var value=answerForQuestion(answers,question);
      if (question.type==='text') return typeof value!=='string' || !value.trim();
      return !question.choices.some(function(choice){return choice[0]===value;}) || value==='NON_VERIFIE';
    });
    var unresolvedWeighings=Array.isArray(options.dueWeighings)&&options.dueWeighings.some(function(id){
      var entry=(Array.isArray(answers.weighings)?answers.weighings:[]).filter(function(item){return item&&item.id===id;})[0];
      return !entry || entry.value!=='NON' || entry.resolution!=='third_party';
    });
    var unresolvedProtocols=Array.isArray(options.dueProtocols)&&options.dueProtocols.some(function(task){
      return task.animals.some(function(id){
        var entry=(Array.isArray(answers.protocols)?answers.protocols:[]).filter(function(item){return item&&item.eventId===task.id&&item.animalId===id;})[0];
        return !entry || entry.value!=='NON' || entry.resolution!=='third_party';
      });
    });
    if (unanswered || unresolvedWeighings || unresolvedProtocols || !assessment.canScore || assessment.state!=='complete') return null;
    var status=options.late===true?'complete_late':'complete';
    return {status:status,points:dayPoints(status)};
  }

  function weatherNotice(now, forecasts, endExclusive) {
    var time=Number(now);
    if (!isFinite(time) || !Array.isArray(forecasts)) throw new TypeError('Prévisions météo indisponibles');
    var bounded=endExclusive!==undefined, end=bounded?Number(endExclusive):time+12*3600000+1;
    if (!isFinite(end)) throw new TypeError('Période météo invalide');
    var byHour=Object.create(null);
    forecasts.forEach(function(item) {
      if (!item || typeof item.time!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(item.time)) return;
      var instant=Date.parse(item.time+':00Z');
      if (!isFinite(instant) || new Date(instant).toISOString().slice(0,16)!==item.time) return;
      byHour[instant]=item;
    });
    var firstHour=(bounded?Math.floor(time/3600000):Math.ceil(time/3600000))*3600000, notice=null, incomplete=false;
    for (var hour=firstHour; hour<end; hour+=3600000) {
      var forecast=byHour[hour];
      if (!forecast) {incomplete=true;continue;}
      var rainKnown=typeof forecast.rain==='number' && isFinite(forecast.rain) && forecast.rain>=0;
      var codeKnown=typeof forecast.code==='number' && isFinite(forecast.code);
      if (!rainKnown || !codeKnown) incomplete=true;
      var storm=codeKnown && [95,96,99].indexOf(forecast.code)>=0, heavyRain=rainKnown && forecast.rain>=5;
      if (!notice && (storm || heavyRain)) {
        var date=new Date(hour), clock=('0'+date.getUTCHours()).slice(-2)+' h';
        var tomorrow=date.toISOString().slice(0,10)!==new Date(time).toISOString().slice(0,10);
        notice={time:forecast.time,text:(storm?'Orage prévu':'Forte pluie prévue')+(tomorrow?' demain':'')+' vers '+clock+'. Préviens la RGA.'};
      }
    }
    if (incomplete && !notice) throw new Error('Prévisions météo incomplètes');
    if (notice && incomplete) notice.text+=' Météo incomplète.';
    return notice;
  }

  function dailyFicheRow(day, answers) {
    var date=parseDay(day);
    answers=answers||{};
    var count=Number(answers.headcount);
    if (!/^\d+$/.test(String(answers.headcount||'')) || count<1) throw new RangeError('Effectif quotidien invalide');
    ['morning','afternoon','evening','water','enclosure','incident'].forEach(function(field){
      if (['OUI','NON'].indexOf(answers[field])<0) throw new RangeError('Réponse quotidienne incomplète');
    });
    if (answers.incident==='OUI') {
      if (typeof answers.incidentId!=='string' || !answers.incidentId.trim()
        || typeof answers.incidentDescription!=='string' || !answers.incidentDescription.trim()) {
        throw new RangeError('Description de l’incident requise');
      }
    }
    return [
      ('0'+date.getUTCDate()).slice(-2)+'/'+('0'+(date.getUTCMonth()+1)).slice(-2)+'/'+date.getUTCFullYear(),
      String(count),
      answers.morning==='OUI'&&answers.afternoon==='OUI'&&answers.evening==='OUI'?'OUI':'NON',
      answers.water,
      answers.enclosure,
      answers.incident,
      answers.incident==='OUI'?'Voir onglet Incidents':''
    ];
  }

  function incidentFicheRow(day, answers) {
    parseDay(day);
    answers=answers||{};
    if (answers.incident!=='OUI') return null;
    var typeLabels={sante:'Bête malade ou blessée',absente:'Bête absente',deces:'Décès à confirmer',eau:'Eau',aliment:'Alimentation',materiel:'Enclos ou matériel',autre:'Autre problème'};
    if (!typeLabels[answers.incidentType] || !['1','2','3'].includes(answers.incidentSeverity)
      || typeof answers.incidentDescription!=='string' || !answers.incidentDescription.trim()
      || (answers.incidentType==='deces'&&(typeof answers.incidentId!=='string'
        || !answers.incidentId.trim()||answers.incidentId.trim()==='__tous__'))) {
      throw new RangeError('Incident incomplet');
    }
    return [
      ('0'+Number(day.slice(8,10))).slice(-2)+'/'+('0'+Number(day.slice(5,7))).slice(-2)+'/'+day.slice(0,4),
      answers.incidentId==='__tous__'?'':answers.incidentId,
      typeLabels[answers.incidentType],
      answers.incidentSeverity,
      answers.incidentDescription.trim(),
      '',
      'NON'
    ];
  }

  function pendingDeathAnimalIds(incidents, confirmedIds) {
    var confirmed={};
    (Array.isArray(confirmedIds)?confirmedIds:[]).forEach(function(id){confirmed[String(id||'').trim()]=true;});
    var seen={};
    return (Array.isArray(incidents)?incidents:[]).filter(function(incident){
      if (!incident || String(incident.clos||'').trim().toUpperCase()==='OUI'
        || String(incident.type||'').trim().toLowerCase()!=='décès à confirmer') return false;
      var id=String(incident.id||'').trim();
      if (!id || confirmed[id] || seen[id]) return false;
      seen[id]=true;
      return true;
    }).map(function(incident){return String(incident.id).trim();});
  }

  function weeklyFicheRow(day, answers, cycleStartDay) {
    parseDay(day);
    answers=answers||{};
    if (!scheduledChecks(day).weekly) throw new RangeError('Le bilan hebdomadaire est réservé au vendredi');
    var count=Number(answers.headcount);
    if (!/^\d+$/.test(String(answers.headcount||'')) || count<1) throw new RangeError('Effectif hebdomadaire invalide');
    ['weeklyFeed','weeklyIncidents','weeklyWeight'].forEach(function(field){
      if (['OUI','NON'].indexOf(answers[field])<0) throw new RangeError('Bilan hebdomadaire incomplet');
    });
    var incident=answers.weeklyIncidents==='OUI';
    var description=String(answers.weeklyIncidentDescription||'').trim();
    if (incident&&!description) throw new RangeError('Description du problème hebdomadaire requise');
    var weekNumber=Number(answers.weekNumber||cycleWeekNumber(cycleStartDay,day));
    if (!isFinite(weekNumber)||weekNumber<1||Math.floor(weekNumber)!==weekNumber) throw new RangeError('Numéro de semaine invalide');
    return ['Semaine '+weekNumber,String(count),answers.weeklyFeed,'',answers.weeklyIncidents,answers.weeklyWeight,'',description];
  }

  function sopChecklistRow(day, answers) {
    parseDay(day);
    answers=answers||{};
    var keys=['facility_waterers','facility_equipment','facility_health'];
    var values=keys.map(function(key){
      if (['OUI','NON'].indexOf(answers[key])<0) throw new RangeError('Checklist SOP incomplète');
      return answers[key];
    });
    keys.forEach(function(key){
      if (answers[key]!=='NON') return;
      if (['1','2','3'].indexOf(answers[key+'_severity'])<0) throw new RangeError('Niveau d’urgence manquant');
    });
    return [
      ('0'+Number(day.slice(8,10))).slice(-2)+'/'+('0'+Number(day.slice(5,7))).slice(-2)+'/'+day.slice(0,4),
      values[0],values[1],values[2]
    ];
  }

  function cycleScore(days) {
    if (!Array.isArray(days)) throw new TypeError('Liste des journées invalide');
    var seen = {};
    return days.slice().sort(function(left, right) {
      return String(left.day).localeCompare(String(right.day));
    }).reduce(function(total, item) {
      if (!item || !item.day) throw new RangeError('Date du questionnaire invalide');
      parseDay(item.day);
      if (seen[item.day]) throw new RangeError('Journée déjà comptabilisée');
      seen[item.day] = true;
      return Math.max(0, total + dayPoints(item.status));
    }, 0);
  }

  function validateScoreExemptRanges(ranges, cycleStartDay, endDay) {
    if (ranges===undefined||ranges===null) return [];
    if (!Array.isArray(ranges)||ranges.length>3660) throw new RangeError('Plages d’exemption invalides');
    return ranges.map(function(range){
      if (!range||typeof range.start!=='string'||typeof range.end!=='string') throw new RangeError('Plage d’exemption invalide');
      parseDay(range.start);parseDay(range.end);
      if (range.start<cycleStartDay||range.start>range.end||range.end>endDay) throw new RangeError('Plage d’exemption hors période');
      return {start:range.start,end:range.end};
    });
  }

  function scoreThrough(options) {
    options=options||{};
    var cycle=options.cycle,startDay=options.startDay,endDay=options.endDay,journal=options.journal;
    if (typeof cycle!=='string' || typeof startDay!=='string' || typeof endDay!=='string'
      || !journal || !journal.days || typeof journal.days!=='object') throw new TypeError('Période de score invalide');
    var start=parseDay(startDay),end=parseDay(endDay);
    if (end<start) return {points:0,missed:0,complete:0,late:0,exempt:0};
    var ranges=validateScoreExemptRanges(options.exemptRanges,cycleStart(cycle),endDay),days=[],missed=0,complete=0,late=0,exempt=0;
    for (var date=new Date(start.getTime());date<=end;date.setUTCDate(date.getUTCDate()+1)) {
      var day=formatDay(date),entry=journal.days[cycle+'|'+day],status='missed';
      var isExempt=ranges.some(function(range){
        return range&&typeof range.start==='string'&&typeof range.end==='string'&&day>=range.start&&day<=range.end;
      });
      if (isExempt && !(entry&&entry.status==='termine'&&completionReward(entry))) status='exempt';
      else if (entry&&entry.status==='termine') {
        var reward=completionReward(entry);
        status=reward&&reward.points===4?'complete':reward&&reward.points===2?'complete_late':'unknown';
      } else if (entry&&entry.status==='incertain') status='unknown';
      else if (entry&&entry.status==='brouillon') {
        var answers=entry.payload&&entry.payload.answers||{};
        var waiting=answers.resolutions&&Object.keys(answers.resolutions).some(function(key){return answers.resolutions[key]==='third_party';})
          || (Array.isArray(answers.weighings)&&answers.weighings.some(function(item){return item&&item.resolution==='third_party';}))
          || (Array.isArray(answers.protocols)&&answers.protocols.some(function(item){return item&&item.resolution==='third_party';}));
        if (waiting) status='exempt';
      }
      if (status==='missed'||status==='unknown') missed++;
      else if (status==='complete') complete++;
      else if (status==='complete_late') late++;
      else if (status==='exempt') exempt++;
      days.push({day:day,status:status});
    }
    return {points:cycleScore(days),missed:missed,complete:complete,late:late,exempt:exempt};
  }

  function readJournal(rows) {
    if (!Array.isArray(rows)) throw new TypeError('Journal du parcours invalide');
    var days = {}, seen = {}, conflicts = [], duplicates = 0;
    rows.forEach(function(row) {
      if (!row || !row.length || row.every(function(value){ return value === '' || value === null; })) return;
      if (row.length !== 5 || typeof row[0] !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(row[0])
        || ['brouillon','termine','incertain'].indexOf(row[3]) === -1 || typeof row[4] !== 'string') {
        throw new RangeError('Événement du parcours invalide');
      }
      var start = cycleStart(row[1]);
      parseDay(row[2]);
      if (row[2] < start) throw new RangeError('Journée antérieure au cycle');
      var payload = JSON.parse(row[4]);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new RangeError('Réponses invalides');
      if (row[3] === 'incertain' && (!payload.answers || typeof payload.answers !== 'object' || Array.isArray(payload.answers)
        || typeof payload.unknownQuestion !== 'string' || !/^[a-zA-Z_]{1,80}$/.test(payload.unknownQuestion)
        || (['weighing','protocol'].indexOf(payload.unknownQuestion)>=0 && (typeof payload.unknownAnimal!=='string' || !payload.unknownAnimal.trim() || payload.unknownAnimal.length>128))
        || (payload.unknownQuestion==='protocol' && (typeof payload.unknownAct!=='string' || !payload.unknownAct.trim() || payload.unknownAct.length>128)))) {
        throw new RangeError('Question oubliée invalide');
      }
      var signature = JSON.stringify(row);
      if (Object.prototype.hasOwnProperty.call(seen, row[0])) {
        if (seen[row[0]] === signature) duplicates++;
        else conflicts.push({reason:'duplicate_id',event:row.slice(),row:row.slice()});
        return;
      }
      seen[row[0]] = signature;
      var key = row[1] + '|' + row[2];
      var previous = days[key];
      var event = {id:row[0],cycle:row[1],day:row[2],status:row[3],payload:payload};
      if (previous && (previous.status === 'termine' || previous.status === 'incertain')) {
        conflicts.push({reason:'completed',event:event,row:row.slice()});
        return;
      }
      event.history = previous ? previous.history.concat([{id:previous.id,status:previous.status,payload:previous.payload}]) : [];
      days[key] = event;
    });
    return {days:days,conflicts:conflicts,duplicates:duplicates};
  }

  function matchesJournalRow(row,event) {
    if (!Array.isArray(row) || !event) return false;
    if (Array.isArray(event)) return JSON.stringify(row)===JSON.stringify(event);
    try {
      return row[0]===event.id && row[1]===event.cycle && row[2]===event.day && row[3]===event.status
        && JSON.stringify(JSON.parse(row[4]))===JSON.stringify(event.payload);
    } catch (error) { return false; }
  }

  function verifiedConflictChoices(shared, journal, choices, localRows) {
    var valid=(choices||[]).filter(function(choice){
      if (!choice || typeof choice.id!=='string' || ['publiee','copie'].indexOf(choice.choix)<0
        || !Array.isArray(choice.copie) || choice.cycle!==choice.copie[1] || choice.day!==choice.copie[2]) return false;
      var current=shared.days[choice.cycle+'|'+choice.day];
      if (!current) return false;
      var history=(current.history||[]).concat([current]), position=-1;
      history.forEach(function(entry,index){
        if (matchesJournalRow(choice.publiee,{id:entry.id,cycle:choice.cycle,day:choice.day,status:entry.status,payload:entry.payload})) position=index;
      });
      if (position<0) return false;
      for (var index=position+1;index<history.length;index++) {
        var marker=history[index].payload&&history[index].payload._review;
        if (!marker || marker.parent!==history[index-1].id || !Array.isArray(marker.decisions)
          || marker.decisions.indexOf(choice.id)<0) return false;
      }
      return true;
    });
    var actual=valid.filter(function(choice){
      if (valid.filter(function(other){return JSON.stringify(other.copie)===JSON.stringify(choice.copie);}).length!==1
        || !journal.conflicts.some(function(conflict){return JSON.stringify(choice.copie)===JSON.stringify(conflict.row);})) return false;
      var current=shared.days[choice.cycle+'|'+choice.day];
      return current && current.status!=='brouillon'
        || shared.conflicts.some(function(conflict){return JSON.stringify(choice.copie)===JSON.stringify(conflict.row);})
        || Object.keys(shared.days).some(function(key){
          var entry=shared.days[key];
          return (entry.history||[]).concat([entry]).some(function(item){return item.id===choice.copie[0];});
        });
    });
    var verified=valid.filter(function(choice){
      if (actual.indexOf(choice)>=0) return true;
      if (!(localRows||[]).some(function(row){return JSON.stringify(row)===JSON.stringify(choice.copie);})) return false;
      var current=shared.days[choice.cycle+'|'+choice.day];
      if (!current || current.status!=='brouillon' || !actual.some(function(anchor){
        return isReleasedConflictChoice(anchor)&&anchor.cycle===choice.cycle&&anchor.day===choice.day;
      })) return false;
      if ((current.history||[]).concat([current]).some(function(entry){
        return matchesJournalRow(choice.copie,{id:entry.id,cycle:choice.cycle,day:choice.day,status:entry.status,payload:entry.payload});
      })) return false;
      var marker=JSON.parse(choice.copie[4])._review;
      var expected=valid.filter(function(other){
        return other!==choice && isReleasedConflictChoice(other) && other.cycle===choice.cycle&&other.day===choice.day;
      }).map(function(other){return other.id;}).sort();
      return !marker || marker.parent!==current.id || !Array.isArray(marker.decisions)
        || JSON.stringify(marker.decisions.slice().sort())!==JSON.stringify(expected);
    });
    return verified.filter(function(choice){
      return verified.filter(function(other){return JSON.stringify(other.copie)===JSON.stringify(choice.copie);}).length===1;
    });
  }

  function isReleasedConflictChoice(choice) {
    return !!choice && (choice.choix==='publiee' || choice.choix==='copie' && choice.correctionManuelle===true);
  }

  function createQueue(storage, append, namespace) {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function'
      || typeof append !== 'function') throw new TypeError('Stockage du parcours invalide');
    if (namespace !== undefined && (typeof namespace !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(namespace))) {
      throw new TypeError('Classeur du parcours invalide');
    }
    var key = 'boanr_parcours_queue_v1' + (namespace === undefined ? '' : '_' + namespace);
    var flushing = null;

    function readState() {
      var raw = storage.getItem(key);
      if (raw === null) return {pending:[],events:[]};
      var state = JSON.parse(raw);
      if (Array.isArray(state)) state = {pending:state,events:state.slice()};
      if (!state || !Array.isArray(state.pending) || !Array.isArray(state.events)
        || state.events.some(function(entry){ return !Array.isArray(entry) || entry.length !== 5; })
        || state.pending.some(function(entry){ return !Array.isArray(entry) || entry.length !== 5; })) {
        throw new Error('File du parcours invalide');
      }
      if (readJournal(state.events).conflicts.some(function(conflict){ return conflict.reason === 'duplicate_id'; })) {
        throw new Error('Identifiants contradictoires dans la file du parcours');
      }
      var pendingIds = {};
      state.pending.forEach(function(entry){
        var stored = state.events.filter(function(item){ return item[0] === entry[0]; })[0];
        if (!stored || JSON.stringify(stored) !== JSON.stringify(entry) || pendingIds[entry[0]]) {
          throw new Error('File du parcours incohérente');
        }
        pendingIds[entry[0]] = true;
      });
      return state;
    }

    function writeState(state) {
      var raw = JSON.stringify(state);
      storage.setItem(key, raw);
      if (storage.getItem(key) !== raw) throw new Error('Enregistrement local du parcours impossible');
    }

    function read() { return readState().pending; }
    function events() { return readState().events; }

    function enqueue(entry) {
      if (!Array.isArray(entry) || entry.length !== 5) throw new Error('Événement du parcours invalide');
      readJournal([entry]);
      var state = readState();
      var existing = state.events.filter(function(item){ return item[0] === entry[0]; })[0];
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(entry)) throw new Error('Identifiant de parcours déjà utilisé');
        return;
      }
      state.events.push(entry.slice());
      state.pending.push(entry.slice());
      writeState(state);
    }

    function flush(activeCycle, reviewed, conflicts) {
      if (activeCycle !== undefined) cycleStart(activeCycle);
      if (flushing) return flushing;
      var sent = 0;
      function next() {
        var entries = read().filter(function(row){
          return !(reviewed||[]).some(function(copy){return JSON.stringify(copy)===JSON.stringify(row);});
        });
        var entry = entries.filter(function(item){ return activeCycle === undefined || item[1] === activeCycle; })[0];
        if (!entry) return {sent:sent,pending:entries.length,blocked:entries.length};
        if ((conflicts||[]).some(function(conflict){
          var event=conflict.event;
          return Array.isArray(event)?event[1]===entry[1]&&event[2]===entry[2]
            :event&&event.cycle===entry[1]&&event.day===entry[2];
        })) return {sent:sent,pending:entries.length,error:'Fiche en conflit à vérifier par la direction'};
        var reviewedForDay=(reviewed||[]).filter(function(copy){return copy[1]===entry[1]&&copy[2]===entry[2];});
        return Promise.resolve().then(function(){ return append(entry.slice(),reviewedForDay); }).then(function(result){
          if (!result || result.ok !== true) return {sent:sent,pending:read().length,error:result && result.error || 'Synchronisation en attente'};
          var current = readState();
          current.pending = current.pending.filter(function(item){ return item[0] !== entry[0]; });
          writeState(current);
          sent++;
          return next();
        });
      }
      flushing = Promise.resolve().then(next).then(function(result){ flushing=null; return result; }, function(error){
        flushing=null;
        return {sent:sent,error:error && error.message || 'Synchronisation en attente'};
      });
      return flushing;
    }

    return {read:read,events:events,enqueue:enqueue,flush:flush};
  }

  function createController(options) {
    options = options || {};
    if (typeof options.readRemote !== 'function' || typeof options.createId !== 'function') {
      throw new TypeError('Configuration du parcours invalide');
    }
    var queue = createQueue(options.storage, options.append, options.namespace);
    var lastRemote = null, decisions = [], loadVersion = 0;

    function requireConnection() {
      if (typeof options.isOnline === 'function' && !options.isOnline()) {
        throw new Error('Connexion requise pour une nouvelle saisie');
      }
    }

    function conflictRows(journal) {
      var rows=[];
      journal.conflicts.forEach(function(conflict){
        var row=conflict.row;
        if (row && !rows.some(function(item){return JSON.stringify(item)===JSON.stringify(row);})) rows.push(row);
      });
      return rows;
    }

    function saveDraft(cycle, day, answers) {
      requireConnection();
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new TypeError('Réponses invalides');
      var data={answers:answers};
      addReviewMarker(data,cycle,day);
      var payload = JSON.stringify(data);
      if (payload.length > 12000) throw new RangeError('Réponses trop volumineuses');
      var row = [options.createId(),cycle,day,'brouillon',payload];
      readJournal([row]);
      queue.enqueue(row);
      return row.slice();
    }

    function saveUnknown(cycle, day, answers, question, animalId, eventId) {
      requireConnection();
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)
        || typeof question !== 'string' || !/^[a-zA-Z_]{1,80}$/.test(question)
        || (['weighing','protocol'].indexOf(question)>=0 && (typeof animalId!=='string' || !animalId.trim() || animalId.length>128))
        || (question==='protocol' && (typeof eventId!=='string' || !eventId.trim() || eventId.length>128))) throw new TypeError('Réponses invalides');
      var payloadData={answers:answers,unknownQuestion:question};
      addReviewMarker(payloadData,cycle,day);
      if (['weighing','protocol'].indexOf(question)>=0) payloadData.unknownAnimal=animalId;
      if (question==='protocol') payloadData.unknownAct=eventId;
      var payload = JSON.stringify(payloadData);
      if (payload.length > 12000) throw new RangeError('Réponses trop volumineuses');
      var row = [options.createId(),cycle,day,'incertain',payload];
      readJournal([row]);
      queue.enqueue(row);
      return row.slice();
    }

    function saveFinished(cycle, day, answers, assessmentOptions, late, metadata) {
      try { requireConnection(); }
      catch (error) { return Promise.resolve({ok:false,error:error.message}); }
      var result=completionResult(answers,Object.assign({},assessmentOptions,{day:day,late:late}));
      if (!result) return Promise.resolve({ok:false,error:'Fiche incomplète'});
      return load().then(function(loaded){
        var key=cycle+'|'+day;
        if (loaded.journal.conflicts.some(function(conflict){
          return conflict.row[1]===cycle && conflict.row[2]===day;
        })) return {ok:false,error:'Fiche en conflit à vérifier par la direction'};
        var existing=loaded.journal.days[key];
        if (existing && existing.status==='termine') return {ok:true,row:[existing.id,existing.cycle,existing.day,existing.status,JSON.stringify(existing.payload)],existing:true};
        if (existing && existing.status==='incertain') return {ok:false,error:'Fiche déjà déclarée incomplète'};
        metadata=metadata||{};
        if (metadata.cycleTotal!==undefined) {
          if (!Number.isSafeInteger(metadata.cycleTotal)||metadata.cycleTotal<0) return {ok:false,error:'Total de cycle invalide'};
          result.cycleTotal=metadata.cycleTotal;
        }
        if (metadata.scoreExemptRanges!==undefined) {
          try { result.scoreExemptRanges=validateScoreExemptRanges(metadata.scoreExemptRanges,cycleStart(cycle),day); }
          catch (error) { return {ok:false,error:'Plages d’exemption invalides'}; }
        }
        var payload={answers:answers,reward:result};
        addReviewMarker(payload,cycle,day);
        if (assessmentOptions && typeof assessmentOptions.sopDue==='boolean') payload.sopDue=assessmentOptions.sopDue;
        var serialized=JSON.stringify(payload);
        if (serialized.length>12000) return {ok:false,error:'Réponses trop volumineuses'};
        requireConnection();
        var row=[options.createId(),cycle,day,'termine',serialized];
        readJournal([row]);
        queue.enqueue(row);
        return {ok:true,row:row.slice(),existing:false};
      }).catch(function(error){return {ok:false,error:error&&error.message||'Finalisation impossible'};});
    }

    function mergeRemote(remote, choices) {
        var pending = queue.read();
        var pendingIds = {};
        var remoteEvents = {};
        pending.forEach(function(entry){ pendingIds[entry[0]] = true; });
        remote.forEach(function(entry){
          if (Array.isArray(entry) && entry.length) remoteEvents[entry[0]] = JSON.stringify(entry);
        });
        var missing = queue.events().filter(function(entry){
          return !pendingIds[entry[0]] && remoteEvents[entry[0]] !== JSON.stringify(entry);
        });
        var raw=readJournal(remote.concat(missing,pending)), shared=readJournal(remote);
        var verified=verifiedConflictChoices(shared,raw,choices,missing.concat(pending));
        var reviewed=verified.filter(isReleasedConflictChoice)
          .map(function(choice){return choice.copie;});
        var manualReview=verified.filter(function(choice){return choice.choix==='copie'&&!isReleasedConflictChoice(choice);})
          .map(function(choice){return choice.copie;});
        function kept(row) {
          return !reviewed.some(function(copy){return JSON.stringify(copy)===JSON.stringify(row);});
        }
        missing=missing.filter(kept);
        pending=pending.filter(kept);
        var unlinked=[],parents={};
        missing.concat(pending).forEach(function(row){
          var key=row[1]+'|'+row[2],choices=verified.filter(function(choice){
            return isReleasedConflictChoice(choice)&&choice.cycle===row[1]&&choice.day===row[2];
          });
          if (!choices.length || remote.some(function(item){return JSON.stringify(item)===JSON.stringify(row);})) return;
          var current=shared.days[key],marker=JSON.parse(row[4])._review;
          if (!Object.prototype.hasOwnProperty.call(parents,key)) parents[key]=current&&current.id;
          var expected=choices.map(function(choice){return choice.id;}).sort();
          if (!marker || marker.parent!==parents[key] || !Array.isArray(marker.decisions)
            || JSON.stringify(marker.decisions.slice().sort())!==JSON.stringify(expected)) {
            unlinked.push(row);
          } else parents[key]=row[0];
        });
        function linked(row) {
          return !unlinked.some(function(item){return JSON.stringify(item)===JSON.stringify(row);});
        }
        var journal=readJournal(remote.concat(missing.filter(linked),pending.filter(linked)));
        journal.conflicts=journal.conflicts.filter(function(conflict){
          return !reviewed.some(function(copy){return JSON.stringify(copy)===JSON.stringify(conflict.row);});
        });
        unlinked.forEach(function(row){
          if (!journal.conflicts.some(function(conflict){return JSON.stringify(conflict.row)===JSON.stringify(row);})) {
            journal.conflicts.push({reason:'unlinked_review',event:row.slice(),row:row.slice()});
          }
        });
        return {journal:journal,safetyJournal:raw,reviewed:reviewed,
          reviewedChoices:verified.filter(isReleasedConflictChoice),
          manualReview:manualReview,confirmed:missing.length===0,
          pending:pending.length,pendingEvents:pending.map(function(row){return row.slice();}),
          error:missing.length?'Réponses locales absentes du journal partagé':''};
    }

    function addReviewMarker(payload,cycle,day) {
      if (!lastRemote || !decisions.length) return;
      var merged=mergeRemote(lastRemote,decisions);
      var choices=merged.reviewedChoices.filter(function(choice){return choice.cycle===cycle&&choice.day===day;});
      if (!choices.length) return;
      if (merged.journal.conflicts.some(function(conflict){return conflict.row[1]===cycle&&conflict.row[2]===day;})) {
        throw new Error('Fiche en conflit à vérifier par la direction');
      }
      var current=merged.journal.days[cycle+'|'+day];
      if (!current) throw new Error('Fiche publiée indisponible');
      payload._review={parent:current.id,decisions:choices.map(function(choice){return choice.id;}).sort()};
    }

    function loadLocal() {
      var pendingEvents=queue.read();
      if (lastRemote) {
        var merged = mergeRemote(lastRemote,decisions);
        merged.confirmed = false;
        merged.pendingEvents = pendingEvents;
        return merged;
      }
      return {journal:readJournal(queue.events()),confirmed:false,pending:pendingEvents.length,pendingEvents:pendingEvents,
        error:'Journal partagé non vérifié'};
    }

    function conflictCopies(cycle, day) {
      cycleStart(cycle);
      parseDay(day);
      if (!lastRemote) throw new Error('Journal partagé non vérifié');
      var conflicts=mergeRemote(lastRemote,decisions).journal.conflicts;
      return queue.events().filter(function(row){
        if (row[1]!==cycle || row[2]!==day) return false;
        return conflicts.some(function(conflict){
          return JSON.stringify(conflict.row)===JSON.stringify(row);
        });
      }).map(function(row){return row.slice();});
    }

    function load() {
      var version=++loadVersion;
      decisions=[];
      function ensureCurrent() {
        if (version!==loadVersion) throw new Error('Vérification remplacée; réessayez');
      }
      return Promise.resolve().then(function(){ return options.readRemote(); }).then(function(result){
        ensureCurrent();
        if (!result || result.ok !== true || !Array.isArray(result.values)) throw new Error('Journal partagé indisponible');
        var remote=result.values.slice(), initial=mergeRemote(remote,[]), copies=conflictRows(initial.journal);
        var conflictDays=copies.map(function(row){return row[1]+'|'+row[2];});
        queue.events().forEach(function(row){
          if (conflictDays.indexOf(row[1]+'|'+row[2])<0
            || remote.some(function(item){return JSON.stringify(item)===JSON.stringify(row);})
            || copies.some(function(item){return JSON.stringify(item)===JSON.stringify(row);})) return;
          copies.push(row);
        });
        lastRemote=remote;
        if (!copies.length || typeof options.readDecisions!=='function') return initial;
        return Promise.resolve(options.readDecisions(copies)).then(function(result){
          ensureCurrent();
          if (!result || result.ok!==true || !Array.isArray(result.decisions)) throw new Error(result&&result.error||'Décisions impossibles à vérifier');
          decisions=result.decisions.slice();
          return mergeRemote(lastRemote,decisions);
        });
      }).catch(function(error){
        if (version===loadVersion) decisions=[];
        var fallback=lastRemote?mergeRemote(lastRemote,[]):{journal:readJournal(queue.events()),pending:queue.read().length};
        fallback.confirmed=false;
        fallback.error=error && error.message || 'Journal partagé indisponible';
        return fallback;
      });
    }

    return {saveDraft:saveDraft,saveUnknown:saveUnknown,saveFinished:saveFinished,load:load,loadLocal:loadLocal,conflictCopies:conflictCopies,
      flush:function(cycle){
        cycleStart(cycle);
        if (typeof options.readDecisions!=='function') return queue.flush(cycle);
        return load().then(function(loaded){
          if (!loaded.confirmed || loaded.error) return {sent:0,pending:loaded.pending,error:loaded.error||'Journal partagé non confirmé',data:loaded};
          return queue.flush(cycle,loaded.reviewed,loaded.journal.conflicts).then(function(result){
            if (result.error) result.data=loaded;
            return result;
          });
        });
      }};
  }

  function createDeathReportQueue(storage, send, namespace) {
    if (!storage || typeof storage.getItem!=='function' || typeof storage.setItem!=='function'
      || typeof send!=='function' || typeof namespace!=='string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(namespace)) {
      throw new TypeError('File des signalements invalide');
    }
    var key='boanr_death_reports_v1_'+namespace,flushing=null;
    function validate(report) {
      if (!report || typeof report!=='object' || Array.isArray(report)
        || typeof report.id!=='string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(report.id)
        || typeof report.cycle!=='string' || typeof report.day!=='string'
        || typeof report.animalId!=='string' || !report.animalId.trim() || report.animalId.length>128
        || report.animalId.trim()==='__tous__'
        || typeof report.description!=='string' || !report.description.trim() || report.description.length>500
        || !report.health || typeof report.health!=='object' || Array.isArray(report.health)) {
        throw new Error('Signalement invalide');
      }
      var start=cycleStart(report.cycle);
      parseDay(report.day);
      if (report.day<start) throw new Error('Signalement antérieur au cycle');
      var allowed=['treatment','cost','result','bodyCondition','mucosa','sopLabel','sopId'];
      if (Object.keys(report.health).some(function(field){return allowed.indexOf(field)<0;})
        || allowed.some(function(field){
          return typeof report.health[field]!=='string'||report.health[field].length>500;
        }) || JSON.stringify(report).length>12000) throw new Error('Détails du signalement invalides');
    }
    function readState() {
      var raw=storage.getItem(key);
      if (raw===null) return {events:[],pending:[]};
      var state=JSON.parse(raw);
      if (!state || !Array.isArray(state.events) || !Array.isArray(state.pending)) throw new Error('File des signalements illisible');
      var ids=Object.create(null);
      state.events.forEach(function(report){
        validate(report);
        if (ids[report.id]) throw new Error('Signalements locaux en double');
        ids[report.id]=true;
      });
      var pendingIds=Object.create(null);
      state.pending.forEach(function(id){
        if (typeof id!=='string'||!ids[id]||pendingIds[id]) throw new Error('File des signalements incohérente');
        pendingIds[id]=true;
      });
      return state;
    }
    function writeState(state) {
      var raw=JSON.stringify(state);
      storage.setItem(key,raw);
      if (storage.getItem(key)!==raw) throw new Error('Enregistrement local du signalement impossible');
    }
    function enqueue(report) {
      validate(report);
      var state=readState(),serialized=JSON.stringify(report);
      var existing=state.events.filter(function(item){return item.id===report.id;})[0];
      if (existing) {
        if (JSON.stringify(existing)!==serialized) throw new Error('Identifiant de signalement déjà utilisé');
        return;
      }
      state.events.push(JSON.parse(serialized));
      state.pending.push(report.id);
      writeState(state);
    }
    function flush(activeCycle) {
      cycleStart(activeCycle);
      if (flushing) return flushing;
      var sent=0;
      function next() {
        var state=readState();
        var report=state.events.filter(function(item){
          return item.cycle===activeCycle&&state.pending.indexOf(item.id)>=0;
        })[0];
        if (!report) return {sent:sent,pending:state.pending.length,blocked:state.pending.length};
        return Promise.resolve().then(function(){return send(JSON.parse(JSON.stringify(report)));}).then(function(result){
          if (!result||result.ok!==true||result.confirmed!==true) return {sent:sent,pending:readState().pending.length,error:result&&result.error||'Envoi à vérifier'};
          var current=readState();
          current.pending=current.pending.filter(function(id){return id!==report.id;});
          writeState(current);
          sent++;
          return next();
        });
      }
      flushing=Promise.resolve().then(next).then(function(result){flushing=null;return result;},function(error){
        flushing=null;
        return {sent:sent,error:error&&error.message||'Envoi à vérifier'};
      });
      return flushing;
    }
    return {read:readState,enqueue:enqueue,flush:flush};
  }

  return {
    scoreActivationDay: scoreActivationDay,
    cycleKey: cycleKey,
    questionnaireDay: questionnaireDay,
    scheduledChecks: scheduledChecks,
    sopDue: sopDue,
    sopStatus: sopStatus,
    protocolWeighingDue: protocolWeighingDue,
    protocolWeighingState: protocolWeighingState,
    cycleWeekNumber: cycleWeekNumber,
    previousDraftDay: previousDraftDay,
    questionsForDay: questionsForDay,
    answerForQuestion: answerForQuestion,
    weighingStatus: weighingStatus,
    protocolTasks: protocolTasks,
    dailyQuestions: dailyQuestions,
    assessDaily: assessDaily,
    dayPoints: dayPoints,
    completionReward: completionReward,
    cycleScoreArchive: cycleScoreArchive,
    completionResult: completionResult,
    weatherNotice: weatherNotice,
    dailyFicheRow: dailyFicheRow,
    incidentFicheRow: incidentFicheRow,
    pendingDeathAnimalIds: pendingDeathAnimalIds,
    weeklyFicheRow: weeklyFicheRow,
    sopChecklistRow: sopChecklistRow,
    cycleScore: cycleScore,
    scoreThrough: scoreThrough,
    readJournal: readJournal,
    verifiedConflictChoices: verifiedConflictChoices,
    isReleasedConflictChoice: isReleasedConflictChoice,
    createQueue: createQueue,
    createDeathReportQueue: createDeathReportQueue,
    createController: createController
  };
});