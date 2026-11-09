(function(root, factory) {
  var service = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = service;
  } else {
    root.BoanWeightEstimation = service;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  function parseDimension(value, label) {
    var raw = String(value === null || value === undefined ? '' : value).trim();
    var numeric = raw.replace(',', '.');
    var dimension = Number(numeric);
    if (!raw || !isFinite(dimension) || dimension <= 0) {
      throw new RangeError(label + ' doit être un nombre positif en centimètres');
    }
    return dimension;
  }

  function estimateWeightFromTape(chestGirthCm, bodyLengthCm) {
    var chestGirth = parseDimension(chestGirthCm, 'Le tour de poitrine');
    var bodyLength = parseDimension(bodyLengthCm, 'La longueur du corps');
    var estimatedWeight = chestGirth * chestGirth * bodyLength / 10840;
    if (!isFinite(estimatedWeight) || estimatedWeight <= 0) {
      throw new RangeError('Les mesures ne permettent pas de calculer un poids valide');
    }
    return estimatedWeight;
  }

  return { estimateWeightFromTape: estimateWeightFromTape };
});