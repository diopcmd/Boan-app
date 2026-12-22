- Plan alimentaire : `FEED_PLAN_MONTH_1` et `FEED_PLAN_MONTH_2` restent les valeurs de repli (respectivement 6 et 9 kg/tête/jour). Le Fondateur peut publier une version datée M1/M2+ avec quantités par tête et par jour via `Saisie > Aliments`; `feedPlanVersions` est persisté dans `Config_App`. `_feedPlanForDate()` choisit la dernière version effective à la date consultée, sans appliquer une version future ni recalculer l’historique. Ripas, Maïs pilé, Koray et Ruminant sont configurables; Ruminant est affiché l’après-midi et inclus dans la consommation planifiée à partir de la date d’effet. Sa quantité par défaut est nulle. Le Gérant voit la ration du jour en lecture seule, sans correction ni écriture de quantité. Les arrivages sont Fondateur uniquement. `Ripas` reste un nom commercial; ne pas lui attribuer une catégorie nutritionnelle sans preuve fournisseur.
# DOCUMENTATION TECHNIQUE — BOAN App

## Trésorerie — budgets mensuels et écritures financières

- La vue **Livrables > Trésorerie** est disponible à la Direction et à la RGA. Les dotations et le consommé d’ouverture sont réservés à la Direction ; les dépenses réelles peuvent être ajoutées par Direction ou RGA. Les deux journaux d’épargne sont lisibles et modifiables uniquement par la Direction. L’API vérifie les rôles, le classeur Fondateur et les actions dédiées ; les écritures directes/effacements Sheets sur ces onglets sont refusés.
- Au premier accès Direction, `Tresorerie`, `Tresorerie_Cycles` et `Epargne_Fondateur` sont créés si nécessaire, avec leurs en-têtes attendus. La Direction est seule à pouvoir initialiser ces journaux. Les données sont append-only ; la correction d’une dotation ou d’une dépense opérationnelle se fait par une annulation motivée, liée à l’écriture d’origine, suivie d’une nouvelle écriture si besoin.
- `services/treasury-ledger.js` est le calcul partagé par l’interface et le proxy : catégories `salaries`, `security`, `food`, `veterinary`, `wifi`; les dotations s’additionnent au mois et la Réserve de sécurité alimente directement le pool. Les postes consomment d’abord leur allocation propre, puis le pool. Les reliquats propres sont transférés une seule fois dans le pool au passage du mois. « Dotations du mois » additionne uniquement les dotations du mois, jamais le pool reporté.
- Le consommé d’ouverture est enregistré une seule fois par poste, pour le mois courant, par la Direction ; il réduit le budget disponible sans modifier le solde KPI. Les dépenses sont saisies avec date réelle, poste, montant et libellé, uniquement pour le mois courant (antidatage autorisé dans le mois, pas une date future). Avant chaque écriture, le serveur relit le journal, rejoue les mois et refuse les dépenses dépassant le disponible. L’ordre de rejeu utilise la date réelle, puis l’horodatage de saisie.
- Les dépenses opérationnelles du journal financier ne changent pas directement `MOCK.treso`/`KPI_Mensuels` : le KPI reste une source distincte de solde réel et n’est pas déduit une deuxième fois. Les historiques d’alimentation et de soins ne sont pas importés automatiquement dans ce nouveau journal ; au démarrage, leur partie déjà payée doit être déclarée dans le consommé d’ouverture. Après activation, enregistrer chaque paiement dans le journal financier une seule fois ; les actes/soins restent aussi documentés dans leur formulaire métier, sans addition automatique à ce ledger.
- Les épargnes (`next_cycle`, `debt_repayment`) utilisent des événements `opening`, `add`, `consume` indépendants des budgets opérationnels et du KPI. La lecture refuse les types/postes inconnus, ouvertures répétées, mouvements antérieurs à l’ouverture et décaissements qui rendent le solde négatif, même si un ajout ultérieur compenserait le total.
- Le formulaire d'épargne conserve la saisie lors des rafraîchissements et affiche l'erreur ou la confirmation près du bouton. Une écriture n'est confirmée qu'après relecture du journal ; en cas de résultat incertain, la même saisie est réessayée avec le même identifiant tant que la page reste ouverte. Après une réponse de refus explicite, la saisie peut être corrigée.
- Dans Trésorerie, « Ventes encaissées − dépenses du cycle » additionne les ventes Cash/Mobile Money moins les dépenses réelles non annulées du journal et les consommés d'ouverture explicitement rattachés au cycle. Les ventes à crédit, dotations, ouvertures non rattachées et épargnes sont exclus. Un paiement partiel ou ultérieur d'une vente à crédit n'est pas suivi par ce calcul. Les ventes doivent être lues de façon confirmée ; une erreur de lecture ou un mode de paiement inconnu rend le solde indisponible plutôt que de présenter un zéro trompeur. Le bouton d'actualisation relit les journaux ; une dépense ajoutée ou annulée actualise immédiatement le calcul.
- Les « Dépenses enregistrées · cycle » correspondent aux dépenses datées et non annulées du journal financier depuis le début du cycle jusqu'à aujourd'hui, auxquelles s'ajoutent les ouvertures rattachées, indépendamment du mois sélectionné et de la disponibilité des ventes. Elles n'incluent pas les soins ou achats saisis ailleurs. La vue Trésorerie relit les journaux à l'entrée ; pendant le chargement ou après un échec de lecture, les totaux non confirmés sont masqués et une nouvelle lecture peut être demandée.
- Le Fondateur peut rattacher une ouverture à un seul cycle depuis le journal, ou retirer le rattachement au cycle actuel. `Tresorerie_Cycles` conserve les associations et leurs annulations, liées à l'identifiant de l'ouverture et à la date et au numéro du cycle. Aucun rattachement n'est inféré de la date technique de l'ouverture, qui n'est pas une date de paiement. Une ouverture annulée ne compte plus dans les totaux. À la clôture, le rattachement reste associé au cycle fermé ; un nouveau cycle ne l'hérite pas. Le journal commercial actuel peut être incomplet pour un cycle antérieur et les estimations de clôture restent distinctes des mouvements retrouvés.
- Pour les nouvelles clôtures, le snapshot conserve les poids d’entrée et de sortie individuels utilisés ; le gain total est la somme des écarts, avec le poids de vente pour les animaux vendus et la dernière pesée connue pour les autres. Si les sources ne sont pas confirmées ou si un animal n’a pas les poids nécessaires, aucun total n’est affirmé. Les anciens gains calculés sur la moyenne des bêtes restantes sont identifiés comme estimations.
- Ce solde est un cumul de mouvements et non un solde bancaire ou de caisse : aucun capital initial, KPI ou transfert d'épargne ne lui est ajouté. Il ne modifie ni `KPI_Mensuels`, ni les autres calculs du simulateur. La délimitation utilise la date des mouvements : les écritures de deux cycles commençant le même jour ne peuvent pas être distinguées, car les anciens journaux ne portent pas d'identifiant de cycle.
- Les écritures opérationnelles Trésorerie et Épargne passent par un verrou Redis partagé Upstash (lease d’une minute), acquis avant lecture-validation-ajout. Si Redis n’est pas configuré ou joignable, aucune écriture n’est effectuée; un verrou non libéré après confirmation est signalé à l’utilisateur et expire automatiquement.
- Les dotations, consommés d'ouverture, dépenses et annulations sont conservés avec leur identifiant sur le téléphone avant l'envoi. Après résultat incertain ou relecture impossible, la trésorerie affiche une reprise de la même écriture et bloque les nouvelles écritures de ce journal sur ce téléphone jusqu'à confirmation. Une réponse de refus explicite dès la première tentative permet de corriger la saisie ; après une tentative incertaine, un refus ultérieur ne supprime pas automatiquement l'attente. La confirmation exige une relecture du journal et la concordance des champs. Le stockage est propre au classeur et au rôle ; effacer les données du navigateur ou changer d'appareil peut faire perdre cette protection locale et nécessite alors une vérification manuelle du journal avant ressaisie. Ce contrôle ne déduit pas si deux saisies distinctes représentent le même paiement.
- Une annulation conserve la date d’effet de l’écriture d’origine et ajoute sa date réelle d’enregistrement dans `Saisi le`; les dotations, consommés d’ouverture et dépenses antidatées peuvent donc être annulés sans réécrire l’historique.
- Validation locale ciblée : `node scripts/test-gmq-sop.cjs` couvre les tranches additives, consommé d’ouverture, utilisation/report du pool, dépense antidatée, annulations, soldes d’épargne, rendu Fondateur/RGA et autorisations API. Les scénarios navigateur de cette livraison utilisent des montants fictifs ; aucune écriture Google de production n’est exécutée par les tests.

## Parcours Gérant — livraison guidée, synchronisation à vérifier en production

