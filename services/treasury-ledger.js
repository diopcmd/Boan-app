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
    isMonth:isMonth,isDay:isDay,monthOf:monthOf,safeAmount:safeAmount,eventsFromRows:eventsFromRows,
    replay:replay,savingsFromRows:savingsFromRows,savingsBalances:savingsBalances};
});
