# Documentation technique BOANR

Référence de maintenance du code présent dans le dépôt. Les règles exactes restent définies par le code et les tests ; les décisions ouvertes et les validations non réalisées figurent dans [l'audit](AUDIT_GENERAL.md). Une simulation locale ne prouve pas le fonctionnement des services ou appareils réels.

## Architecture

- `index.html` contient la SPA, ses styles et une grande partie de la logique. `r()` reconstruit l'interface : éviter un rendu complet à chaque frappe et conserver les brouillons, le focus et les états de chargement lors des modifications.
- `services/` contient les règles partagées : parcours Gérant, estimation du poids, protocole SOP, trésorerie, calendrier et rappels.
- `api/` contient les fonctions Vercel : authentification, proxy Sheets, calendrier, IA et notifications. Les modules `.cjs` isolent notamment les écritures, verrous et projections testables.
- Google Sheets stocke les données ; Redis coordonne les opérations protégées. Les classeurs utilisés sont ceux de la Direction et du Gérant. Les données commerciales et la configuration canonique sont dans le classeur Direction.
- `sw.js` met en cache des ressources statiques pour une consultation hors ligne limitée ; les appels API ne sont pas mis en cache. Tester le renouvellement du cache lors d'une modification des ressources.
- `guides/` contient quatre guides HTML imprimables. `simulation-parcours.html` est une maquette locale isolée du questionnaire quotidien, pas une simulation complète des services.

## Rôles et session

| Rôle | Navigation principale |
|---|---|
| Direction (`fondateur`) | Dashboard, Saisie, Livrables, Marché, Calendrier |
| Gérant (`gerant`) | Parcours guidé prioritaire ; navigation historique Dashboard, Saisie, Guide |
| RGA (`rga`) | Dashboard, Livrables, Calendrier |
| Commerciale (`commerciale` côté interface, `fallou` côté serveur) | Dashboard, Marché, Calendrier |

Ces onglets ne constituent pas une autorisation serveur. Les restrictions effectives sont dans les handlers, notamment `api/sheets.js` et `api/calendrier-handler.cjs` ; vérifier les SID, actions et plages pour chaque rôle. La Direction peut choisir une vue d'acteur sans changer l'identité de sa session.

`api/auth.js` renvoie un jeton de session signé, transmis aux API dans `X-Session-Token`. Le navigateur ne reçoit pas de jeton Google ; `api/token.js` renvoie `410`. Les mots de passe modifiés sont confirmés après relecture ; les sessions existantes ne sont pas révoquées. Le compteur d'échecs actuel n'empêche pas une connexion correcte : sa politique reste à définir dans l'audit.

`api/_security.js` centralise les origines autorisées. Une origine absente ne remplace jamais l'authentification. La configuration, les secrets et la procédure de diagnostic des notifications sont décrits dans le [runbook](NOTIFICATIONS_RUNBOOK.md). Ne jamais placer de secrets dans le dépôt, les journaux ou les tickets.

## Données, écriture et reprise

- `Config_Cycle` et `Config_App` sont relus depuis le classeur Direction. Des miroirs du Gérant peuvent servir de secours non confirmé. Une donnée absente, périmée ou en attente ne doit pas devenir un zéro confirmé.
- Les données terrain utilisent les actions spécialisées et les allocations serveur de `api/sheets.js` et `api/table-row-write.cjs`. Les identifiants stables et les relectures permettent certaines reprises ; ne pas choisir une ligne libre côté navigateur ni contourner les contrôles par une écriture générique.
- Les lectures Sheets doivent préserver les nombres non formatés et les dates lisibles quand le flux en dépend (`UNFORMATTED_VALUE` et `FORMATTED_STRING`). Dans les URL Sheets, encoder le nom d'onglet séparément de la plage.
- La file `boanr_offline_writes` conserve les écritures locales en attente et leurs identifiants stables jusqu'à confirmation. Les écritures d'un autre cycle restent en attente pour revue, sans être injectées dans le cycle courant. Une file illisible n'est pas une file vide : elle est conservée et les décisions dépendantes sont bloquées. Ne pas effacer le stockage pour supprimer une alerte : il peut contenir des saisies non transmises.
- Après résultat incertain pour une pesée ou un soin guidé, un marqueur peut bloquer la ressaisie ; il n'existe pas encore de procédure de levée dans l'interface. Si le marqueur ne peut pas être enregistré, conserver la page ouverte pour ne pas perdre ce signalement. La Direction doit vérifier les deux classeurs et l'opération avant toute reprise. Une ligne semblable ne prouve pas à elle seule qu'il s'agit de la même opération.
- Les modifications directes dans Sheets contournent les verrous de l'application. Les leases Redis peuvent expirer et les écritures entre feuilles ou classeurs ne sont pas des transactions atomiques. Ne pas présenter une copie partielle comme une confirmation globale.
- Les historiques `Ventes_Betes`, `Suivi_Marche` et `Suivi_Aliments` résident chez la Direction. Les historiques commerciaux protégés refusent les conflits et utilisent des actions dédiées ; les écritures directes ne remplacent pas leur rapprochement.

## Cycles et trésorerie

La clôture exige une recette explicitement renseignée, y compris si elle est nulle. L'archive doit être confirmée avant le remplacement du cycle et le nettoyage des données opérationnelles. La transition conserve son identifiant et ses étapes de reprise : archive, configuration des deux classeurs, effacements, stock initial et `Config_App`. Ne pas supprimer `_cycleConfigPending` ou `_cycleTransitionPending` pour contourner un blocage. Une copie non confirmée demande une vérification, pas une nouvelle saisie aveugle. La création refuse de réutiliser la date et le numéro du cycle actif, mais ne détecte pas nécessairement les collisions avec des archives plus anciennes.

`services/treasury-ledger.js` partage le calcul des enveloppes et journaux entre interface et serveur. Direction et RGA accèdent à Trésorerie ; dotations et consommés d'ouverture sont réservés à la Direction, les dépenses opérationnelles sont accessibles aux deux rôles et les épargnes restent réservées à la Direction. Les corrections passent par une annulation motivée, pas par l'effacement du journal.

Le flux du cycle affiché au Dashboard et dans le rapport KPI correspond aux ventes encaissées moins les dépenses enregistrées et les consommés d'ouverture explicitement rattachés au cycle. Il exclut notamment les ventes à crédit et les épargnes ; ce n'est ni un solde bancaire ni un P&L. Une source non confirmée ou un mode de paiement inconnu rend le calcul indisponible. Le stockage de l'identifiant protège la reprise sur le même appareil, pas deux saisies distinctes du même paiement ni une perte du stockage local.

## Stock, pesées et projections

Le plan alimentaire daté `feedPlanVersions` dans `Config_App` définit les quantités par aliment et par tête. La Direction le modifie dans **Saisie > Ratio** ; le Gérant consulte la ration du jour. Ripas, Maïs pilé, Koray et Ruminant sont configurables. Les valeurs de repli sont de 6 kg/tête/jour en M1 et 9 kg/tête/jour à partir de M2 ; le Ruminant vaut zéro par défaut. Ripas est un nom commercial dont la composition doit être confirmée auprès du fournisseur.

`_feedStockStatus()` déduit la consommation **planifiée**, non la quantité réellement distribuée ou refusée. L'inventaire physique réinitialise la référence ; les anciens relevés `INVENTAIRE_SOIR` sont appliqués après les repas. Le parcours actuel ne propose plus le relevé du soir, mais les relevés historiques et en attente restent pris en charge. La couverture est simulée par ingrédient, jusqu'à la première rupture, sur un horizon maximal de 365 jours. Sans source suffisante, elle reste indisponible. Dashboard et PDF utilisent `_dashboardStockSummary()` et `_dashboardStockCoverage()`.

Les pesées de `Pesees` et `Pesees_Suivi` sont fusionnées par animal et par date en conservant la provenance réelle, estimée ou inconnue. Le GMQ utilise les jours réellement écoulés. `services/weight-estimation.js` fournit l'estimation au ruban ; elle ne remplace pas une balance et n'est pas validée pour tous les animaux. Les études [Tebug et al.](https://doi.org/10.1080/09712119.2016.1262265) et [Wangchuk et al.](https://doi.org/10.1080/09712119.2017.1302876) ne certifient pas individuellement la formule dans les conditions de BOANR.

Les projections finales KPI passent par `_kpiFinalProjection()` et `_kpiRevenueProjection()` ; elles dépendent des sources disponibles et d'hypothèses, et ne sont pas des ventes réalisées. Dashboard et Livrables exportent le même rapport avec `exportKpiPDF()`. Les recommandations commerciales se fondent sur des relevés confirmés, datés et comparables, et ne garantissent pas une décision de vente.

## Parcours Gérant et SOP

Le parcours guidé utilise la fenêtre de 18 h à 2 h Dakar et conserve les réponses localement avant synchronisation. Les points et les données en attente restent provisoires. Les projections du questionnaire, les décisions de décès, les transitions de cycle et leurs reprises sont protégées côté serveur, mais les deux classeurs restent susceptibles d'être partiellement synchronisés.

Un décès signalé suspend provisoirement l'animal des tâches et de la ration ; la RGA statue après synchronisation. Le contact d'urgence propose un appel ou WhatsApp, sans envoi automatique. Une file locale, une projection partielle ou une copie en quarantaine ne prouvent pas que la RGA a reçu une alerte. Les anciennes écritures d'un autre cycle sont conservées et peuvent être copiées en quarantaine sans être réinjectées automatiquement.

La checklist terrain et la SOP Véto sont distinctes. Les étapes SOP sont configurables et projetées depuis `Config_App` vers les classeurs via l'action protégée de projection ; les copies ne sont pas atomiques et les statuts issus de l'historique local ne sont pas certifiés. Les actes confirmés doivent rester associés à leur animal et à leur étape. Les contenus et échéances sanitaires sont indicatifs et doivent être validés par un vétérinaire.

## Calendrier et rappels

Les règles de rôles, d'occurrences et de migration de la feuille `Calendrier` sont détaillées dans le [README](../README.md#calendrier). `api/calendrier-core.cjs` valide et développe les événements ; `api/calendrier-handler.cjs` applique les droits de session et la persistance ; `services/calendrier.js` gère les vues et formulaires ; `services/calendar-reminders.js` gère les rappels et leur actualisation.

Le Gérant ne reçoit pas ces rappels. Les rôles concernés sont distincts des invitations, et le filtrage des rappels utilise le rôle authentifié côté serveur. Les rappels sont internes à l'application ouverte ; ils ne constituent pas des notifications système. Une modification ailleurs peut ne devenir visible qu'au prochain rafraîchissement.

## Assistant IA

L'assistant de la Direction transmet la question et un résumé des indicateurs disponibles à Claude via `api/ai.js`. L'interface signale cet envoi et invite à éviter les informations sensibles. Le résumé distingue sources confirmées, estimations et données indisponibles ; le suivi SOP est administratif et ne remplace pas un avis vétérinaire.

## Vérification et déploiement

Les commandes de test et la préparation d'un classeur de test isolé figurent dans le [README](../README.md#développement-et-tests). Les tests utilisent des services fictifs ; ne pas envoyer de données de test dans les classeurs réels ni appeler le cron de production sans autorisation.

Avant déploiement, vérifier les droits, variables d'environnement, migrations, données en attente et appareils concernés. Un push sur la branche de production peut déclencher Vercel : obtenir l'autorisation de déploiement avant de pousser. Vérifier séparément le déploiement et les services réels ; les simulations ne les certifient pas.
