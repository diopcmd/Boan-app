# Audit général BOANR — suivi au 24 décembre 2026

## Reprise rapide pour une nouvelle conversation

Ce document conserve le rapport initial du 21 décembre et ajoute ci-dessous l'état des travaux. **La section de suivi fait foi pour l'état actuel ; les constats et numéros de ligne du rapport initial décrivent le code audité à `77c0a94`, pas nécessairement le code actuel.** L'audit de production et les validations métier, vétérinaire et terrain restent à faire.

### Simulation locale — 24 décembre 2026

Un essai complémentaire utilise les véritables handlers d'authentification et de Sheets avec deux classeurs fictifs persistants, sans accès aux services réels. Le Fondateur a créé un cycle de deux bêtes de 300 kg ; le Gérant a enregistré les pesées de 330 et 345 kg et sa fiche à 4 points. La RGA a retrouvé les réponses et le GMQ de 1,25 kg/j. La Commerciale a enregistré deux ventes, de 660 000 et 690 000 FCFA ; les actions CNAAS restent en attente, les notifications n'étant pas simulées. Les données ont été relues après redémarrage du serveur fictif.

Cet essai a révélé un refus de lecture préalable pour les soins et incidents et deux défauts dans la reprise d'archivage. Les corrections locales utilisent les plages de lecture autorisées, transmettent l'identifiant de transition pour préparer l'archive et conservent les snapshots lors des reprises ; une archive manquante bloque la transition. Avant correction, une reprise avait fait disparaître l'archive du premier cycle fictif. Après correction, une transition ultérieure le même jour a enregistré l'archive du cycle sortant et démarré le cycle suivant ; les anciens soins, pesées et ventes sont restés stockés sans apparaître comme données du nouveau cycle. Les quatre rôles ont été contrôlés dans l'environnement fictif, dont trois après le dernier redémarrage.

Après correction, un second scénario indépendant a repris la création, les pesées, la fiche, les deux ventes et leur traitement CNAAS fictif, puis la clôture et le démarrage du cycle suivant. L'archive persistée du premier cycle contient 1 350 000 FCFA de recette déclarée, 75 kg de gain individuel, un GMQ de 1,25 kg/j et 4 points Gérant. Les deux configurations fictives indiquent le nouveau cycle ; après redémarrage du serveur, les tableaux de bord Fondateur, RGA et Commerciale affichent deux bêtes et aucune ancienne pesée, et la fiche Gérant affiche zéro point pour le nouveau cycle. L'horloge figée du navigateur doit être avancée pour terminer l'animation des compteurs. Aucun appel CNAAS réel n'a été passé.

**Limites :** calendrier, notifications et certaines opérations de trésorerie ne sont pas émulés et renvoient des erreurs : les flux financiers et l'interopérabilité avec Google Sheets, Redis ou les appareils réels ne sont pas validés. La première clôture du précédent essai n'a pas produit d'archive. Pour des incidents ouverts de cycles différents commençant le même jour, les numéros étant modifiables, leur ordre reste indéterminé ; l'affichage conservateur peut inclure un incident d'un autre cycle. Les anciennes lignes et la capacité des tableaux restent à vérifier avant déploiement.

#### Essais antérieurs à état injecté

Dans un navigateur isolé du réseau, un scénario fictif a parcouru les quatre écrans de création du cycle, puis des états intermédiaires et la clôture. L'authentification, les données intermédiaires et les confirmations de synchronisation et d'archivage ont été simulées : **ce n'est pas un test de bout en bout des quatre rôles ni une vérification de persistance réelle**.

- Direction : deux animaux de 300 kg au départ, puis pesées à 330 et 345 kg après 30 jours ; le Dashboard affiche 1,25 kg/j, soit 75 kg / 60 jours-bêtes.
- Commerciale : le formulaire et sa confirmation affichent 660 000 FCFA pour 330 kg à 2 000 FCFA/kg. Les ventes suivantes ont été injectées comme données fictives, pas enregistrées par le serveur.
- RGA : la première vente fictive fait apparaître une action CNAAS ; la pesée des deux animaux apparaît réalisée dans le calendrier SOP. Aucun appel ni validation CNAAS réelle n'a eu lieu.
- Gérant : la maquette locale, séparée de l'application et du cycle simulé, termine une fiche sans incident et affiche +4 points ; aucune synchronisation n'a été effectuée.
- Clôture et passage au cycle suivant : après deux ventes fictives pour 1 350 000 FCFA, le récapitulatif affiche zéro bête et le snapshot transmis à l'archive simulée contient un gain total de 75 kg. L'archive et le nouveau cycle n'ont pas été enregistrés dans Sheets.

Un essai complémentaire a utilisé la véritable fiche Gérant dans l'application, avec un cycle et des lectures injectés et un journal fictif en mémoire. Les sept réponses sans incident ont été enregistrées en brouillon puis terminées ; le journal relu après réinitialisation du contrôleur affiche toujours 4 points. Le calcul du score de clôture côté Fondateur, appelé séparément avec ce même journal, retrouve 4 points et un jour terminé. Le journal ne survit pas à la fermeture de la page : cet essai ne valide ni une persistance durable ni un cycle intégré. Les lectures non simulées ont été refusées et le réseau extérieur était bloqué.

Un autre scénario a relié les écrans à deux classeurs fictifs en mémoire : création d'un cycle de deux bêtes de 300 kg, pesées Gérant de 330 et 345 kg à J+30, fiche terminée à 4 points, consultation RGA du GMQ de 1,25 kg/j et du calendrier SOP, puis ventes Commerciale de 660 000 et 690 000 FCFA. Les deux actions CNAAS fictives ont été marquées traitées par la RGA ; aucun appel ni notification réelle n'a eu lieu. La clôture a enregistré une archive fictive contenant 1 350 000 FCFA de ventes, 75 kg de gain et 4 points, puis démarré le cycle suivant.

**Blocage constaté :** les deux cycles se terminant et commençant le même jour, les ventes de l'ancien cycle ont été relues dans le nouveau, dont le tableau de bord affichait zéro bête alors que son registre en contenait deux. Les lignes de vente portent une date mais pas d'identité de cycle ; une date commune ne permet pas toujours de les attribuer avec certitude. Ne pas considérer le passage entre cycles comme validé. Ce scénario remplace l'authentification et Sheets par des simulations, ne vérifie pas les droits serveur ni la persistance après fermeture de la page, et ne valide pas les montants de trésorerie : les opérations de trésorerie non implémentées ont renvoyé une erreur explicite.

La direction a choisi d'autoriser le démarrage du nouveau cycle le jour de la clôture et d'associer explicitement les nouvelles ventes à leur cycle ; les anciennes lignes ambiguës doivent être signalées pour vérification. **Une correction locale des ventes est en cours, non prête à publier.** Elle associe les nouvelles lignes à la date et au numéro du cycle, vérifie cette identité au serveur et signale les anciennes ventes non identifiées ; elle concerne aussi le score Gérant, les signalements et les notifications. Une ancienne vente sans identité située dans la période calculée bloque actuellement les vues dépendantes jusqu'à vérification ; un échec de lecture ultérieur ne lève pas ce blocage. Les anciennes versions utilisant la plage de vente précédente reçoivent une demande d'actualisation. Aucune migration automatique ni procédure complète de reprise n'est encore disponible. La compatibilité de la colonne L avec les classeurs existants doit être vérifiée avant tout déploiement.

Après cette modification, une reprise partielle dans le navigateur, avec données et lectures fictives, donne deux bêtes et aucune ancienne vente pour chacun des quatre rôles au début du cycle suivant ; une vente fictive du nouveau cycle ramène ensuite l'effectif à une bête. Le formulaire Commerciale a produit une ligne portant l'identité du nouveau cycle. Les appels réseau étaient bloqués : ces contrôles ne valident pas la persistance réelle, l'authentification ni le scénario complet.

