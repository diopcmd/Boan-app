'use strict';

async function runLocked(options, operation) {
  options=options||{};
  if (!options.store||typeof options.store.reserve!=='function'
    ||typeof options.store.release!=='function'||typeof operation!=='function') {
    return {ok:false,status:503,error:'Verrou financier indisponible'};
  }
  var reservation;
  try {
    reservation=await options.store.reserve(options.key,options.record,options.ttlSeconds||60);
  } catch (error) {
    return {ok:false,status:503,error:'Verrou financier indisponible; aucune écriture effectuée'};
  }
  if (!reservation||reservation.state!=='reserved') {
    return {ok:false,status:409,error:'Une écriture financière est en cours; réessaie dans un instant'};
  }
  var result,operationError;
  try {
    result=await operation();
  } catch (error) {
    operationError=error;
  }
  var released=false,releaseError;
  try {
    released=await options.store.release(options.key,reservation.value);
  } catch (error) {
    releaseError=error;
  }
  if (operationError) {
    if (releaseError||!released) throw new Error('Écriture financière à vérifier; le verrou expirera automatiquement.');
    throw operationError;
  }
  if (releaseError||!released) {
    var warning='Le verrou expirera automatiquement sous une minute.';
    result=Object.assign({},result||{ok:false,error:'Écriture financière à vérifier'});
    if(result.ok) result.warning='Écriture confirmée; '+warning;
    else result.error=(result.error||'Écriture financière à vérifier')+' '+warning;
  }
  return result;
}

module.exports={runLocked:runLocked};
