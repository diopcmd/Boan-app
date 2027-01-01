(function(root,factory){
  var api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  if(root) root.BoanTreasuryLedger=api;
})(typeof self!=='undefined'?self:typeof globalThis!=='undefined'?globalThis:null,function(){
  'use strict';
  var CATEGORIES=[
    {id:'salaries',label:'Salaires'},
    {id:'security',label:'Réserve de sécurité'},
    {id:'food',label:'Provision alimentaire'},
    {id:'veterinary',label:'Frais vétérinaires'},
    {id:'wifi',label:'Wifi'},
    {id:'utilities',label:'Factures eau et électricité'},
    {id:'transport',label:'Transport'}
  ];
  var SAVINGS_CATEGORIES=[
    {id:'next_cycle',label:'Épargne pour le cycle suivant'},
    {id:'debt_repayment',label:'Épargne pour le remboursement des dettes'}
  ];
  var EVENT_COLUMNS=11;
  var CYCLE_OPENING_HEADERS=['ID','Début cycle','Numéro cycle','Solde déclaré',
    'Salaires','Sécurité','Aliment','Vétérinaire','Wifi','Eau et électricité','Transport','Saisi le'];
  var CYCLE_EVENT_HEADERS=['ID','Type','Date réelle','Saisi le','Rôle','Mois','Poste','Montant FCFA','Libellé','Motif','Écriture liée','Cycle'];

  function isMonth(value){return typeof value==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(value);}
  function isDay(value){
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    var date=new Date(value+'T00:00:00Z');
    return isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
  }
  function monthOf(date){return isDay(date)?date.slice(0,7):'';}
  function safeAmount(value){
    var number=Number(value);
    return Number.isSafeInteger(number)&&number>0?number:null;
  }
  function nonnegativeAmount(value){
    if(typeof value!=='number'&&(typeof value!=='string'||!/^\d+$/.test(value.trim()))) return null;
    var number=Number(value);
    return Number.isSafeInteger(number)&&number>=0?number:null;
  }
  function cycleOpeningFromInput(input){
    if(!input||typeof input!=='object'||Array.isArray(input)||!isDay(input.date)
      ||!Number.isSafeInteger(Number(input.number))||Number(input.number)<1||Number(input.number)>999999
      ||!input.envelopes||typeof input.envelopes!=='object'||Array.isArray(input.envelopes)) {
      throw new Error('Ouverture financière invalide');
    }
    var available=nonnegativeAmount(input.available),envelopes={};
    if(available===null||Object.keys(input.envelopes).length!==CATEGORIES.length) throw new Error('Renseigne tous les soldes, y compris zéro');
    var allocated=0;
    CATEGORIES.forEach(function(category){
      if(!Object.prototype.hasOwnProperty.call(input.envelopes,category.id)) throw new Error('Poste financier manquant : '+category.label);
      var value=nonnegativeAmount(input.envelopes[category.id]);
      if(value===null) throw new Error('Renseigne un montant valide pour '+category.label);
      if(value>available-allocated) throw new Error('Le total des enveloppes dépasse le solde déclaré');
      allocated+=value;
      envelopes[category.id]=value;
    });
    return {date:input.date,number:Number(input.number),available:available,envelopes:envelopes};
  }
  function cycleOpeningsFromRows(rows){
    var entries=nonemptyRows(rows,'des ouvertures de cycle'),ids={},cycles={};
    if(!entries.length||entries[0].index!==0||JSON.stringify(entries[0].row)!==JSON.stringify(CYCLE_OPENING_HEADERS)) {
      throw new Error('En-têtes des ouvertures de cycle invalides');
    }
    return entries.slice(1).map(function(item){
      var row=item.row,envelopes={};
      if(row.length!==12||typeof row[0]!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(row[0])
        ||!isTimestamp(row[11])) throw new Error('Ouverture de cycle invalide à la ligne '+(item.index+1));
      CATEGORIES.forEach(function(category,index){envelopes[category.id]=row[index+4];});
      var opening=cycleOpeningFromInput({date:row[1],number:row[2],available:row[3],envelopes:envelopes});
      var key=opening.date+'#'+opening.number;
      if(ids[row[0]]||cycles[key]) throw new Error('Ouverture de cycle en double : '+key);
      ids[row[0]]=true;cycles[key]=true;
      opening.id=row[0];opening.enteredAt=row[11];
      return opening;
    });
  }
  function isTimestamp(value){
    return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(value)&&isFinite(Date.parse(value));
  }
  function validTreasuryEvent(event){
    if(!event||typeof event.id!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(event.id)
      ||['allocation','opening','expense','reversal','allocation_reversal','opening_reversal'].indexOf(event.kind)<0
      ||!isDay(event.date)||!isMonth(event.month)||monthOf(event.date)!==event.month||!safeAmount(event.amount)
      ||['fondateur','rga'].indexOf(event.role)<0||!isTimestamp(event.enteredAt)
      ||typeof event.label!=='string'||!event.label.trim()||event.label.length>120
      ||typeof event.reason!=='string'||event.reason.length>300
      ||typeof event.linkedId!=='string'
      ||!CATEGORIES.some(function(category){return category.id===event.category;})) return false;
    if(event.kind==='allocation') return event.role==='fondateur'&&event.linkedId==='';
    if(event.kind==='opening') return event.role==='fondateur'&&event.date===event.month+'-01'&&event.category!=='security'&&event.linkedId==='';
    if(event.kind==='expense') return event.category!=='security'&&event.linkedId==='';
    return event.role==='fondateur'&&event.linkedId.length>0&&event.reason.trim().length>=3;
  }
  function nonemptyRows(rows,label){
    if(!Array.isArray(rows)) throw new Error('Journal '+label+' invalide');
    var result=[];
    rows.forEach(function(row,index){
      if(row===null||row===undefined) return;
      if(!Array.isArray(row)) throw new Error('Ligne de '+label+' invalide ('+(index+1)+')');
      if(row.some(function(cell){return cell!==''&&cell!==null&&cell!==undefined;})) result.push({row:row,index:index});
    });
    return result;
  }
  function eventsFromRows(rows){
    return nonemptyRows(rows,'de trésorerie').filter(function(item){return item.row[0]!=='ID';})
      .map(function(item){
        var row=item.row,index=item.index;
        if(row.length<8||row.length>EVENT_COLUMNS) throw new Error('Ligne de trésorerie invalide ('+(index+1)+')');
        var event={id:String(row[0]||''),kind:String(row[1]||''),date:String(row[2]||''),enteredAt:String(row[3]||''),
          role:String(row[4]||''),month:String(row[5]||''),category:String(row[6]||''),amount:Number(row[7]),
          label:String(row[8]||''),reason:String(row[9]||''),linkedId:String(row[10]||'')};
        if(!validTreasuryEvent(event)) throw new Error('Ligne de trésorerie invalide ('+(index+1)+')');
        return event;
      });
  }
  function cycleEventsFromRows(rows,openings){
    var entries=nonemptyRows(rows,'des mouvements par cycle'),ids={};
    if(!entries.length||entries[0].index!==0||JSON.stringify(entries[0].row)!==JSON.stringify(CYCLE_EVENT_HEADERS)
      ||!Array.isArray(openings)) throw new Error('En-têtes des mouvements par cycle invalides');
    return entries.slice(1).map(function(item){
      var row=item.row,match=typeof row[11]==='string'&&/^(\d{4}-\d{2}-\d{2})#([1-9]\d*)$/.exec(row[11]);
      if(row.length!==12||!match) throw new Error('Cycle financier invalide à la ligne '+(item.index+1));
      var opening=openings.filter(function(candidate){return candidate.date===match[1]&&candidate.number===Number(match[2]);});
      if(opening.length!==1) throw new Error('Ouverture financière introuvable pour '+row[11]);
      var event=eventsFromRows([row.slice(0,11)])[0];
      if(!event||ids[event.id]||event.date<opening[0].date||event.kind==='opening'||event.kind==='opening_reversal') {
        throw new Error('Mouvement financier incompatible à la ligne '+(item.index+1));
      }
      ids[event.id]=true;event.cycle=row[11];
      return event;
    });
  }
  function cycleEventsFromData(events,openings){
    if(!Array.isArray(events)) throw new Error('Mouvements financiers par cycle invalides');
    return cycleEventsFromRows([CYCLE_EVENT_HEADERS].concat(events.map(function(event){
      if(!event||typeof event!=='object'||Array.isArray(event)) throw new Error('Mouvement financier par cycle invalide');
      return [event.id,event.kind,event.date,event.enteredAt,event.role,event.month,event.category,
        event.amount,event.label,event.reason,event.linkedId,event.cycle];
    })),openings);
  }
  function replayCycle(opening,events,targetMonth){
    if(!opening||!Array.isArray(events)) return {ok:false,error:'Ouverture de cycle indisponible'};
    var validated;
    try {validated=cycleOpeningFromInput(opening);} catch(error) {return {ok:false,error:error.message};}
    if(targetMonth<validated.date.slice(0,7)) return {ok:false,error:'Mois antérieur à l’ouverture du cycle'};
    var total=CATEGORIES.reduce(function(sum,category){return sum+validated.envelopes[category.id];},0);
    var seed=CATEGORIES.map(function(category){
      var amount=validated.envelopes[category.id]+(category.id==='security'?validated.available-total:0);
      return {id:'cycle_opening_seed_'+category.id,kind:'allocation',date:validated.date,
        enteredAt:'2000-01-01T00:00:00.000Z',role:'fondateur',month:validated.date.slice(0,7),
        category:category.id,amount:amount,label:'Solde initial déclaré',reason:'',linkedId:''};
    }).filter(function(event){return event.amount>0;});
    return replay(seed.concat(events),targetMonth);
  }
  function compareEvents(a,b){
    return a.date<b.date?-1:a.date>b.date?1:
      a.kind==='opening'&&b.kind!=='opening'?-1:b.kind==='opening'&&a.kind!=='opening'?1:
      a.enteredAt<b.enteredAt?-1:a.enteredAt>b.enteredAt?1:a.id<b.id?-1:a.id>b.id?1:0;
  }
  function replay(events,targetMonth){
    if(!isMonth(targetMonth)) return {ok:false,error:'Mois invalide'};
    events=Array.isArray(events)?events:[];
    var ids={}, reversed={}, openings={};
    for(var i=0;i<events.length;i++){
      var event=events[i];
      if(!validTreasuryEvent(event)||ids[event.id]) return {ok:false,error:'Écriture financière invalide ou identifiant dupliqué'};
      ids[event.id]=true;
      if(event.kind==='reversal'||event.kind==='allocation_reversal'||event.kind==='opening_reversal'){
        if(reversed[event.linkedId]) return {ok:false,error:'Une écriture ne peut être annulée qu’une fois'};
        reversed[event.linkedId]=event.id;
      }
    }
    for(var j=0;j<events.length;j++){
      var checked=events[j];
      if(checked.kind==='opening'){
        var openingKey=checked.month+'|'+checked.category;
        if(openings[openingKey]&&!reversed[openings[openingKey]]) return {ok:false,error:'Consommé d’ouverture dupliqué : '+openingKey};
        openings[openingKey]=checked.id;
      }
      if(checked.kind==='reversal'||checked.kind==='allocation_reversal'||checked.kind==='opening_reversal'){
        var original=events.find(function(candidate){return candidate.id===checked.linkedId;});
        var expected=checked.kind==='reversal'?'expense':checked.kind==='allocation_reversal'?'allocation':'opening';
        if(!original||original.kind!==expected||original.month!==checked.month||original.date!==checked.date
          ||original.category!==checked.category||original.amount!==checked.amount) {
          return {ok:false,error:'Annulation liée invalide : '+checked.id};
        }
      }
    }
    var relevant=events.filter(function(event){return event.month<=targetMonth;});
    var months=relevant.map(function(event){return event.month;}).filter(isMonth);
    if(!months.length) months=[targetMonth];
    var first=months.sort()[0], firstParts=first.split('-'), lastParts=targetMonth.split('-');
    var start=Number(firstParts[0])*12+Number(firstParts[1])-1;
    var end=Number(lastParts[0])*12+Number(lastParts[1])-1;
    var pool=0, selected=null, monthly={};
    function emptyMonth(month){
      var categories={};
      CATEGORIES.forEach(function(category){categories[category.id]={id:category.id,label:category.label,allocated:0,opening:0,spent:0,ownConsumed:0,poolUsed:0,remaining:0};});
      return {month:month,categories:categories,budgetTotal:0,spentTotal:0,openingTotal:0,poolStart:0,poolAllocated:0,poolUsed:0,poolBalance:0,available:0};
    }
    for(var serial=start;serial<=end;serial++){
      var year=Math.floor(serial/12),monthNum=serial%12+1;
      var month=String(year)+'-'+(monthNum<10?'0':'')+String(monthNum);
      var result=emptyMonth(month), own={}, transactions=[];
      CATEGORIES.forEach(function(category){own[category.id]=0;});
      result.poolStart=pool;
      var inMonth=events.filter(function(event){return event.month===month;});
      inMonth.forEach(function(event){
        if(event.kind==='allocation'&&!reversed[event.id]){
          var amount=safeAmount(event.amount);
          if(!amount||!result.categories[event.category]) return;
          result.categories[event.category].allocated+=amount;
          result.budgetTotal+=amount;
          if(event.category==='security'){pool+=amount;result.poolAllocated+=amount;}
          else own[event.category]+=amount;
        }else if(event.kind==='opening'&&!reversed[event.id]){
          transactions.push(event);
        }else if(event.kind==='expense'&&!reversed[event.id]){
          transactions.push(event);
        }
      });
      transactions.sort(compareEvents);
      for(var t=0;t<transactions.length;t++){
        var transaction=transactions[t], categoryState=result.categories[transaction.category];
        var amount=safeAmount(transaction.amount);
        if(!amount||!categoryState) return {ok:false,error:'Écriture invalide : '+transaction.id};
        var fromOwn=Math.min(own[transaction.category],amount);
        var fromPool=amount-fromOwn;
        if(fromPool>pool) return {ok:false,error:'Budget insuffisant pour '+categoryState.label+' le '+transaction.date};
        own[transaction.category]-=fromOwn;
        pool-=fromPool;
        categoryState.ownConsumed+=fromOwn;
        categoryState.poolUsed+=fromPool;
        result.poolUsed+=fromPool;
        if(transaction.kind==='opening'){
          categoryState.opening+=amount;
          result.openingTotal+=amount;
        }else{
          categoryState.spent+=amount;
          result.spentTotal+=amount;
        }
      }
      CATEGORIES.forEach(function(category){
        result.categories[category.id].remaining=own[category.id];
        result.available+=own[category.id];
      });
      result.poolBalance=pool;
      result.available+=pool;
      if(month<targetMonth){
        CATEGORIES.forEach(function(category){
          if(category.id!=='security') pool+=own[category.id];
        });
        result.poolBalance=pool;
        result.available=pool;
      }
      monthly[month]=result;
      if(month===targetMonth) selected=result;
    }
    return {ok:true,month:selected||emptyMonth(targetMonth),months:monthly};
  }
  function savingsFromRows(rows){
    var events=nonemptyRows(rows,'d’épargne').filter(function(item){return item.row[0]!=='ID';})
      .map(function(item){
        var row=item.row,index=item.index;
        if(!Array.isArray(row)||row.length<8||row.length>9) throw new Error('Ligne d’épargne invalide ('+(index+1)+')');
        return {id:String(row[0]||''),kind:String(row[1]||''),date:String(row[2]||''),enteredAt:String(row[3]||''),
          role:String(row[4]||''),category:String(row[5]||''),amount:Number(row[6]),label:String(row[7]||''),linkedId:String(row[8]||'')};
      });
    savingsBalances(events);
    return events;
  }
  function validSavingsEvent(event){
    return !!event&&typeof event.id==='string'&&/^[a-zA-Z0-9_-]{16,80}$/.test(event.id)
      &&['opening','add','consume'].indexOf(event.kind)>=0&&isDay(event.date)&&isTimestamp(event.enteredAt)
      &&event.role==='fondateur'&&SAVINGS_CATEGORIES.some(function(category){return category.id===event.category;})
      &&!!safeAmount(event.amount)&&typeof event.label==='string'&&!!event.label.trim()&&event.label.length<=120
      &&event.linkedId==='';
  }
  function savingsBalances(events){
    if(!Array.isArray(events)) throw new Error('Journal d’épargne invalide');
    var result={};
    SAVINGS_CATEGORIES.forEach(function(category){result[category.id]={id:category.id,label:category.label,initial:0,added:0,consumed:0,balance:0,opened:false};});
    var ids={};
    events.forEach(function(event){
      if(!validSavingsEvent(event)||ids[event.id]) {
        throw new Error('Ligne d’épargne invalide'+(event&&event.id?' : '+event.id:''));
      }
      ids[event.id]=true;
    });
    var ordered=events.slice().sort(function(a,b){
      return a.date<b.date?-1:a.date>b.date?1:a.enteredAt<b.enteredAt?-1:a.enteredAt>b.enteredAt?1:a.id<b.id?-1:a.id>b.id?1:0;
    });
    ordered.forEach(function(event){
      var state=event&&result[event.category],amount=event&&safeAmount(event.amount);
      if(event.kind==='opening'){
        if(state.opened) throw new Error('Montant initial d’épargne dupliqué : '+event.category);
        state.opened=true;
        state.initial+=amount;
        state.balance+=amount;
      }else{
        if(!state.opened) throw new Error('Mouvement d’épargne sans montant initial : '+event.category);
        if(event.kind==='consume'&&amount>state.balance) throw new Error('Solde d’épargne insuffisant dans l’historique : '+event.category);
        if(event.kind==='add'){state.added+=amount;state.balance+=amount;}
        else {state.consumed+=amount;state.balance-=amount;}
      }
    });
    Object.keys(result).forEach(function(id){
      delete result[id].opened;
    });
    return result;
  }
  return {CATEGORIES:CATEGORIES,SAVINGS_CATEGORIES:SAVINGS_CATEGORIES,EVENT_COLUMNS:EVENT_COLUMNS,
    CYCLE_OPENING_HEADERS:CYCLE_OPENING_HEADERS,CYCLE_EVENT_HEADERS:CYCLE_EVENT_HEADERS,
    cycleOpeningFromInput:cycleOpeningFromInput,cycleOpeningsFromRows:cycleOpeningsFromRows,
    cycleEventsFromRows:cycleEventsFromRows,cycleEventsFromData:cycleEventsFromData,replayCycle:replayCycle,
    isMonth:isMonth,isDay:isDay,monthOf:monthOf,safeAmount:safeAmount,eventsFromRows:eventsFromRows,
    replay:replay,savingsFromRows:savingsFromRows,savingsBalances:savingsBalances};
});