Lorsqu'un appareil détecte un changement de cycle, l'effectif affiché est maintenant réinitialisé avant les lectures suivantes. Un test fictif vérifie le passage à deux bêtes même si la lecture de santé est indisponible ; il ne valide pas pour autant l'effectif réel sans cette lecture. La clôture est refusée si les ventes ou la santé nécessaires restent non confirmées ; une transition dont l'archivage est déjà confirmé peut poursuivre sa reprise.

Un contrôle navigateur séparé, avec état injecté et réseau bloqué, confirme que les quatre rôles reçoivent une alerte lorsque l'appartenance d'une vente est inconnue ; le Gérant conserve l'accès au bouton d'urgence. Les caches des ventes et décès utilisent désormais la date et le numéro du cycle : un cache ancien ou non confirmé n'est pas réutilisé sans alerte. Des démarrages avec stockage fictif et deux cycles de même date confirment l'alerte et l'absence de reprise des identifiants du cycle précédent. Ces contrôles ne valident pas les pesées ni la trésorerie.

**Autres blocages de transition constatés :** une correction locale en cours associe aussi les nouvelles lignes de santé et les incidents à l'identité complète du cycle et signale les lignes historiques ambiguës. Les incidents ouverts antérieurs restent visibles par précaution. Les anciennes données sans identité nécessitent des justificatifs ; aucune attribution automatique n'est prévue. Une autre correction signale une dépense ambiguë à la frontière des cycles et permet à la Direction de la rattacher au cycle actif ou à un cycle historique muni d'un snapshot cohérent, ou de l'en exclure après vérification. Une archive ancienne sans snapshot cohérent reste bloquée. Les autres données opérationnelles et les reprises réelles restent à vérifier. Il ne faut donc pas considérer les calculs, la simulation complète ou le passage entre cycles comme validés, ni publier cette correction partielle.

La transition locale ne demande plus l'effacement des historiques de pesées et de santé, interdit par les protections serveur. Les tests fictifs couvrent notamment les colonnes d'identité occupées, les réponses perdues, les copies d'incidents et les collisions entre cycles de même date. Un incident ouvert associé à un cycle démarrant plus tard n'est plus repris comme incident antérieur. Dans le navigateur isolé du réseau, un rendu avec états injectés affiche les alertes santé et incidents pour les quatre rôles et conserve le bouton d'urgence du Gérant. Ces contrôles ne valident ni la capacité à long terme des tableaux, ni les copies non atomiques, ni les anciennes applications déjà en cache.

Les écritures locales liées à un cycle ne sont désormais fusionnées aux lectures générales que si elles concernent un classeur actif et si leur identité correspond au cycle courant. Cela inclut les pesées typées et les lignes de santé en attente. Une identité absente ou invalide interrompt l'actualisation et affiche une demande de vérification ; les données locales restent conservées. Les tests couvrent notamment deux cycles de même date, les saisies du cycle actif et le signalement lors de l'actualisation. Cette protection ne concerne pas les lignes déjà enregistrées dans Sheets, et aucune procédure de reprise complète n'est encore disponible.

Si les deux sources de pesées sont indisponibles et qu'aucune pesée locale n'est en attente, l'actualisation indique désormais explicitement l'erreur au lieu de terminer silencieusement.

En cas d'identité de pesée non confirmée, une alerte locale bloque les écrans de calcul et la clôture jusqu'à une actualisation confirmée. Un contrôle navigateur avec état fictif injecté et réseau bloqué a affiché cette alerte pour les quatre rôles et conservé le bouton d'urgence Gérant ; il ne valide pas un cycle complet ni les sources réelles.

Sur un même appareil, l'application ne démarre plus une transition de cycle pendant une actualisation, ni une actualisation pendant une transition déjà en cours. Les tests vérifient ces deux refus ; cela ne remplace pas les verrous et contrôles multi-appareils côté serveur.

Les réservations serveur des nouvelles écritures liées à un cycle conservent aussi son identité : un rejeu du même identifiant dans un autre cycle est refusé, y compris après perte de réponse. Une ancienne réservation sans identité est conservée et demande une vérification. Les tests couvrent le refus et la reprise de la réservation initiale. Après des essais reproduisant la reprise de pesées ambiguës, une correction locale en cours enregistre et lit l'identité complète en colonne J pour les pesées typées et classiques ; les tests ciblés vérifient le filtrage et le signalement. Des appels directs de la fusion dans le navigateur fictif, réseau bloqué, confirment ces cas pour les deux types sans parcourir les interfaces des rôles. La modification n'a pas été validée sur les classeurs réels.

Si `Config_Cycle` est indisponible et que le repli `Config_App` indique une autre identité, l'application conserve désormais l'état local et signale une transition non confirmée. L'alerte persiste au redémarrage jusqu'à une lecture valide de `Config_Cycle` ; un repli correspondant reste utilisable comme auparavant. Les tests simulent notamment un changement de numéro le même jour et sa reprise. Cette protection ne remplace pas une validation des deux configurations et services réels.

Pour les ventes, une lecture serveur préalable refuse désormais une colonne L dont l'en-tête indique un autre usage ; une réponse mal formée ou portant sur une autre plage est aussi refusée. Une procédure provisoire de rapprochement sur copie est décrite dans la documentation technique. Ce contrôle ne détecte pas tous les usages ni les formules de la colonne : la compatibilité effective et la reprise des lignes restent à valider avant publication.

La simulation a révélé que le récapitulatif de clôture remplaçait zéro bête par l'effectif initial et présentait la différence trésorerie-capital comme un bénéfice. Le récapitulatif utilise désormais l'effectif actif, ne fabrique pas un GMQ nul en l'absence de pesée exploitable et n'affiche plus ce bénéfice trompeur. `scripts/test-gmq-sop.cjs` couvre ces cas. Les onze commandes de test du README ont réussi avec services fictifs ; elles ne vérifient ni tous les calculs, ni tous les affichages, ni les services et appareils réels. Les validations externes ci-dessous restent ouvertes.

### Point de pause — 22 décembre 2026

Les corrections T01, T02 et T19 sont dans le commit `49de6b4`, présent sur `origin/main` ; leur déploiement et leur validation sur appareils et services réels ne sont pas établis. L'action ouverte **T20** consiste à définir avec la direction une procédure de vérification et de reprise des pesées/soins incertains avant d'autoriser une nouvelle saisie. Les décisions T03, T05, T14–T16 et T18, ainsi que les validations externes T04, T06–T13 et T17, restent listées ci-dessous.

## Plan de travail — propositions restant à faire

**Comment l'utiliser :** chaque case ci-dessous représente un résultat encore à obtenir. On traite une action à la fois, on teste, puis on met à jour son état et sa preuve dans ce document. Une correction poussée n'est pas une validation du déploiement ou du terrain. Les numéros T01–T20 sont des propositions de travail ; A01–A15 sont les constats d'origine.

**États :** `À faire` = action possible ; `Décision préalable` = comportement à valider avant de modifier ; `Validation externe` = nécessite les personnes, appareils ou services concernés ; `Reporté` = ne pas implémenter sans reprise explicite. L'ordre est proposé, pas une échéance.

### 1. Actions techniques à préparer

- [x] **T01 — File hors ligne lisible (A02) — Correction présente sur `origin/main`.** La lecture distingue une file absente d'une file illisible ; les décisions dépendantes, le rejeu et l'actualisation générale sont bloqués avec avertissement, sans supprimer la file.
  - **Preuve :** simulations de file absente, valide, corrompue, stockage inaccessible, panne pendant le rejeu ou une saisie et reprise. Pour une pesée ou un soin guidé incertain, un marqueur local bloque la ressaisie après réouverture ; sa levée n'est pas automatique et demande vérification par la direction. Si le marqueur ne peut pas être enregistré, garder la page ouverte. Le déploiement et les appareils réels restent à vérifier dans T07.
  - **Point de départ :** [index.html](../index.html), fonctions `_offlineWrites` et `_offlineWritesForMutation`.