- Chaque réponse est d'abord enregistrée localement et affichée sans attendre une lecture réseau ; l'envoi et la vérification du journal continuent en arrière-plan. Une réponse en attente ne doit pas être présentée comme confirmée.
- Les descriptions d'incident quotidiennes et hebdomadaires sont aussi conservées à la frappe sur le téléphone, avant « Continuer ». Le brouillon dépend du classeur, du cycle, du jour et du contexte de l'incident ; il ne valide ni ne transmet le signalement. Une erreur de stockage est affichée pendant la saisie. Après validation locale, le brouillon intermédiaire est supprimé ; une suppression impossible est signalée. Effacer les données du navigateur fait perdre les brouillons locaux.
- Dans le formulaire classique, le brouillon est local au rôle, au classeur Fondateur et à l'identité complète du cycle. Il est supprimé lorsque la saisie est confirmée ou conservée dans la file locale ; cela ne prouve pas l'envoi aux deux classeurs. Les anciens brouillons restent conservés mais ne sont pas restaurés automatiquement, faute de pouvoir vérifier leur classeur et leur numéro de cycle. Les erreurs de stockage sont affichées.
- Une file d'écritures locales illisible ou invalide bloque son ajout et sa suppression au lieu d'être écrasée. Si une écriture est confirmée par Sheets mais que sa suppression locale échoue, elle reste à vérifier. La correction locale distingue aussi une file absente d'une lecture générale impossible.
- Le zoom du navigateur n'est pas désactivé. Les gestes à plusieurs doigts et les déplacements lorsque la page est agrandie ne déclenchent pas le changement d'onglet par balayage. La lisibilité à 200 %, le focus et les annonces restent à vérifier sur téléphone et avec les technologies d'assistance.
- La fin du parcours exige des sources de pesées et de soins confirmées, même si le téléphone indique être en ligne. Si elles sont indisponibles, le message distingue cet état d'une absence de réseau et propose de relancer leur lecture ; il ne demande pas à tort de vérifier les réponses. Les pesées restent dues selon la fréquence du cycle choisie par le Fondateur.
- Une panne d'une feuille sans rapport, comme le stock, ne bloque plus ces échéances lorsque la configuration, le troupeau, les pesées et les soins nécessaires ont été lus depuis le classeur Fondateur. Les écritures pertinentes en attente ou les lectures requises non confirmées restent bloquantes. La feuille `Pesees_Suivi` encore inexistante est considérée vide uniquement lorsque Google confirme son absence ; les autres erreurs restent des échecs.
- Le choix balance/ruban vérifie directement le cycle, `Config_App` et les deux historiques de pesées du Fondateur, sans attendre les autres feuilles. Les écritures locales pertinentes en attente bloquent ce choix. Une seule ligne de `Config_App` est modifiée, puis relue avant l'affichage « Méthode enregistrée » ; une valeur en cache est indiquée « à vérifier ». Le choix déjà enregistré n'est pas modifiable depuis ce contrôle. La lecture puis l'écriture ne constituent pas une transaction entre plusieurs appareils.
- À l'ouverture d'une pesée supplémentaire sans méthode connue, le Gérant relit directement le cycle et le choix de la direction ; il peut aussi réessayer depuis la pesée ou la question guidée. Une lecture indisponible est signalée sans prétendre que la direction n'a rien choisi. Une réponse tardive d'un autre cycle est ignorée. La synchronisation générale du Fondateur relit le choix existant avant de réécrire `Config_App`, pour ne pas l'effacer depuis un cache vide ; un choix contradictoire bloque la réécriture. La lecture et la réécriture ne sont pas atomiques entre appareils.
- Le quatrième indicateur du dashboard affiche le même solde des mouvements du cycle que Trésorerie pour le Fondateur et la RGA, avec un accès à cette vue. La Commerciale conserve une case « Finances » sans montant et l'indicateur Santé troupeau reste propre au Gérant. Les sources indisponibles sont signalées sans afficher de zéro fictif.
- La prévisualisation autonome `simulation-parcours.html` est accessible uniquement en fichier local. Elle utilise trois bêtes fictives, ne possède pas de session ni de ressource externe, et une politique de sécurité interdit les connexions réseau. Elle ne démarre pas si le stockage local est inaccessible.
- Les réponses de prévisualisation utilisent la seule clé locale `boanr_simulation_isolee_parcours_v1`. Cette prévisualisation ne crée aucune fiche, ne contacte pas la RGA et n'envoie aucune réponse dans Sheets. Elle ne représente que la fiche quotidienne et non le parcours complet.
- `services/gerant-parcours.js` contient les règles de fenêtre 18 h–2 h Dakar, d'échéances, de points, d'archives, de synthèse de la fiche, de relecture du journal et de file locale. `GERANT_PARCOURS_ENABLED` active l'écran guidé pour le rôle Gérant; l'onglet Rapports est retiré de la navigation du Fondateur.
- Le proxy accepte l'action spécialisée `appendParcoursJournal` pour les événements du Gérant sur `Parcours_Gerant!A:E` dans le classeur Fondateur. Au premier accès autorisé, l'onglet manquant est créé automatiquement, sans en-tête ou colonne nouvelle. Les lectures sont limitées à Direction, Gérant et RGA; les autres écritures sur ce journal sont refusées.
- L'ajout au journal du parcours acquiert un verrou Redis partagé avec les décisions de décès et les changements de cycle. Redis absent ou indisponible bloque l'écriture sans effacer le brouillon; une contention renvoie un conflit réessayable. À la fin du parcours, une fiche quotidienne existante du même jour est remplacée uniquement si sa ligne est unique et si l'écriture est autorisée ; plusieurs lignes de ce jour sont refusées. Une transition de cycle persistante bloque ces mutations jusqu'à la confirmation de `Config_App`. Le verrou coordonne les écritures de l'application, mais Google Sheets ne fournit pas de transaction multi-feuilles et les modifications manuelles directes dans Sheets ne prennent pas ce verrou.
- L'interface guidée est réservée au rôle Gérant lorsque son verrou est activé. Le Fondateur conserve ses onglets existants ; les ventes, prix et finances restent de sa responsabilité.
- Le Fondateur peut aussi ouvrir la vue Gérant depuis son menu acteur : la session reste celle du Fondateur. Le proxy accepte alors les mêmes événements de parcours et la même lecture limitée du contact RGA qu'avec une session Gérant, sans élargir l'accès aux autres rôles. Les réponses déjà en attente restent dans la file et peuvent être réessayées.
- Le tableau de bord Fondateur/RGA relit directement `Config_Cycle` avant d'afficher le journal du Gérant, sans dépendre du chargement des pesées ou d'autres feuilles. Une identité de cycle différente, une lecture impossible ou une configuration locale en attente reste bloquante ; « Réessayer » relit le cycle et le journal. Si les autres données ne sont pas toutes confirmées, les points sont indiqués comme provisoires.
- Le dashboard Fondateur/RGA regroupe la méthode de pesée, les points et la dernière fiche synchronisée du cycle dans une même carte. La fiche précédente reste datée et visible jusqu'à la synchronisation d'une nouvelle fiche ; une fiche future ou d'un autre cycle est exclue. Les incidents, actions non résolues, vérifications et attentes d'un tiers de la fiche affichée restent signalés. Une méthode de pesée confirmée est présentée en vert ; une méthode non confirmée reste signalée.
- Le bloc de points affiche uniquement le cumul et le suivi du cycle actuel, dans le dashboard comme dans le parcours Gérant. Les scores des cycles précédents restent archivés, sans être affichés ; les calculs et les données du journal sont inchangés.
- La bannière de retard de pesée attend le dépassement de la fréquence du cycle : sans pesée, elle utilise le nombre de jours depuis le début du cycle au lieu de présenter la valeur technique 999 comme un délai réel.
- Pour un événement final contenant une gratification, le proxy vérifie le statut de fin, les points quotidiens et le cumul recalculé depuis le journal. Les jours sans troupeau sont réévalués côté serveur à partir de `Config_Cycle`, `Incidents`, `Sante_Mortalite` et `Ventes_Betes`; les plages fournies par le client doivent correspondre à ces feuilles. Le proxy ne valide pas lui-même les réponses aux tâches planifiées ni la réalité d'une action déclarée.
- Les lectures serveur de ces feuilles demandent les dates au format texte Google Sheets, comme les lectures de l'application : une date stockée en cellule de date ne doit pas devenir un numéro de série lors de la vérification du cycle ou des exemptions.
- Les tests locaux couvrent les doublons, réponses tardives, pertes d'accusé, stockage indisponible, contention du verrou partagé et reprises après écritures partielles. Ils ne démontrent pas une transaction atomique Google Sheets; les modifications directes dans Sheets contournent les verrous de l'application. Aucune écriture Google de production n'est exécutée par ces tests.
- Avec le verrou activé, l'écran quotidien conserve les brouillons et les transmet au journal lors du retour du réseau. Quand toutes les questions planifiées ont une réponse vérifiée, les tâches sont réglées ou confiées explicitement à un tiers, et les sources sont disponibles, le Gérant peut terminer la fiche. Le service calcule alors +4 pour le jour même ou +2 pour une fiche de la veille reprise avant 2 h; les événements terminés sont idempotents sur un appareil/journal déjà visible. Les points restent provisoires tant que le journal est en attente. Les scénarios sont testés uniquement avec des réponses fictives et ne démontrent pas la concurrence réelle Google Sheets.
- La fiche quotidienne du parcours conserve ses questions chaque jour et alimente `Fiche_Quotidienne`. Le contrôle SOP est dû dès le début du cycle, puis 14 jours après la dernière ligne `SOP_Check` du cycle; il reste dû jusqu’à son enregistrement. Une validation anticipée relance l’intervalle et une seconde validation manuelle le même jour reste interdite. Une source SOP indisponible empêche la finalisation sans masquer les autres échéances confirmées. Le parcours propose aussi les questions du vendredi et les échéances de pesée et de soin par bête lorsque les sources sont disponibles. Le Fondateur choisit balance ou ruban par cycle, y compris pour le cycle déjà démarré sans pesée existante; le choix est associé à la date et au numéro du cycle dans `Config_App`. Si les lectures de pesées sont partielles ou une pesée existe déjà, le choix est refusé pour vérification. Le Gérant saisit une mesure guidée et le soin réellement effectué; toute écriture en attente est marquée comme telle et ne confirme pas la tâche. Les brouillons de mesure et de soin intermédiaires sont sauvegardés et repris localement. Des écrans simples sans onglets permettent une pesée ou un soin imprévu avec les mêmes écritures Sheets que les formulaires existants. Un décès peut être signalé depuis le parcours ou Santé, sans terminer le questionnaire. Le signalement est conservé dans la file locale puis envoyé par l'action protégée `saveStandaloneDeathReport`; le serveur vérifie le cycle et le registre dans les deux classeurs, l'historique des ventes et les mortalités existantes, puis écrit et relit un incident dans chaque classeur. La file locale n'est acquittée qu'après confirmation des deux copies. Les reprises réutilisent les lignes réservées et ne dupliquent pas une copie déjà confirmée. Un verrou Redis partagé et un verrou par animal protègent l'opération; une indisponibilité ou contention laisse le signalement en attente sur le téléphone. La RGA voit les signalements synchronisés sur son tableau de bord et décide dans les incidents via l'action protégée `decideParcoursDeath`. Les animaux connus en attente sont exclus des tâches et du calcul de ration, sans être comptés comme décès confirmés; le soin SOP collectif est bloqué pendant cette attente pour éviter de les marquer traités. Un refus réintègre l'animal lorsque la décision refusée est synchronisée sur le téléphone Gérant; une confirmation crée la ligne de mortalité dans les deux classeurs et l'animal reste exclu. Le contact d'urgence RGA est proposé pour appeler ou ouvrir une conversation WhatsApp; aucun message n'est envoyé automatiquement. Ces écritures multi-feuilles ne sont pas une transaction Google atomique et les modifications manuelles directes dans Sheets contournent les verrous de l'application. La journée du dernier animal en attente ou d'un troupeau confirmé vide reste sans gratification ni pénalité.
- Les pesées du protocole sont aussi proposées par bête dès leur date, indépendamment de la fréquence périodique. Une mesure suffit lorsque plusieurs échéances de pesée tombent le même jour. Les mesures sans identifiant SOP sont affectées aux échéances successives sans utiliser une même mesure pour des jours différents ; une pesée déjà faite aujourd'hui évite une nouvelle question ce jour-là. Le rappel porte sur la mesure seule : l'enregistrement dans `Pesees_Suivi` ne confirme pas automatiquement les autres actions d'une étape SOP ni son statut dans la vue Protocole.
- Le démarrage d'un nouveau cycle ne vide plus l'onglet `Incidents`. Les incidents non clôturés des cycles précédents restent dans la liste active ; les anciens incidents clôturés n'y sont pas repris. Les plages actuelles restent limitées aux lignes 5 à 200 : la projection refuse un nouvel incident si cette plage est pleine, et sa capacité doit être surveillée avant activation prolongée.
- La clôture d'un incident ordinaire relit d'abord le classeur Fondateur et recherche séparément une ligne correspondante unique dans chaque copie disponible. Les doublons sont refusés ; une copie non synchronisée est signalée même si la clôture centrale a réussi. La lecture puis l'écriture ne sont pas atomiques entre appareils, et une copie en échec n'est pas automatiquement reprise.
- En cas d'interruption réseau après réservation d'une ligne, la file conserve cette réservation au lieu d'ajouter une deuxième écriture. Une pesée ou un soin déjà en attente sur le téléphone ne peut pas être remis en file pour la même échéance. Ces contrôles ne prouvent pas l'absence de doublons entre appareils ni la reprise complète après toutes les interruptions.
- `parcours-projection.cjs` et `parcours-sheet-writer.cjs` projettent une fiche terminée vers les colonnes existantes de `Fiche_Quotidienne`, `Hebdomadaire`, `SOP_Check` et `Incidents` dans les classeurs Fondateur et Gérant; un décès complet est projeté immédiatement depuis le brouillon pour permettre la décision RGA sans finir la fiche. Les deux projections sont confirmées avant l'événement final. Les événements déjà terminés avant cette modification ne sont pas recopiés automatiquement. Pour un bilan hebdomadaire existant unique, seules les colonnes des réponses et de l'alerte sont mises à jour ; la colonne stock existante de chaque classeur n'est pas écrite. L'alerte est recalculée à partir de ce stock et de l'incident, avec « Direction » comme contact générique. Plusieurs lignes pour la même semaine sont refusées. Aucun en-tête n'est modifié. Les autres projections refusent un contenu différent déjà présent pour la même clé. Une panne peut laisser des lignes partielles sans événement final, et une reprise réutilise les lignes identiques. La lecture puis le recalcul ne sont pas atomiques avec une modification concurrente du stock. Les appels et reprises sont couverts par des tests fictifs. Les pesées et soins sont écrits seulement à partir des mesures ou actes saisis. Aucune écriture réelle Google n'a été validée pour cette modification.
- Le classeur Gérant est projeté avant le classeur Fondateur, puis le journal marque la fiche terminée après confirmation des deux. Une décision sur un décès écrit et vérifie d'abord les mortalités confirmées dans les deux classeurs, puis clôture chaque incident; une même décision peut être reprise après une réponse perdue ou une écriture partielle. Les points de reprise Redis conservent les lignes visées et empêchent une seconde décision contradictoire. Si l'écriture du journal échoue ensuite, une reprise reconnaît les lignes déjà projetées sans les dupliquer ; plusieurs feuilles ne constituent cependant pas une transaction atomique et peuvent rester partiellement écrites en cas d'échec.
- La décision RGA dédiée vérifie les incidents et les décès dans les deux copies avant d'écrire; doublon, lecture impossible, écriture partielle ou décision opposée exigent une vérification ou la reprise de la même décision. Le proxy refuse les mutations génériques des lignes de mortalité confirmée et des signalements `Décès à confirmer`, y compris les écritures RGA, et bloque si la lecture de contrôle échoue ou est invalide. Les actions dédiées de signalement, décision, journal du parcours et changement de cycle partagent un verrou Redis de cycle; les mutations directes dans Google Sheets ne sont pas couvertes par ce verrou.
- Avant tout enregistrement du questionnaire, le serveur acquiert le verrou Redis du cycle, puis vérifie la date et le numéro du cycle dans les deux classeurs. Si Redis est indisponible, si le verrou est détenu ou si les cycles diffèrent/ne peuvent être lus, les réponses restent dans la file locale et la projection est refusée; le Gérant peut réessayer après libération du verrou. Ce verrou coordonne les écritures applicatives, mais ne rend pas les opérations Google multi-feuilles atomiques et ne couvre pas une fermeture saisie directement dans Sheets.
- Pour la reprise des écritures locales liées au cycle (fiches, incidents, santé, pesées, stock et KPI), chaque nouvelle entrée conserve la date et le numéro du cycle. Une entrée ancienne sans identité, ou dont le cycle local ou l'un des deux classeurs diffère ou est illisible, reste sur le téléphone pour vérification ; elle n'est pas injectée automatiquement. La lecture des deux classeurs n'est pas atomique avec leur modification ou la fermeture.
- Lorsque le Gérant se reconnecte avec un cycle connu, les anciens événements du questionnaire, décès autonomes en attente et écritures locales liées au cycle ancien ou inconnu sont copiés séparément dans `Quarantaine_Parcours` du classeur Fondateur. L'original reste sur le téléphone, même après confirmation de la copie. Le tableau de bord Fondateur permet de consulter les copies par pages de 20 ; l'application n'en permet ni la modification ni la réinjection. Les écritures incertaines du cycle actuel ne sont pas copiées par ce mécanisme. Effacer les données du téléphone avant confirmation peut perdre les saisies non copiées.
- La copie en quarantaine exige Redis et un verrou sans expiration. L'identité et une empreinte authentifiée, mais pas le contenu du signalement, sont conservées dans Redis ; les données sont écrites dans Sheets. Une ligne strictement identique permet une reprise automatique après une réponse perdue. Si le résultat reste incertain, le verrou est conservé et la direction doit vérifier ; il n'existe pas encore d'interface de déverrouillage. La limite est de 1 000 copies, sans suppression ni archivage dans l'application. Les modifications directes dans Sheets contournent le verrou ; aucune écriture de production n'a été testée.
- Si une écriture locale possède déjà une ligne cible mais que la relecture ne retrouve pas exactement ses valeurs, elle reste sur le téléphone pour vérification, même si la ligne semble vide : la requête initiale peut encore aboutir. Elle n'est ni réécrite ni déplacée automatiquement. Une ligne strictement identique permet de confirmer la reprise. Ces contrôles ne remplacent pas un verrou serveur partagé ni la réconciliation des résultats incertains.
- Lors de sa lecture préalable, la projection refuse un tableau malformé et les signalements de décès existants en double, sans prendre une réponse invalide pour une ligne libre. Ces vérifications ne remplacent pas une réservation de ligne partagée entre appareils.
- Si une autre source du tableau de bord est indisponible, les incidents sont tout de même actualisés lorsque le cycle et les incidents centraux sont confirmés et qu'aucune écriture locale d'incident n'attend. Sinon, le dernier état connu est conservé.
- En cas de résultat Google incertain, la règle retenue est une reprise automatique seulement si elle est certaine ; sinon une vérification par le Fondateur est nécessaire. Le mécanisme coordonné correspondant reste à réaliser avant de considérer A03 terminé.
- La saisie autonome conserve localement un identifiant stable et les détails de santé sans modifier la fiche quotidienne, y compris si celle-ci est terminée ; l'animal est suspendu sur ce téléphone. Elle est accessible hors de la plage de 18 h et propose le contact RGA. Le service d'envoi au cycle actif n'est pas encore réalisé : l'écran indique explicitement que la RGA ne voit pas le signalement dans l'application. Un signalement ancien en attente peut être copié en quarantaine pour le Fondateur, sans quitter le téléphone. Ce parcours n'est pas prêt à être publié.
- Après fermeture ou rechargement du parcours sur le même téléphone, les signalements complets du journal local du cycle restent exclus des tâches et de la ration, y compris si un brouillon ultérieur ou un conflit les masque. Un refus synchronisé ne réintègre l'animal que si l'événement local n'attend plus son envoi et que la date, la bête, la gravité et la description correspondent. Sans identifiant de signalement dans la ligne Incident, deux signalements identiques restent indistinguables : une vérification manuelle est nécessaire. En cas de confirmation, la suspension est maintenue tant que la ligne de mortalité n'est pas lisible. Un journal local illisible bloque le parcours et propose le contact RGA ; effacer le stockage du téléphone fait perdre les données locales non synchronisées.
- Les projections du questionnaire écrivent par `PUT` dans la première ligne entièrement libre des tableaux : `Fiche_Quotidienne!A5:G9999` (en-tête ligne 4), `Hebdomadaire!A4:H200`, `SOP_Check!A4:D200`, `Incidents!A5:G200`. Ne pas utiliser l'ajout automatique Google (`:append`) pour ces tableaux : son emplacement dépend des cellules du modèle et peut sortir de la zone lue par l'application. Les lignes partielles sont conservées et une plage pleine bloque explicitement le transfert. Les lectures demandent `dateTimeRenderOption=FORMATTED_STRING` ; les dates françaises et ISO sont comparées après normalisation pour reconnaître une saisie existante. Les tests simulent les adresses exactes dans les deux classeurs, les trous du tableau et les reprises après une panne Fondateur ou une réponse perdue. Les anciennes lignes éventuellement écrites hors tableau ne sont ni déplacées ni réparées automatiquement ; leur récupération demande une vérification des feuilles réelles.
- Une erreur d'envoi du parcours reste visible sur l'écran du Gérant avec une action de nouvelle tentative ; les points d'une fiche encore en attente restent provisoires.
- La pesée supplémentaire du Gérant reste ouverte après chaque pesée enregistrée ou conservée localement en attente de synchronisation : la bête pesée est retirée de la liste jusqu'à ce que toutes les bêtes actives du jour soient traitées. Les mesures de tour de poitrine et de longueur les plus récentes connues pour l'animal sont préremplies depuis l'historique, restent modifiables et ne sont pas assimilées à une nouvelle mesure ; un envoi partiel ou incertain bloque la saisie tant que cet écran de parcours reste en mémoire. Après rechargement, vérifier les deux classeurs avant de ressaisir.
- L'écran affiche le cumul de cycle : +4 pour une journée terminée à temps, +2 pour une fiche de la veille terminée avant 2 h, −2 par journée oubliée après l'échéance, avec plancher à zéro. Une attente déclarée d'un tiers et les jours sans animaux actifs sont exemptés. Les terminaux du journal portent un instantané cumulatif; seuls les instantanés présents sont affichés comme archives des cycles précédents. Le total est marqué provisoire tant que la synchronisation n'est pas confirmée.
- Une journée encore ouverte compte immédiatement si elle est terminée avec une gratification valide, sans pénaliser une journée inachevée avant son échéance à 2 h Dakar. Le journal Direction/RGA est relu lors du rafraîchissement des données et peut être actualisé manuellement depuis le dashboard.
- Le dashboard affiche uniquement le solde des mouvements du cycle au Fondateur et à la RGA ; les autres montants, la rentabilité et les alertes financières restent masqués. Les données, les autres onglets financiers et le contenu du rapport KPI restent inchangés ; l'alerte de suivi CNAAS conserve ses actions sans afficher de montant.
- La fiche quotidienne est attendue aussi le dimanche, dans le parcours comme dans le calendrier de suivi. Les questions vétérinaires dépendent uniquement des actes du plan SOP Véto partagé par le Fondateur, de leurs échéances et des soins déjà confirmés par bête ; aucun suivi supplémentaire n'est imposé le dimanche.
- Le relevé « Stock aliments » et le panneau météo permanent ne sont plus affichés dans l'interface guidée du Gérant. La ration du jour reste accessible ; les données et éventuels envois de relevés déjà en attente sont conservés.
- À la fin d'une fiche terminée, une alerte attire l'attention sur le premier orage ou épisode de pluie d'au moins 5 mm/h prévu pendant la période de 18 h à 18 h le lendemain, heure de Dakar. Les heures déjà passées ne sont pas annoncées ; l'heure en cours reste incluse. En l'absence de danger, aucun bloc météo n'est affiché. Une prévision indisponible ou incomplète est signalée avec possibilité de réessayer, sans bloquer la fiche. Prévisions indicatives, sans notification hors application.
- Les relevés du soir utilisent les sept colonnes existantes de `Stock_Nourriture`, avec `INVENTAIRE_SOIR` en G et les indicateurs calculés D:F laissés vides. Ils sont écrits sans KPI financier, dans les classeurs Fondateur et Gérant, aux lignes 5 à 500. Le proxy ne permet au Gérant que ces ajouts validés, jamais une écriture directe ni un effacement. Une reprise retrouve la même date/aliment/marqueur ; un contenu différent ou plusieurs lignes identiques sont refusés pour vérification. La file hors ligne réutilise cette même écriture idempotente. Comme les autres projections, la lecture puis l'écriture ne constituent pas une garantie atomique multi-appareils.
- Le calcul de stock applique les anciens relevés `INVENTAIRE_SOIR` après la ration du jour : les repas ne sont pas déduits deux fois. Les marqueurs `INVENTAIRE` restent des relevés avant repas, sans changement de leur calcul. Le rappel quotidien lié à l'écran supprimé n'est plus affiché.
- Les points nouvellement gagnés sont animés brièvement ; l'animation respecte la préférence système de réduction des mouvements.
- L'en-tête du parcours propose le même choix clair/sombre que l'application via `toggleLight()` et conserve les réponses en cours. La maquette autonome propose aussi un choix de thème, enregistré séparément dans son stockage de simulation. Simulation navigateur à 320 px : basculement dans les deux sens, préférence et brouillon conservés après rechargement, sans écriture de production.
- Le parcours guidé propose « Ration du jour » à toute heure, y compris avant 18 h. À l'ouverture et chaque minute tant que la vue reste active, il relit sans cache `Config_Cycle` et `Config_App` du Fondateur, vérifie l'identité du cycle et les versions avant affichage confirmé, et ignore les réponses tardives après fermeture ou changement de contexte. Le bouton d'actualisation permet de réessayer ; en cas d'échec, la ration locale reste explicitement non confirmée. Il affiche pour une bête le plan applicable à la date du jour et, s'il existe, la date du prochain changement. Une publication prend effet à la date choisie, au plus tôt le lendemain. Les réponses du questionnaire ne sont pas modifiées.
- La Direction et la RGA disposent d'une fiche Contact RGA dans les livrables. Chaque ouverture d'« Urgence RGA » relit ce contact via `readRgaContact`, qui ne retourne au Gérant que le nom et les numéros du contact RGA actif du classeur Fondateur, sans exposer les autres contacts. L'écran propose deux grandes actions : appel classique (`tel:`) et WhatsApp (`wa.me`), ainsi que le bouton « Signaler un décès » qui ouvre le formulaire dédié. Le formulaire de décès ne duplique pas l'action « Contacter la RGA ». WhatsApp ouvre le contact ; le Gérant doit ensuite toucher l'icône téléphone pour appeler, comme indiqué à l'écran. Aucun appel ni message n'est lancé automatiquement. Le numéro WhatsApp dédié est prioritaire, sinon le numéro de téléphone valide est utilisé. Hors ligne, le numéro enregistré reste accessible avec un avertissement ; une erreur de lecture est affichée avec une action d'actualisation. Un contact absent ou invalide n'offre aucun lien d'appel inutilisable ; une lecture confirmant sa suppression vide le cache. Une réponse ancienne ne remplace pas celle d'une actualisation plus récente. Le retour conserve le parcours en cours. Aucun numéro réel n'est préconfiguré.
- À l'enregistrement des contacts, les champs téléphone principal, secondaire et WhatsApp normalisent les numéros valides au format international `00…`, avec le même normaliseur que les liens d'appel. Un numéro sénégalais local de neuf chiffres commençant par 3 ou 7 reçoit `00221` ; les formes `+221`, `221` et `00221` sont acceptées sans doubler l'indicatif. Par exemple, `77 123 45 67` devient `00221771234567`. Le proxy utilise `RAW` pour les ajouts et modifications de `Contacts_Refs` : les numéros restent du texte, leurs zéros initiaux sont conservés et un `+` n'est pas interprété comme une formule. Les autres feuilles gardent leur mode d'écriture. Les liens d'appel normalisent ensuite `00221` vers le format international attendu. Cette protection ne répare pas les cellules déjà en erreur ; celles-ci nécessitent une correction explicite du contact existant.
- Limites restantes : les tests sont locaux/fictifs et ne valident pas les identifiants/configurations des classeurs de production, la concurrence réelle Google Sheets ou un téléphone réel. Le journal est créé au premier accès, mais l'accès et les écritures doivent être contrôlés en production après déploiement. Le contrôle read-before-write empêche les répétitions visibles sur un téléphone, sans garantie atomique multi-appareils.
- Les lectures Google en échec ne sont plus renvoyées comme des tables vides. Les tâches CNAAS restent consultables après changement de cycle. Les formulaires et historiques de pesée temporaires sont vidés au changement de cycle, et une réponse tardive ne rouvre pas l'ancien historique.
- L'ajout d'une activité, notamment une vente, conserve les 100 entrées récentes et les anciens actes identifiés du SOP vétérinaire, comme la reconstruction depuis Sheets. Il ne doit pas faire disparaître les soins du statut des animaux restants.
- Validation : `node scripts/test-gmq-sop.cjs` et simulations navigateur avec réponses et données fictives. Aucun test ne certifie les droits Google, la concurrence Sheets ou l'ergonomie sur téléphone réel.

