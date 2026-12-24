(function(root,factory){
  var api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  if(root) root.BoanCycleSales=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  function day(value){
    var text=String(value||'').trim();
    var match=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if(match) text=match[3]+'-'+('0'+match[2]).slice(-2)+'-'+('0'+match[1]).slice(-2);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
    var date=new Date(text+'T00:00:00Z');
    return isFinite(date.getTime())&&date.toISOString().slice(0,10)===text?text:'';
  }
  function identity(start,number){
    var date=day(start),n=Number(number);
    if(!date||!Number.isSafeInteger(n)||n<1||n>999999) throw new Error('Identité du cycle invalide');
    return date+'#'+n;
  }
  function parseIdentity(value){
    var text=String(value||''),match=/^(\d{4}-\d{2}-\d{2})#([1-9]\d{0,5})$/.exec(text);
    if(!match||day(match[1])!==match[1]) throw new Error('Identité de cycle de vente invalide');
    return text;
  }
  function scopeRows(rows,start,number,end,column,label){
    if(!Array.isArray(rows)) throw new Error((label==='de vente'?'Historique des ventes':'Historique '+label)+' indisponible');
    var cycle=identity(start,number),from=day(start),to=end?day(end):'';
    if(end&&(!to||to<from)) throw new Error('Période '+label+' invalide');
    return rows.filter(function(row){
      if(!Array.isArray(row)) throw new Error('Ligne '+label+' invalide');
      var date=day(row[0]),recorded=String(row[column]||'').trim();
      if(!date) throw new Error('Date '+label+' invalide');
      if(recorded){
        recorded=parseIdentity(recorded);
        if(date<recorded.slice(0,10)) throw new Error('Date '+label+' antérieure au cycle enregistré');
        return recorded===cycle&&date>=from&&(!to||date<=to);
      }
      if(date>=from&&(!to||date<=to)){
        throw new Error((label==='de vente'?'Vente historique':'Ligne historique '+label)+' sans cycle identifié : vérification nécessaire avant calcul');
      }
      return false;
    });
  }
  function scope(rows,start,number,end){return scopeRows(rows,start,number,end,11,'de vente');}
  function scopeHealth(rows,start,number,end){return scopeRows(rows,start,number,end,11,'de santé');}
  function scopeIncidents(rows,start,number,end){
    if(!Array.isArray(rows)) throw new Error('Historique des incidents indisponible');
    var cycle=identity(start,number),from=day(start),to=end?day(end):'';
    if(end&&(!to||to<from)) throw new Error('Période des incidents invalide');
    return rows.filter(function(row){
      if(!Array.isArray(row)) throw new Error('Ligne d’incident invalide');
      var date=day(row[0]),recorded=String(row[7]||'').trim();
      if(!date) throw new Error('Date d’incident invalide');
      if(to&&date>to) return false;
      if(recorded){
        recorded=parseIdentity(recorded);
        if(date<recorded.slice(0,10)) throw new Error('Date d’incident antérieure au cycle enregistré');
        if(recorded===cycle) return true;
        if(recorded.slice(0,10)>from) return false;
      } else if(date>=from) {
        throw new Error('Incident historique sans cycle identifié : vérification nécessaire avant calcul');
      }
      var closed=String(row[6]||'').trim().toUpperCase()==='OUI';
      if(!closed) return true;
      var action=String(row[5]||''),match=/\b(\d{2}\/\d{2}\/\d{4})\b/.exec(action)||/\b(\d{4}-\d{2}-\d{2})\b/.exec(action);
      var decision=match?day(match[1]):'';
      return /non confirmé/i.test(action)&&(!decision||decision>from);
    });
  }
  return {day:day,identity:identity,parseIdentity:parseIdentity,scope:scope,scopeHealth:scopeHealth,scopeIncidents:scopeIncidents};
});