- [x] **T02 — Périmètre et dates des rappels CNAAS (A12) — Correction présente sur `origin/main`.** Le cron lit la grille complète et signale les dates de début de cycle absentes ou invalides. Le calcul actuel depuis minuit UTC est conservé et explicité ; il ne mesure pas 24 heures après l'heure réelle de vente.
  - **Preuve :** simulations des lignes 500 et 501, dimensions invalides ou modifiées, réponse tronquée, dates de cycle et seuil UTC. Le déploiement et les services restent à vérifier dans T06.
  - **Point de départ :** [api/cron.js](../api/cron.js).

- [ ] **T03 — Limitation effective des connexions (A13) — Validation externe.** La modification locale bloque un compte quinze minutes après cinq échecs, y compris par ses alias reconnus ; Redis indisponible bloque les nouvelles connexions. Les réservations concurrentes expirent après deux minutes. La limite par compte peut être déclenchée par un tiers ; il n'y a pas de limite IP fiable dans cette politique.
  - **Terminé quand :** la modification est déployée et vérifiée avec Redis réel et des comptes de test, et les protections d'hébergement sont vérifiées séparément. Les simulations locales ne prouvent pas la compatibilité avec le service Redis distant.
  - **Point de départ :** [api/auth.js](../api/auth.js).

- [ ] **T04 — Notifications de vente incertaines (A15) — Validation externe.** Une procédure provisoire figure ci-dessous ; la valider avec les responsables et les services autorisés, notamment pour les anciennes réservations expirables et les ventes dont l'appartenance au cycle ne peut être prouvée.
  - **Terminé quand :** la procédure de diagnostic et de reprise est documentée et testée ; les cas d'arrêt avant envoi, réponse perdue, refus explicite et identité de cycle ambiguë restent distingués. Valider ensuite avec les services autorisés.
  - **Point de départ :** [api/notify-immediate.js](../api/notify-immediate.js).

- [ ] **T05 — Révocation des sessions (A08) — Risque accepté.** Le choix retenu est de conserver les sessions déjà ouvertes jusqu'à leur expiration, même après un changement de mot de passe. Une session compromise peut donc rester utilisable pendant ce délai.
  - **Terminé quand :** le responsable confirme que ce risque reste acceptable et dispose d'une procédure de réaction en cas de compromission. La correction actuelle confirme l'écriture du mot de passe mais ne révoque pas ces sessions.

- [x] **T19 — Capacité CNAAS dans l'application (A12) — Correction présente sur `origin/main`.** La lecture et la recherche couvrent la grille complète ; le serveur alloue une ligne libre et ajoute 100 lignes lorsque la grille est pleine, sous son verrou d'allocation. La Commerciale reste limitée à la colonne A en lecture.
  - **Preuve :** simulations de consultation et validation ligne 501, protections d'écriture après 500, échec et réponse perdue lors de l'extension ou de l'écriture, et concurrence. La lecture n'est pas un instantané atomique ; les modifications directes Sheets contournent les verrous et leur expiration reste une limite. Le déploiement et les services réels restent à vérifier dans T06–T07.

- [ ] **T20 — Reprise d'une saisie guidée incertaine (A02) — Décision préalable.** Un marqueur protège désormais une pesée ou un soin si la file devient illisible pendant son envoi, mais aucune action dans l'interface ne permet de lever ce blocage après vérification.
  - **Terminé quand :** les personnes autorisées et les preuves nécessaires sont définies pour une écriture confirmée, absente ou contradictoire ; une procédure de reprise préserve les données et évite une ressaisie en double. La présence d'une ligne identique ne prouve pas à elle seule qu'il s'agit de la même opération : son identifiant n'est pas inscrit dans la ligne. Tester les deux classeurs, la file, les réponses perdues et l'arrêt du téléphone. La récupération si le marqueur lui-même n'a pas pu être enregistré reste une limite.

### 2. Validations réelles des protections déjà publiées

Ces actions nécessitent un environnement et des données autorisés. **Ne pas écrire dans les classeurs de production sans autorisation explicite.**

- [ ] **T06 — Déploiement et supervision des rappels (A12) — Validation externe.** Vérifier qu'une version contenant `b24425b` est déployée, que le cron s'exécute et que la supervision distingue échec, envoi, simulation, tâche ignorée et avertissement.
  - **Terminé quand :** un scénario autorisé de rappel valide, un scénario d'anomalie et les échecs Google et d'envoi sont vérifiés ; les destinataires et l'alerte de supervision sont confirmés. Un HTTP 200 seul ne suffit pas.

- [ ] **T07 — Écritures et transitions multi-appareils (A01/A02/A09) — Validation externe.** Vérifier collisions, réponse perdue, changement de cycle, file illisible, arrêt brutal et expiration des verrous avec deux clients et des données de test ; inventorier les chemins historiques et les modifications directes Sheets non protégés.
  - **Terminé quand :** les résultats sont rapprochés dans les deux classeurs, les reprises et blocages sont visibles, et les limites des copies non atomiques et des leases sont documentées. Les simulations existantes ne remplacent pas ces essais.

- [ ] **T08 — Configuration et projection SOP (A09) — Validation externe.** Vérifier les modifications concurrentes `Config_App`, les deux copies SOP, l'échec d'une copie et la reprise depuis un ancien client.
  - **Terminé quand :** les valeurs canoniques et les erreurs sont vérifiées sur les services et appareils autorisés ; les statuts SOP issus de l'historique local restent présentés comme non certifiés.

- [ ] **T09 — Reprise financière (A04) — Validation externe.** Tester la conservation de l'identifiant après réponse incertaine, la relecture et la reprise sur le même téléphone.
  - **Terminé quand :** aucune ressaisie contradictoire n'est présentée comme confirmée pendant l'incertitude et qu'une procédure de vérification existe pour un changement d'appareil ou un stockage effacé. Deux saisies distinctes d'un même paiement restent un risque à traiter séparément.

- [ ] **T10 — Archives de cycle (A07) — Validation externe.** Vérifier une reprise identique, une collision d'identité avec contenu différent et la consultation des anciens historiques.
  - **Terminé quand :** la reprise identique est confirmée, la collision est refusée explicitement et les limites des anciennes archives sont consignées.

- [ ] **T11 — Brouillons et incidents (A03/A10) — Validation externe.** Tester sur téléphone fermeture et réouverture, stockage plein, changement de rôle ou de cycle, envoi en attente et échec KPI ; vérifier aussi le signalement de décès et la décision RGA sur les parcours autorisés.
  - **Terminé quand :** le brouillon et les erreurs sont visibles sans confusion avec un envoi confirmé, et que le circuit de décision est observé sans promettre de notification automatique. Préserver les anciens brouillons pour vérification.

- [ ] **T12 — Accessibilité et continuité (A11) — Validation externe.** Tester le zoom à 200 %, le clavier, le focus, les annonces au lecteur d'écran et la réouverture après fermeture complète sans réseau ou sans session valide.
  - **Terminé quand :** les parcours essentiels ont été essayés sur les appareils concernés et que les défauts constatés sont corrigés et retestés ; le zoom activé ne suffit pas à valider l'accessibilité.

### 3. Décisions métier et validations externes

- [ ] **T13 — Protocole sanitaire (A05) — Validation externe.** Faire relire et valider les contenus, échéances et alertes par le vétérinaire référent et vérifier les exigences locales.
  - **Terminé quand :** responsable, version, date et périmètre de validation sont documentés. Ne pas présenter le contenu actuel comme médicalement ou réglementairement validé.

- [ ] **T14 — Chronologie du budget (A06) — Reporté.** La décision de principe est de contrôler le budget disponible à la date réelle ; le traitement des historiques reste à définir.
  - **Terminé quand :** le Fondateur autorise la reprise, valide la règle pour les anciennes écritures et les cas limites ; seulement ensuite, implémenter et tester le rejeu chronologique.