## Réinitialisation — revue collaborative en simulation

- Décisions : le Fondateur conserve la décision Go/No-Go finale ; la recette de clôture est obligatoire (zéro accepté), les autres champs restent facultatifs. Stock initial du nouveau cycle saisi à neuf après inventaire.
- Les mutations liées au cycle (`append`, `write`, `clear`, batchs, journaux financiers et objectifs) partagent le lease Redis avec le démarrage de transition. Une mutation déjà engagée termine avant le démarrage ; une fois la transition active, seules ses écritures autorisées avec le même identifiant passent. L'initialisation du stock peut envoyer plusieurs lignes uniquement par le batch `Stock_Nourriture!A5` autorisé ; les écritures génériques multi-lignes restent refusées.
- La synchronisation `Config_App` ne commence plus par effacer la feuille : le serveur fusionne les seules clés modifiées localement dans une lecture fraîche, écrit les lignes ciblées et relit le résultat. Les changements sur des clés indépendantes sont conservés ; sur une même clé, les mutations sont traitées dans l'ordre d'inscription Redis, qui peut différer de l'ordre de réception HTTP. Les mutations Config_App, y compris les écritures ciblées et les actions historiques, partagent cette file ; l'attente est limitée à 10 secondes et une contention prolongée renvoie une erreur explicite. Après une réponse perdue, une reprise déjà présente est confirmée sans réécriture. Pendant une transition, la comparaison stricte reste obligatoire. Des clés dupliquées, une panne ou une relecture incohérente bloquent la confirmation ; pendant un changement de cycle, le marqueur reste actif tant que la configuration n'est pas confirmée.
- Le Fondateur et la RGA conservent, par classeur et rôle, une référence de configuration et des valeurs locales chargées. Une valeur distante modifiée mais inchangée localement reste préservée ; une modification locale ultérieure de cette clé devient une nouvelle écriture. La référence du Fondateur est conservée pendant une transition de cycle afin de permettre sa reprise après interruption ; un stockage local indisponible ou une référence absente bloque la synchronisation à vérifier.
- Les copies courantes de `Config_Cycle` visent désormais uniquement les colonnes concernées. Les objectifs de prix recopiés proviennent de la configuration confirmée par le serveur ; le serveur refuse une copie si le cycle ou la valeur canonique a changé. Les classeurs sont écrits l'un après l'autre. La RGA ne modifie que le classeur Fondateur. Ces copies ne sont pas atomiques : un échec peut nécessiter une nouvelle sauvegarde.
- A09 : les demandes de mutation Config_App sont inscrites dans une file Redis avant l'accès à Sheets ; des demandes concurrentes attendent leur tour. Le test du handler simule trois écritures concurrentes sur la même clé. La projection SOP et les copies ciblées Config_Cycle restent séparées : un échec de ces copies doit rester visible.
- Lorsqu'une référence de session est disponible, une actualisation est suspendue si le Fondateur ou la RGA possède des réglages locaux non synchronisés, y compris si la modification intervient pendant la lecture. Un message invite à enregistrer ou rétablir les valeurs ; les autres données restent en cache.
- Limites A09 : seules `syncConfigApp` et les objectifs RGA bénéficient de la fusion par clé ; actualiser les appareils après déploiement. Les modifications directes dans Sheets ne prennent pas la file. Après un arrêt brutal, une place de file est récupérée à expiration du lease ; si une opération dépasse le lease de 180 secondes, elle peut chevaucher une autre opération, Sheets ne vérifiant pas le propriétaire du lease. Une indisponibilité Redis ou une attente supérieure à 10 secondes bloque l'écriture et doit être réessayée. Les lectures sont exclues de la file, sans rendre Redis nécessaire pour lire `Config_App`. La garde de rafraîchissement ne couvre pas une référence locale absente ; une transition antérieure sans référence conservée peut nécessiter une vérification manuelle. Les simulations ne certifient pas le comportement de Redis/Sheets en production.
- `scripts/test-table-row-handler.cjs` simule la course entre un effacement et le démarrage du cycle, l'exclusion des mises à jour d'objectifs pendant la transition, et l'initialisation multi-lignes du stock. Redis et Sheets sont fictifs ; aucune écriture de production n'est exécutée.
- Le mot de passe de confirmation est mémorisé à la saisie et réaffiché lors d'un rendu, uniquement en mémoire de session.
- `_cycleClosureValidationError()` protège l'ouverture du formulaire et `saveCycle()`. `_cycleClosureData()` ne reprend pas un brouillon persistant d'un autre cycle.
- `recetteVenteConfirmee` distingue un zéro volontaire d'un ancien résultat non renseigné : ne pas remplacer ce zéro par `tresoFin` dans l'archive.
- `_openCycleInitModal()` copie profondément le cycle. `addModalStock()` et `removeModalStock()` ne modifient que le brouillon, sans synchronisation avant confirmation.
- Contrôles navigateur simulés : Annuler conserve le cycle ; mauvais mot de passe et rôle Gérant bloqués ; recette vide/négative bloquée ; zéro accepté ; échec d'archive sans nettoyage ; confirmation d'archive avant configuration, nettoyage et stock initial.
- Les réponses d'authentification, d'archive et de Sheets sont fictives. Ces vérifications ne certifient pas les accès ni les écritures des classeurs de production.
- Fiche du Gérant : `_ficheValidationError()` exige quatre réponses explicites OUI/NON, sans valeurs présélectionnées. Envoi normal et doublon annulé testés dans le navigateur avec écritures simulées.
- Commande : `node scripts/test-gmq-sop.cjs` ; inclut les contrôles de recette, brouillons périmés et isolation des stocks.
- Simulateur : `_simDefaultInputs()` fournit les valeurs par défaut au simulateur et à `_calcDepSim()`. Poids de vente = poids d'entrée moyen du registre + GMQ (réel, sinon cible) × jours du cycle, plafonné au poids cible. Alimentation = ration du plan × bêtes × prix par aliment ; forfait 180 000 FCFA/mois signalé tant qu'un prix manque. Vétérinaire = budget santé ÷ bêtes. Prix d'achat = moyenne des `prixAchat` saisis par bête dans le registre (`CYCLE.betes`, stocké dans `Config_Cycle` colonne N) ; à défaut, capital ÷ bêtes, signalé comme estimation. Gardien = 100 000 FCFA/mois par défaut. Eau = 5 000 FCFA/mois, affiché « à confirmer ». `_calcPxSeuil()`, `_calcDepSim()` et le livrable Trésorerie utilisent les mêmes valeurs. Le simulateur reste prévisionnel : il ne reprend pas les ventes réelles. Assurance (devis CNAAS, mortalité tous risques, sans vol) : `_cnaasPremium()` = valeur assurée (prix d'achat × bêtes) × 10 % − 50 % de subvention + 5 000 FCFA d'accessoires ; c'est une dépense ponctuelle, exclue du burn rate. `_mortalityRisk()` = bêtes × taux de mortalité max × (valeur de vente − indemnité). L'indemnité vaut la valeur assurée moins la franchise CNAAS, ou 0 si la prime vaut 0. Franchise : 20 % pour une race locale (Gobra, Djakoré, Ndama, zébus) ; pour une race métisse/exotique (toute race non reconnue comme locale), 20 % au 1er sinistre puis 60 % ensuite. `_expectedIndemnityPerDeath()` calcule l'indemnité moyenne par décès attendu à partir de la part métis/exotique du registre (`_herdExoticShare()`). `_breakEvenPrice()` donne le seuil de rentabilité avec ce risque. `saveCycle()` remet les réglages du simulateur à `undefined` : avec `null`, le prix d'achat valait 0 et gonflait le bénéfice.
- Marqueurs et formulaires : `saveCycle()` appelle `_clearCycleActivityMarkers()` et `_resetCycleForms()` **avant** d'écrire `_cycleConfigPending`, car la reprise réécrit ces marqueurs dans `Config_App`. Avant le correctif, `lastFicheDate`/`lastBilanSem`/`lastSopDate` de l'ancien cycle étaient republiés et la fiche/le bilan restaient « déjà envoyés ». Les autres appareils détectent le nouveau cycle par date **ou** numéro, et vident aussi leurs formulaires. Simulation sur des classeurs en mémoire : les onglets de saisie sont vidés, `Config_App` passe à `""`, la fiche/le bilan/la SOP sont à refaire chez le Fondateur et le Gérant, aucun appel réel.

## Historiques commerciaux — source Fondateur

- Seuls les classeurs Fondateur et Gérant sont utilisés. `Suivi_Aliments` et `Ventes_Betes` sont lus et alimentés dans `SID_FONDATEUR` par Fondateur ou Commerciale. Le contenu du classeur Commercial n'est ni lu ni migré.
- `readCommercialHistory` lit le Fondateur sur les plages ouvertes `Ventes_Betes!A4:K` / `Suivi_Aliments!A4:C`, y compris après les anciennes limites 200/500. Les dates sont demandées au format affiché pour éviter les nombres de série Sheets. Les doublons identiques sont dédupliqués après normalisation. Les ventes sont identifiées par date/ID; les tarifs par date/type. Les résultats sont triés chronologiquement; les tarifs antérieurs au cycle restent disponibles pour valoriser les consommations. Les ventes des anciens cycles ne créent pas d'animaux fictifs dans le calcul des jours sans troupeau.
- La lecture des ventes est accessible à Fondateur, RGA, Commerciale et Gérant. Le proxy ne retourne au Gérant que date/ID, jamais prix, acheteur ou téléphone. Les prix aliments restent interdits au Gérant. Les calculs serveur du cumul du parcours relisent les ventes du Fondateur même sans déclaration de décès ni exemption envoyée.
- Une source absente, mal configurée ou illisible provoque une erreur explicite avec son nom : aucun résultat partiel n'est présenté comme confirmé. Les statuts vendus déjà connus restent conservés localement; les échéances du parcours ne sont pas confirmées. Les prix locaux conservés sont signalés comme à vérifier.
- Les deux historiques sont protégés contre `write`, `clear` et `batchUpdateValues`, même pour Fondateur. Les ajouts utilisent Google `append` en mode `RAW`, sans réservation ou réécriture d'une ligne historique. Un verrou Redis partagé avec les décisions de décès et les transitions de cycle couvre lecture, fusion et ajout : les requêtes simultanées sont sérialisées, et une reprise identique est reconnue après relecture. Une contention renvoie un conflit réessayable; une panne Redis bloque l'ajout. Les modifications manuelles directes dans Sheets ne prennent pas ce verrou. Le nettoyage de cycle ne vide plus `Ventes_Betes`.
- Aucun arbitrage automatique n'est appliqué à des ventes différentes pour la même date/ID ou à plusieurs tarifs différents pour la même date/type : lecture et ajout sont bloqués avec un message de vérification. Une correction tarifaire le même jour nécessite donc une décision explicite, pas un écrasement de l'historique. Les anciennes saisies commerciales de la file hors ligne ne sont ni rejouées ni déplacées automatiquement; elles restent à vérifier manuellement.
- Les nouvelles saisies commerciales exigent une connexion et les onglets correspondants existants et lisibles chez Fondateur. Les tests ne vérifient pas la configuration réelle ni les modifications manuelles directes dans Sheets.
- Validation fictive : `scripts/test-commercial-routing.cjs` est intégré à `scripts/test-gmq-sop.cjs`; couvre routage, deux historiques, doublons/conflits, droits, confidentialité, pannes, préservation et cumul serveur. Suite complète exécutée via `ELECTRON_RUN_AS_NODE=1`, sans réseau Google réel.

## Sécurité Google Sheets — tokens et rôles

- Le navigateur ne reçoit jamais d’access token Google. `api/token.js` répond `410 Gone`; `index.html` utilise uniquement `/api/sheets` avec le session token applicatif.
- `api/sheets.js` applique `ROLE_READABLE_SHEETS` et `ROLE_WRITABLE_SHEETS`, limite les lectures `Ventes_CNAAS` de Commerciale à la colonne A, projette les données de santé nécessaires aux rôles non-cliniques, refuse les `clear` non Fondateur (sauf la plage SOP exacte du RGA) et n’accepte que des requêtes `addSheet` simples dans `batchUpdateSpreadsheet`.
- `Config_Passwords` est interdit dans le proxy pour toutes les lectures et écritures; seules les fonctions d’authentification et de gestion de mots de passe côté serveur l’utilisent.
- `api/change-password.js` stocke les nouveaux overrides avec scrypt (`scrypt$v1$...`). `api/auth.js` vérifie ces hashes et garde une compatibilité temporaire avec les overrides Base64 historiques; leur migration dans la Sheet reste à autoriser et à exécuter.
- La modification d'accès vérifie l'état de `Config_Passwords` et le mot de passe Fondateur avant écriture, puis relit la ligne pour confirmer les valeurs enregistrées. Une panne ou une réponse perdue après le début de l'écriture est signalée comme non confirmée : vérifier les accès avant de réessayer. Les sessions existantes ne sont pas révoquées par ce changement. La connexion conserve son comportement de repli sur les variables d'environnement en cas d'échec de lecture des overrides.
- `node scripts/test-change-password.cjs` simule les écritures, échecs Google et réponses perdues avec des données fictives ; il ne valide pas les accès de production.
- Tests : `test-gmq-sop.cjs` couvre les scopes de lecture/écriture, les projections, les actions `clear`/batch et l’endpoint token retiré. Toute modification de rôle doit garder la simulation multi-rôles et la matrice API synchronisées.

## Sécurité des API et du déploiement

- `api/_security.js` centralise les origines CORS : production exacte, localhost 3000/5000 et origines de preview exactes via `ALLOWED_ORIGINS`. Les autres sous-domaines Vercel sont refusés. Une absence d’en-tête `Origin` n’autorise pas une requête protégée : la session ou le secret cron reste obligatoire.
- Le cron accepte `CRON_SECRET` uniquement dans `Authorization: Bearer` ou `X-Cron-Secret`; les secrets en query string sont refusés pour éviter leur exposition dans les URLs et journaux.
- `/api/notify-immediate` autorise uniquement `vente_bete` depuis Fondateur ou Commerciale. Les endpoints renvoient des erreurs génériques plutôt que des exceptions internes.
- `/api/ai` est Fondateur-only, fixe le modèle et 1024 tokens, limite le contexte et les messages à 20 000 caractères/12 messages. `/api/auth` et `/api/change-password` bornent les chaînes avant vérification `scrypt`.
- `vercel.json` ajoute `nosniff`, `DENY` pour les iframes, Referrer-Policy, Permissions-Policy, HSTS et `Cache-Control: no-store` sur `/api/*`.
- Régression : `node scripts/test-gmq-sop.cjs` vérifie les origines, le cron header-only, les rôles notification, les limites IA et les headers Vercel.
- Limites restantes : le rate limiting distribué doit être configuré via Vercel Firewall/WAF ou un stockage partagé avant d’augmenter l’exposition des endpoints. Aucune CSP stricte n’est activée car l’application utilise encore JavaScript inline et des CDN; migrer ces dépendances avant d’ajouter une CSP.

## Onglets Gérant — suite de la revue locale
## Pesée GMQ et historique complémentaire

