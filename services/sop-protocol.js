(function(root, factory) {
  var protocol = factory();
  if (typeof module === 'object' && module.exports) module.exports = protocol;
  else root.BoanSopProtocol = protocol;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  return [
    {id:'sop_std_ad3e_j1',        j:1,   ico:'\ud83d\udc89', label:'Vitamine AD3E — intégration',      type:'sante', note:'Nécessité et modalités à confirmer avec le vétérinaire'},
    {id:'sop_std_depar_int_j7',   j:7,   ico:'\ud83d\udc8a', label:'Déparasitage interne',             type:'sante', note:'Nécessité, calendrier et traitement à confirmer avec le vétérinaire'},
    {id:'sop_std_stress_j14',     j:14,  ico:'\ud83e\ude7a', label:'Contrôle stress de transit',       type:'sante', note:'Observation générale — appétit, selles, comportement'},
    {id:'sop_std_pesee1_j30',     j:30,  ico:'\u2696\ufe0f', label:'1ère pesée + bilan santé',         type:'pesee', note:'Peser chaque bête + noter état corporel + BCS'},
    {id:'sop_std_ppcb1_j45',      j:45,  ico:'\ud83d\udc89', label:'Vaccination PPCB (1ère dose)',     type:'sante', note:'Statut vaccinal et calendrier à vérifier avec le vétérinaire'},
    {id:'sop_std_depar_ext_j60',  j:60,  ico:'\ud83e\udeb2', label:'Déparasitage externe',             type:'sante', note:'Nécessité et modalités à confirmer avec le vétérinaire'},
    {id:'sop_std_pesee2_j90',     j:90,  ico:'\u2696\ufe0f', label:'2ème pesée — point mi-cycle',      type:'pesee', note:'Calcul GMQ intermédiaire + ajustement ration si besoin'},
    {id:'sop_std_ppcb2_j120',     j:120, ico:'\ud83d\udc89', label:'Rappel vaccin PPCB + vitamines',   type:'sante', note:'Rappel et nécessité des vitamines à vérifier avec le vétérinaire'},
    {id:'sop_std_pesee3_j150',    j:150, ico:'\u2696\ufe0f', label:'3ème pesée',                       type:'pesee', note:'Vérifier les bêtes à risque stagnation'},
    {id:'sop_std_depar_int2_j180',j:180, ico:'\ud83d\udc8a', label:'Déparasitage interne (rappel)',    type:'sante', note:'Rappel et calendrier à confirmer avec le vétérinaire'},
    {id:'sop_std_pesee_fin_j210', j:210, ico:'\ud83d\udccb', label:'Bilan pré-vente + pesée finale',   type:'pesee', note:'Évaluation état d\'engraissement + décision commerciale'}
  ];
});