- [ ] **T15 — Droits de la RGA (A14) — Décision préalable.** Faire valider avec le Fondateur et la RGA la matrice de lectures, écritures, actions financières et classeurs de secours proposée plus bas.
  - **Terminé quand :** les accès nécessaires sont approuvés, les droits adaptés si la décision le prévoit et les parcours autorisés ainsi que les refus sont testés. Ne pas réduire les droits sur la seule base du brouillon.

- [ ] **T16 — Ration et indicateurs financiers — Décision préalable.** Déterminer si les quantités réellement distribuées et refusées doivent être saisies, et préciser les définitions de solde, bénéfice et gain de poids pour les historiques incomplets.
  - **Terminé quand :** les définitions sont validées, les écrans distinguent mesures et estimations, et les calculs concernés sont testés. Vérifier également l'utilité du panneau de trésorerie mentionné dans le rapport initial.

- [ ] **T17 — Sauvegardes et reprise opérationnelle (transversal) — Validation externe.** Définir les responsables, le journal d'incidents, la fréquence des sauvegardes, les objectifs de reprise et les procédures en cas de perte d'appareil ou de service.
  - **Terminé quand :** une restauration et les alertes associées ont été exercées dans un environnement autorisé, avec résultat et limites documentés.

- [ ] **T18 — Paiements saisis plusieurs fois (A04) — Décision préalable.** Définir comment repérer et traiter deux saisies distinctes correspondant au même paiement, y compris après changement de téléphone ou perte du stockage local, sans bloquer des paiements légitimes similaires.
  - **Terminé quand :** la règle de rapprochement et son circuit de correction sont validés, puis testés sur doublons possibles et paiements distincts. La conservation de l'identifiant d'une tentative ne résout pas ce cas.

**Prochaines décisions :** T03, T05, T14, T15, T16, T18 et T20 nécessitent une décision avant de changer le comportement ; T04, T06–T13 et T17 nécessitent des validations externes selon leur description.

### T04 — Procédure provisoire de vérification d'une notification

À valider par les responsables avant usage opérationnel ; aucun accès ou essai sur les services réels n'a été effectué.

1. Relever l'heure, la réponse reçue, l'identifiant et la date de vente, ainsi que la date et le numéro de cycle. Consulter les journaux et la vente en lecture seule avec les autorisations appropriées ; ne pas recopier de jetons ni d'informations personnelles inutiles.
2. Vérifier la concordance avec le cycle courant et la ligne de vente. La ligne ne porte pas une identité de cycle vérifiable : une date commune à plusieurs cycles exige une vérification métier, même si le serveur accepte la vente.
3. Interpréter le résultat : `simulated: true` signifie qu'aucun envoi n'a été tenté ; `duplicate: true` signifie qu'une réservation terminée existe, pas que le destinataire a reçu le message. Une réponse d'acceptation du fournisseur ne prouve pas non plus la livraison finale.
4. Pour une réservation en cours, une réponse perdue, un timeout, une erreur fournisseur 5xx/408 ou une confirmation anti-doublon échouée, considérer l'envoi comme **incertain**. Vérifier l'historique du fournisseur et, si nécessaire, auprès du destinataire ; ne pas relancer automatiquement ni supprimer la réservation.
5. Un rejet fournisseur explicite 4xx hors 408 ou un envoi ignoré avant appel ne permet une reprise que si la libération de la réservation a été confirmée. Un HTTP 502 seul ne distingue pas tous les cas : rapprocher les éléments avant décision.
6. Documenter les preuves et la décision du responsable. Il n'existe pas ici de mécanisme de reprise automatique des réservations incertaines : si aucun envoi n'est établi, définir et autoriser une intervention au cas par cas avant toute modification. Les anciennes réservations à expiration de dix minutes nécessitent une vigilance particulière.

**Preuves actuelles :** les simulations de `test-gmq-sop.cjs` couvrent doublon, rejet explicite, résultat perdu, 5xx, 408 et absence d'expiration après dix minutes. La procédure, les journaux et la livraison réelle restent à valider ; T04 reste ouvert.

### État du dépôt

Utiliser `git status` et `git log` pour connaître l'état courant : ce document ne constitue pas un suivi de branche en temps réel. La présence d'un commit sur GitHub ne confirme pas son déploiement Vercel. Les simulations utilisent des données fictives ; ne pas écrire dans les classeurs de production sans autorisation explicite.

### Suivi des constats

| ID | État du suivi |
|---|---|
| A01 | Protections d'allocation et de reprise publiées, avec simulations de collision. Limites : chemins historiques, modifications directes Sheets et expiration des verrous ; pas de garantie universelle. |
| A02 | Transitions de cycle et mutations associées protégées par un verrou partagé, avec reprises et simulations. La lecture distingue file absente et illisible, avec avertissement et suspension des décisions dépendantes ; une suppression non confirmée après écriture Sheets demande vérification. Vérifier le déploiement et les appareils réels (T07). |
| A03 | Circuit de signalement et décision RGA publié, avec simulations. Un animal signalé est suspendu provisoirement ; le contact RGA utilise l'interface d'urgence existante. Ne pas promettre de notification automatique ni de visibilité avant synchronisation. |
| A04 | Reprise financière avec identifiant conservé localement publiée. Protection partielle : changement de téléphone ou effacement du stockage nécessite une vérification ; deux saisies distinctes d'un même paiement ne sont pas automatiquement reconnues. |
| A05 | Validation vétérinaire et réglementaire non démontrée ; ne pas présenter le contenu comme validé. |
| A06 | **Reporté à la demande du Fondateur.** La décision métier retenue est de contrôler le budget disponible à la date réelle ; le traitement des historiques reste à définir avant implémentation. |
| A07 | Contrôle d'identité et de contenu d'archive renforcé, ainsi que protections de transition. Ne pas considérer les historiques anciens ou toutes les écritures concurrentes comme certifiés sans vérification. |
| A08 | Correction publiée : succès uniquement après écriture et relecture confirmées. Les sessions existantes ne sont pas révoquées ; les autres limites d'authentification restent à examiner. |
| A09 | Correction initiale commitée et poussée (`2cc10dd`). Une correction supplémentaire exclut les lectures `Config_App` de la file Redis : une panne Redis bloque toujours les mutations, mais pas la lecture. Déploiement, Redis/Sheets et appareils réels restent à valider ; les écritures génériques historiques ne font pas toutes la fusion par clé. |
| A10 | Le brouillon du formulaire classique publié dans `0691ee9` ne sauvegardait pas tous les champs et ne distinguait pas les cycles de même date. Correction poussée dans `b24425b` : champs du formulaire sauvegardés, séparation par classeur, rôle et identité complète du cycle, avertissement en cas d'échec ; les anciens brouillons restent conservés sans restauration automatique. L'échec du KPI ne fait plus passer un incident enregistré pour un échec de saisie ; une écriture en attente reste signalée. Validation sur téléphone réel à faire. |
| A11 | Zoom rétabli et gestes multipoints protégés ; tests clavier, lecteur d'écran et accessibilité terrain encore nécessaires. |
| A12 | La régression renvoyant HTTP 500 pour un rappel valide sans date invalide est corrigée dans `b24425b`. Le cron et l'application lisent la grille CNAAS complète, les dates de cycle invalides sont signalées et la grille pleine est agrandie pour les nouvelles tâches (T19). Le déploiement, la supervision et les services réels restent à valider. |
| A13 | Le compteur publié intervient **après** vérification du mot de passe : il renvoie 429 à partir du sixième échec mais ne bloque pas une connexion correcte, y compris si Redis est en panne. Une configuration Redis incomplète désactive le compteur ; les alias et en-têtes d'adresse ajoutent des limites. Ne pas considérer A13 comme résolu ; politique et protections Vercel restent à définir et valider. |
| A14 | `ROLE_READABLE_SHEETS.rga` autorise toutes les feuilles connues ; des exceptions protègent certains journaux et des projections masquent quelques colonnes. Un brouillon de matrice fondé sur les lectures de l'application est proposé ci-dessous, sans changement de droits, à valider avec le Fondateur et la RGA. |
| A15 | La vente et le cycle sont relus dans Sheets et une clé cycle/date/ID déduplique les envois. Une correction supplémentaire empêche l'expiration des réservations incertaines après dix minutes ; les erreurs SendGrid 5xx/408 sont traitées comme incertaines, et une vente antérieure au cycle est refusée. Services réels non validés. |

