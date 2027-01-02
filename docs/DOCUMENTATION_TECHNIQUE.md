# Documentation technique BOANR

Référence de maintenance du code présent dans le dépôt. Les règles exactes restent définies par le code et les tests ; les décisions ouvertes et les validations non réalisées figurent dans [l'audit](AUDIT_GENERAL.md). Une simulation locale ne prouve pas le fonctionnement des services ou appareils réels.

## Architecture

- `index.html` contient la SPA, ses styles et une grande partie de la logique. `r()` reconstruit l'interface : éviter un rendu complet à chaque frappe et conserver les brouillons, le focus et les états de chargement lors des modifications.
- `services/` contient les règles partagées : parcours Gérant, estimation du poids, protocole SOP, trésorerie, calendrier et rappels.
- `api/` contient les fonctions Vercel : authentification, proxy Sheets, calendrier, IA et notifications. Les modules `.cjs` isolent notamment les écritures, verrous et projections testables.
- Google Sheets stocke les données ; Redis coordonne les opérations protégées. Les classeurs utilisés sont ceux de la Direction et du Gérant. Les données commerciales et la configuration canonique sont dans le classeur Direction.
- `sw.js` met en cache des ressources statiques pour une consultation hors ligne limitée ; les appels API ne sont pas mis en cache. Tester le renouvellement du cache lors d'une modification des ressources.
- `guides/` contient quatre guides HTML imprimables. `simulation-parcours.html` est une maquette locale isolée du questionnaire quotidien, pas une simulation complète des services.

## Identité visuelle et interface

L'interface privilégie une esthétique sobre, végétale et lisible sur téléphone : verts profonds, sauge claire, touches sable et cartes arrondies. La dernière harmonisation des espaces de travail, du calendrier, des panneaux latéraux et de la trésorerie est dans `4f9f31d` ; ce repère ne prétend pas que chaque écran ou état a été vérifié sur tous les appareils. Pour connaître le commit réellement présent, utiliser `git log -1 --oneline` : il peut être plus récent que ce repère.

### Palette de référence

Ces couleurs correspondent aux composants harmonisés dans `index.html`, pas à des variables CSS globales imposées à tous les écrans.

| Usage | Sombre | Clair |
|---|---|---|
| Carte de travail | `#192d1e` | `#f8fbf8` |
| Surface intérieure et champs | `#14281a` | `#edf5ee` |
| Bordure de carte | `#304a35` | `#d3e2d5` |
| Texte principal | `#edf3e9` | `#1c3822` |
| Texte secondaire | `#b1c6b1` | `#527158` |
| Onglet ou choix actif | `#315c3a`, texte blanc | `#315c3a`, texte blanc |

Les en-têtes utilisent des dégradés discrets de vert et l'accent sable `#d3ae79` souligne notamment la navigation sombre. Le panneau latéral clair conserve volontairement un fond sauge `#d1dfd0`, distinct du fond des pages. Les catégories du calendrier et les états positifs, d'avertissement ou critiques gardent leurs couleurs fonctionnelles : ne pas les rendre identiques à la décoration ni supprimer leur libellé.

### Composants et déclinaisons

- Police : Inter, chargée depuis Google Fonts, avec `system-ui` et `sans-serif` en repli.
- Navigation principale et sous-onglets : `.tabs`, `.tab`, `.subtabs`, `.stab` ; l'état actif doit rester immédiatement identifiable. Le menu Direction (`.dd`, `.ddi`) et les panneaux latéraux (`.sb-*`) suivent la même famille de verts.
- Espaces Saisie, Livrables et Marché : `.workspace-page`, `.workspace-intro`, `.card`, `.stitle` et `.tw`. Les cartes principales utilisent en général des rayons autour de 13 à 16 px, des bordures discrètes et peu d'ombres. Réutiliser ces styles pour les nouveaux écrans plutôt que recréer une ancienne palette.
- Contacts, SOP Véto, cycles, Go/No-Go, trésorerie et simulateur conservent leurs structures et leurs indications métier tout en reprenant les surfaces communes. Le calendrier possède ses variables `--cal-*` dans `.calendar-app` ; sa pastille et sa carte de rappel restent compactes.
- Le panneau latéral RGA propose « Contacts rapides », replié par défaut : il appelle les numéros actifs enregistrés du vétérinaire, de la CNAAS et de la gendarmerie, ou ouvre Livrables > Contacts pour les gérer. Un numéro manquant ou invalide ne produit aucun lien d'appel. Lorsque la lecture n'est pas confirmée, les coordonnées locales sont signalées comme potentiellement périmées ; aucun numéro d'urgence n'est inventé.
- Les actions de l'estimation au ruban, du PDF KPI, de la SOP et de l'historique des cycles utilisent `.workspace-action`, avec une variante secondaire pour le rafraîchissement. Le réglage de durée de la sidebar utilise les styles `.sb-duration-*`, adaptés aux deux thèmes.
- Les icônes de certains sous-onglets sont des SVG décoratifs héritant de la couleur du texte ; les libellés restent visibles.
- La connexion (`.lbg`, `.lcard`, `.login-*`) présente une marque centrée au-dessus du formulaire : le « B » en thème sombre et le logo au taureau en thème clair. Le parcours guidé du Gérant (`.manager-flow-card`) et les dialogues de cycle ou de mot de passe reprennent les mêmes principes, avec des espacements adaptés à leur usage. Les boutons de thème du Gérant et de la sidebar indiquent le mode vers lequel ils basculent : « Clair » ou « Sombre ».

La feuille contient aussi des styles historiques et des couleurs en ligne : la cascade, les règles `body.light` et certains `!important` influencent le résultat. Avant de modifier un composant, vérifier ses styles effectifs dans les deux thèmes ; ne pas supposer que la dernière règle générale l'emporte. Préserver la distinction entre actions principales, secondaires et destructives ainsi que les messages d'erreur et d'attente.

### Contrôles de présentation

Vérifier sur téléphone et ordinateur les titres, champs, boutons, sous-onglets, panneaux ouverts, textes longs et états vides ou en erreur. Sur mobile, les tableaux peuvent défiler dans leur conteneur sans faire déborder toute la page ; garder les actions faciles à toucher et la navigation visible. Contrôler aussi les contrastes, le focus clavier, les libellés accessibles et les animations réduites : certaines transitions de la sidebar et des rappels respectent déjà `prefers-reduced-motion`, ce qui ne certifie pas tous les écrans.

Pour une revue visuelle, utiliser des données fictives et neutraliser les API ; ne jamais soumettre de formulaire dans les classeurs réels pour simuler une vue. Les contrôles locaux ne remplacent pas une validation sur téléphone réel ni un audit d'accessibilité. Après modification des ressources statiques, actualiser la version du cache dans `sw.js` et vérifier la mise à jour de l'application installée.

## Rôles et session

| Rôle | Navigation principale |
|---|---|
| Direction (`fondateur`) | Dashboard, Saisie, Livrables, Marché, Calendrier |
| Gérant (`gerant`) | Parcours guidé prioritaire, sans bouton d'accès aux invitations |
| RGA (`rga`) | Dashboard, Livrables, Calendrier |
| Commerciale (`commerciale` côté interface, `fallou` côté serveur) | Dashboard, Marché, Calendrier |

Ces onglets ne constituent pas une autorisation serveur. Les restrictions effectives sont dans les handlers, notamment `api/sheets.js` et `api/calendrier-handler.cjs` ; vérifier les SID, actions et plages pour chaque rôle. La Direction peut choisir une vue d'acteur sans changer l'identité de sa session.

À chaque connexion, la Direction, la RGA et la Commerciale arrivent sur le calendrier, même si un autre onglet était mémorisé. Le Gérant conserve son parcours guidé ; le changement volontaire d'onglet reste libre pendant la session.

`api/auth.js` renvoie un jeton de session signé, transmis aux API dans `X-Session-Token`. Le navigateur ne reçoit pas de jeton Google ; `api/token.js` renvoie `410`. Les mots de passe modifiés sont confirmés après relecture ; les sessions existantes ne sont pas révoquées. Le compteur d'échecs actuel n'empêche pas une connexion correcte : sa politique reste à définir dans l'audit.

`api/_security.js` centralise les origines autorisées. Une origine absente ne remplace jamais l'authentification. La configuration, les secrets et la procédure de diagnostic des notifications sont décrits dans le [runbook](NOTIFICATIONS_RUNBOOK.md). Ne jamais placer de secrets dans le dépôt, les journaux ou les tickets.

## Données, écriture et reprise

- `Config_Cycle` et `Config_App` sont relus depuis le classeur Direction. Des miroirs du Gérant peuvent servir de secours non confirmé. Une donnée absente, périmée ou en attente ne doit pas devenir un zéro confirmé.
- Les données terrain utilisent les actions spécialisées et les allocations serveur de `api/sheets.js` et `api/table-row-write.cjs`. Les identifiants stables et les relectures permettent certaines reprises ; ne pas choisir une ligne libre côté navigateur ni contourner les contrôles par une écriture générique.
- Les nouvelles réservations de lignes liées à un cycle conservent aussi son identité : une tentative avec un autre cycle est refusée sans effacer la réservation. Une ancienne réservation dépourvue de cette identité exige une vérification par la direction ; conserver la file et ne pas ressaisir automatiquement. Cette protection ne rajoute pas d'identité aux lignes déjà écrites dans Sheets et ne constitue pas une procédure complète de reprise.
- Les lectures Sheets doivent préserver les nombres non formatés et les dates lisibles quand le flux en dépend (`UNFORMATTED_VALUE` et `FORMATTED_STRING`). Dans les URL Sheets, encoder le nom d'onglet séparément de la plage.
- La file `boanr_offline_writes` conserve les écritures locales en attente et leurs identifiants stables jusqu'à confirmation. Les écritures d'un autre cycle restent en attente pour revue, sans être injectées dans le cycle courant. Une file illisible n'est pas une file vide : elle est conservée et les décisions dépendantes sont bloquées. Ne pas effacer le stockage pour supprimer une alerte : il peut contenir des saisies non transmises.
- Après résultat incertain pour une pesée ou un soin guidé, un marqueur peut bloquer la ressaisie ; il n'existe pas encore de procédure de levée dans l'interface. Si le marqueur ne peut pas être enregistré, conserver la page ouverte pour ne pas perdre ce signalement. La Direction doit vérifier les deux classeurs et l'opération avant toute reprise. Une ligne semblable ne prouve pas à elle seule qu'il s'agit de la même opération.
- Les modifications directes dans Sheets contournent les verrous de l'application. Les leases Redis peuvent expirer et les écritures entre feuilles ou classeurs ne sont pas des transactions atomiques. Ne pas présenter une copie partielle comme une confirmation globale.
- Les historiques `Ventes_Betes`, `Suivi_Marche` et `Suivi_Aliments` résident chez la Direction. Les historiques commerciaux protégés refusent les conflits et utilisent des actions dédiées ; les écritures directes ne remplacent pas leur rapprochement.
- `Ventes_Betes` utilise une identité `date#numéro` en colonne L ; le serveur contrôle cette identité avant ajout. Il refuse la lecture et l'ajout si L1:L3 contient une valeur autre que `BOAN_CYCLE_ID`. Ce contrôle ne prouve pas l'absence de formules ou d'un autre usage de la colonne : la compatibilité du classeur reste à vérifier avant déploiement. Les anciennes ventes sans identité comprises dans la période demandée sont signalées comme incertaines, sans attribution automatique. L'interface bloque alors les vues dépendantes.

  **Reprise provisoire, uniquement après validation par la direction :**
  1. Suspendre les saisies sur tous les appareils et conserver les files locales. Sauvegarder les classeurs et l'historique de leurs versions ; effectuer d'abord les vérifications et essais sur des copies isolées.
  2. Contrôler tout usage de la colonne L, y compris les formules et cellules masquées. Si la colonne est utilisée à une autre fin, arrêter : il faut une migration spécifique, non fournie ici. Ne pas déplacer ni écraser son contenu.
  3. Pour chaque vente non identifiée, rapprocher la ligne avec des preuves conservées par la direction et les archives de cycles. Ne pas déduire le numéro du seul identifiant de bête ou d'une date partagée. Si une identité ne peut pas être établie, laisser la ligne non attribuée et maintenir l'alerte.
  4. Sur la copie, renseigner uniquement les cellules L vides dont l'attribution est prouvée, au format `AAAA-MM-JJ#numéro`, puis vérifier qu'aucune donnée existante n'a changé. Un même couple date/ID dans plusieurs cycles reste bloquant, même après attribution : ne pas supprimer de vente pour contourner ce contrôle.
  5. Rapprocher les ventes, effectifs et montants de chaque cycle avec les justificatifs, puis tester les lectures et calculs des rôles concernés. Documenter les décisions et faire valider la procédure avant toute intervention sur le classeur réel. Les pesées, dépenses et données de santé ne sont pas couvertes par cette procédure.

## Cycles et trésorerie

La clôture exige une recette explicitement renseignée, y compris si elle est nulle. L'archive doit être confirmée avant le remplacement du cycle et le nettoyage des données opérationnelles. La transition conserve son identifiant et ses étapes de reprise : archive, configuration des deux classeurs, effacements, stock initial et `Config_App`. Ne pas supprimer `_cycleConfigPending` ou `_cycleTransitionPending` pour contourner un blocage. Une copie non confirmée demande une vérification, pas une nouvelle saisie aveugle. Avant une nouvelle transition, le serveur bloque si les cycles des classeurs sont différents ou illisibles, refuse une identité déjà active ou archivée et bloque si une archive est illisible ou sans numéro. Une ligne courte est également bloquante : elle peut être ancienne ou correspondre à une archive récente tronquée, dont le numéro n'est pas identifiable sans vérification. Une transition déjà enregistrée reprend avec son identifiant initial.

Pour une nouvelle clôture, le snapshot inclut les valeurs des plages opérationnelles qui doivent être effacées dans chaque classeur ainsi que les KPI concernés du Fondateur. Ces valeurs sont consultables dans le détail du cycle archivé ; les anciennes archives ne sont pas enrichies rétroactivement. Si la capture échoue ou si le snapshot dépasse 45 000 caractères, la transition bloque avant nettoyage. Cette archive stocke les valeurs lues, pas les formules ni la mise en forme ; elle ne remplace donc pas une sauvegarde complète des classeurs. Avant toute transition réelle, sauvegarder les deux classeurs et suspendre les saisies sur tous les appareils.

Avant de commencer une transition, une file d'écritures locale non vide, une opération financière en attente ou un rattachement financier en cours sur cet appareil bloque la clôture : synchroniser ou examiner les saisies sans les effacer. Ce contrôle ne voit que l'appareil courant ; il faut aussi vérifier les autres appareils. Une transition déjà engagée suit sa procédure de reprise et n'est pas annulée par ce contrôle.

Le cycle préparé et chaque nouvelle étape de reprise doivent pouvoir être enregistrés localement avant la suite des opérations. Si cet enregistrement échoue, la synchronisation s'arrête et signale l'erreur ; la dernière étape confirmée reste à vérifier et à reprendre. Une panne peut survenir après une écriture distante : ne pas effacer les marqueurs ni supposer que rien n'a été écrit.

Le formulaire d'un nouveau cycle demande à nouveau l'effectif, le poids d'entrée et le capital ; il ne recopie pas ces valeurs du cycle précédent. Un capital explicitement nul reste affiché comme tel. Il demande aussi une déclaration du solde disponible et des sept enveloppes : tous les montants doivent être renseignés en FCFA entiers, y compris les zéros, et le total des enveloppes ne peut dépasser le solde déclaré.

La déclaration est enregistrée avant la fin de la transition dans `Tresorerie_Ouvertures`, séparément des journaux existants. Direction et RGA peuvent la consulter ; seule la Direction peut l'enregistrer durant la transition correspondante. Une reprise avec le même identifiant et les mêmes montants ne crée pas de doublon ; une identité ou des montants incompatibles bloquent. Pour les nouvelles transitions, le serveur maintient le verrou tant que cette ouverture n'est pas confirmée ; une transition déjà engagée avec l'ancienne version conserve sa procédure de reprise.

Les montants déclarés constituent la base du budget du nouveau cycle : les sept enveloppes sont initialisées sans additionner les anciens mouvements, et la part du solde non affectée rejoint le pool commun. Ils ne constituent pas un solde bancaire vérifié. Les nouvelles dotations, dépenses et annulations sont inscrites dans `Tresorerie_Operations` avec l'identité du cycle ; les calculs et les contrôles serveur utilisent uniquement les mouvements de ce cycle et sa déclaration. Les soldes non dépensés restent soumis aux règles mensuelles de report existantes. Les journaux `Tresorerie`, `Tresorerie_Cycles` et `Epargne_Fondateur` sont conservés sans modification automatique ; l'épargne reste distincte. Un ancien client doit être actualisé avant de consulter ou d'écrire le budget d'un cycle doté de cette nouvelle ouverture. Les écritures fictives encore présentes dans les journaux antérieurs ne sont pas supprimées par ce mécanisme et demandent un inventaire et une validation avant nettoyage.

Avant le démarrage, le Fondateur doit confirmer avoir examiné les plages réinitialisées et les catégories conservées. Les journaux financiers et les autres historiques conservés peuvent encore contenir des données de test : cette confirmation ne les efface pas et ne vaut pas rapprochement des montants.

Les incidents non clos antérieurs peuvent rester visibles dans le nouveau cycle : leur conservation ne signifie pas qu'ils sont automatiquement classés comme réels ou fictifs. Les données de santé, pesées ou ventes sans identité de cycle et datées dans la période du nouveau cycle peuvent au contraire bloquer les calculs jusqu'à vérification ; il ne faut pas leur attribuer un cycle par supposition.

Le formulaire propose un inventaire facultatif en lecture seule : il compte les lignes non vides dans les plages affichées pour chaque classeur et signale chaque lecture non confirmée. Il ne classe pas les lignes comme fictives ou réelles et ne couvre pas les cellules hors des plages affichées, les formules à résultat vide, les appareils ni tous les onglets. Avant le nettoyage unique des tests, compléter cet inventaire sur les deux classeurs sauvegardés, examiner les lignes et faire valider séparément les plages exactes. Préserver les historiques `Suivi_Marche` et `Suivi_Aliments`, les comptes, contacts, paramètres, modèle SOP et cycles réels ; ne jamais supprimer des files locales ou des données ambiguës par supposition.

Avant une nouvelle transition, le serveur vérifie `Fiche_Quotidienne!A4:Z4` dans chaque classeur : une valeur présente, une lecture invalide ou un échec de lecture bloque le démarrage. Cette ligne est hors des plages d'archive et de nettoyage ; le contrôle ne la modifie pas. Si elle contient un en-tête ou une autre donnée à conserver, examiner et adapter la structure avant toute transition, sans effacement aveugle. Une formule dont le résultat est vide n'est pas détectée par cette lecture. Une transition déjà enregistrée conserve sa procédure de reprise et n'est pas soumise rétroactivement à ce contrôle.

La préparation de la grille d'archive transmet l'identifiant de transition actif. En phase d'archivage, la reprise conserve la liste des snapshots ; si celle-ci manque dans la configuration en attente, elle utilise uniquement la liste d'une transition locale portant le même identifiant. Sans snapshot valide, elle bloque au lieu de poursuivre le changement de cycle. Une interruption déjà survenue avec une ancienne version nécessite une vérification manuelle des archives et des deux classeurs.

Le récapitulatif de clôture utilise le même nombre de bêtes actives que le Dashboard, y compris zéro, et affiche « — » si le GMQ ne dispose pas d'un intervalle de pesée. Il ne présente plus la différence entre trésorerie et capital comme un bénéfice. Dans l'archive, le bénéfice estimé utilise la recette déclarée moins le capital et le coût alimentaire suivi ; les autres dépenses non saisies ne sont pas déduites.

`services/treasury-ledger.js` partage le calcul des enveloppes et journaux entre interface et serveur. Direction et RGA accèdent à Trésorerie ; dotations et consommés d'ouverture sont réservés à la Direction, les dépenses opérationnelles sont accessibles aux deux rôles et les épargnes restent réservées à la Direction. Les corrections passent par une annulation motivée, pas par l'effacement du journal.

L'écran de trésorerie adapte ses cartes, formulaires et sections aux petits écrans et aux thèmes clair et sombre. Le journal reste défilable horizontalement et accessible au clavier ; ces changements de présentation ne modifient pas les calculs financiers.

Le flux du cycle affiché au Dashboard et dans le rapport KPI correspond aux ventes encaissées moins les dépenses enregistrées et les consommés d'ouverture explicitement rattachés au cycle. Il exclut notamment les ventes à crédit et les épargnes ; ce n'est ni un solde bancaire ni un P&L. Une source non confirmée ou un mode de paiement inconnu rend le calcul indisponible. Une dépense non attribuée le jour de début, ou le jour de fin d'un cycle historique, rend le calcul concerné indisponible. Les autres dépenses restent filtrées par date. Le stockage de l'identifiant protège la reprise sur le même appareil, pas deux saisies distinctes du même paiement ni une perte du stockage local.

Pour une dépense du jour de début du cycle actif, la Direction peut, après examen des justificatifs, la rattacher à ce cycle ou confirmer qu'elle ne le concerne pas dans le journal du mois de la dépense. Ces décisions sont aussi proposées aux dates limites d'un cycle historique dans sa fiche. Le serveur exige une archive unique dont les dates et le numéro concordent avec son snapshot complet ; une archive ancienne sans snapshot ou incohérente reste bloquée pour vérification. Une exclusion ne rattache jamais la dépense à un autre cycle. Les décisions sont journalisées et peuvent être annulées ; une réponse perdue doit être reprise avec le même identifiant. Ne pas modifier le journal directement pour faire disparaître l'alerte.

## Stock, pesées et projections

Le plan alimentaire daté `feedPlanVersions` dans `Config_App` définit les quantités par aliment et par tête. La Direction le modifie dans **Saisie > Ratio** ; le Gérant consulte la ration du jour. Ripas, Maïs pilé, Koray et Ruminant sont configurables. Les valeurs de repli sont de 6 kg/tête/jour en M1 et 9 kg/tête/jour à partir de M2 ; le Ruminant vaut zéro par défaut. Ripas est un nom commercial dont la composition doit être confirmée auprès du fournisseur.

`_feedStockStatus()` déduit la consommation **planifiée**, non la quantité réellement distribuée ou refusée. Chaque aliment rationné doit disposer d'un stock initial, d'un arrivage ou d'un inventaire ; l'absence de ces sources rend son stock et la couverture globale indisponibles, elle n'est pas interprétée comme un stock nul. Les stocks initiaux du cycle sont réconciliés avec les arrivages du journal sans doublonner les lignes déjà présentes. L'inventaire physique réinitialise la référence ; les anciens relevés `INVENTAIRE_SOIR` sont appliqués après les repas. Le parcours actuel ne propose plus le relevé du soir, mais les relevés historiques et en attente restent pris en charge. La couverture est simulée par ingrédient, jusqu'à la première rupture, sur un horizon maximal de 365 jours. Dashboard et PDF utilisent `_dashboardStockSummary()` et `_dashboardStockCoverage()`.

La synthèse du Dashboard et du PDF affiche d'abord les jours complets à ration actuelle : stock restant divisé par la quantité quotidienne totale. Lorsque le plan change ensuite cette quantité, elle affiche séparément la prévision tenant compte des phases et versions programmées, limitée à 365 jours ; la couverture globale et les alertes continuent d'utiliser cette prévision.

Les pesées de `Pesees` et `Pesees_Suivi` sont fusionnées par animal et par date en conservant la provenance réelle, estimée ou inconnue. Le GMQ utilise les jours réellement écoulés. `services/weight-estimation.js` fournit l'estimation au ruban ; elle ne remplace pas une balance et n'est pas validée pour tous les animaux. Les études [Tebug et al.](https://doi.org/10.1080/09712119.2016.1262265) et [Wangchuk et al.](https://doi.org/10.1080/09712119.2017.1302876) ne certifient pas individuellement la formule dans les conditions de BOANR.

Le Dashboard, la sidebar et les rapports partagent le même effectif actif (`_feedActiveHeads()`). Le GMQ n'est affiché que si un intervalle du cycle possède des jours écoulés et un gain fini ; un GMQ mesuré à zéro reste distinct d'une donnée indisponible.

Les nouvelles pesées classiques et typées portent l'identité `date#numéro` en colonne J ; les lignes historiques ambiguës sont signalées lors de leur chargement. Les anciennes lignes classiques ne portent pas cette identité et les anciennes lignes typées n'ont que la date de début en I : ces champs ne permettent pas de distinguer deux cycles ayant le même début. La compatibilité des classeurs, les anciennes versions de l'application et la protection de tous les calculs et clôtures restent à vérifier avant tout déploiement.

Une ambiguïté détectée sur une pesée conserve une alerte locale, bloque les écrans de calcul et la clôture, et ne disparaît qu'après actualisation confirmée du cycle et des deux sources de pesées. Le bouton d'urgence Gérant reste accessible. En cas d'échec de sauvegarde locale de l'alerte, sa persistance au redémarrage n'est pas garantie.

Le serveur refuse les plages `Pesees!A4:I200` et `Pesees_Suivi!A4:I500` utilisées par l'ancienne interface et demande une actualisation ; cela n'empêche pas une ancienne version de présenter des données déjà en cache. Sa mise à jour et l'invalidation de ses caches restent à vérifier avant déploiement.

Les colonnes L dans `Sante_Mortalite` et H dans `Incidents` sont aussi utilisées pour l'identité complète du cycle. Avant toute écriture, le serveur vérifie la colonne entière, y compris les formules, et refuse une colonne déjà utilisée ; `BOAN_CYCLE_ID` en ligne 1 indique la colonne réservée. Les lectures anciennes sans identité sont refusées côté serveur, mais les caches d'anciennes applications peuvent encore être affichés. Les lignes historiques ambiguës bloquent les calculs concernés jusqu'à vérification ; les incidents ouverts antérieurs restent visibles par précaution. Il n'existe pas encore de procédure complète validée de rapprochement pour ces données.

La synchronisation valide le cache des mortalités indépendamment des erreurs de pesées ou d'incidents, mais seulement après confirmation du cycle et lecture fiable de la santé dans le classeur Fondateur. Si cette lecture échoue, son motif est affiché avant l'avertissement de cache : vérifier l'accès au classeur, la colonne L et les lignes historiques concernées avant de réessayer. Ne pas attribuer automatiquement une ligne ambiguë ni supprimer le cache pour contourner l'alerte.

La lecture préalable à l'ajout d'un soin ou d'un incident utilise respectivement `Sante_Mortalite!A5:L200` et `Incidents!A5:H200`, plages autorisées par le serveur. Pour deux cycles ayant le même jour de début, un incident ouvert attribué à un autre numéro peut rester visible par précaution : le numéro éditable ne prouve pas l'ordre des cycles.

Le passage au cycle suivant conserve désormais les historiques de pesées et de santé au lieu de demander leur effacement. Les tableaux ont des bornes de lignes : leur capacité, les copies entre classeurs non atomiques et les éventuelles modifications directes dans Sheets doivent être vérifiées avant déploiement.

**Rapprochement provisoire des pesées, sur copies isolées uniquement :**
1. Suspendre les saisies, conserver les files locales et sauvegarder les deux classeurs et leurs historiques de versions.
2. Examiner l'ensemble de la colonne J de `Pesees` et `Pesees_Suivi`, cellules masquées et formules comprises, dans chacun des deux classeurs. Si elle est déjà utilisée à une autre fin, arrêter : aucune migration de cette colonne n'est fournie.
3. Rapprocher chaque ligne ambiguë avec les justificatifs et archives conservés. Une date ou un identifiant d'animal ne suffit pas à départager deux cycles de même début. Laisser toute ligne non prouvée non attribuée et maintenir l'alerte.
4. Sur les copies, après validation de la direction, renseigner uniquement les cellules J vides dont l'identité est prouvée au format `AAAA-MM-JJ#numéro` et utiliser `BOAN_CYCLE_ID` en J1. Comparer les lignes et les identités entre les deux copies sans supprimer de données ; une correspondance visuelle n'établit pas à elle seule qu'il s'agit de la même opération.
5. Vérifier les pesées et GMQ de chaque cycle, les droits des rôles et les reprises après interruption avant toute intervention réelle. Cette procédure ne couvre ni les dépenses ni les données de santé.

Les projections finales KPI passent par `_kpiFinalProjection()` et `_kpiRevenueProjection()` ; elles dépendent des sources disponibles et d'hypothèses, et ne sont pas des ventes réalisées. Dashboard et Livrables exportent le même rapport avec `exportKpiPDF()`. Les recommandations commerciales se fondent sur des relevés confirmés, datés et comparables, et ne garantissent pas une décision de vente.

## Parcours Gérant et SOP

Le parcours guidé utilise la fenêtre de 18 h à 2 h Dakar et conserve les réponses localement avant synchronisation. Une fiche complète est finalisée automatiquement après confirmation de la synchronisation, sans clic supplémentaire ; une fiche incomplète, non synchronisée ou en conflit ne l'est pas. L'envoi final doit lui aussi être confirmé avant d'être présenté comme effectué. Les points et les données en attente restent provisoires. Les projections du questionnaire, les décisions de décès, les transitions de cycle et leurs reprises sont protégées côté serveur, mais les deux classeurs restent susceptibles d'être partiellement synchronisés.

Si une pesée ou un soin reste en attente sur le téléphone, la fiche ne peut pas être certifiée tant que les sources ne sont pas vérifiées. Le bouton « Réessayer » relance la file locale avant de relire les données ; conserver les données du téléphone et contacter la direction si l'envoi reste bloqué.

Les copies d'un soin ou d'une pesée sont envoyées successivement pour ne pas se disputer le verrou du cycle. En cas de conflit explicite sur ce verrou, une tentative automatique utilise le même identifiant de file ; les autres échecs restent visibles et ne sont pas considérés comme confirmés.

Pour un contrôle commun, le gérant choisit explicitement les bêtes et décrit ce qu'il a fait ; aucune bête n'est présélectionnée. L'enregistrement groupé nécessite une connexion et crée une trace distincte par bête. Il vérifie la confirmation du journal entre chaque bête et s'arrête si les données changent ou si un envoi est incertain. Une interruption pendant l'envoi conserve un marqueur local et bloque une nouvelle saisie du même contrôle jusqu'à vérification par la direction ; les bêtes restantes ne sont pas déclarées traitées.

Une réponse « Je n'ai pas vérifié » doit être corrigée avant de terminer : l'écran indique la question concernée et permet d'y revenir. Des réponses envoyées ne signifient pas que la fiche est terminée.
Si un contrôle non vérifié n'est plus dans les tâches, le gérant peut confier sa vérification à la direction. La réponse initiale reste conservée ; cette délégation ne prouve pas qu'un soin a été effectué. Les anciennes fiches terminées avec une vérification en attente sont présentées comme envoyées, sans modifier leur historique ni leurs points.

La Direction peut comparer les versions contradictoires présentes dans le journal partagé depuis « Réponses du gérant ». Le gérant peut transmettre les copies locales détectées avec « Envoyer les copies à la direction » ; elles restent aussi sur son téléphone. Le bloc « Copies à vérifier » n'apparaît plus sur le tableau de bord ; il reste accessible à la Direction dans Saisie > Fiche du jour > « Anciennes saisies ». La Direction peut y comparer les copies et enregistrer explicitement son choix. Le serveur vérifie le cycle et les deux versions sous verrou ; un choix contradictoire pour les mêmes versions est refusé, même si plusieurs copies ont le même identifiant d'événement. Si la version publiée change sans suivi confirmé, le conflit réapparaît et la Direction peut réexaminer les nouvelles versions.

Ce choix conserve les deux versions et ne modifie ni les fiches et projections publiées ni les points. Si la fiche publiée est retenue, le gérant peut vérifier la décision sur son téléphone : seule la copie exacte validée cesse de bloquer et n'est pas réenvoyée ; elle reste dans la file locale, y compris pour les contrôles de sécurité. Les autres conflits, une décision devenue obsolète ou une vérification indisponible restent bloquants.

Si la copie est retenue, la Direction vérifie les données et corrige manuellement les fiches et incidents concernés, puis confirme dans « Copies à vérifier ». Cette confirmation est une déclaration humaine : l'application ne vérifie pas les corrections elles-mêmes. Le gérant peut ensuite vérifier la décision sur son téléphone ; la copie exacte reste conservée.

Pour une fiche publiée terminée ou incertaine, le journal publié reste la référence pour les points de cette fiche, et aucune correction de fiches ou de points n'est automatique. Les projections de cette journée sont protégées contre une réécriture automatique après confirmation, y compris lors de la reprise d'un ancien envoi. Pour un brouillon publié, les réponses de la copie choisie sont préremplies ; le gérant les vérifie explicitement avant de continuer. Sa finalisation normale peut créer ou mettre à jour les fiches et attribuer les points habituels. Les deux versions originales restent conservées et les continuations sont reliées à la décision. Une seule copie alternative applicable peut être choisie pour ce brouillon, y compris pendant l'attente de confirmation ; les autres peuvent être examinées en gardant la fiche publiée. La Direction doit aussi vérifier les copies qui n'ont pas encore été envoyées.

Le serveur refuse tout nouvel événement pour une journée déjà terminée ou déclarée incertaine, sauf la reprise à l'identique d'un événement déjà enregistré. Après une décision concernant un brouillon, les saisies suivantes portent un lien avec la version précédente et la décision ; le serveur contrôle ce lien sous verrou avant de les accepter. Un autre brouillon local sans ce lien reste bloqué jusqu'à son examen et la décision explicite de la Direction ; les deux copies restent sur le téléphone. Les décisions ne sont pas utilisées tant qu'une écriture de quarantaine est en cours ou incertaine.

Lors de l'envoi du parcours, la lecture du cycle est retentée une fois en cas d'erreur réseau, HTTP 429 ou 5xx. Si elle échoue encore, aucune écriture du journal n'est effectuée et les réponses restent en attente. Le journal serveur indique uniquement le rôle du classeur, le type d'erreur et, lorsqu'il est disponible, le statut HTTP ; il ne contient ni identifiant de classeur ni réponse. Ce diagnostic ne détermine pas à lui seul la cause d'une erreur passée.

Un décès signalé suspend provisoirement l'animal des tâches et de la ration ; la RGA statue après synchronisation. Le contact d'urgence propose un appel ou WhatsApp, sans envoi automatique. Une file locale, une projection partielle ou une copie en quarantaine ne prouvent pas que la RGA a reçu une alerte. Les anciennes écritures d'un autre cycle sont conservées et peuvent être copiées en quarantaine sans être réinjectées automatiquement.

La checklist terrain et la SOP Véto sont distinctes. Les étapes SOP sont configurables et projetées depuis `Config_App` vers les classeurs via l'action protégée de projection ; les copies ne sont pas atomiques et les statuts issus de l'historique local ne sont pas certifiés. Les actes confirmés doivent rester associés à leur animal et à leur étape. Les contenus et échéances sanitaires sont indicatifs et doivent être validés par un vétérinaire. Les indications du protocole sont accessibles à la demande dans « Informations sur le protocole » ; les alertes opérationnelles restent visibles.

## Calendrier et rappels

Les règles de rôles, d'occurrences et de migration de la feuille `Calendrier` sont détaillées dans le [README](../README.md#calendrier). `api/calendrier-core.cjs` valide et développe les événements ; `api/calendrier-handler.cjs` applique les droits de session et la persistance ; `services/calendrier.js` gère les vues et formulaires ; `services/calendar-reminders.js` gère les rappels et leur actualisation.

Le Gérant ne reçoit pas ces rappels. Chaque occurrence est visible de son organisateur, de ses invités et des rôles sélectionnés pour les rappels ; le Gérant ne voit que ses invitations. Les rôles concernés sont distincts des invitations, et le filtrage des rappels utilise le rôle authentifié côté serveur. Les cartes internes nécessitent l'application ouverte. Après configuration, les notifications système facultatives fonctionnent également application fermée : `services/calendar-push.js` gère le consentement, `sw.js` l'affichage, et `api/calendar-push.cjs` les abonnements Redis et les envois. QStash appelle `api/calendar-push-job.js` toutes les quinze minutes ; le job vérifie la signature et relit les événements développés par le calendrier. Le service traite les fenêtres de 24 h à plus de 23 h 45 et de 1 h avant le début en UTC, correspondant à Dakar. Le titre de l'événement est transmis aux seuls abonnements concernés et peut apparaître sur l'écran verrouillé ; aucun lien n'est inclus. La déduplication et les reprises limitent les doublons sans garantir la livraison ou son unicité ; une réponse fournisseur incertaine peut provoquer un doublon. Voir le [runbook](NOTIFICATIONS_RUNBOOK.md#rappels-push-du-calendrier).

Le même planificateur tente un rappel quotidien distinct pour les abonnements du Gérant entre 18 h et 2 h Dakar, après vérification du cycle actif et du journal `Parcours_Gerant` : une fiche du jour synchronisée et terminée supprime le rappel. Le fournisseur peut le conserver jusqu'à 2 h pour un appareil hors ligne ; une nouvelle activation dans cette fenêtre peut aussi recevoir le rappel. Une fiche seulement locale reste invisible du serveur. Si l'état ne peut pas être vérifié, aucun rappel quotidien n'est envoyé et le job renvoie une erreur pour reprise ; les rappels du calendrier restent traités. À la connexion, les rôles Gérant, RGA et Commerciale peuvent activer les notifications ou reporter leur choix. L'API du calendrier conserve les droits du Gérant sur ses seules invitations, sans rappel d'événement, mais le parcours guidé ne propose plus de bouton pour les ouvrir.

## Assistant IA

L'assistant de la Direction transmet la question et un résumé des indicateurs disponibles à Claude via `api/ai.js`. L'interface signale cet envoi et invite à éviter les informations sensibles. Le résumé distingue sources confirmées, estimations et données indisponibles ; le suivi SOP est administratif et ne remplace pas un avis vétérinaire.

## Vérification et déploiement

Les commandes de test et la préparation d'un classeur de test isolé figurent dans le [README](../README.md#développement-et-tests). Les tests utilisent des services fictifs ; ne pas envoyer de données de test dans les classeurs réels ni appeler le cron de production sans autorisation.

Avant déploiement, vérifier les droits, variables d'environnement, migrations, données en attente et appareils concernés. Un push sur la branche de production peut déclencher Vercel : obtenir l'autorisation de déploiement avant de pousser. Vérifier séparément le déploiement et les services réels ; les simulations ne les certifient pas.