- `Saisie > Pesée` conserve son formulaire historique, `doSubmit('pesee')`, `_peseeReference()`, `_applyGmqToPesees()` et l’écriture `Pesees!A:I`.
- `Saisie > Pesée` garde le formulaire GMQ historique (`doSubmit('pesee')`, `_peseeReference()`, `_applyGmqToPesees()`, `Pesees!A:I`). « Estimer avec le ruban » écrit dans `Pesees_Suivi!A:I`; les deux sources sont fusionnées en une série par `_mergeGmqPesees()` avant calcul dans `_refreshGmqFromPesees()`.
- En absence de balance, une estimation valide contribue au GMQ et est conservée avec la méthode `ESTIMÉE`; la cible et les autres vues utilisent le `MOCK.gmq` commun, étiqueté « GMQ mixte » si une estimation contribue. Pour un même animal/date, la priorité est `RÉELLE` > historique `INCONNUE` > `ESTIMÉE`, sans double comptage. Le cycle est filtré via `cycleStart`; une ancienne estimation ne migre pas au cycle courant.
- Colonnes : Date, Heure Dakar, IdBete, Type (`RÉELLE`/`ESTIMÉE`), Poids kg, TP cm, LC cm, Observation, Cycle début. Les anciennes lignes de `Pesees` restent sans modification et sont signalées « méthode non documentée » dans le nouvel historique.
- L’historique individuel du sous-onglet Pesée combine les deux feuilles chronologiquement. Les gains de cet historique sont comparés uniquement au même animal, type et cycle.
- L’historique individuel combine les deux feuilles chronologiquement et garde leur méthode. Le GMQ, les courbes et les projections utilisent les observations fusionnées, sans perdre l’étiquette de provenance; les détails de poitrine/longueur restent propres à l’historique ruban.
- `services/weight-estimation.js` isole la formule indicative `(TP × TP × LC) / 10840`. Le formulaire accepte des mesures de 70 à 300 cm et un poids estimé de 100 à 1 000 kg; ces bornes techniques ne valident pas la précision de la formule. Mesurer le tour derrière les pattes avant et la bosse, et la longueur de la pointe de l'épaule à la pointe de la fesse, dans des conditions répétables.
- L'étude [Tebug et al. (2018)](https://doi.org/10.1080/09712119.2016.1262265) a pesé 459 femelles à Thiès et Diourbel, dont des zébus Gobra, et étudié le tour de poitrine et la hauteur au garrot, mais pas la longueur utilisée par BOANR. Son erreur quadratique moyenne de 34,25 kg concerne son propre modèle, pas la formule BOANR; elle ne valide pas les mâles ni les poids jusqu'à 1 000 kg. Aucun changement de formule ne doit être considéré comme plus précis sans comparaison aux poids sur balance et sans traitement de la comparabilité des estimations historiques dans le GMQ.
- [Wangchuk et al. (2017)](https://doi.org/10.1080/09712119.2017.1302876) ont comparé la formule de Schaeffer, équivalente à celle de BOANR après conversion d'unités, à une balance pour 123 bovins Brown Swiss et Jersey croisés au Bhoutan. Les moyennes n'étaient pas significativement différentes; cela ne garantit pas la précision individuelle ni l'applicabilité aux races sénégalaises.
- Le service de formule est pré-caché par `sw.js` pour l’usage hors ligne. Tests Node et simulations Playwright n’utilisent que des données fictives; aucune migration de valeurs historiques n’est effectuée.

## Onglets Gérant — suite de la revue locale

- `addStockLigne()` distingue quantité vide et zéro. Inventaire avant repas : conserver la déduction de la ration du jour. Arrivages multi-aliments, inventaire zéro, date future et écritures miroir testés dans le navigateur.
- Stock et plan alimentaire : le Fondateur seul peut ajouter un arrivage ou enregistrer/corriger un inventaire (`addStockLigne()` et `doSubmit('stock')`). Pour le Gérant, `Saisie > Aliments` n’expose aucun champ de quantité ni sélecteur : prescription et stock estimé sont en lecture seule, avec le seul bouton « Signaler une difficulté ». Les gardes client et l’API refusent les écritures de stock du Gérant; ses champs de stock au Bilan sont bloqués ou transmis vides. Le signalement crée un incident et ne modifie ni stock ni ration. `_feedStockStatus()` déduit automatiquement les quantités du plan applicable; la consommation manuelle historique d’un aliment planifié n’est pas comptée en plus à partir de la date d’effet.
- Stock et plan alimentaire : le Fondateur seul peut ajouter un arrivage ou enregistrer/corriger un inventaire (`addStockLigne()` et `doSubmit('stock')`). Pour le Gérant, `Saisie > Aliments` n’expose aucun champ de quantité ni sélecteur : prescription et stock estimé sont en lecture seule, avec le seul bouton « Signaler une difficulté ». Les gardes client et l’API refusent les écritures de stock du Gérant; ses champs de stock au Bilan sont bloqués ou transmis vides. Le signalement crée un incident et ne modifie ni stock ni ration. `_feedStockStatus()` déduit automatiquement les quantités du plan applicable; la consommation manuelle historique d’un aliment planifié n’est pas comptée en plus à partir de la date d’effet.
- `_peseeValidationError()` et `_santeValidationError()` contrôlent animal actif, date du cycle/arrivée et absence de date future ; poids strictement positif et coût santé non négatif. Bornes couvertes par tests Node ; envois normaux vérifiés dans le navigateur.
- Santé : résultat initial « En cours », Décès obligatoire. Décès confirmé puis relecture par le vrai `loadLiveData()` sur réponses Sheets fictives : animal exclu de l'effectif et des sélecteurs actifs. Incident créé puis clôturé dans les deux copies simulées.
- Incident G3 : alerte urgente affichée ; Annuler ne génère aucune écriture. Confirmer écrit `Incidents!A:G` sur Gérant/Fondateur/RGA et ajoute le KPI `Incident G3`. L'écran demande l'appel immédiat à la Direction ; la saisie n'appelle pas `_notifyImmediate()` et n'envoie donc pas de notification automatique.
- Aliments hors ligne : `appendRow()` natif testé avec `ONLINE=false` ; les deux écritures `Stock_Nourriture` et le KPI sont persistés via `offline_writes`, le panier est conservé dans l'historique local et l'UI annonce l'attente. `_flushOfflineWrites()` puis `_replayOfflineWrite()` vérifiés au retour simulé du réseau : 3 entrées synchronisées, lecture de la première ligne vide, écriture des trois entrées et file vidée. Aucun accès Google réel.
- `_sopValidationError()` impose trois réponses OUI/NON (désinfection, stock, santé), sans interdire NON. Checklist à échéance de 14 jours, une validation au maximum par jour ; guides alignés, sans changement du calendrier vétérinaire.
- `_submitActual()` renvoie maintenant son résultat : `doSubmit('sop')` peut ouvrir Santé/Pesée après une checklist confirmée. Régression reproduite dans le navigateur, correction vérifiée ; tests Node des deux transitions et de l'échec d'envoi. La checklist seule ne crée pas de ligne clinique.
- `_bilanValidationError()` accepte zéro pour effectif/stock et garde `nou/inc/poi` facultatifs, sans avertissement « Requis ». `bilanDejaFaitCetteSemaine(selectedWeek)`, l'historique `_sem` et `_lastBilanSem` suivent la semaine saisie. Envoi semaine antérieure et annulation de doublon vérifiés dans le navigateur.
- Dashboard, Guide et sept sous-onglets : rendu sans exception ; cinq liens du guide testés. Rapports du jour et Bilan générés avec interception de `window.open` / `navigator.share`, sans partage réel.
- Dashboard Gérant : `_sopCurrentStatus()` utilise la même échéance de 14 jours que le parcours ; `_sopDoneToday()` empêche une deuxième validation manuelle le même jour. `_dashboardLatestDate()` retient la date la plus récente des marqueurs `Config_App`, de `HISTORY` et des données Stock/Pesée chargées, pour éviter des rappels périmés en présence d'un marqueur plus récent.
- `_hasStockData()` distingue absence de relevé (KPI `—`, alerte « Stock inconnu ») d'un mouvement/inventaire confirmé à zéro (KPI `0`, alerte de stock critique). Aucun changement du calcul de stock ou de ration.
- Seuil de couverture harmonisé : vert/objectif à partir de 4 semaines, orange de 2 à moins de 4, rouge sous 2 ; le Bilan n’appelle la Direction pour le stock qu’en zone rouge. Le drapeau de ligne des mouvements classiques `Stock_Nourriture` vaut `OUI` sous l’objectif (<4) ; les relevés `INVENTAIRE_SOIR` laissent cet indicateur vide plutôt que d'inventer une couverture.
- Sidebar Gérant — Aujourd'hui : SOP alignée sur `_sopCurrentStatus()` (échéance à 14 jours), Pesée sur `_dashboardDaysSince()` et le seuil warning du Dashboard, Stock sur `_sidebarStockStatus()`. Les données de simulation n’écrivent pas dans les classeurs.
- Synthèse Stock du Dashboard : `_feedStockStatus()` déduit chaque jour la ration planifiée du nombre de têtes actives ; un inventaire physique Fondateur réinitialise le cumul de consommation prévue et le niveau de référence. `_dashboardStockSummary()` affiche par aliment l’inventaire de référence, la consommation planifiée cumulée depuis cet inventaire (ou le début du cycle), le restant estimé, la ration du troupeau par jour et la couverture/rupture estimée. Aucune consommation fictive n’est ajoutée à `STOCK_MVTS` ou Sheets. Simulation navigateur : 3 têtes × 2 kg/j Ripas, inventaire 100 kg → 6 kg consommés et 94 kg estimés ; inventaire suivant 80 kg → cumul réinitialisé à 6 kg et 74 kg restants.
- Source commune Dashboard/PDF : `_dashboardStockSummary()` fournit aussi `ajouté` ; `viewDash()` et la section Stock de `exportKpiPDF()` consomment les mêmes lignes, y compris les dixièmes, références d’inventaire et dates de rupture. Ne pas recalculer une seconde synthèse dans le PDF. Dans Aliments, garder le formulaire Fondateur, la liste des mouvements et les boutons PDF/WhatsApp, mais pas de tableau de synthèse du cycle en doublon. Cet onglet reste en lecture seule pour le Gérant, avec signalement de difficulté.
- Swipe imbriqué : `initSwipe()` ignore les gestes commencés dans un ancêtre dont `overflow-x` est `auto` ou `scroll` et dont le contenu dépasse la largeur visible. Le tableau stock peut ainsi défiler horizontalement sans naviguer vers un autre onglet ; le swipe global reste actif hors de ces zones.
- Source commune du stock : `_dashboardStockSummary()` fournit aussi `ajouté` à la synthèse Dashboard et au bloc Stock du PDF KPI (`exportKpiPDF()`). Ne pas recalculer une seconde table stock dans l’export. Le formulaire Fondateur conserve les saisies, la liste des mouvements et les boutons PDF/WhatsApp ; sa table de synthèse redondante a été retirée. Le Gérant consulte Aliments en lecture seule et peut signaler une difficulté sans modifier les quantités.
- Trésorerie Livrables : `_treasuryExpenseMetrics()` calcule à partir du capital déclaré + ventes. Un solde KPI inférieur ou égal à cette base donne les dépenses réelles ; un solde supérieur est traité comme apport/capital manquant et conserve l’estimation avec avertissement. Si les dépenses KPI observées sont inférieures aux charges ponctuelles estimées (achat, transport, assurance, matériel, prospection, foirail), le burn rate n'est pas calculé : l'interface demande un rapprochement au lieu d'afficher 0.
- `_calcDepSim()` reprend les charges mensuelles et ponctuelles du Simulateur, le risque de mortalité, les soins réellement saisis, et les aliments hors ration consommés. Les soins réels remplacent le prorata santé estimé. Si le prix d'un aliment hors ration manque, ses kg restent visibles mais leur coût est explicitement exclu. `_simulatedCashBalance()` calcule capital + ventes − dépenses sans plafonner le déficit à zéro. Le coût exact du plan et les consommations manuelles sont partagés entre simulateur, seuil de rentabilité et trésorerie.
- Régression financière fictive : cycle de 3 mois, 4 bêtes à 400 000 FCFA, dates écoulées de 21 jours, prix aliments renseignés, 10 kg de Ruminant à 300 FCFA/kg et 10 000 FCFA de soins réels. Sans autres frais : coût cycle 2 805 040 FCFA (dont 46 320 risque mortalité) ; dépenses à date 1 941 933 FCFA (soins réels, pas estimation de 13 846 FCFA) ; solde estimé −341 933 FCFA sans ventes. Avec frais ponctuels 105 000 FCFA et charges mensuelles supplémentaires, le test navigateur vérifie la convergence Simulateur / Trésorerie. Autre scénario : 1,6 M capital + 500 000 ventes − 1 899 702 dépenses = 200 298 FCFA estimés. Cas KPI non rapproché : 300 000 dépensés contre 1 685 000 de ponctuels estimés → burn rate masqué et avertissement. Toutes les valeurs sont fictives, aucune écriture Sheets.
- Limites : simulation locale uniquement, pas de certification des autorisations de production ni de l'ergonomie tactile. Les confirmations décès et G3 ont été déclenchées par le DOM après limitation du viewport intégré.

## Onglets Commerciale — revue locale

- `USERS.commerciale.tabs` reste limité à `dashboard` et `marche`; les six sous-vues Marché ont rendu sans erreur.
- Le Dashboard exclut la carte Trésorerie et les alertes financières pour tous les rôles.
- `_marketPriceValidationError()`, `_feedPriceValidationError()` et `_saleValidationError()` sont appelés par `doSubmit()` et réappliqués dans `_submitActual()`. Ils bloquent montants non positifs/non finis, dates invalides/futures, ordre incohérent bas/moyen/haut, dates hors cycle et ventes d'animaux inactifs.
- Scénario navigateur simulé : prix valides vers `Suivi_Marche!A:E` / `Suivi_Aliments!A:C`; vente annulée sans écriture ; vente confirmée vers `Ventes_Betes!A:K` et `KPI_Mensuels!A:K`, mise à jour optimiste `LIVE.sold`/trésorerie et création locale de la tâche CNAAS. Append, tâche CNAAS et notification interceptés ; pas d'appel de production.
- La date affichée des formulaires Marché est initialisée dans leur état, y compris lors de la restauration de l'onglet ; une date effacée reste invalide.
- La validation RGA d'une tâche CNAAS relit sa ligne et ne ferme l'alerte qu'après écriture confirmée. Un échec ou plusieurs lignes correspondantes restent visibles pour vérification ; une ligne en attente n'est pas ajoutée une seconde fois. Ces contrôles ne sont pas atomiques entre appareils.
- Partage des rapports foirail/aliments intercepté. Simulateur recalculé avec `_syncCycle()` neutralisé ; Fiche commerciale sans boutons ni champs éditables.
- Validation : `node scripts/test-gmq-sop.cjs` couvre les validateurs commerciaux ; vérification navigateur uniquement en données fictives. Les autorisations Google de production et le partage mobile réel ne sont pas certifiés.

## Onglets RGA — revue locale

- `USERS.rga.tabs` limité à `dashboard` et `livrables`. Les huit sous-vues KPI/Bêtes/Incidents/Ventes/Objectifs/Contacts/SOP Véto/Cycles rendent sans exception. Tentatives `marche` et `treso` refusées/routées vers KPI.
- Les projections financières ne sont plus affichées dans le Dashboard ; `_projectionConfidenceLabel()` reste couvert par le test Node.
- Objectifs : sauvegarde RGA appelle `sheetsProxy('updateObjectives', SID.fondateur, ..., {updates})`, puis synchronise Config_Cycle et SOP ; payload vérifié, aucune écriture RGA/Gérant.
- SOP Véto et Contact vétérinaire modifiés avec les fonctions UI, mais leurs transports Sheets ont été neutralisés. Le pont Contact vers `CYCLE.veterinaire` est vérifié.
- Action CNAAS : marquer une tâche fictive `DONE`, agent et heure renseignés, bannière d'action immédiate retirée après résolution de la promesse. Mise à jour Sheet interceptée ; aucun appel/téléphone réel.
- Pas de certification des autorisations Google ni d'ergonomie mobile réelle.

## Google Sheets Fondateur — lecture réelle, sans écriture

- Depuis la session de production du Fondateur, `Config_Cycle`, `Config_App`, `Historique_Cycles` et toutes les plages opérationnelles visées par l'initialisation ont répondu en lecture. Aucun contenu opérationnel n'est recopié dans cette documentation.
- `Contacts_Refs` et `Ventes_CNAAS` renvoyaient `Feuille non autorisée` : les deux onglets manquaient de `KNOWN_SHEETS` dans `api/sheets.js`. Correctif local : ajout à l'allowlist, écriture RGA de contacts/CNAAS et création de tâches CNAAS par Commerciale. Ce correctif n'est pas encore déployé.
- Aucune écriture, aucun effacement et aucune initialisation n'ont été faits en production. La validation réelle de la séquence complète reste à effectuer sur une copie des classeurs et un déploiement de test isolé.

## Source commune multi-appareils — 27 Octobre 2026

- `Config_Cycle` et `Config_App` sont relus sur `SID.fondateur` avec `force:true`. La date et le numéro locaux, même plus grands, ne sont pas une preuve de fraîcheur. Aucun auto-heal depuis `HISTORY` ou `STOCK_MVTS` ne doit réécrire la configuration distante pendant une lecture.
- `_readSharedRows()` privilégie les données centrales confirmées, y compris une table vide. Les miroirs ne sont lus qu'en secours, avec `confirmed:false` et statut partiel.
- Zéros, tableaux vides et effacements confirmés doivent remplacer les valeurs en cache. Après une lecture complète, les activités locales orphelines ne doivent pas recréer des soins/pesées absents de Sheets.
- Les écritures en attente restent dans leur file durable ; elles ne sont pas assimilées à des données partagées confirmées.
- `_refreshOnForeground()` rafraîchit au retour d'arrière-plan, sans interférer avec une saisie ni doubler les appels focus/visibilitychange. L'application utilise encore un rafraîchissement périodique, pas du temps réel poussé.
- Test de convergence : `node scripts/test-gmq-sop.cjs` (caches contradictoires, rôles Fondateur/RGA/Commerciale, zéros/effacements, miroirs périmés et panne centrale).

## Régression Pesées / SOP — 27 Octobre 2026

- `_peseeReference()` est la référence commune au formulaire, à la sauvegarde et au recalcul du GMQ. Ne pas reprendre une pesée d'un ancien cycle ou du même jour comme pesée précédente.
- Le GMQ reste quotidien même si `peseeFreq > 7` : ne pas le renommer gain inter-pesée (kg). Préserver les pertes de poids et la moyenne pondérée par les jours réels.
- Métadonnées SOP ajoutées à droite, sans déplacement : H:I de `Pesees`, J:K de `Sante_Mortalite` = `sopLabel`, `sopId`. Étendre les lectures avec les écritures. Les anciennes lignes restent compatibles.
- Un `sopId` explicite ne doit jamais retomber sur le matching par date d'une autre étape. Filtrer cycle et reset avant matching ; ne compter que les bêtes actives, pas une seule bête pour tout le troupeau.
- La déduplication de l'historique inclut l'étape SOP. Conserver les actes SOP au-delà des 100 dernières activités afin de ne pas perdre les étapes anciennes du cycle.
- `_sopInlineSave()` confirme le soin auprès du classeur Fondateur avant de valider l'étape. Respecter les écritures en attente et ne pas afficher un faux succès.
- `buildHistoryFromSheets()` doit rester autonome : un helper local à `loadLiveData()` n'est pas accessible depuis cette fonction.
- Validation : `node scripts/test-gmq-sop.cjs` (Node 22 testé). Les réponses Sheets sont simulées, aucune donnée de production n'est écrite par ce test.

Aliments configurables : **Maïs pilé**, **Ripas**, **Koray** et **Ruminant**. Par défaut, M1 = 2 kg Ripas + 1 kg Maïs pilé matin et soir; M2+ = 2 kg Ripas + 1 kg Maïs pilé + 2 kg Koray le matin, puis 1 kg Ripas + 2 kg Maïs pilé + 1 kg Koray le soir. Le Ruminant est donné l’après-midi selon la quantité configurée, nulle par défaut. `Ripas` reste un nom commercial; ne pas lui attribuer une catégorie nutritionnelle sans preuve fournisseur.

Référence développeur pour l'application de gestion d'élevage **BOAN**.  
**Branche de référence** : `main` — ~12k lignes — Septembre 2026

---

## 0. 🔐 RBAC — Contrôle d'accès par rôle (AUDIT JUILLET 2026)

### Structure des rôles (ligne ~459-463)

```javascript
var USERS = {
  fondateur:      {name:'Direction',              tabs:['dashboard','saisie','livrables','marche','rapports']},
  gerant:         {name:'Gerant terrain',         tabs:['dashboard','saisie','guide']},
  rga:            {name:'RGA — Gestion Admin',    tabs:['dashboard','livrables']},
  commerciale:    {name:'Commerciale',            tabs:['dashboard','marche']},
};
```

### Matrice d'accès Sheets

| Feuille | Fondateur | Gérant | RGA | Commerciale | Notes |
|---|---|---|---|---|---|
| **Config_Cycle** | ✅ R/W | ✅ R | ✅ R | ✅ R | Source fondateur, écrit par fondateur+RGA seulement |
| **Config_App** | ✅ R/W | ✅ R | ✅ R / objectifs ciblés | ❌ - | Ration versionnée lisible par le Gérant; écriture complète Fondateur, RGA limité aux objectifs |
| **Pesees** | ✅ R | ✅ R/W | ✅ R | ❌ - | SID.gerant — validation rôle en ligne 2844 |
| **Stock_Nourriture** | ✅ R/W | ✅ R/ajout limité | ✅ R | ❌ - | Gérant : relevés `INVENTAIRE_SOIR` uniquement, sans arrivage, modification ni effacement |
| **Fiche_Quotidienne** | ✅ R | ✅ R/W | ✅ R | ❌ - | SID.gerant |
| **Incidents** | ✅ R | ✅ R/W | ✅ R | ❌ - | SID.gerant |
| **Sante_Mortalite** | ✅ R | ✅ R/W | ✅ R | ❌ - | SID.gerant |
| **Ventes_Betes** | ✅ R/ajout | ✅ R date/ID | ✅ R | ✅ R/ajout | Source Fondateur uniquement |
| **Suivi_Marche** | ✅ R/W | ❌ - | ⚠️ R | ✅ W | Fondateur read, Commerciale write, RGA read |
| **Suivi_Aliments** | ✅ R/ajout | ❌ - | ✅ R | ✅ R/ajout | Source Fondateur uniquement |

### Validations de rôle appliquées (Audit Juillet 2026)

1. **Line ~459** : RGA rôle filtré — **'marche' ôté** (c'est un rôle administratif, pas commercial)
2. **Line ~2267** : `_syncCycle()` — validation `if (['fondateur', 'rga'].indexOf(S.user) === -1) return` ✓
3. **Line ~2844** : `loadPesees()` — validation `if (['fondateur', 'gerant', 'rga'].indexOf(S.user) === -1) return` ✓
4. **Line ~3055** : `loadPrix()` — validation `if (['fondateur', 'commerciale', 'rga'].indexOf(S.user) === -1) return` ✓
5. **Line ~3085** : `loadAlimPrix()` — validation `if (['fondateur', 'commerciale', 'rga'].indexOf(S.user) === -1) return` ✓

### Politique d'accès par rôle

| Rôle | Lecture | Écriture | Cas d'usage |
|---|---|---|---|
| **Fondateur** | Tous onglets | Config, cycle | Direction : vue complète, gestion stratégique |
| **Gérant** | Dashboard + Saisie | Pesée, Fiche, Stock, Incidents, Santé | Terrain : données quotidiennes |
| **RGA** | Dashboard + Livrables | Contrôle CNAAS, validation | Admin : conformité et pilotage |
| **Commerciale** | Dashboard + Marché | Prix foirail, prix aliments | Commercial : stratégie prix |

Le Guide est affiché uniquement pour le Gérant. Dans Livrables, Trésorerie et Go/No-Go sont réservés au Fondateur ; l’onglet Cycles affiche le cycle actif et les archives disponibles.

### Notifications (état réel)

- `index.html` : `_notifyImmediate('vente_bete', payload)` au submit vente.
- `api/notify-immediate.js` : envoi immédiat (ou simulation si SendGrid non configuré).
- `api/cron.js` : digest des ventes CNAAS en retard (>=24h), endpoint protégé (`CRON_SECRET`).
- Un échec du traitement CNAAS, une réponse Sheets HTTP en échec ou une lecture malformée renvoie un statut HTTP 500 ; une réponse vide portant la plage attendue reste valide. Les dates de tâches en attente sont validées ; les dates absentes, illisibles ou impossibles figurent dans une section séparée « dates à vérifier », même sans vente connue en retard. Le digest conserve les rappels valides et indique les lignes à vérifier (25 affichées au maximum). Le résultat d'un envoi accepté contient `invalidDateCount` et `warning: invalid_pending_dates` lorsque nécessaire ; sans destinataire ou service d'envoi, ces dates provoquent HTTP 500. Les cas sans anomalie explicitement ignorés ou simulés ne prouvent pas qu'une alerte a été envoyée. La supervision doit interpréter l'avertissement même en HTTP 200 ; elle reste à vérifier côté hébergeur. Les envois quotidiens peuvent se répéter.
- Le digest affiche au plus 25 ventes en retard et indique en texte et en HTML combien d'autres ventes restent à consulter dans `Ventes_CNAAS`. Les mêmes premières lignes peuvent être affichées chaque jour. Les lignes non vides sans identifiant sont signalées séparément par numéro, y compris si elles sont marquées terminées ; les lignes vides ne déclenchent pas d'alerte. Le détail est limité à 25 lignes, avec décompte du surplus. Le résultat inclut `missingIdCount` et une liste `warnings` qui peut contenir `invalid_pending_dates` et `missing_task_ids` simultanément ; sans destinataire ou service d'envoi, ces anomalies provoquent HTTP 500. Un envoi accepté peut renvoyer HTTP 200 avec des avertissements à surveiller.
- Le cron lit jusqu'à la dernière ligne de la grille `Ventes_CNAAS`, dont il vérifie les dimensions avant et après lecture. Des métadonnées illisibles, une plage tronquée ou des dimensions modifiées échouent explicitement ; une lecture concurrente n'est toutefois pas un instantané atomique. Les dates de début de cycle absentes ou invalides des tâches en attente sont indiquées séparément dans le digest, `invalidCycleDateCount` et `warnings: ['invalid_cycle_dates', ...]`, sans exclure les autres rappels. L'âge continue d'être calculé depuis minuit UTC à la date de vente, et non depuis l'heure effective.
- L'application lit également toute la grille CNAAS et vérifie ses dimensions avant et après lecture. Sous le verrou d'allocation Redis, le serveur recherche une ligne libre et ajoute 100 lignes par `appendDimension` lorsque la grille est pleine, puis confirme sa taille et relit les lignes. Une réponse d'extension perdue reste un échec ; une nouvelle tentative relit la capacité avant d'allouer. Les écritures génériques au-delà de 500 ne peuvent pas occuper une ligne vide. La Commerciale reste limitée à la colonne A en lecture. Les modifications directes dans Sheets contournent les verrous, dont l'expiration reste une limite ; les lectures et écritures ne constituent pas une transaction atomique. Services et déploiement réels non vérifiés.
- `api/_notify.js` : résolution destinataires + envoi SendGrid.
- `vercel.json` : cron planifié quotidiennement sur `/api/cron`.

---

## 0. ⚠️ ZONES DE RISQUE — À lire avant toute modification

> Ce projet a un **couplage global élevé**. Une modification mal ciblée peut casser silencieusement plusieurs parties sans erreur JS visible (notamment page blanche mobile).

### Modèle de rendu — `r()`

```js
// r() reconstruit TOUT le DOM à chaque appel — aucun diff, aucun VDOM
// pageApp() → viewDash() | viewSaisie() | viewLiv() | viewMarche() | viewGuide()
// Chaque vue lit directement MOCK.*, CYCLE.*, LIVE.*, HISTORY, STOCK_MVTS
// => Modifier un global ANYWHERE = impact immédiat sur TOUTES les vues
```

### Robustesse du rendu

- `pageApp()` passe chaque vue par `_renderTabSafely(name, renderer)`.
- `chTab()` ferme l’état Rapports (`S._rapportOpen`, `S._rapportData`) avant de changer de vue.
- Rapports ne doit pas lancer `loadPrix()` ni le chargement d’un autre onglet pendant son rendu.
- Une erreur doit rester limitée à l’onglet fautif et être envoyée à `console.error`.

### Carte des dépendances — globaux critiques

| Variable | Mutée par | Impact si corrompue |
|---|---|---|
| `MOCK.gmq` | `loadPesees()`, `loadLiveData()` Vague 1 | Dashboard KPI, sidebar, PDF, IA, alertes, simulateur — **source canonique, ne jamais recalculer inline dans les vues** |
| `MOCK.betes` | `loadLiveData()` Vague 1+2, `buildHistoryFromSheets()` | Dashboard, Go/No-Go, PDF, simulateur — seedé depuis `CYCLE.nbBetes` au démarrage |
| `MOCK.stock` | `calcStockLocal()`, `loadLiveData()` | Dashboard, sidebar, alertes — recalculé depuis `STOCK_MVTS` |
| `MOCK.treso` | `loadLiveData()` Vague 1, `_submitActual` | PDF, simulateur, Go/No-Go |
| `CYCLE.*` | `saveCycle()`, `_syncCycle()`, `loadLiveData()` step1 | **PARTOUT** — objet central, toute mutation doit être suivie de `lsSet('cycle', CYCLE)` |
| `STOCK_MVTS` | `_submitActual('stock')`, `loadLiveData()` Vague 2, `saveCycle()` | `calcStockLocal()`, PDF, IA — persisté localStorage + Sheets |
| `HISTORY` | `addHistory()`, `buildHistoryFromSheets()`, `saveCycle()` | Tous les anti-doublons (`ficheDejaSoumise`, `bilanDejaFaitCetteSemaine`, `joursSince`) — **trié desc** |
| `LIVE.pesees` | `loadPesees()` | GMQ live dashboard, section Bêtes, SOP véto pesée |
| `LIVE.deceased` | `loadLiveData()` Vague 1, `saveCycle()` | `beteSelect()`, `beteDropdown()`, `loadPesees()` |
| `LIVE.sold` | `loadLiveData()` Vague 1 (Ventes_Betes) | `beteSelect()`, `beteDropdown()`, `MOCK.betes` — persisté localStorage `boanr_sold` |
| `LIVE.ventes` | `loadLiveData()` Vague 1 (Ventes_Betes) | `viewLiv sub=ventes`, trésorerie, IA — **non persisté**, reconstruit depuis Sheets à chaque reload |
| `LIVE._histCycles` | `viewLiv sub=cycles`, `saveCycle()` | Accordéon cycles — `null`=non chargé, `'loading'`=en cours, `[]`=vide, `[...]`=données |
| `S._clotureData` | `pageClotureCycle()` oninput, `confirmResetWithPwd()` | Données manuelles de clôture (recetteVente, BCS, etc.) — effacé par `saveCycle()` et bouton Annuler |
| `S._cycleExpanded` | `viewLiv sub=cycles` onclick | État accordéon `{idx: bool}` — reset sur Rafraîchir |
| `S._clotureOpen` | `confirmResetWithPwd()`, `_ouvrirModalInit()` | Contrôle affichage `pageClotureCycle` via `r()` |

### Fonctions à fort impact — modifier avec précaution

| Fonction | Conséquence si cassée |
|---|---|
| `r()` | Tout le rendu cesse |
| `loadLiveData()` | App bloquée en mode cache |
| `buildHistoryFromSheets()` | Anti-doublons cassés, HISTORY incohérent |
| `_submitActual()` | Soumissions silencieusement perdues |
| `calcSemaine()` | Semaine fausse dans PDF, bilan, KPI, alerte vendredi |
| `calcStockLocal()` | Stock faux sur dashboard + sidebar + alertes |

### Calcul du stock aliments

La recette est sélectionnée par mois de cycle : par défaut, M1 = 4 kg Ripas + 2 kg Maïs pilé/tête/jour; M2 et suivants = 3 kg de chacun de Ripas, Maïs pilé et Koray. Le Ruminant configuré pour l’après-midi entre dans les kilos calculés.

La couverture est simulée jour par jour à partir du stock net **de chaque ingrédient** et du nombre de bêtes actives. Elle s’arrête au premier ingrédient requis indisponible; un surplus de maïs ne compense donc jamais un manque de Ripas ou de Koray. La saisie planifiée inscrit une consommation par ingrédient, tandis que les ajouts et consommations manuels restent possibles.

### Clôture et archivage cycle

Les résultats de clôture sont sauvegardés dans `_cycleClosureDraft`, intégrés à `_cycleToArchive`, puis écrits dans `Historique_Cycles`. `saveCycle()` doit attendre la confirmation de l’archive avant de vider les feuilles opérationnelles. En cas d’échec Sheets, la reprise locale doit être conservée et une erreur explicite affichée.
La création refuse une date de début et un numéro identiques à ceux déjà actifs dans l'un des deux classeurs, afin de ne pas réutiliser sa clé de journal Gérant. Ce contrôle ne répare pas les collisions existantes et ne vérifie pas les archives plus anciennes ; les incidents restent filtrés par date, sans identifiant de cycle.
Avant toute écriture de `Config_Cycle` (y compris lors d'une reprise sans archivage), la transition reçoit un identifiant persistant et le serveur verrouille les écritures opérationnelles, afin qu'aucune dernière saisie de l'ancien cycle ne soit perdue entre l'archive et le nettoyage. L'archive, `Config_Cycle` des deux classeurs, les effacements, le stock initial puis `Config_App` sont séquencés; une reprise réutilise le même identifiant et répète sans danger l'étape non confirmée. Le verrou Redis n'est libéré qu'après que le serveur a vérifié la concordance des deux `Config_Cycle` et la date/numéro présents dans `Config_App`. Tant que la transition est active, les saisies, ventes, décisions et modifications opérationnelles sont refusées/conservées; ne pas supprimer `_cycleConfigPending` ou `_cycleTransitionPending` pour contourner ce verrou. Les modifications manuelles directes dans Sheets ne prennent pas le verrou.
L'en-tête du parcours Gérant ajoute 8 px à la zone de sécurité supérieure pour les iPhone installés sur l'écran d'accueil ; vérifier le rendu sur un appareil réel.
| `appendRow()` / `readSheet()` | Toutes les lectures/écritures Sheets |
| `saveCycle()` | Reset cycle corrompu — données perdues |

> **Règle anti-saut clavier** : Ne jamais mettre `oninput="...;r()"` sur un `<input>` texte/number.  
> `r()` détruit et recrée le DOM → focus perdu à chaque frappe.  
> Utiliser `onchange` (blur/Enter) ou séparer `oninput` (stockage) + `onblur` (re-render).

### Règle des mutations CYCLE

```js
// Toute écriture dans CYCLE doit être suivie de :
lsSet('cycle', CYCLE);   // localStorage
_syncCycle();            // Config_Cycle!A1:S1 → classeurs autorisés au rôle actif
// OU pour champs Config_App uniquement :
_syncConfigApp();        // Config_App!A:B → sheet fondateur
```

### Patterns sûrs vs dangereux

```js
// ✅ BIEN — fonction pure, résultat retourné, pas de mutation globale
function calcStockLocal() {
  var net = {};
  (STOCK_MVTS||[]).forEach(function(m){ /* ... */ });
  return Math.round(total / (rationJour * 7) * 10) / 10;
}

// ✅ BIEN — une seule mutation globale à la fin du fetch
function loadPesees() {
  readSheet(...).then(function(rows) {
    var raw = /* calculs locaux */;
    LIVE.pesees = raw;    // mutation finale unique
    MOCK.gmq = gmqReel;   // idem
    r();
  });
}

// ❌ DANGEREUX — mutation globale dans une fonction de rendu
function viewDash() {
  MOCK.gmq = LIVE.pesees.reduce(/* ... */); // casse toutes les autres vues
  return '<div>...';
}

// ❌ DANGEREUX — double virgule → page blanche silencieuse mobile
var obj = { a: 1,, b: 2 };  // fatal
var arr = [1, 2,, 3];        // fatal
```

### Flux de démarrage — ordre d'appel exact

```
doLogin()
  └─► POST /api/auth → {sessionToken, user, sid}
        └─► S.user = role, SID = sid
              └─► loadLiveData() via /api/sheets             ← sync initiale, reconnexion, Actualiser et auto-refresh 5 min
                    │
                    ├─ ÉTAPE 1 (bloquante ~500ms)
                    │   _readStep1All('Config_Cycle!A1:S1')
                    │   _readStep1All('Config_App!A:B')
                    │   → synchronise CYCLE.* depuis Sheets
                    │   → MOCK.betes = CYCLE.nbBetes (fix flash "4 bêtes")
                    │   → détection changement de cycle → wipe HISTORY/LIVE/STOCK_MVTS
                    │
                    └─ step1.then()
                          │
                          ├─ VAGUE 1 (parallèle ~1s) ← Promise.all
                          │   Pesees!A4:G200           → MOCK.gmq, SPARK.gmq
                          │   Stock_Nourriture!A5:G500 (fusion SIDs) → MOCK.stock, STOCK_MVTS, SPARK.stk
                          │   KPI_Mensuels!A4:K50      → MOCK.treso, SPARK.treso
                          │   Sante_Mortalite!A5:I200  → MOCK.betes, LIVE.deceased, SPARK.betes
                          │   Ventes_Betes!A4:K         → LIVE.ventes, LIVE.sold (historique Fondateur + Commercial)
                          │   → LIVE.source = 'live'
                          │   → r()  ← 1er rendu avec données réelles
                          │
                          └─ VAGUE 2 (parallèle ~1-2s) ← Promise.all (7 onglets)
                              Fiche_Quotidienne, SOP_Check, Stock_Nourriture (full),
                              Incidents, Pesees (full), Sante_Mortalite (full), Hebdomadaire
                              → buildHistoryFromSheets() → HISTORY[]
                              → LIVE.incidents = [...]
                              → MOCK.betes recalculé depuis décès Vague 2
                              → _lastSyncTS = Date.now()
                              → r()  ← 2ème rendu complet

                    Après loadLiveData() :
                    setTimeout(loadPesees, 300)   ← GMQ réel inter-pesées par bête
                    // Si type==='marche' :
                    setTimeout(loadPrix, 400)
                    setTimeout(loadAlimPrix, 500)
```

> **Source des données partagées** : les journaux terrain conservent leur lecture centrale et leurs copies Gérant. `Suivi_Marche`, `Suivi_Aliments` et `Ventes_Betes` sont lus et alimentés chez Fondateur ; le Gérant ne reçoit que date/ID pour les ventes.

### Pièges Google Sheets API — gotchas critiques

#### 1. `valueRenderOption=UNFORMATTED_VALUE` — OBLIGATOIRE dans `readSheet()`
```js
// Sans ce paramètre, l'API retourne les valeurs formatées selon la locale du sheet :
// "2 000" au lieu de "2000" → parseFloat("2 000") = 2 → prix faux, stock faux
// "01/04/2026" peut devenir un numéro de série (46013) si le format de cellule est Date
// → TOUJOURS utiliser ?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING
```

#### 2. `encodeURIComponent` sur le nom de feuille UNIQUEMENT — jamais sur la plage
```js
// ✅ CORRECT :
var enc = encodeURIComponent('Stock_Nourriture');  // "Stock_Nourriture"
var url = '.../values/' + enc + '!A5:G500?...';

// ❌ FAUX — encodeURIComponent(':') = '%3A' → l'API Sheets rejette la plage
var url = '.../values/' + encodeURIComponent('Stock_Nourriture!A5:G500');
```

#### 3. Allocation des lignes — uniquement côté serveur
```js
// Les onglets ont des en-têtes et un formatage conditionnel.
// Le navigateur transmet un identifiant d'opération stable à appendTableRow.
// Le serveur verrouille le tableau, réserve une ligne dans Redis, puis écrit et vérifie cette ligne.
// Ne pas choisir une ligne libre dans le navigateur ni contourner appendTableRow par write/batchUpdateValues.
// Les append génériques, écritures partielles sur ligne vide et lots multi-lignes sont refusés pour ces tableaux.
//
// TABLE_RANGES définit la première ligne de saisie et la dernière ligne réservée :
//   Fiche_Quotidienne : start=5, end=9999  ← en-tête ligne 4
//   Stock_Nourriture  : start=5, end=500   ← en-tête ligne 4
//   Incidents         : start=5, end=200   ← en-tête ligne 4
//   Pesees            : start=4, end=200   ← en-tête ligne 3
//   Historique_Cycles : start=2, end=200   ← en-tête ligne 1
```

#### 4. Création automatique d'onglet
```js
// appendRow() tente de créer l'onglet automatiquement si l'API retourne
// "Unable to parse range" ou "not found" — via batchUpdate addSheet
// puis réessaie l'écriture une seule fois
// Si l'onglet n'existe toujours pas → {ok:false, err:'Impossible de créer...'}
```

#### 5. Sérialisation des écritures
```js
// Les lignes des tableaux passent par api/table-row-write.cjs et son verrou Redis partagé.
// Les écritures cycle-scopées utilisent aussi le verrou de cycle partagé entre les classeurs.
// Pendant la création d'un cycle, config, effacements, stock initial et Config_App sont séquencés.
// Google Sheets ne fournit pas de transaction multi-feuilles : la transition reste verrouillée et reprenable.
```

### Mécanisme hors-ligne — `offline_writes`

`appendRow()` conserve les écritures de journaux tabulaires dans `boanr_offline_writes`
avant de les envoyer. Une nouvelle entrée conserve un identifiant d'opération stable, mais
la ligne est choisie par le serveur sous verrou; une réponse réseau incertaine est vérifiée
avant tout nouvel écrit. Les entrées ne sont acquittées qu'après confirmation ou reprise
idempotente. Elles sont fusionnées aux lectures de `loadLiveData()` et signalées dans le
badge de sync. Une écriture d'un cycle différent reste en attente/revue et n'est pas injectée
dans le cycle courant. La configuration du cycle garde son flux de reprise dédié. Ne pas
contourner `appendRow()` pour les journaux.

Une file absente est vide ; une lecture impossible, un JSON invalide ou une entrée sans
identifiant, classeur, plage ou valeurs valides rend la file illisible. Dans ce cas,
l'application affiche un avertissement, conserve les données brutes et suspend le rejeu,
l'actualisation générale et les décisions qui exigent ces écritures. Le badge ne prétend
pas que la synchronisation est terminée. Une écriture déjà en cours reste à vérifier si la
file devient illisible pendant son envoi. Pour une pesée ou un soin guidé, un marqueur
dans le brouillon empêche la ressaisie après réouverture et ne peut pas être remplacé par
un autre brouillon. Sa levée n'est pas automatique : la direction doit vérifier l'envoi ;
aucune procédure de levée dans l'interface n'est actuellement fournie. Si le marqueur ne
peut être enregistré, l'application demande de garder la page ouverte ; une fermeture peut
alors perdre ce signalement. Les files indépendantes du parcours et des
signalements de décès gardent leur propre mécanisme de synchronisation. Ne pas effacer le
stockage du téléphone pour supprimer l'alerte : il peut contenir des saisies non transmises.
La reprise après rétablissement du stockage et les cas d'erreur sont simulés localement ;
ils ne constituent pas une validation sur appareil réel.

### Erreurs silencieuses — cas à connaître

| Situation | Symptôme apparent | Cause réelle |
|---|---|---|
| SID non configuré dans Vercel | "Envoyé ✅" mais rien dans Sheets | `appendRow()` retourne `{ok:false}` si `!sid` — mais l'UI affiche `ok:` si au moins un SID réussit dans `writeAll` |
| Onglet inexistant dans le sheet | Formulaire semble envoyer | `appendRow()` tente de créer l'onglet — si permissions insuffisantes, retourne `{ok:false}` |
| Lecture Sheets échouée | Badge orange « données partiellement synchronisées » | `readSheet()` retourne `null`; cette erreur n'est pas confondue avec un onglet vide, les données locales valides sont conservées |
| Double virgule `,,` dans index.html | Page blanche, aucune erreur console | Erreur de syntaxe JS fatale non catchée |
| `CYCLE.dateDebut` vide | Calculs `calcSemaine()` = 1, stock = 0 | Cycle non initialisé — toujours tester `if (CYCLE.dateDebut)` avant les calculs basés sur les dates |
| `writeAll` avec aucun SID valide | Console warning uniquement | `validSids.filter(Boolean)` retourne `[]` → `{ok:false, err:'SID non configuré'}` — l'utilisateur voit le message d'erreur |

---

## 1. Stack technique

| Couche | Technologie | Détails |
|---|---|---|
| Frontend | Vanilla JS ES5 | `var` uniquement — pas de const/let/arrow functions |
| SPA | Single `index.html` | HTML + CSS + JS inline, ~9 600 lignes |
| Hosting | Vercel | Déploiement automatique depuis GitHub `main` |
| Backend | Vercel Serverless Functions | `/api/*.js` — Node.js |
| Base de données | Google Sheets API v4 | 4 spreadsheets (une par rôle) |
| Auth | HMAC Session Cookie | `SESSION_SECRET` + HttpOnly |
| IA | Anthropic Claude claude-sonnet-4 | Proxy via `/api/ai.js` |
| PWA | manifest.json | display: standalone, icône, nom |

**Contrainte ES5** — obligatoire pour compatibilité navigateurs anciens :
```javascript
// CORRECT — ES5
var items = [];
function fetchData(url, cb) { ... }
items.forEach(function(x) { ... });

// INTERDIT — ES6+
const items = [];
const fetchData = (url) => { ... };
items.forEach(x => { ... });
```

---

## 2. Architecture

### 2.1 Flux d'authentification

```
Browser → POST /api/auth { login, password }
  → auth.js: vérifie le compte, applique le limiteur Redis aux échecs, puis crée un session token HMAC et les SIDs permis
  → Retourne { sessionToken, user, sid }

Browser → POST /api/sheets avec X-Session-Token { action, sid, range, values }
  → sheets.js: vérifie le rôle, le SID, la feuille et la plage autorisés
  → Crée/garde le Google OAuth access token côté serveur uniquement
  → Retourne les données autorisées, projetées selon le rôle
```

Lorsque les variables Redis sont disponibles, les échecs sont comptés par identifiant saisi et adresse déclarée dans deux compteurs de 15 minutes. À partir du sixième échec, la réponse d'échec est HTTP 429 ; une erreur Redis lors de cet enregistrement produit HTTP 503. **Ce n'est pas un verrouillage :** un mot de passe correct est vérifié et accepté sans consulter Redis, même après ces échecs ou pendant une panne. Une configuration Redis incomplète désactive également le compteur. Les alias de connexion utilisent des compteurs distincts et la fiabilité des en-têtes d'adresse dépend de l'hébergeur. La protection de production reste à définir et vérifier.

### 2.2 Google OAuth côté serveur

`api/sheets.js` signe le JWT Service Account (`SA_CLIENT_EMAIL` + `SA_PRIVATE_KEY`), échange le JWT côté serveur et met le token en cache Vercel. Le navigateur ne reçoit jamais ce token. `/api/token.js` est retiré et répond `410 Gone`.

### 2.3 Routing frontend

`vercel.json` — Rewrites :
```json
{
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api/$1" },
    { "source": "/manifest.json", "destination": "/manifest.json" },
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
```

---

## 3. Variables globales clés (index.html)

### USERS — définition des rôles
```javascript
var USERS = {
  fondateur: {name:'Direction',      tabs:['dashboard','saisie','livrables','marche','guide']},
  gerant:    {name:'Gerant terrain', tabs:['dashboard','saisie','guide']},
  rga:       {name:'RGA',            tabs:['dashboard','livrables','marche','guide']},
  fallou:    {name:'Commerciale',    tabs:['dashboard','marche','guide']},
};
```

### MOCK — valeurs d'affichage live
```javascript
var MOCK = {
  betes: 4,            // seedé depuis CYCLE.nbBetes localStorage au démarrage
  gmq:  0,             // 0 = aucune pesée (affiche —) ; remplacé par calcul réel dès que pesées présentes
  stock: 6,            // recalculé depuis STOCK_MVTS localStorage
  treso: 680000,       // seedé depuis CYCLE.capital localStorage au démarrage
  sem:  1,             // calculé depuis CYCLE.dateDebut
  mois: 1,
  _tresoFromSante: null
};
// Règle : toutes les formules inline (dashboard, KPI, PDF, guides) utilisent MOCK.gmq comme
// source canonique — NE PAS recalculer le GMQ directement depuis LIVE.pesees dans les vues.
// MOCK.gmq = 0 s'affiche « — » (badge gris) — NE PAS remettre 1.1 comme valeur par défaut.
```

**Seed au démarrage** (après `var CYCLE = lsGet('cycle') || {...}`) :
```javascript
// Evite le flash "4 betes" avant la sync Sheets
if (CYCLE.nbBetes && CYCLE.nbBetes > 0) MOCK.betes = CYCLE.nbBetes;
if (CYCLE.capital && MOCK.treso === 680000) MOCK.treso = CYCLE.capital;
```

### CYCLE — objet cycle en cours
```javascript
var CYCLE = lsGet('cycle') || {
  dateDebut: '',          // ISO YYYY-MM-DD — démarrage du cycle
  nbBetes: 4,
  poidsDepart: 270,
  race: 'Djakore',
  ration: 6,              // compatibilité Config_Cycle; le plan versionné calcule le total actif
  feedPlanVersion: 'boan-meals-v1',
  capital: 1450000,       // FCFA
  objectifPrix: 2000,     // FCFA/kg poids vif — objectif vente
  prixAlim: 0,            // FCFA/kg aliment — prix mid-cycle
  _mktUpdated: '',        // DD/MM/YYYY — date dernière modif paramètres marché
  gmqCible: 1.1,          // kg/jour
  gmqWarn: 0.9,
  poidsCible: 380,        // kg — objectif poids vente
  poidsVenteMin: 350,
  tauxMortMax: 5,         // %
  coutRevientMax: 900,    // FCFA/kg
  margeParBeteMin: 50000, // FCFA
  alerteSeuilTreso: 200000,
  sopProtocol: [...],     // tableau des étapes SOP vétérinaires J+N
  // ... autres champs
};
```

### State temporaire SOP Véto (dans l'objet S global)

| Clé | Type | Rôle |
|---|---|---|
| `S._sopCtx` | `{label, j}` ou `null` | Contexte pesée SOP — bannière dans le form pesée, nettoyé après submit |
| `S._sopInlineIdx` | `number` ou `null` | Index acte SOP en cours de saisie inline (onglet Protocole) |
| `S._sopInlineData` | `{id, res}` | Données du mini-form inline (bête + résultat) |
```

---

## 4. Helpers utilisés nativement (ES5)

### Dates
```javascript
function parseISO(iso) {
  // Convertit YYYY-MM-DD en Date locale sans décalage UTC
  // Remplace new Date(iso) qui décale d'un jour en UTC-1 ou UTC+1
  var p = iso.split('-');
  return new Date(parseInt(p[0]), parseInt(p[1])-1, parseInt(p[2]));
}

function today()    { return new Date(); }
function todayISO() { var d = today(); return d.getFullYear()+'-'+ ... }
function isoToFr(iso) { // YYYY-MM-DD → DD/MM/YYYY
  var p = iso.split('-'); return p[2]+'/'+p[1]+'/'+p[0];
}
```

### localStorage wrappers
```javascript
function lsSet(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
function lsGet(k)    { try { return JSON.parse(localStorage.getItem(k)); } catch(e) { return null; } }
```

### Google Sheets
```javascript
// Ajouter une ligne à un onglet
function appendRow(sid, range, vals) {
  return fetch('/api/sheets', {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify({sid:sid, range:range, values:[vals], action:'append'})
  });
}

// Lire une plage
function readSheet(sid, range) {
  return fetch('/api/sheets?sid='+sid+'&range='+encodeURIComponent(range))
    .then(function(r){ return r.json(); });
}
```

---

## 5. Fonctions clés

### saveObjectifs() — persistance Config_App
Écrit dans `Config_App!A:B` du sheet fondateur :
- gmqCible, gmqWarn, poidsCible, poidsVenteMin, tauxMortMax, coutRevientMax
- margeParBeteMin, alerteSeuilTreso
- **prixAlim, objectifPrix, _mktUpdated** *(ajout commit 7db6560)*
- dureeMois, sopProtocol (JSON)
- **numCnaas** — N° contrat assurance CNAAS *(ajout commit 9766040)*
- **sopResetAt** — date ISO du dernier reset SOP (`CYCLE._sopResetAt` côté application; ajout commit ff578e2)

**Projection SOP** : les éditions ne sont pas projetées immédiatement et peuvent être publiées lors d'une synchronisation ultérieure de `Config_App` ; le reset Fondateur ou RGA synchronise d'abord `Config_App`. `saveObjectifs()` attend la configuration, les copies `Config_Cycle`, puis la projection SOP. L'action serveur `syncSopProjection` prend le verrou du cycle, contrôle les cycles et les valeurs `sopProtocol`/`sopResetAt` canoniques, puis les champs projetés. Le standard est défini dans `services/sop-protocol.js`, partagé avec le navigateur ; son contenu n'a pas été validé sur le plan vétérinaire. La projection utilise un seul batch RAW par classeur, sans effacement préalable ; le Fondateur écrit les deux copies séquentiellement, la RGA celle du Fondateur. Les échecs sont signalés et les anciennes écritures SOP génériques refusées : actualiser les appareils après déploiement.

Les statuts et dates projetés proviennent de l'historique local et ne sont pas certifiés ; les deux classeurs ne forment pas une transaction. Le lease Redis de 120 secondes peut expirer avant une opération lente et Sheets ne fournit pas de fencing. Les modifications directes dans Sheets contournent la protection. Les tests sont des simulations locales, sans validation des services ou appareils réels.

**N° CNAAS dans modal init** *(commit 9766040)* : le champ `numCnaas` est maintenant éditable dès le step 2 du modal d'initialisation de cycle (plus besoin de passer par Go/No-Go pour le renseigner).

### saveCycle() — persistance Config_Cycle
Écrit dans `Config_Cycle!A1:S1` (colonnes A–N standard + P=dureeMois + Q=simCharges + R=prixAlim + **S=numCycle**).  
Avant de modifier le cycle local, valide les champs requis et attend `ok:true` de `_archiveCycle()` pour le cycle sortant. Si l’archive échoue, le cycle reste actif et le démarrage du suivant est bloqué. Après l’écriture de Config_Cycle, des feuilles nettoyées, du stock initial et de Config_App, le backup `_cycleToArchive` est supprimé.

**Nouveau (commit `8728afb`)** : lit `S._clotureData` (rempli par `pageClotureCycle`) pour enrichir le snapshot avec les données manuelles (recetteVente, prixVenteMoyen, fournisseurRegion, bcsEntree, pathologies, vaccinsAdmins, contexte). Efface `S._clotureData = null` après capture pour éviter contamination du prochain cycle.

**Reset à l'init cycle** — variables remises à zéro dans `saveCycle()` :
```javascript
// Après Object.assign(CYCLE, MODAL.data) :
CYCLE.gonogo     = {cash:false, betes:false, contrats:false, infra:false, securite:false};
CYCLE.simCharges = {};       // charges simulateur spécifiques au cycle sortant
CYCLE._mktUpdated = '';      // date modif marché — repart de zéro
S._clotureData   = null;     // données clôture capturées — ne pas polluer le prochain cycle
S._sopEd = null; S._sopInlineIdx = null; S._sopCtx = null; S._sopInlineData = {};
LIVE._histCycles = null;     // cache férimé — forcé à recharger depuis Sheets
```

---

### pageClotureCycle() *(commit `8728afb`)*
Modal de saisie manuelle affiché **avant** la modale init du nouveau cycle.  
Déclenché par `confirmResetWithPwd()` si `CYCLE.initialized && CYCLE.dateDebut`.  
3 blocs : 💰 Vente (recetteVente + prixVenteMoyen), 🐄 Approvisionnement (fournisseurRegion, bcsEntree, contexte), 🩺 Santé (pathologies, vaccinsAdmins).  
Stocké dans `S._clotureData` via `oninput`. Boutons : Annuler (`S._clotureData=null`), Passer →, Enregistrer & Continuer — les deux derniers appellent `_ouvrirModalInit()`.

### _ouvrirModalInit() *(commit `8728afb`)*
`S._clotureOpen = false; MODAL.open = true; MODAL.step = 1; MODAL.data = Object.assign({}, CYCLE); closeSB(); r();`

### viewLiv — sub=cycles — accordéon *(commit `cadc03a`)*
- Lit `Historique_Cycles!A:AC` (28 colonnes de synthèse + snapshot JSON en AC)
- Inverse les lignes (`_hRows = [...LIVE._histCycles].reverse()`)
- Chaque carte : en-tête toujours visible (badge N°, race, dates, bénéfice net, chevron ▸)
- `S._cycleExpanded[idx]` toggle via onclick → réaffichage complet
- Couleurs adaptatives via `var _lt = LIGHT_MODE` (pas CSS statique)



### _sopEntryAfterReset(h) *(commit ff578e2)*

Filtre les entrées d'historique antérieures au dernier reset SOP :
```javascript
function _sopEntryAfterReset(h) {
  if (!CYCLE._sopResetAt || !h.date) return true;  // pas de reset = tout passe
  var _p = h.date.split('/');  // DD/MM/YYYY
  if (_p.length !== 3) return true;
  var _hd = new Date(_p[2], _p[1]-1, _p[0]);
  var _rd = parseISO(CYCLE._sopResetAt);
  return _rd ? (_hd >= _rd) : true;  // ne garde que les entrées >= date du reset
}
```

**Appliqué dans 3 endroits :**
1. `viewSaisie/protocole` — `_pdCards` boucle sur `HISTORY` (affichage calendrier)
2. `_syncSopProtocol()` — boucle interne `HISTORY.forEach` (écriture Sheets)
3. Calendrier SOP — `HISTORY.some` (calcul statut ✅/⚠️/🔔/📅)

**`CYCLE._sopResetAt`** — clé ISO `YYYY-MM-DD` du dernier reset. Persisté via `lsSet('cycle', CYCLE)` + `_syncConfigApp()`. Null par défaut.

---

### _archiveCycle(snap) *(mis à jour commit `8728afb`)*
Archive un snapshot du cycle terminé dans `Historique_Cycles!A:AC` :
```
A=dateDebut(ISO)  B=dateFin(ISO)      C=durée(j)        D=race
E=foirail          F=nbBêtesDép       G=nbBêtesFin      H=décès
I=tauxMort(%)     J=poidsDép(kg)     K=poidsFin(kg)    L=gmq(kg/j)
M=gainPoids(kg)   N=capital(FCFA)    O=coutAlim(FCFA)  P=recetteVente(FCFA)
Q=bénéficeNet     R=bénéfice/bête    S=roiAnnualisé(%) T=coût/kgGain
U=prixKgVif       V=saison           W=fournisseurRég  X=bcsEntrée
Y=pathologies     Z=vaccins          AA=prixVenteMoyen  AB=numCycle
AC=JSON           configuration CYCLE complète + snapshot de clôture
```
- `coutAlim` : calculé depuis `snap.stockMvts` × `snap.prixAlim`
- `recetteVente` : `snap.recetteVente` (manuel) ou fallback `snap.tresoFin`
- `bénéficeNet` : `recetteVente - snap.capital`
- `roiAnnualisé` : `(bénéfice / capital) × (365 / duréeJours) × 100`
- `dateFin` : toujours ISO YYYY-MM-DD (converti si besoin)
- `AC` contient l’identifiant stable du cycle pour rendre les retries idempotents.
- Avant une reprise, le snapshot existant est comparé au contenu demandé, indépendamment de l'ordre des propriétés JSON. Une identité dupliquée, un contenu différent ou une archive illisible bloque la clôture pour vérification ; une archive locale en attente est traitée avant le nouveau snapshot, même si leurs identités coïncident. Cette vérification n'est pas atomique entre appareils : le risque d'écritures simultanées reste à traiter.
- La clôture vérifie les champs de configuration et le registre de bêtes avant l’archivage.
- Backup localStorage : `_cycleToArchive` — retry au prochain `loadLiveData()` si réseau ko; la clôture attend l’archive confirmée avant de remplacer le cycle.


### _sopValider(idx) — déclenchement acte SOP
Appelée depuis les boutons ✅ / ⚠️ de l'onglet Protocole :
- **Pesée** → `S._sopCtx = {label, j}` + `S.sub = 'pesee'` (bannière affichée dans le formulaire de pesée)
- **Santé** → `S._sopInlineIdx = idx` + `S._sopInlineData = {id:'', res:'Guéri'}` (mini-form inline dans la carte)
- Guard : acte bloqué si >21 jours après la date planifiée

### _sopInlineSave(idx, tous) *(refonte complète — commits 32c081e + 61fc2c0)*

Valide le formulaire inline d'un acte Santé SOP avec suivi **par bête** :

| Paramètre | Valeur | Comportement |
|---|---|---|
| `tous=true` | Bouton "🐄 Toutes les bêtes restantes" | Crée une entrée par bête restante — ferme le form |
| `tous=false` | Bouton "✅ 1 bête" | Crée une entrée pour la bête sélectionnée — form reste ouvert si d'autres restent |

**Champ `sopLabel`** (commit 61fc2c0) : chaque entrée créée par `_sopInlineSave` porte `sopLabel: evt.label`. La détection `_fait` l'utilise pour isoler les étapes de même type proches dans le temps :
```javascript
// Avant fix : Vitamine AD3E (J+1) et Déparasitage (J+7) — écart 6j < fenêtre ±7j
//   => une validation en déclenchait une autre
// Après fix : si h.sopLabel existe && h.sopLabel !== evt.label => ignoré
if(h.sopLabel !== undefined && h.sopLabel !== null && h.sopLabel !== evt.label) return;
// Entrées manuelles santé (sans sopLabel) : comportement inchangé (date-based)
```

**Format de l'entrée** :
```javascript
{ type:'sante', date:td, id:bid, sopLabel:evt.label, sym:evt.label,
  tra:evt.note||'Acte SOP vét.', cout:'', res:d.res||'Guéri', dec:'', bcs:'', muq:'' }
```

- Pousse dans `HISTORY` + `lsSet('history', HISTORY)`
- Écrit dans `Sante_Mortalite!A:I` via `appendRow` pour les SIDs disponibles et autorisés au rôle
- Met à jour `CYCLE._lastSanteDate`
- Ne redirige pas — reste sur l'onglet Protocole

### _pdDone / _pdPartial — compteurs SOP (refonte 32c081e)
```javascript
// _pdDoneCount  : étapes où TOUTES les bêtes ont été traitées (✅ N/N)
// _pdPartialCount : étapes où CERTAINES bêtes ont été traitées (🔄 X/N)
// Affiché : "✅ X · 🔄 Y / total" dans l'en-tête
//
// _fait = TOUTES les bêtes actives traitées (plus 1 bête != tout le troupeau)
// La liste _sopBeteIds est calculée une fois avant la map (même logique que beteDropdown)
```

### viewGuide() *(commit 14468d4)*
Vue onglet Guide — contenu adapté par rôle (`window.ROLE`) :
- Fondateur : checklist cycle, pilotage hebdo, décision vente, limites
- Gérant : rythme quotidien, urgences, lien vers `guides/gerant.html`
- RGA : contrôle hebdo/mensuel, lexique, lien vers `guides/rga.html`
- Commerciale : cadence relevés, signaux vente, lien vers `guides/commerciale.html`

### calcGMQ() — calcul GMQ réel
Utilise les intervalles réels entre pesées consécutives par bête :
```javascript
// delta_poids / delta_jours pour chaque paire de pesées
// MOCK.gmq = moyenne pondérée (pas de division naïve par peseeFreq)
```

### Sync depuis Config_App
Au chargement, le reader Config_App parse les clés/valeurs dont :
```javascript
if (key === 'prixAlim'     && val && parseFloat(val) > 0) CYCLE.prixAlim     = parseFloat(val);
if (key === 'objectifPrix' && val && parseInt(val)   > 0) CYCLE.objectifPrix = parseInt(val);
if (key === '_mktUpdated'  && val) CYCLE._mktUpdated = val;
if (key === 'feedPlanVersion' && val) CYCLE.feedPlanVersion = 'boan-meals-v1';
if (key === 'numCnaas'     && val) CYCLE.numCnaas     = JSON.parse(val);
if (key === 'sopResetAt'   && val) CYCLE._sopResetAt  = JSON.parse(val);
```

### loadPrix(force) / loadAlimPrix(force) — TTL cache *(commit e1aa293)*
```javascript
// Variables globales de timestamp (déclarées avec les autres vars globales) :
var _lastPrixLoad = 0;   // timestamp dernier loadPrix() réussi
var _lastAlimLoad = 0;   // timestamp dernier loadAlimPrix() réussi

// Guard TTL dans loadPrix() :
if (!force && _lastPrixLoad && Date.now() - _lastPrixLoad < 5 * 60 * 1000
    && LIVE.prix && LIVE.prix.length) return;  // skip si < 5 min
// Après fetch réussi : _lastPrixLoad = Date.now();
```
Evite des appels Sheets répétés lors des navigations dans l'onglet Marché. Paramètre `force=true` (ex: après submit prix) court-circuite le cache.

### _configAppTabOk — flag addSheet *(commit e1aa293)*
```javascript
// Variable globale déclarée à côté des autres :
var _configAppTabOk = false;  // true après la 1ère création/vérification de l'onglet Config_App

// Dans _syncConfigApp() :
if (!_configAppTabOk) {
  fetch(addUrl, {...}).then(function(){ _configAppTabOk = true; });
             //         .catch → aussi true (l'onglet existe déjà)
}
```
Evite l'appel `addSheet` à chaque `saveObjectifs()`. Remis à `false` uniquement si on détecte un cycle reset.

---

## 6. Google Sheets — schémas détaillés

### Config_Cycle — A1:S1 (une seule ligne, 19 colonnes)
```
A  dateDebut       ISO YYYY-MM-DD
B  nbBetes         entier
C  poidsDepart     kg
D  race            texte
E  ration          kg/j/bête
F  capital         FCFA
G  objectifPrix    FCFA/kg
H  budgetSante     FCFA
I  veterinaire     texte
J  foirail         texte
K  commission      %
L  contactUrgence  texte
M  peseeFreq       jours entre pesées
N  betes           JSON [{id, nom, sexe, poids}]
O  stockLines      JSON [{type, qte, prixUnit}]
P  dureeMois       mois prévus pour le cycle
Q  simCharges      JSON {loyer, salaire, transport, autres}
R  prixAlim        FCFA/kg aliment
S  numCycle        numéro du cycle en cours (entier, éditable par le fondateur)
```

### Config_App — A:B (clé-valeur; Fondateur source canonique)
Le Fondateur peut réécrire la configuration complète. Le RGA peut lire la configuration et mettre à jour uniquement les clés d'objectifs explicitement autorisées par l'API; il ne dispose pas d'un droit général d'écriture sur cet onglet.
```
gmqCible           kg/j — ex. 1.1
gmqWarn            kg/j — seuil alerte orange — ex. 0.9
poidsCible         kg — ex. 380
poidsVenteMin      kg — ex. 350
tauxMortMax        % — ex. 5
coutRevientMax     FCFA/kg — ex. 900
margeParBeteMin    FCFA — ex. 50000
alerteSeuilTreso   FCFA — ex. 200000
feedPlanVersion    identifiant du plan fixe de repas — `boan-meals-v1`
prixAlim           FCFA/kg — ex. 280
objectifPrix       FCFA/kg poids vif — ex. 2000
_mktUpdated        DD/MM/YYYY — date modif paramètres marché
sopProtocol        JSON — tableau étapes vétérinaires (édition Fondateur/RGA)
sopResetAt         JSON ISO YYYY-MM-DD — date du dernier reset SOP (null si jamais réinitialisé; stocké depuis CYCLE._sopResetAt)
numCnaas           JSON texte — N° contrat assurance CNAAS (ex: "CNAAS-2025-00123")
dureeMois          mois — durée prévue cycle
cycleDebut         ISO YYYY-MM-DD — dupliqué pour accès rapide
numCycle           entier — numéro du cycle courant (utile pour tests — préfixe IDs bêtes)
```
La colonne AC de `Historique_Cycles` conserve automatiquement la configuration complète du cycle et le snapshot de clôture en JSON.

### Historique_Cycles — A:AC *(créer manuellement dans le sheet Fondateur)*
```
A  Debut       ISO YYYY-MM-DD
B  Fin         ISO YYYY-MM-DD
C  Duree       jours
D  Race        texte
E  Foirail     lieu de vente
F  NbBetesDep  entier — bêtes au départ
G  NbBetesFin  entier — bêtes en vie à la clôture
H  Deces       entier — total décès sur le cycle
I  TauxMort    % — mortalité sur le cycle
J  PoidsDep    kg — poids moyen départ
K  PoidsFin    kg — poids moyen fin
L  GMQ         kg/j — GMQ réalisé
M  GainPoids   kg — gain total du lot
N  Capital     FCFA — capital investi
O  CoutAlim    FCFA — coût aliment estimé
P  Recette     FCFA — recette saisie ou trésorerie finale utilisée en repli
Q  BeneficeEstime FCFA — recette saisie moins capital et coût aliment suivi; si la recette n'est pas saisie, trésorerie finale moins capital (les autres dépenses non saisies ne sont pas déduites)
R  BeneficeParBete FCFA
S  ROI         % — annualisé
T  CoutParKgGain FCFA/kg
U  PrixKgVif   FCFA/kg
V  Saison      texte
W  Region      texte — fournisseur
X  BCS         texte — entrée
Y  Pathologies texte
Z  Vaccins     texte
AA PrixVenteMoyen FCFA/bête
AB NumCycle    entier
AC Snapshot    JSON complet de CYCLE et des données de clôture
```

---

## 7. Sécurité

### Cookies
- `HttpOnly` — non accessible depuis JS côté client
- `Secure` — HTTPS uniquement
- `SameSite=Strict` — protection CSRF

### CORS (`api/*.js`)
```javascript
var origin = req.headers.origin || '';
var configured = String(process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(function(x){ return x.trim(); })
  .filter(Boolean);
var isAllowed = !origin
  || configured.indexOf(origin) >= 0
  || /\.vercel\.app$/.test(origin)
  || origin === 'https://vercel.app'
  || origin === 'http://localhost:3000'
  || origin === 'http://localhost:5000';
if (isAllowed && origin) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
}
```

### Pas de credentials côté client
Mots de passe et SIDs uniquement dans les variables d'environnement Vercel — jamais dans le code ou le localStorage.

---

## 8. Guides PDF (`/guides/`)

4 fichiers HTML auto-contenus (CSS inline), imprimables via `Ctrl+P → Enregistrer en PDF` :

| Fichier | Destinataire | Sections clés |
|---|---|---|
| `guides/fondateur.html` | Direction | Rôle fondateur, checklist démarrage cycle, pilotage hebdo, décision vente Go/No-Go, limites du modèle, glossaire |
| `guides/gerant.html` | Gérant terrain | Rythme matin/soir, checklist quotidienne, urgences (symptômes → action), contacts à remplir, FAQ terrain |
| `guides/rga.html` | RGA | Contrôles hebdo/mensuel, lecture des KPI, lexique économique (IC, GMQ, IRR, burn rate), procédure d'escalade |
| `guides/commerciale.html` | Commerciale | Cadence des relevés de prix, comment lire un prix foirail, signaux de vente, simulateur mental |

---

## 9. Variables d'environnement Vercel

```
# Credentials rôles
PWD_FONDATEUR, PWD_GERANT, PWD_RGA, PWD_FALLOU

# Spreadsheet IDs (chaque rôle a son propre Google Sheet)
SID_FONDATEUR, SID_GERANT

# Service Account Google
SA_CLIENT_EMAIL, SA_PRIVATE_KEY   # SA_PRIVATE_KEY avec \n pour les newlines

# Session
SESSION_SECRET    # >= 32 caractères aléatoires, HMAC SHA-256
ALLOWED_ORIGINS   # optionnel, CSV d'origines supplémentaires autorisées
UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN  # verrou atomique des journaux financiers
KV_REST_API_URL, KV_REST_API_TOKEN              # alternative Vercel Marketplace si aucune variable UPSTASH_REDIS_REST_* n'est renseignée

# IA (optionnel)
ANTHROPIC_API_KEY
```

---

## 10. Patterns de code récurrents

### Lire un onglet Sheets et boucler dessus
```javascript
readSheet(SID, 'Pesees!A4:G200').then(function(data) {
  var rows = data.values || []; // la plage commence déjà à la ligne de saisie
  rows.forEach(function(row) {
    var date = row[0], beteId = row[1], race = row[2], poids = parseFloat(row[3]) || 0;
    // ...
  });
});
```

### Ajouter une ligne avec appendRow
```javascript
appendRow(SID, 'Fiche_Quotidienne!A:G', [
  todayISO(), MOCK.betes, nourris, eau, etat, 'OUI/NON', 'Voir onglet Incidents'
]).then(function() {
  alert('Fiche sauvegardée');
}).catch(function(e) {
  console.error('Erreur Sheets', e);
});
```

### Pattern modal plein écran
```javascript
function showModal(html) {
  var m = document.getElementById('modal');
  m.innerHTML = html;
  m.style.display = 'flex';
}
function closeModal() {
  document.getElementById('modal').style.display = 'none';
}
```

### Thèmes sombre/clair
```javascript
// body.light → thème clair
// body sans classe → thème sombre (défaut)
document.body.classList.toggle('light');
```

---

## 11. Layout et navigation

```
#sidebar (fixe à gauche, mobile: bottom-sheet)
  ↓ clic onglet
renderTab(tab)
  ├── 'dashboard'  → renderDashboard()
  ├── 'saisie'     → renderSaisie()
  ├── 'livrables'  → renderLivrables()
  ├── 'marche'     → renderMarche()
  └── 'guide'      → viewGuide()      ← nouveau commit 14468d4
```

---

## 12. Index des numéros de ligne — `index.html`

> Référence rapide pour naviguer dans le fichier (~9 600 lignes). Vérifier après chaque commit car les lignes peuvent décaler.
> **Dernière mise à jour : commit `6a4d8d6` (Mai 2026)**

> ⚠️ Les numéros de ligne ci-dessous sont approximatifs. Utiliser la recherche de texte pour localiser avec précision.

### Variables globales

| Variable | Ligne | Notes |
|---|---|---|
| `var USERS` | L352 | Définition des rôles et onglets par rôle |
| `var SID` | L360 | Peuplé dynamiquement après auth |
| `var MOCK` | L361 | Valeurs KPI affichées — source canonique |
| `var CYCLE` | L419 | Objet cycle complet — persisté localStorage |
| `var HISTORY` | L484 | Saisies fusionnées local + Sheets — trié desc |
| `var STOCK_MVTS` | L488 | Mouvements stock — persisté localStorage |
| `var ONLINE` | L895 | `navigator.onLine` — mis à jour par events |
| `boanr_offline_writes` | — | File persistante localStorage des ajouts Sheets en attente; les lignes sont vérifiées avant rejeu |
| `var METEO` | L927 | Météo Thiès — chargée à la demande sidebar |
| `var _lastPrixLoad` | L~903 | Timestamp dernier `loadPrix()` réussi — TTL 5 min *(commit e1aa293)* |
| `var _lastAlimLoad` | L~904 | Timestamp dernier `loadAlimPrix()` réussi — TTL 5 min *(commit e1aa293)* |
| `var _configAppTabOk` | L~905 | Flag : onglet Config_App déjà vérifié ce cycle *(commit e1aa293)* |
| `var LIVE` | L2186 | Données live : pesées, prix, incidents, deceased |
| `var TABLE_RANGES` | L1148 | `{start, end}` par onglet Sheets — utilisé par `appendRow()` |

### Fonctions utilitaires dates

| Fonction | Ligne | Notes |
|---|---|---|
| `_nowDakar()` | L368 | Source de vérité heure/date — UTC+0 Dakar |
| `today()` | L400 | DD/MM/YYYY format FR |
| `todayISO()` | L404 | YYYY-MM-DD format ISO |
| `isoToFr(iso)` | L410 | YYYY-MM-DD → DD/MM/YYYY |
| `parseISO(iso)` | L412 | YYYY-MM-DD → Date locale (sans décalage UTC) |
| `nowHeure()` | L408 | Heure courante Dakar (0-23) |
| `nowJour()` | L409 | Jour semaine Dakar (0=dim, 5=ven) |
| `calcSemaine()` | L471 | Semaine courante du cycle — utilise `Date.UTC` |
| `_joursDepuisDebut()` | L4957 | Jours écoulés depuis `CYCLE.dateDebut` — utilise `Date.UTC` |

### Fonctions stock

| Fonction | Ligne | Notes |
|---|---|---|
| `calcStockLocal()` | L584 | Semaines de stock restantes depuis `STOCK_MVTS` — pure |
| `calcStockParAliment()` | L605 | `{type: kgNet}` — pure |
| `stockSyntheseHtml()` | L618 | HTML tableau synthèse stock — compact ou complet |
| `saveMvts()` | L498 | `lsSet('stock_mvts', STOCK_MVTS)` — persiste localStorage |

### Anti-doublons et historique

| Fonction | Ligne | Notes |
|---|---|---|
| `addHistory()` | L663 | Pousse dans `HISTORY` + `lsSet` — appelée après chaque soumission réussie |
| `ficheDejaSoumise()` | L751 | localStorage + HISTORY + `CYCLE._lastFicheDate` |
| `joursSince(type)` | L698 | HISTORY + fallback `CYCLE._last*Date` (Config_App step1) |
| `peseeDejaFaite(id)` | L689 | `LIVE.pesees` — semaine ISO courante |
| `bilanDejaFaitCetteSemaine()` | L865 | HISTORY `_sem` + `CYCLE._lastBilanSem` |

### Auth et Sheets

| Fonction | Ligne | Notes |
|---|---|---|
| `doLogin()` | L1062 | POST /api/auth → peuple `SID`, `S.user`, déclenche `loadLiveData()` |
| `_sessionReady()` | — | Garde de session locale; aucun access token Google côté navigateur |
| `appendRow(sid, range, vals)` | L1163 | Pattern read-then-PUT — voir TABLE_RANGES L1148 |
| `readSheet(sid, range)` | L1228 | GET Sheets avec `UNFORMATTED_VALUE` |

### Chargement des données

| Fonction | Ligne | Notes |
|---|---|---|
| `loadLiveData()` | L1247 | Étape 1 bloquante + Vague 1 + Vague 2 (voir flux démarrage §0) |
| `buildHistoryFromSheets()` | L1585 | Fusion 7 onglets → HISTORY — appelée fin Vague 2 |
| `loadPesees()` | L2197 | GMQ réel inter-pesées par bête — `setTimeout(loadPesees, 300)` après loadLiveData |
| `loadPrix(force)` | L2290 | Suivi_Marche — TTL 5 min, `force=true` après submit prix *(commit e1aa293)* |
| `loadAlimPrix(force)` | L2332 | Suivi_Aliments — TTL 5 min, `force=true` après submit alim *(commit e1aa293)* |
| `_sopEntryAfterReset(h)` | L~6210 | Filtre les entrées HISTORY antérieures à `CYCLE._sopResetAt` *(commit ff578e2)* |

### Synchronisation Sheets

### Cohérence multi-acteurs

- `Config_Cycle` et `Config_App` sont lus depuis le classeur Fondateur; `Config_Cycle` est aussi synchronisé vers le Gérant.
- Les journaux opérationnels sont lus en priorité chez Fondateur; le miroir Gérant sert de repli non confirmé si la lecture centrale échoue. Les saisies locales en attente sont prises en compte séparément.
- Les prix foirail (`Suivi_Marche`), `Suivi_Aliments` et `Ventes_Betes` sont écrits et lus chez Fondateur.
- L’auto-refresh actif recharge les données et les prix toutes les cinq minutes; le bouton « Actualiser » et la reconnexion forcent aussi les prix.

| Fonction | Ligne | Notes |
|---|---|---|
| `_syncCycle()` | L2097 | Réécrit `Config_Cycle!A1:S1` sur les classeurs Fondateur et Gérant |
| `_syncConfigApp()` | L2048 | Réécrit `Config_App!A:B` dans le classeur Fondateur — paramètres étendus, dont `feedPlanVersion` |
| `_syncSopProtocol()` | L~6320 | Sync SOP_Protocol Sheets — auto-appelée depuis `saveObjectifs()` *(commit 9766040)* |
| `_flushOfflineWrites()` | — | Rejoue les ajouts Sheets en attente au retour réseau après vérification de la ligne cible |

### Soumission

| Fonction | Ligne | Notes |
|---|---|---|
| `doSubmit(type)` | L1776 | Validation + anti-doublons + confirmations sécurité |
| `_submitActual(type)` | L1871 | Écriture Sheets effective — `writeAll()` + `kpiAppend()` |

### Cycle et archivage

| Fonction | Ligne | Notes |
|---|---|---|
| `saveCycle()` | L3798 | Sauvegarde cycle + reset complet + archivage + écriture Sheets |
| `_syncPendingCycleSetup()` | L~5120 | Reprend les étapes persistées `config` → `clear` → `stock` → `configApp`; les saisies opérationnelles restent bloquées tant que le setup n'est pas confirmé |
| `_archiveCycle(snap)` | L3766 | Écrit synthèse + snapshot dans `Historique_Cycles!A:AC` |
| `_syncCycle()` | L2097 | Écrit `Config_Cycle!A1:S1` sur les classeurs autorisés au rôle actif |

### Vues (rendu HTML)

| Fonction | Ligne | Notes |
|---|---|---|
| `r()` | L1009 | Re-rendu global — reconstruit tout le DOM |
| `viewDash()` | L5014 | Dashboard KPI opérationnels et alertes non financières |
| `viewSaisie()` | L5305 | Formulaires saisie (fiche/sop/stock/inc/pesée/santé/bilan) |
| `viewLiv()` | L6013 | Livrables (tréso/KPI/bêtes/objectifs/sopvet/calendrier) |
| `viewMarche()` | L6776 | Marché prix + simulateur + aliments |
| `buildSidebar()` | L4349 | Sidebar (today/week/month/cycle selon rôle) |
| `pageApp()` | L~4210 | Shell principal — header + tabs + content + sidebar |

---

## 13. Audit MOCK variables (résultat final — commit 8599ed6 + audits passe 1-3)

| Variable | Défaut init | Seed local | Statut |
|---|---|---|---|
| `MOCK.betes` | 4 | `CYCLE.nbBetes` (localStorage) | Corrigé — seed au démarrage |
| `MOCK.treso` | 680000 | `CYCLE.capital` (localStorage) | Corrigé — seed au démarrage |
| `MOCK.gmq` | 1.1 | Aucun (recalculé dès 1ère pesée) | Source canonique — toutes les formules inline utilisent MOCK.gmq |
| `MOCK.stock` | 6 | `calcStockLocal()` via `STOCK_MVTS` localStorage | Auto-protégé |
| `MOCK.sem` | 1 | `calcSemaine()` via `CYCLE.dateDebut` | Auto-calculé |
| `MOCK.incidents` | 0 | `HISTORY` localStorage | Auto-calculé |

---

## 14. Bugs corrigés — audits multi-passes (commits `51f5fee` → `f7a962b`)

### Passe 1 — 7 corrections (`51f5fee`)
| # | Localisation | Bug | Fix |
|---|---|---|---|
| 1 | Go/No-Go | Score `/7` mais compteur affichait `/8` | Suppression du critère redondant |
| 2 | `viewDash()` KPI | `objGMQ` utilisait `CYCLE.gmqWarn` au lieu de `CYCLE.gmqCible` | Corrigé en `gmqCible` |
| 3 | `_calcDepSim()` | `cVetPeriode` proratisé sur le mauvais diviseur | Prorata sur `je/tj` |
| 4 | `doSubmit('bilan')` | `f.sem` écrasait `S.fb.sem` après re-render | `lire S.fb.sem` avant écriture |
| 5 | `_syncConfigApp()` | `Object.values()` non dispo en ES5 → crash mobile | Remplacé par `Object.keys()` + boucle |
| 6 | Alerte GMQ chute | `Date` sans `UTC` → décalage DST possible | `new Date(Date.UTC(...))` |
| 7 | `doSubmit('sante')` | Décès enregistré dans `Incidents` au lieu de `Sante_Mortalite` | Correction du routage |

### Passe 2 — 3 corrections (`0580668`)
| # | Localisation | Bug | Fix |
|---|---|---|---|
| 1 | `_joursDepuisDebut()` | Helper manquant — crash lors du calcul des charges proratisées | Création du helper avec `Date.UTC` |
| 2 | `_alertGmqChute` (dashboard + sidebar) | `new Date(local)` → risque DST | `new Date(Date.UTC(...))` dans les 2 occurrences |
| 3 | Bouton PDF KPI | Accessible à tous les rôles | Role-gated fondateur/rga uniquement |

### Passe 3 — 5 corrections (`a8705a8`)
| # | Localisation | Bug | Fix |
|---|---|---|---|
| 1 | `pageApp()` `_jourDepuis()` | `_now` est `{year,month,...}` pas un `Date` → `_now - d = NaN` → bannières alerte stock/pesée/bilan jamais déclenchées | `new Date(Date.UTC(_now.year,...))` dans les 2 termes |
| 2 | `buildHistoryFromSheets()` | `_betesV2 > 0` empêche `MOCK.betes = 0` si 100% mortalité | `>= 0` |
| 3 | `loadLiveData()` Vague 2 | `kgRow === 0` ajoute un mouvement `{kg:0}` inutile dans `STOCK_MVTS` | `if (kgRow === null \|\| kgRow === 0) return` |
| 4 | `joursSince()` | `new Date(local)` pour les deux termes — incohérent avec le standard `Date.UTC` | `new Date(Date.UTC(...))` pour les deux |
| 5 | `_joursDepuisDebut()` fallback | `return Math.max(1, calcSemaine() * 7)` retourne 7 quand `!CYCLE.dateDebut` | `return 1` |

### Passe 5 — Session Mai 2026 (commits `4b41bad` → `2100d30`)

| # | Commit | Bug | Fix |
|---|---|---|---|
| 1 | `4b41bad` | Feature vente bêtes manquante | Ajout formulaire saisie vente (Dashboard), écriture `Ventes_Betes!A:K` dans `SID.commerciale + SID.fondateur`, livrable `sub=ventes`, bloc LIVE.ventes / LIVE.sold, seedage localStorage sold |
| 2 | `e677d5c` | `LIVE.sold` non persisté au redémarrage — `MOCK.betes` ignorait les ventes au seed | `lsSet('sold', LIVE.sold)` + `lsSet('sold_debut', CYCLE.dateDebut)` ; seed block soustrait `_sol` comme `_dec` |
| 3 | `6b3fde7` | Après lecture `Config_Cycle`, `MOCK.betes = CYCLE.nbBetes` écrasait la soustraction des décès/ventes | Remplacé par `Math.max(0, nbBetes - deceased.length - sold.length)` |
| 4 | `2100d30` | `Ventes_Betes` lu depuis `sidDataSource = sidGerant \|\| sidFondateur` — or la feuille gérant n'a pas cet onglet | Fix : `sidVentes = sidFondateur \|\| SID.commerciale` (source correcte pour les ventes) |
| 5 | `2100d30` | Wipe cycle (détection `cycleDebut` dans Config_App) n'effacait pas `sold` / `sold_debut` localStorage | Ajout `lsSet('sold', [])` + `lsSet('sold_debut', CYCLE.dateDebut)` dans le bloc wipe |
| 6 | `2100d30` | `_depReal` (contexte IA + simulateur) = `capital - MOCK.treso` — négatif quand treso > capital suite aux ventes | Fix : `_baseCapital = capital + ventesTotal` ; `_depReal = _baseCapital - MOCK.treso` |

| # | Commit | Bug | Fix |
|---|---|---|---|
| 1 | `ff578e2` | SOP reset ne filtrait pas les validations antérieures — actes effectués AVANT le reset continuaient à compter | Ajout `CYCLE._sopResetAt` + helper `_sopEntryAfterReset(h)` appliqué sur les 3 boucles HISTORY (calendrier, sync Sheets, affichage) |
| 2 | `9766040` | Sync feuille SOP_Protocol nécessitait un bouton séparé de `saveObjectifs()` — confusion UX | `saveObjectifs()` appelle `_syncSopProtocol()` automatiquement après écriture Config_App |
| 3 | `9766040` | Champ `numCnaas` absent du modal d'initialisation de cycle (step 2) — impossibilité de le renseigner à l'init | Ajout du champ dans modal init step 2 |
| 4 | `e1aa293` | `Sante_Mortalite` lue 2× par cycle de refresh (Vague 1 + Vague 2 identiques) | Vague 2 réutilise les résultats de Vague 1 via `_rowsSanteV1` — économise 1 appel Sheets |
| 5 | `e1aa293` | `loadPrix()` refetchait à chaque visite de l'onglet Marché | TTL 5 min + variable `_lastPrixLoad` |
| 6 | `e1aa293` | `loadAlimPrix()` refetchait à chaque visite de l'onglet Marché | TTL 5 min + variable `_lastAlimLoad` |
| 7 | `e1aa293` | `_syncConfigApp()` tentait de créer l'onglet Config_App à chaque `saveObjectifs()` | Flag `_configAppTabOk` — addSheet appelé 1 seule fois par session |
| 8 | `f7a962b` | **`fl()` CRITIQUE** — `'fl'+(val?'has-val':'')` génère `class="flhas-val"` — la classe CSS `.fl.has-val` n'était jamais appliquée — tous les floating labels restaient en position haute même avec valeur pré-remplie | Espace ajouté : `'fl '+(val?' has-val':'')` |
| 9 | `f7a962b` | `S._sopSyncDone` non déclaré dans `S = {}` — `!undefined` = `true` fonctionnait accidentellement | Déclaré explicitement `_sopSyncDone: false` dans `S` |
| 10 | `f7a962b` | `'betes'` sans accent dans le hero card dashboard | Corrigé en `'bêtes'` |

---

## 15. SOP Véto — détails d'implémentation (commit 8599ed6)

### Flux complet d'un acte Santé
1. Bouton ✅ ou ⚠️ dans la carte de la timeline → `_sopValider(idx)`
2. Sante → `S._sopInlineIdx = idx`, `S._sopInlineData = {id:'', res:'Guéri'}` → `r()`
3. Le re-render affiche un mini-form inline dans la carte (beteDropdown + select résultat)
4. Clic "Valider" → `_sopInlineSave(idx)` :
   - Pousse dans `HISTORY` (format sante)
   - Appelle `appendRow` sur `Sante_Mortalite!A:I` pour chaque SID disponible
   - Remet `S._sopInlineIdx = null`, `S._sopInlineData = {}`
   - Reste sur l'onglet Protocole — pas de navigation

### Flux complet d'une Pesée SOP
1. Bouton ✅ ou ⚠️ → `_sopValider(idx)` (type=pesee)
2. `S._sopCtx = {label, j}`, `S.sub = 'pesee'` → `r()`
3. Le form pesée affiche une bannière verte "📋 Pesée SOP J+X — [label]"
4. L'utilisateur remplit et soumet → `doSubmit('pesee')`
5. Après succès : `S._sopCtx = null` (nettoyé dans `_submitActual`)

### Seuils de délai (SOP)
| Délai | Comportement |
|---|---|
| `_daysTo >= -7` (dans les 7j de chaque côté) | Bouton vert ✅ — compte dans `_pdDone` |
| `-21 <= _daysTo < -7` (8 à 21j en retard) | Bouton orange ⚠️ avec `confirm()` — count dans `_pdLate` |
| `_daysTo < -21` (>21j de retard) | 🔒 Bloqué — acte non réalisable via l'app |