### A12 — lecture et dates du rappel CNAAS

Les modifications publiées dans `5650203`, `07ece93` et `c305fda` valident les réponses Sheets, mais ont introduit une régression dans la construction du message lorsqu'aucune date invalide n'est présente. `b24425b` corrige cette régression dans le code poussé. Une réponse Google HTTP 200 malformée, visant une autre plage ou contenant des lignes invalides, ne peut plus être prise pour une liste vide. Tests avec réponses fictives uniquement ; déploiement non vérifié.

Une tâche en attente avec une date absente, illisible ou impossible était auparavant exclue silencieusement des rappels. La correction publiée, choisie avec le Fondateur, conserve les rappels valides et ajoute au message une section distincte « dates à vérifier », sans les qualifier de retard. Le résultat indique `warning: invalid_pending_dates` et `invalidDateCount` ; en l'absence de destinataire ou de service d'envoi, le cron renvoie HTTP 500. Un message accepté renvoie HTTP 200 avec cet avertissement : la supervision doit lire le résultat si elle doit détecter les dates invalides. Les envois quotidiens peuvent se répéter ; la supervision, les données et services de production restent à vérifier.

Le détail du digest reste limité à 25 ventes en retard ; la correction publiée indique maintenant aussi dans sa version HTML combien de ventes supplémentaires consulter dans `Ventes_CNAAS`. Les mêmes premières lignes peuvent revenir chaque jour. Les lignes non vides sans identifiant, auparavant ignorées, sont désormais signalées séparément par numéro de ligne, sans les qualifier de ventes en retard ; les lignes vides sont ignorées. `missingIdCount` et `warnings` décrivent ces anomalies, et l'absence de destinataire ou de service d'envoi entraîne HTTP 500. Aucun service réel n'a été testé.

Les dates futures et les dates antérieures au `cycleDebut` de leur ligne sont signalées séparément (`futureDateCount`, `outOfCycleDateCount`). Une date antérieure au cycle mais vieille d'au moins 24 heures reste aussi comptée en retard ; une ligne relevant des deux anomalies de calendrier n'apparaît qu'une fois dans leur détail. Une anomalie exige une vérification manuelle.

**État local et limites à surveiller :** le cron vérifie deux fois les dimensions de `Ventes_CNAAS` et lit jusqu'à la dernière ligne de sa grille ; une lecture ou une dimension incohérente échoue plutôt que de présenter un résultat tronqué. Ce n'est pas un instantané atomique si des lignes changent pendant le traitement. Les dates de début de cycle absentes ou invalides des tâches en attente sont signalées par `invalidCycleDateCount` et `invalid_cycle_dates` ; elles ne sont pas assimilées à des dates hors cycle. L'âge reste calculé à partir de minuit UTC à la date de vente, non de l'heure réelle. L'application lit aussi toute la grille et peut l'agrandir automatiquement (T19). Sans `SID_FONDATEUR`, ou pour des retards sans destinataire ou sans SendGrid, HTTP 200 peut correspondre à un traitement ignoré ou simulé : surveiller également `job.sent`, `job.reason` et `job.warnings`, pas seulement le code HTTP.

### A09 — état de la correction publiée

Le commit `2cc10dd` ajoute une file Redis partagée pour les mutations `Config_App`. Les changements de clés distinctes sont fusionnés ; les mutations sur une même clé sont traitées dans l'ordre d'inscription Redis, même si leur saisie est plus ancienne. Cet ordre n'est pas nécessairement celui de réception HTTP, notamment si les appels Redis subissent des délais différents. Après une réponse perdue, une reprise est confirmée sans réécriture si la valeur est déjà présente. Les validations de transition et la relecture restent exigées. Les copies `Config_Cycle` ciblées utilisent les valeurs canoniques confirmées. La RGA ne modifie que le classeur Fondateur ; les copies Fondateur/Gérant ne sont pas atomiques.

Les écritures génériques historiques ne bénéficient pas toutes de la fusion par clé. Les changements directs dans Sheets contournent la file. Après un arrêt brutal, une place peut rester bloquée jusqu'à expiration du lease ; à l'inverse, une opération qui dépasse le lease de 180 secondes peut encore être active quand une autre entre, car Google Sheets ne vérifie pas le propriétaire du lease. Redis indisponible ou attente dépassant 10 secondes bloque l'écriture et exige une reprise. La garde locale ne protège pas les changements sans référence de session et peut suspendre l'actualisation entière. Le déploiement n'est pas vérifié ; la validation sur Redis/Sheets réels, la projection SOP, les anciens clients et les appareils terrain reste à faire. Préserver les contrôles de transition de cycle et de méthode de pesée ; ne pas supprimer simplement le contrôle de conflit.

Les simulations locales couvrent les clés indépendantes et identiques, trois sauvegardes concurrentes ordonnées, la réponse perdue, la reprise, les transitions et la relecture. Elles n'imitent pas complètement la sémantique du service Redis distant et ne certifient pas les appareils réels. Continuer avec les parcours de deux rôles, l'arrêt brutal, l'expiration du lease, la copie SOP et la cohérence de l'actualisation. Signaler explicitement les écritures non confirmées.

**Projection SOP — correction publiée dans `5650203` :** le proxy vérifie le cycle et la version normalisée de `sopProtocol` et `sopResetAt` dans `Config_App` avant chaque projection. Il vérifie les colonnes du protocole, y compris le standard partagé entre client et serveur, puis envoie un seul batch par classeur sans effacement préalable. Les modifications d'étapes ne sont pas projetées immédiatement ; elles peuvent être publiées lors d'une synchronisation ultérieure de `Config_App`. Le reset synchronise d'abord `Config_App`. Les anciennes écritures SOP génériques sont refusées : actualiser tous les appareils au déploiement.

Les simulations couvrent une configuration périmée, une contention avec `Config_App`, les anciens formats, les rôles, le standard, un échec Sheets, la création d'onglet et les copies séquentielles. Les statuts et dates de réalisation restent calculés depuis l'historique local, donc non certifiés ; les copies des deux classeurs ne sont pas atomiques. Le lease Redis du cycle dure 120 secondes : une opération qui le dépasse peut chevaucher une autre, faute de fencing dans Sheets. Les modifications directes dans Sheets contournent ces contrôles. Aucun test de production ni validation vétérinaire n'a été effectué.

L'ouverture de l'onglet SOP signalait auparavant silencieusement une projection échouée et empêchait sa reprise automatique. Elle affiche désormais l'erreur et réessaie à la prochaine ouverture ; une action différée n'est pas lancée sous un autre rôle. Ce comportement est simulé localement.

### Dernière validation locale

Après T01 et T02, `test-gmq-sop.cjs` réussit avec des données et services simulés. Pour T01, `test-table-row-handler.cjs`, `test-table-row-write.cjs`, `test-parcours-death-report.cjs` et `test-parcours-quarantine.cjs` réussissent également. Dans un navigateur local avec données fictives et API bloquées, l'alerte, la conservation de la file corrompue, le blocage du changement de cycle, la disparition de l'alerte après rétablissement et l'accès au contact d'urgence ont aussi été vérifiés. Ces simulations ne remplacent pas T06 ni T07.

Attention : plusieurs lancements récents de `test-gmq-sop.cjs` via `Code.exe` n'attendaient pas réellement la fin du processus ; les succès annoncés pour ces lancements ne sont pas établis. Une exécution avec attente et capture des sorties a révélé la régression CNAAS ci-dessus. L'échec précédent de `test-treasury-assignments.cjs` venait de son mock Redis, qui partageait un verrou unique entre des clés différentes ; le mock indexe maintenant les verrous par clé.

Avant la publication de `b24425b`, `test-gmq-sop.cjs`, `test-table-row-handler.cjs` et `git diff --check` ont réussi avec attente explicite. Les tests utilisent uniquement des simulations et ne valident ni le déploiement ni les services de production.

Après la correction A15, `test-gmq-sop.cjs` réussit avec des simulations Google Sheets, Redis et SendGrid couvrant une vente absente, un cycle/date incorrect, un doublon, un rejet SendGrid et un résultat incertain. Ces simulations ne valident pas les services réels.

La reprise locale teste également la lecture `Config_App` pendant une panne Redis, les écritures bloquées pendant cette panne, la conservation d'une réservation incertaine après dix minutes et les réponses SendGrid 5xx/408.

La suite `test-gmq-sop.cjs` appelle désormais les contrôles `checkWeighingMethodConfiguration` et `checkRgaConfigMerge`, auparavant définis mais jamais lancés.

Sous Windows, si `node` n'est pas dans le PATH, le moteur Node intégré à VS Code est utilisable avec `ELECTRON_RUN_AS_NODE=1` et `%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe`, lancé avec `Start-Process -Wait -PassThru` et sorties capturées. Aucun accès Google de production n'est nécessaire.

---

# Rapport initial — 21 décembre 2026

Les constats et recommandations ci-dessous conservent le contexte de l'audit initial ; certains passages ont été enrichis depuis. **Pour les travaux encore ouverts, utiliser le plan T01–T19 et le suivi A01–A15 en tête de document**, et non le plan ou les questions historiques pris isolément.

## 1. Synthèse de direction

**Projet examiné :** embouche bovine, Sénégal. **Version :** commit `77c0a94f7c58c4916670380c5b9740ba7550415a`, branche `main`. Audit en lecture seule du dépôt, complété par des simulations fictives ; aucune donnée de production modifiée.

BOANR couvre des besoins opérationnels importants : suivi individualisé du troupeau, parcours Gérant, rations, soins, ventes, budgets et clôtures. Il possède des protections ciblées, mais certains chemins historiques et nouveaux ne partagent pas les mêmes garanties. **Le principal risque n'est pas un défaut visuel : c'est une décision de terrain ou financière prise à partir d'une information absente, écrasée, non confirmée ou présentée à tort comme confirmée.**

**Avis :** ne pas considérer l'application comme prête pour un fonctionnement multi-appareils critique sans traiter d'abord les risques d'intégrité et de clôture ci-dessous. Le choix opérationnel actuel d'un seul téléphone réduit certaines expositions, sans constituer une garantie technique. Une validation vétérinaire formelle reste nécessaire pour le contenu sanitaire ; le présent audit n'est ni une consultation vétérinaire, ni une certification réglementaire.

### Échelle et niveau de preuve

- **P1 — prioritaire :** perte ou altération de données, décision terrain sensible ou risque financier significatif plausible.
- **P2 — important :** contrôle, continuité ou indicateur pouvant induire en erreur.
- **P3 — amélioration :** lisibilité, dette ou exposition limitée.
- **Statique :** constat tiré du code, sans démonstration en production. **Simulation :** résultat observé avec données fictives. **À confirmer :** comportement ou règle métier non établi.

Les priorités représentent une appréciation d'audit, non une mesure statistique de probabilité ou une quantification de perte. Les références pointent vers le dépôt local examiné ; les numéros de ligne correspondent à la version auditée.

## 2. Tableau des constats prioritaires

| ID | Priorité | Domaine | Constat | Preuve | Statut |
|---|---|---|---|---|---|
| A01 | P1 | Données | Deux appareils peuvent sélectionner et écraser la même ligne Sheets. | [index.html:5236](../index.html#L5236), [index.html:5326](../index.html#L5326), [api/sheets.js:1453](../api/sheets.js#L1453) | Statique ; risque multi-appareils |
| A02 | P1 | Cycles / hors ligne | Une écriture locale en attente peut être rejouée après le nettoyage d'un cycle ; une écriture concurrente peut rencontrer le reset. | [index.html:5184](../index.html#L5184), [index.html:5477](../index.html#L5477), [index.html:8415](../index.html#L8415) | Statique ; scénario à tester sur appareils |
| A03 | P1 | Santé / troupeau | Deux parcours de décès n'imposent pas le même contrôle Fondateur. | [index.html:6857](../index.html#L6857), [index.html:7240](../index.html#L7240), [index.html:10762](../index.html#L10762) | Statique, accessibilité du formulaire classique recoupée |
| A04 | P1 | Finances | Après réponse réseau incertaine, une ressaisie de dotation ou dépense peut produire un doublon avec un nouvel identifiant. | [index.html:12442](../index.html#L12442), [index.html:12475](../index.html#L12475), [api/sheets.js:142](../api/sheets.js#L142) | Statique ; échec réseau non simulé |
| A05 | P1 | Sanitaire | Le protocole par défaut contient des consignes médicales et une mention d'obligation ; leur validation vétérinaire et réglementaire n'est pas établie dans les éléments examinés. | [index.html:1461](../index.html#L1461), [index.html:16638](../index.html#L16638), [guides/gerant.html:87](../guides/gerant.html#L87) | Contenu constaté ; validité clinique non évaluée |
| A06 | P2 | Finances | Une dotation postérieure dans le mois peut financer une dépense antérieure. | [services/treasury-ledger.js:122](../services/treasury-ledger.js#L122) | Simulation fictive réussie |
| A07 | P2 | Clôture | Une identité de cycle réutilisée peut être reconnue comme archive déjà écrite sans comparer le contenu. | [index.html:10325](../index.html#L10325), [index.html:8654](../index.html#L8654) | Statique |
| A08 | P2 | Accès | Un échec Sheets au changement de mot de passe peut être suivi d'un message de succès. | [api/change-password.js:74](../api/change-password.js#L74) | Statique ; pas de test d'échec réel |
| A09 | P2 | Configuration | `Config_App` est effacé puis réécrit : une interruption ou une autre mise à jour peut laisser une configuration incomplète ou perdue. | [index.html:7427](../index.html#L7427), [index.html:7490](../index.html#L7490) | Statique |
| A10 | P2 | Gérant | Une description d'incident en cours de frappe n'est pas enregistrée avant « Continuer ». | [index.html:5081](../index.html#L5081) | Statique ; parcours réel non testé |
| A11 | P2 | Gérant / accès | Le zoom est désactivé ; les annonces dynamiques et la restauration du focus peuvent être insuffisantes. | [index.html:6](../index.html#L6), [index.html:3057](../index.html#L3057) | Statique ; pas de test d'accessibilité complet |
| A12 | P2 | Exploitation | Le cron peut renvoyer un succès HTTP alors que son traitement interne signale un échec. | [api/cron.js:26](../api/cron.js#L26), [api/cron.js:51](../api/cron.js#L51) | Statique ; supervision réelle non inspectée |
| A13 | P2 | Authentification | Aucune limitation des tentatives de connexion n'apparaît dans le code examiné. | [api/auth.js:44](../api/auth.js#L44), [api/auth.js:105](../api/auth.js#L105) | Statique ; protections hébergeur non vérifiées |
| A14 | P2 | Autorisations | La lecture RGA repose sur une autorisation large plutôt qu'une liste minimale par feuille et plage. | [api/sheets.js:1036](../api/sheets.js#L1036), [api/sheets.js:1076](../api/sheets.js#L1076) | Statique ; besoins légitimes à confirmer |
| A15 | P2 | Notifications | Une notification de vente peut être demandée à partir d'un contenu client sans vérification de vente ni déduplication visibles dans l'endpoint. | [api/notify-immediate.js:35](../api/notify-immediate.js#L35), [api/notify-immediate.js:70](../api/notify-immediate.js#L70) | Statique ; flux de production non testé |

## 3. Analyse par domaine

### 3.1 Métier, santé et décision terrain

**A03 — Décès.** Le Gérant a accès au formulaire Santé classique ([index.html:13146](../index.html#L13146), [index.html:13414](../index.html#L13414)). Ce chemin peut écrire un décès directement ; à la relecture, l'animal est retiré des bêtes actives ([index.html:5972](../index.html#L5972), [index.html:6103](../index.html#L6103)). Le parcours guidé distingue au contraire signalement et décision Fondateur. La confirmation visuelle annonce une alerte immédiate ([index.html:7005](../index.html#L7005)), mais la branche Santé examinée écrit une note « APPELER FONDATEUR » sans appel visible à la notification immédiate. **Impact :** état du troupeau et attente de notification différents selon l'écran. **Décision métier nécessaire :** une déclaration Santé doit-elle attendre la validation Fondateur ? Quel canal d'alerte est exigé ?

**A05 — Protocole.** Des noms d'actes, produits, voies et une mention d'obligation apparaissent dans le protocole par défaut. Le guide contient également un seuil d'alerte de 48 heures. Ce constat ne démontre pas qu'ils sont incorrects ; il montre que leur validation, version, date et responsable ne sont pas établis par les éléments audités. **Action :** revue par le vétérinaire référent sénégalais, validation des libellés, échéances et alertes ; ne pas présenter une recommandation générique comme une prescription individuelle.

**Ration :** le Gérant confirme les repas, mais le questionnaire Oui/Non ne mesure pas les quantités distribuées ou refusées ([services/gerant-parcours.js:105](../services/gerant-parcours.js#L105)). La consommation planifiée reste donc distincte d'une consommation constatée. À trancher avec l'exploitation : faut-il mesurer les quantités réelles, ou afficher explicitement une estimation suffit-il ?

**Points favorables :** ration centrale consultée en lecture seule par le Gérant ; distinction entre checklist terrain et actes vétérinaires ; échéance SOP de 14 jours cohérente avec la règle documentée ; estimation au ruban distinguée d'une mesure à la balance.

### 3.2 Intégrité, synchronisation et clôture

**A01 — Collision de ligne.** La recherche de première ligne libre et la réservation locale ne constituent pas une allocation atomique partagée. Avec deux téléphones, le dernier `PUT` peut remplacer le premier. **Contrôle recommandé :** identifiant stable par opération, réservation ou écriture atomique côté serveur, test concurrent à deux clients, détection et rapprochement des écritures incertaines.

**A02 — Changement de cycle.** La file hors ligne et les effacements sur plusieurs plages/appareils ne sont pas une transaction commune. Une écriture ancienne peut être rejouée après le reset ; une saisie d'un autre appareil peut arriver pendant celui-ci. **Contrôle recommandé :** associer chaque opération à une identité de cycle, empêcher le rejeu dans un autre cycle, bloquer et résoudre les écritures en attente avant effacement, sérialiser clôture et écritures.

**A07 — Collision d'archive.** Une clôture compare l'identifiant d'archive ; une identité date/numéro réutilisée peut être prise pour une archive déjà confirmée alors que le contenu diffère. **Contrôle recommandé :** unicité durable de l'identité, comparaison du contenu lors d'une reprise et refus explicite en cas de collision.

**A09 — Configuration.** `Config_App` utilise une séquence effacement puis écriture ; la file locale ne sérialise pas toutes les autres sessions. **Contrôle recommandé :** écriture non destructive et versionnée, traitement des conflits, relecture après écriture et test d'interruption.

La lecture centrale du cycle dépend également du classeur Fondateur. Un miroir opérationnel ne garantit pas à lui seul une configuration canonique à jour ; l'indication de panne ne doit pas être interprétée comme une validation de cycle.

### 3.3 Finances, budget et trésorerie

**A04 — Résultat incertain.** Si une écriture est acceptée par Sheets mais que sa réponse est perdue, une nouvelle saisie de dotation ou dépense crée un nouvel identifiant et peut être acceptée à nouveau. L'épargne dispose déjà d'un mécanisme de conservation d'identifiant pour une tentative incertaine ; il ne faut pas supposer que cette garantie couvre tous les formulaires financiers. **Action :** même identifiant et mêmes données jusqu'à confirmation par relecture ; empêcher les tentatives contradictoires.

**A06 — Chronologie du budget, simulation fictive :**

1. Une dépense alimentaire de 100 000 FCFA au 05/12, sans budget, est refusée.
2. Après ajout d'une dotation de 100 000 FCFA datée du 18/12, le rejeu accepte la même dépense du 05/12.
3. Le résultat simulé est : doté 100 000, dépensé 100 000, disponible 0.

Le moteur additionne d'abord les dotations du mois, puis traite les dépenses. **Décision métier :** budget mensuel fongible rétroactivement, ou contrôle des fonds disponibles à la date réelle ? Si la première option est voulue, l'expliquer ; sinon, rejouer les dotations dans l'ordre chronologique.

**Cycles fermés :** le rapprochement utilise les journaux disponibles et les dates. Des écritures datées un jour commun à deux cycles ne sont pas distinguées par un identifiant de cycle ; un ancien historique commercial peut être incomplet. Les ouvertures explicitement rattachées restent associées à leur cycle ; elles ne doivent pas être inventées à partir de leur date technique. Les estimations historiques ne sont pas un bénéfice réel rapproché.

Le panneau de solde KPI réel/estimé est situé derrière une seconde branche `S.sub==='treso'` déjà captée par la première ([index.html:14010](../index.html#L14010)). Vérifier avec le Fondateur si ce panneau doit être accessible : le flux ventes encaissées moins dépenses n'est pas, à lui seul, un solde bancaire ni un bénéfice.

### 3.4 Expérience Gérant, mobile et continuité

- **Brouillon incident :** enregistrer le texte à la frappe et le restaurer, avec une indication claire de synchronisation ; tester fermeture de page et coupure réseau avant validation.
- **Zoom et accessibilité :** autoriser l'agrandissement et vérifier écran à 200 %, navigation clavier, ordre du focus et messages d'erreur annoncés. L'inspection du viewport ne remplace pas un test avec technologie d'assistance.
- **Reprise hors ligne :** une file locale existe, mais la réouverture après fermeture complète sans réseau ni session valide n'a pas été démontrée. Tester sur téléphone réel sans promettre cette capacité tant qu'elle n'est pas vérifiée.
- **Simulation réalisée :** `simulation-parcours.html` a été parcourue à 390 × 844 pixels CSS dans un navigateur local : reprise après rechargement, erreur de description vide et fin du scénario fictif observées. Ce n'est pas une validation du parcours connecté réel, ni un test complet de l'heure 18 h, du réseau, du clavier ou d'un lecteur d'écran.

### 3.5 Sécurité de conception et exploitation

- **A08 :** contrôler explicitement les réponses Google Sheets et confirmer par relecture avant de déclarer un mot de passe changé. Les sessions existantes peuvent rester valides jusqu'à expiration ; définir une politique de révocation.
- **A12 :** propager un échec de cron au résultat de premier niveau et à la supervision ; tester la perte du service Google et l'échec d'envoi.
- **A13 :** le compteur applicatif publié intervient après la vérification du mot de passe et ne constitue pas un blocage effectif ; une configuration Redis incomplète le désactive. Définir la politique et vérifier séparément Redis/Upstash, les protections de l'hébergeur et la journalisation ; voir T03.
- **A14 :** `rga: ['*']` dans `ROLE_READABLE_SHEETS` et les deux SID accessibles permettent à la RGA de demander toutes les plages des feuilles connues sur les deux classeurs. `Config_Passwords` et les journaux financiers ont des protections dédiées ; des projections masquent certaines colonnes santé/commerciales. Établir la matrice minimale avec les personnes métier avant de réduire ces droits.
- **A15 :** l'endpoint relit la vente et le cycle côté serveur ; le contenu du courriel vient de `Ventes_Betes` et Redis déduplique par cycle/date/ID avant l'envoi. La date de vente ne peut précéder le cycle courant, mais la ligne de vente ne contient pas elle-même une identité de cycle vérifiable : cela ne prouve pas l'appartenance en cas de cycles qui se recouvrent ou réutilisent une date. La réservation en cours ou incertaine est conservée sans expiration : un arrêt avant l'envoi peut donc bloquer une notification qui n'a jamais été envoyée et impose une vérification manuelle. Seul un rejet explicite HTTP 4xx sauf 408 ou un envoi ignoré avant appel libère la réservation ; HTTP 5xx/408 et erreurs réseau restent incertains. Les anciennes réservations à délai de dix minutes peuvent encore expirer ; les services réels ne sont pas validés.

#### Brouillon de matrice A14 — à valider, aucun droit modifié

| Classeur candidat | Plages minimales observées | Usage côté RGA |
|---|---|---|
| Fondateur | `Config_Cycle!A1:S1`, `Config_App!A:B`, `KPI_Mensuels!A4:K50` | Cycle, réglages et tableau de bord |
| Fondateur | `Pesees!A4:J200`, `Pesees_Suivi!A4:J500`, `Stock_Nourriture!A5:G500`, `Sante_Mortalite!A5:K200` | Troupeau, stock et suivi terrain |
| Fondateur | `Fiche_Quotidienne!A5:G9999`, `Incidents!A5:G200`, `Hebdomadaire!A4:H200`, `SOP_Check!A4:D200` | Historique des opérations et SOP |
| Fondateur | `Ventes_Betes!A4:K`, `Ventes_CNAAS!A4:I`, `Contacts_Refs!A4:N500`, `Suivi_Aliments!A4:C` | Ventes, suivi CNAAS, contacts et prix |
| Fondateur | `Parcours_Gerant!A1:E50000` | Relecture des parcours du Gérant |
| Fondateur | Actions dédiées `readTreasury` sur `Tresorerie!A1:K10000` et `readTreasuryAssignments` sur `Tresorerie_Cycles!A1:F10000` | Trésorerie et attributions utilisées par le panneau financier ; ces actions ne sont pas des lectures génériques |
| Gérant (secours seulement) | Les plages opérationnelles miroir ci-dessus, si la lecture canonique Fondateur échoue | Repli actuellement utilisé par `loadLiveData` |

Cette proposition suit les lectures trouvées dans `loadLiveData` et les parcours explicites ; elle n'est pas une validation métier exhaustive. En particulier, `Config_App!A:B` expose l'ensemble des clés de configuration et `Sante_Mortalite` contient des données de santé. Confirmer chaque plage et le besoin de secours Gérant avec la RGA et le Fondateur avant de transformer cette proposition en allowlist.

**Protections observées :** contrôle de rôle/SID/actions du proxy, journaux financiers dédiés avec verrou et refus en cas d'indisponibilité, annulations liées, séparation des épargnes, jetons Google côté serveur, API hors cache du service worker. Leur existence ne démontre pas l'absence de vulnérabilités.

## 4. Plan d'action initial — historique

| Horizon proposé | Actions | Critère d'acceptation |
|---|---|---|
| Immédiat | Faire valider le protocole sanitaire ; clarifier le circuit de décès et d'alerte ; rappeler l'usage d'un seul téléphone pour les saisies sensibles. | Décision documentée et validée par les responsables ; aucune promesse d'alerte automatique non vérifiée. |
| Priorité technique 1 | Protéger les écritures multi-appareils et le passage de cycle ; conserver les identifiants financiers après réponse incertaine. | Tests fictifs de collision, perte de réponse, rejeu hors ligne et clôture simultanée sans perte ni doublon silencieux. |
| Priorité technique 2 | Résoudre la chronologie budgétaire selon décision métier ; empêcher les collisions d'archive ; supprimer le succès trompeur du changement de mot de passe et du cron. | Tests de limites et d'échec ; relecture confirmée ; surveillance alertée. |
| Priorité produit | Brouillon d'incident, zoom, focus et messages d'état ; distinguer ration prévue et quantités réellement mesurées. | Essais terrain Gérant sur téléphone, réseau instable et scénarios d'accessibilité. |
| Gouvernance continue | Matrice des droits, journal d'incidents, sauvegardes/restauration, supervision et revue vétérinaire versionnée. | Responsable et fréquence désignés ; restauration et alertes exercées régulièrement. |

Les horizons sont des ordres de priorité, pas des délais contractuels. Chaque correction doit faire l'objet d'un test de non-régression et d'une validation métier avant production.

## 5. Questions initiales au Fondateur — historique

1. Le Gérant peut-il enregistrer directement un décès, ou doit-il toujours demander confirmation ? Qui est notifié et par quel canal ?
2. Quel vétérinaire valide le protocole, ses doses éventuelles, délais, alertes et obligations locales, et à quelle fréquence ?
3. Une dotation ajoutée dans un mois peut-elle légalement ou opérationnellement couvrir une dépense antidatée avant sa date d'ajout ?
4. Une seule personne et un seul téléphone sont-ils toujours une contrainte acceptable, y compris en remplacement, urgence et reprise réseau ?
5. Souhaite-t-on suivre les quantités réellement distribuées et les refus alimentaires, ou une consommation planifiée clairement identifiée ?
6. Quelle définition du bénéfice, du solde de caisse et du gain de poids faut-il appliquer aux animaux vendus ou décédés et aux historiques incomplets ?
7. Quels accès exacts la RGA doit-elle conserver, et quels objectifs de sauvegarde et de reprise sont attendus ?

## 6. Méthode, résultats et limites

**Panel :** cinq analyses indépendantes : référent métier et contexte, finances/cycles, intégrité Sheets, parcours Gérant/mobile, architecture/sécurité d'exploitation. La synthèse a recoupé notamment l'accessibilité du formulaire Santé, le scénario budgétaire et la portée de la simulation mobile. Les échanges internes ne sont pas un procès-verbal temps réel.

**Tests exécutés sur le commit audité**, avec le moteur Node intégré à VS Code et données fictives :

- `scripts/test-gmq-sop.cjs` : **41 scénarios PASS**.
- `scripts/test-commercial-routing.cjs` : **PASS**.
- `scripts/test-treasury-assignments.cjs` : **tous les tests passent**.
- Simulation spécifique du rejeu budgétaire : résultat A06 confirmé.
- Simulation locale du parcours simplifié : résultat décrit en §3.4.

Ces tests ne prouvent pas la correction globale ni les scénarios A01, A02 ou A04 en conditions réelles. Des agents ne disposaient pas de `node` dans leur `PATH` ; les suites ci-dessus ont été exécutées séparément via VS Code.

**Production :** la consultation en lecture seule était autorisée, mais la page précédemment partagée n'était plus accessible durant cet audit. Les données réelles, paramètres Vercel/Redis/Google/SendGrid, journalisation, sauvegardes, restauration, fonctionnement des alertes et protections éventuelles de la plateforme n'ont pas été vérifiés. Aucune écriture de production n'a été effectuée. Cet audit n'est pas un pentest, une certification de conformité ou une validation vétérinaire.

## 7. Références externes

- [WOAH, Code sanitaire terrestre, chapitre 7.9 — bien-être et production bovine](https://www.woah.org/fileadmin/Home/eng/Health_standards/tahc/2024/en_chapitre_aw_beef_cattle.htm) : cadre général pour santé, eau, alimentation, inspection et indicateurs ; à adapter au système et au contexte local.
- [FAO, *Beef training materials*, 2026](https://doi.org/10.4060/ce1858en) : support de formation sur biosécurité, alimentation, prévention et usage responsable des antimicrobiens.
- [W3C, WCAG 2.2](https://www.w3.org/TR/WCAG22/) : référence de critères d'accessibilité ; aucune déclaration de conformité n'est déduite de cet audit.
