

## Vérification Pesées / SOP (Octobre 2026)

### Parcours de clôture en cours de validation

- Décisions validées : le Fondateur peut confirmer un Go/No-Go incomplet ; la recette totale précédente est obligatoire, avec zéro accepté.
- Un zéro confirmé reste zéro dans l'archive, sans remplacement par la trésorerie. Les autres champs de bilan restent facultatifs.
- La préparation du nouveau cycle doit rester un brouillon isolé : modifier ses aliments/stocks ne change pas le cycle actif et ne déclenche aucune écriture Sheets.
- Stock initial du nouveau cycle : saisie à neuf après inventaire, sans reprise automatique des anciennes quantités.
- Test de non-régression : `node scripts/test-gmq-sop.cjs`. La validation complète du redémarrage puis des onglets Gérant se fait étape par étape en simulation.

### Fiche du Gérant — point de validation local

Alimentation, eau, enclos et incident commencent sans réponse ; chaque OUI/NON est obligatoire avant envoi. Contrôles simulés : champs incomplets bloqués sans écriture, envoi identique aux classeurs Gérant/Fondateur, confirmation avant doublon, annulation du doublon sans nouvel envoi.

L'interface guidée donne accès à la ration du jour, sans afficher le relevé de stock. Elle vérifie le programme du Fondateur à l'ouverture et régulièrement tant que la ration reste affichée ; si la vérification échoue, elle le signale et permet de réessayer. Un changement s'applique à partir de la date choisie par le Fondateur, au plus tôt le lendemain. À la fin de la fiche, une alerte météo apparaît en cas d'orage ou de forte pluie prévus entre 18 h et 18 h le lendemain. Les relevés du soir déjà enregistrés restent conservés et ne sont pas diminués à nouveau de la ration du jour. La fiche reste quotidienne le dimanche ; les soins demandés suivent uniquement le plan SOP Véto du Fondateur.

### Autres onglets Gérant — revue locale

- Aliments, formulaire historique Fondateur : quantité vide refusée ; zéro accepté pour un inventaire, pas pour un arrivage ; envois multi-aliments et date future vérifiés. Cet inventaire reste mesuré avant les repas du jour, contrairement aux anciens relevés du soir.
- Pesée : envoi et calcul du GMQ vérifiés dans le navigateur. Les nouvelles bornes de poids, date et animal actif sont couvertes par les tests automatisés.
- Santé / Incident : soin, décès confirmé avec exclusion de l'animal actif, création et clôture d'incident testés sur Sheets simulé. Le résultat Santé démarre sur « En cours » ; Décès exige un OUI/NON explicite. Pour G3, Annuler ne produit aucune écriture ; Confirmer enregistre l'incident et le KPI G3. L'écran demande d'appeler la Direction ; cette saisie ne déclenche pas de notification automatique.
- SOP : trois réponses OUI/NON obligatoires, NON accepté. Premier contrôle dès le début du cycle, puis 14 jours après chaque validation, distinct du calendrier des actes vétérinaires. La checklist confirmée ouvre le soin associé ; les transitions Santé/Pesée et l'échec d'envoi sont couverts par les tests automatisés.
- Bilan : effectif et stock à zéro acceptés ; nourriture, incidents et poids restent facultatifs. La semaine choisie est conservée dans le suivi ; un doublon annulé n'ajoute aucune ligne.
- Dashboard / Guide : rendu des vues et navigation des sept saisies sans erreur JavaScript ; cinq raccourcis du guide vérifiés. Panneau Aujourd'hui simulé : fiche, SOP, bilan, stock, pesée, incidents et décès cohérents avec les données. Le SOP est validé au plus une fois par jour ; pesée basée sur la date récente partagée et avertissement dans les 3 derniers jours ; stock nul connu distingué de l'absence de relevé. Vente exclue du calcul de mortalité. La Synthèse Stock affiche l’inventaire de référence, la consommation planifiée cumulée, le restant estimé et la ration prévue/jour par aliment, sans mouvement Sheets fictif. Dashboard et livrable Trésorerie partagent la règle KPI réel / simulation, avec les achats ponctuels exclus du burn rate récurrent. Scénarios sain/dégradé et textes de partage sans envoi réel.

Aliments hors ligne : les écritures Stock des deux classeurs et KPI sont conservées dans la file locale, signalées en attente, puis rejouées par `_flushOfflineWrites()` et retirées de la file avec Sheets simulé.

Ces contrôles sont locaux, sans écriture de production ni publication. Restent à vérifier : ergonomie sur de vrais smartphones et autorisations Sheets réelles. Les confirmations G3 et décès ont été déclenchées par le DOM, le viewport du navigateur intégré n'ayant pas permis de valider leur accessibilité tactile.

### Onglets Commerciale — revue locale

- Les six vues Marché (Prix foirail, Prix aliments, Vente, Simulateur, Recommandations, Fiche commerciale) et les restrictions de navigation du rôle ont été exercées sans erreur de rendu.
- Le Dashboard Commerciale masque la trésorerie et les dépenses/jour ; les indicateurs restent visibles pour le Fondateur.
- Prix foirail/aliment et vente refusent valeurs non positives ou dates futures. Les formulaires refusent aussi les prix incohérents, les ventes antérieures au cycle, les bêtes inactives et les champs acheteur/poids/prix manquants.
- Prix valides et vente positive vérifiés avec faux `appendRow`. La vente confirmée affiche son récapitulatif, ajoute `Ventes_Betes` et le KPI, retire la bête du troupeau et crée l'action CNAAS. Notification et persistance CNAAS ont été interceptées ; aucun message ni écrit Google réel.
- Les rapports mensuels foirail/aliments ont été générés vers un intercepteur local. Fiche commerciale sans contrôle d'édition ; simulateur recalculé avec synchronisation neutralisée.

### Onglets RGA — revue locale

- Les huit sous-onglets Livrables (KPI, Bêtes, Incidents, Ventes, Objectifs, Contacts, SOP Véto, Cycles) rendent sans erreur. Marché est refusé et Trésorerie revient au KPI, conformément aux onglets autorisés.
- Objectifs, contact vétérinaire et étape SOP modifiés avec synchronisations simulées ; les objectifs partent par mise à jour ciblée du classeur Fondateur, sans écriture du classeur Gérant.
- Tâche CNAAS testée : saisie de l'agent et de l'heure, statut `DONE`, alerte retirée du Dashboard.
- La confiance de projection ne peut plus être verte quand la marge calculée est négative ou nulle : déficit rouge, équilibre jaune, bénéfice positif évalué selon les autres critères.
- Toutes les écritures Sheets/API étaient interceptées ; aucun appel ni changement de production. Dashboard et flux CNAAS testés en simulation uniquement.

### Synchronisation entre téléphones

Le classeur Fondateur est la référence commune pour le cycle, les paramètres et les données confirmées. Un cache local ou un miroir ne doit pas écraser cette référence au chargement. Les copies miroir ne servent qu'en cas d'échec de lecture centrale, avec un statut partiel ; les saisies hors ligne restent signalées comme en attente.

L'application rafraîchit les données au retour au premier plan, sans interrompre une saisie. Elle ne dispose pas d'une synchronisation instantanée par WebSocket. Le test `node scripts/test-gmq-sop.cjs` couvre aussi la convergence de plusieurs caches et rôles, les zéros/effacements et la panne de la source centrale.

- Première pesée : poids d'entrée individuel (sinon poids de départ du cycle), depuis le début du cycle ou l'arrivée de l'animal si elle est ultérieure.
- Pesées suivantes : dernière pesée strictement antérieure du même animal dans le cycle courant. Gain en kg ; GMQ en kg/j, pondéré par les jours réels. La fréquence de rappel ne change pas la formule.
- Les identifiants SOP sont enregistrés dans Sheets : `Pesees` H:I et `Sante_Mortalite` J:K (`sopLabel`, `sopId`). Les colonnes métier existantes restent inchangées ; les anciennes lignes sans marqueurs restent lisibles.
- Une étape SOP n'est complète que lorsque toutes les bêtes actives sont traitées. Un soin en attente de confirmation Sheets ne valide pas l'étape.
- Test sans dépendance npm : `node scripts/test-gmq-sop.cjs`. Il vérifie aussi la syntaxe des scripts inline, les échecs d'écriture et la relecture depuis Sheets simulée.

Application web mobile de gestion d'élevage bovin pour la **Ferme BOAN** (Thiès, Sénégal).  
Pilotage à distance multi-rôles : direction, gérant terrain, RGA, commerciale.

**Production** → https://boan-app-9u5e.vercel.app  
**Stack** : Vanilla JS ES5 · Vercel Serverless · Google Sheets API v4  
**État** : mis à jour Septembre 2026 (branche `main`) — navigation par rôle, stock par aliment et historique des cycles

---

## Philosophie produit

BOAN est conçu pour être un outil simple, robuste et opérationnel sur terrain mobile à connectivité intermittente. La priorité est donnée à la fiabilité des saisies, à la cohérence multi-acteurs et à la traçabilité des protocoles de santé.

- **Fiabilité terrain** : le gérant saisit rapidement, même hors réseau, et les données sont ensuite synchronisées vers Google Sheets.
- **Rôles clairs** : chaque profil a des onglets et des actions adaptés à sa fonction.
- **Transparence des cycles** : un cycle est un périmètre de production complet, avec démarrage, suivi et clôture archivés.
- **Conformité SOP vétérinaire** : les actes santé et pesées SOP sont suivis par étape, étiquetés `sopLabel`, et réinitialisés proprement en cas de reset protocole.
- **Décisionnel** : le fondateur et le RGA disposent d’une vue livrable axée sur les résultats, alertes et objectifs opérationnels.

## Audit & ajustements récents

Ce commit aligne l’application sur la philosophie produit en corrigeant deux points clés :

1. **Cohérence SOP vétérinaire**
   - Les saisies SOP santé depuis l’onglet `Saisie` sont propagées avec un `sopLabel` explicite.
   - La validation d’une étape santé du protocole passe maintenant par la saisie Santé, pas par un mode protocole séparé.
   - Les entrées SOP sont associées de façon déterministe au bon événement SOP, même en présence de plusieurs étapes voisines.

2. **Reset cycle / fondateur**
   - `saveCycle()` est réservé au fondateur; il archive le cycle sortant, écrit `Config_Cycle` sur ses classeurs autorisés, vide les saisies de l'ancien cycle, initialise le stock et synchronise `Config_App` dans un ordre attendu.
   - La configuration `Config_Cycle` est synchronisée sur les classeurs Fondateur et Gérant; les autres rôles peuvent la lire depuis le classeur Fondateur, sans dépendre d'un onglet du classeur Commercial.
   - Si l'onglet `Config_Cycle` manque dans un classeur ciblé, le proxy Sheets le crée puis retente l'écriture; une erreur persistante précise désormais le classeur concerné.
   - Avant le nettoyage d'un nouveau cycle, les grilles `Fiche_Quotidienne` des classeurs Fondateur et Gérant sont étendues jusqu'à la ligne 9999. Avant l'archivage, la grille `Historique_Cycles` est vérifiée et étendue à la colonne AC requise pour le snapshot JSON, sans toucher aux lignes existantes.
   - La configuration locale reste conservée jusqu'à confirmation distante; la reprise mémorise les étapes `config` → `clear` → `stock` → `configApp` et ne répète pas les étapes déjà confirmées.
   - Le formulaire de démarrage reste visible pendant la synchronisation; en cas d'échec, le message Sheets et un bouton de reprise apparaissent sans relancer l'archivage ni le nettoyage.
   - Les saisies opérationnelles sont bloquées tant que la synchronisation du nouveau cycle reste en attente, pour éviter qu'une reprise de nettoyage n'efface de nouvelles entrées.
   - Les classeurs visés respectent les permissions du rôle; le RGA lit `Config_Cycle` dans le classeur Fondateur.
   - Le flag `sopResetAt` est persisté pour que le reset soit visible par tous les acteurs.
   - Les dates `_last*` sont vidées proprement pour éviter que des marqueurs de cycle précédent polluent la nouvelle phase.

3. **Cohérence Google Sheets**
   - Les plages et colonnes de `Pesees`, `Stock_Nourriture` et `Historique_Cycles` correspondent aux valeurs réellement écrites; le script de formatage respecte les lignes d'en-tête et de données.
   - `Config_App` sérialise ses remplacements pour éviter qu'un effacement ancien arrive après une écriture plus récente.
   - `appendRow()` recherche la première ligne vide réelle et signale une table pleine au lieu d'écraser sa dernière ligne.

---

## Rôles et accès

| Rôle | Identifiant | Onglets | Description |
|---|---|---|---|
| Fondateur / Direction | `fondateur` | Dashboard · Saisie · Livrables · Marché · Rapports · Calendrier | Lecture/écriture total, configuration, clôture cycle |
| Gérant terrain | `gerant` | Dashboard · Saisie · Guide | Saisies quotidiennes terrain |
| RGA | `rga` | Dashboard · Livrables · Calendrier | Analyse, contrôle, recommandations |
| Commerciale | `commerciale` | Dashboard · Marché · Calendrier | Veille prix foirail et aliments, **saisie des ventes de bêtes** |

## Calendrier

L’onglet Calendrier est disponible à la Direction, à la RGA et à la Commerciale, mais pas au Gérant. L’API `/api/calendrier` refuse aussi toute requête du rôle Gérant, d’après la session signée; le rôle affiché dans l’interface ne donne jamais de droits. Les rôles autorisés peuvent lire et créer; la Direction gère tous les événements; RGA et Commerciale peuvent modifier, annuler et supprimer uniquement ceux de leur rôle (`fallou` côté serveur).

Les événements et exceptions sont stockés dans l’unique feuille dédiée `Calendrier` du classeur Fondateur. La feuille doit être préparée avant la première utilisation; le script de préparation crée uniquement cet onglet et son en-tête, et refuse d’écraser un en-tête différent. Les dates et heures sont des chaînes en heure de Dakar (`Africa/Dakar`), écrites avec `RAW`; les répétitions hebdomadaires gardent le même jour et la même heure toute l’année. Les séries et exceptions utilisent des identifiants stables, une version optimiste et un verrou Redis partagé. Les écritures refusent une version périmée; si l’état d’une écriture Sheets est indéterminé, Redis conserve un verrou sans expiration. La Direction vérifie alors les identifiants concernés dans la feuille avant d’utiliser l’action de déblocage; aucun rejeu aveugle n’est effectué. Les modifications manuelles directes dans Sheets ne prennent pas le verrou.

Les suppressions d’une série sont envoyées en une seule mise à jour Sheets, parent et exceptions compris. Une exception orpheline n’est jamais affichée. Les modifications d’occurrences, annulations, suppressions et déplacements sont conservés comme exceptions rattachées à l’identifiant de série et à la date d’origine.

**Préparation d’essai, sans production :** fournir un classeur de test distinct, les identifiants de service autorisés sur ce classeur, et une instance Upstash distincte. La commande exige un identifiant explicite de classeur de test et une confirmation explicite, et refuse les classeurs indiqués par `SID_FONDATEUR`/`SID_GERANT` :

```powershell
$env:CALENDAR_TEST_SPREADSHEET_ID = "ID_DU_CLASSEUR_DE_TEST"
$env:CALENDAR_PRODUCTION_SPREADSHEET_ID = "ID_DU_CLASSEUR_FONDATEUR_PROD"
$env:CALENDAR_TEST_CONFIRM = "CREATE_OR_CHECK_TEST_SHEET"
node scripts/prepare-calendar-test.cjs
```

**Préparation du classeur Fondateur :** exécuter une seule fois dans un environnement sécurisé où les variables `SID_FONDATEUR`, `SA_PRIVATE_KEY` et `SA_CLIENT_EMAIL` sont déjà configurées. La confirmation explicite protège cette écriture; aucun secret ne doit être ajouté au dépôt :

```powershell
$env:CALENDAR_FOUNDER_CONFIRM = "CREATE_OR_CHECK_FOUNDER_CALENDAR_SHEET"
node scripts/prepare-calendar-founder.cjs
```

Le déploiement d’essai doit activer `CALENDAR_TEST_MODE=1`, pointer `SID_FONDATEUR` vers ce classeur, renseigner `CALENDAR_PRODUCTION_SPREADSHEET_ID` avec l’identifiant de production, et fournir `CALENDAR_TEST_REDIS_URL`/`CALENDAR_TEST_REDIS_TOKEN` différents des identifiants Redis de production. En mode test, l’API refuse de fonctionner si ces destinations ne sont pas explicitement isolées. Les tests automatisés utilisent des faux Redis/Sheets en mémoire, sans accès externe :

```powershell
node scripts/test-calendar.cjs
```

---

## Statut notifications (Juillet 2026)

### Livré
- Notification immédiate serveur à la vente (`/api/notify-immediate`) avec fallback simulation si SendGrid non configuré.
- Pipeline CNAAS en UI: tâche post-vente, bannière RGA, actions `Appeler` + `Fait`.
- Cron sécurisé (`/api/cron`) planifié par Vercel (`vercel.json`) pour relances CNAAS >= 24h.
- Helpers mutualisés SendGrid (`/api/_notify.js`) avec destinataires consolidés (`SENDGRID_TO_*`, `NOTIFY_TO`).

### Restant (roadmap)
- Bloc sinistres avancé (décès/vol): timeline complète, relances J+7/J+14, `LIVE.sinistres`, `LIVE.notifLog`.
- Endpoint générique `/api/notify.js` (le projet utilise aujourd'hui `notify-immediate` + `cron`).
- Workflow GitHub Actions optionnel (non requis si Vercel Cron conservé).
- Finalisation opérationnelle des prérequis métier/infra (contrat CNAAS, checklist terrain, variables prod).

---

## Simplification UI par rôle

### Gérant terrain
- Interface réduite aux tâches essentielles : fiche du jour, santé, pesée, incident, stock, bilan.
- Pas d'accès direct à l'éditeur de protocole SOP (`SOP Véto`) ni aux objectifs financiers.
- Alertes claires : fiche manquante, pesée en retard, décès/incident critique.
- Les champs avancés restent cachés derrière une section "Options avancées".
- Les actions liées CNAAS/vol sont traitées comme des incidents spécifiques et ne génèrent pas de nouveaux onglets.

### Fondateur / Direction
- UI centrée sur les décisions de cycle : état du cycle, conformité SOP, cash-flow, risque de mortalité, statut CNAAS.
- Formulaires dédiés réduits à la configuration et aux validations : cycle, protocole SOP, clôture.
- Pas de saisies quotidiennes de terrain : le fondateur vérifie, confirme, et déclenche des actions si nécessaire.
- Alertes pressantes remontent en priorité : décès non confirmé, expert CNAAS absent, vente en retard, fin de contrat CNAAS.

### RGA
- Interface orientée contrôle qualité : validation des données saisies par le gérant, visualisation des écarts et anomalies.
- Pas de saisie de marché ni de vente : focus sur SOP, santé, incidents, conformité des pesées.
- Accès direct à une liste de vérification "actions à revoir" : fiches manquantes, pesées sans date, incidents sans clôture.
- Consolidation des alertes de terrain en un flux simple à parcourir plutôt qu'une page de KPI exhaustive.

### Commerciale
- UI limitée aux indicateurs marché et ventes : prix foirail, prix aliments, prévisions de recettes, saisie de vente de bêtes.
- Aucun formulaire technique de santé ou de SOP : ces sujets restent hors périmètre commercial.
- Notification claire lorsque la fin de cycle ou la vente est prioritaire.
- Le bouton principal est une action commerciale : `Nouvelle vente` ou `Suivi prix`.

---

## Fonctionnalités

### Saisies et contrôles terrain (gérant / fondateur)
- **Fiche journalière** — nb bêtes, alimentation, eau, état enclos, alertes si nourris=NON ou eau=NON
- **Contrôle SOP tous les 14 jours** — désinfection, vérification du stock et de la santé ; premier contrôle dès le début du cycle, puis 14 jours après validation. Il s’ajoute à la fiche lorsqu’il est dû et reste dû jusqu’à validation.
- **Mouvements de stock** — arrivages et correction d’inventaire à la quantité réellement pesée; la correction remplace le solde estimé de l’aliment, sans être comptée comme un nouvel arrivage
- **Plan alimentaire** — M1 : 4 kg Ripas + 2 kg Maïs pilé/tête/jour; M2 et suivants : 3 kg de chaque (Ripas, Maïs pilé, Koray). Le Ruminant est donné l’après-midi selon la quantité configurée par tête et par jour (0 par défaut).
- **Consommation planifiée** — prépare les quantités du jour selon la phase et les bêtes actives; les ajouts et consommations manuels restent disponibles.
- **Calcul du stock** — simulation quotidienne de chaque ingrédient; la ration planifiée du jour est déduite du solde affiché et la couverture de rupture se calcule à partir du lendemain. Elle s’arrête quand un aliment requis manque, sans compenser par les stocks d’autres aliments.
- **Pesées** — poids individuel par bête, gains recalculés entre les poids datés (avec poids d’entrée individuel pour la première pesée), GMQ pondéré par le nombre réel de jours entre les pesées et alerte doublon
- **Santé / Mortalité** — symptômes, traitement, coût, issue (décès → filtre automatique des bêtes décédées)
- **Incidents** — signalement avec gravité, action corrective, clôture
- **Bilan hebdo** — pré-rempli GMQ moyen + nb pesées, envoi vendredi avant 20h

### Tableau de bord (tous rôles)
- **4 KPI cards** — bêtes actives, GMQ live (intervalles réels, badge vert/orange/rouge), semaines de stock, trésorerie
- **Score santé troupeau** — GMQ (50pts) + Stock (30pts) + Bêtes (20pts) − malus incidents ouverts
- **Alertes intelligentes** — fiche manquante, stock critique, pesée en retard, GMQ chute 2 sem., incidents ouverts, bilan retard, fin cycle ≤2 sem., météo ≥38°C
- **Sparklines** — tendance 7 points par indicateur
- **Météo Thiès** — température, pluie, vent temps réel (Open-Meteo) + prévisions 7 jours
- **Guide gérant interactif** — modal "Quoi faire et quand" avec état dynamique des tâches (gérant uniquement)
- **Rapport WhatsApp** — synthèse journalière partageable
- **Analyse IA** — Claude Sonnet (fondateur uniquement)

### Livrables (fondateur / RGA)
- **Trésorerie** *(Direction et RGA)* — budgets mensuels, dépenses réelles et pool commun ; les budgets/épargnes restent réservés à la Direction
- **KPI** — barres GMQ / stock / bêtes / poids / projection CA vs objectifs configurables
- **Bêtes** — courbes de croissance individuelle, IC (indice consommation), GMQ prédictif (régression linéaire), seuil rentabilité/bête
- **Incidents** — liste avec gravité, statut, clôture
  - **N° contrat CNAAS** : saisie disponible dès l'initialisation du cycle (modal init step 2) et dans Go/No-Go. Active la validation automatique du critère CNAAS dans le Go/No-Go.
- **Objectifs configurables** (fondateur + RGA) :
  - Zootechniques : GMQ cible/alerte, poids cible, poids vente min, taux mortalité max
  - Financiers : coût revient max, marge min/bête, plancher tréso
  - **Marché & Ration** : prix aliment mid-cycle, prix vente visé et badge de date de modification; le plan d'alimentation reste défini par le cycle
  - **Protocole SOP vétérinaire** *(dans onglet Livrables > SOP Véto)* : éditeur complet ajout/modification/suppression étapes J+N, types santé/pesée, réinitialisation standard. Persisté via `saveObjectifs()` (synchronisation automatique vers Sheets incluse).
  - **Réinitialisation SOP** : bouton Reset protocole — `_sopResetAt` enregistre la date du reset et filtre automatiquement les validations antérieures (actes effectués avant le reset ne comptent plus). Auto-sync de la feuille SOP_Protocol à l'ouverture du tab.
- **SOP Véto** — calendrier timeline des actes J+N calculés depuis `CYCLE.dateDebut` :
  - Statuts : ✅ réalisé / ⚠️ en retard / 🔔 dans 3j / 📅 planifié
  - Tolérance **±3 jours** (comptent dans la conformité) ; seuil 4–21j = orange "hors délai"
  - Actes Santé : formulaire inline bête par bête ou "🐄 Toutes les bêtes restantes" en 1 clic
  - Suivi **par bête** : badge 🔄 X/N traitées (partiel) / ✅ N/N traitées (complet) — une bête traitée ne valide plus TOUTES les bêtes
  - Champ `sopLabel` sur chaque entrée SOP → isole les étapes proches (ex: Vitamine J+1 vs Déparasitage J+7 ne se valident plus mutuellement)
  - Pesée SOP → formulaire pesée avec bannière contextuelle J+N
  - Éditeur du protocole (onglet SOP Véto) : ajout/modif/suppression étapes, persisté dans `Config_App` — Fondateur (écriture complète) et RGA (mise à jour des seules clés d'objectifs autorisées)
- **Cycles** — le cycle actif est toujours visible dans Livrables > Cycles ; les cycles clôturés apparaissent en accordéon (tap pour déplier) depuis `Historique_Cycles`. Archive A:AB de 28 indicateurs + AC snapshot JSON complet de la configuration et des données de clôture. Le démarrage du cycle suivant attend la confirmation d’archive; les retries sont idempotents. Backup localStorage (`_cycleToArchive`) protège contre perte réseau.
- **Bilan de cycle** — le gain des nouveaux cycles additionne les écarts individuels entre poids d’entrée et dernière pesée ou poids de vente, uniquement lorsque les sources sont confirmées et tous les poids disponibles. Les gains historiques restent des estimations identifiées. Les mouvements datés retrouvés sont affichés séparément des estimations archivées ; les consommés d’ouverture des mois concernés restent non affectés, car leur date réelle est inconnue.
- **Formulaire de clôture** (`pageClotureCycle`) — 3 blocs avant reset : 💰 Vente (recette + prix moyen/bête), 🐄 Approvisionnement (région, BCS, contexte Tabaski), 🩺 Santé (pathologies, vaccins). Tous optionnels.
- **Numéro de cycle** — `CYCLE.numCycle` éditable par le fondateur (modal init + onglet Objectifs) ; IDs bêtes préfixés `Cx-NNN` ; affiché sur le dashboard hero card

### Marché (fondateur / RGA / Commerciale)
- **Prix foirail** — hero card prix max/min + tendance + vs objectif + courbe historique 10 derniers relevés
- **Prix aliments** — suivi canonique Fondateur par type : Maïs pilé, Ripas et Koray + historique + rapport pondéré selon le mois du cycle
- **Simulateur** — seuil de rentabilité, projection bénéfice/bête, badge vs seuil marché
- **Recommandations** — signal achat/vente basé saisonnalité, cartes par bête triées urgence, projection date atteinte poids cible

### Persistance et mode offline
- **Double couche** : localStorage (cache immédiat) + Google Sheets (source de vérité)
- **Seed au démarrage** : `MOCK.betes` et `MOCK.treso` seedés depuis le cache localStorage avant la sync Sheets — zéro flash au chargement
- **Queue offline durable** : les écritures de journaux sont conservées localement avant envoi; les écritures incertaines sont vérifiées à la reprise pour éviter les doublons, puis rejouées à la reconnexion. Le badge indique les saisies encore en attente.
- **Historique cycles** : archivage snapshot automatique (nb bêtes, GMQ, marge, poids, dates) avant chaque clôture de cycle

### Règles de maintenance

- `r()` reconstruit la SPA. Les vues sont isolées par `_renderTabSafely()` afin qu’une erreur d’un onglet ne fasse pas tomber toute l’application.
- Rapports ne doit pas charger Marché pendant son rendu. `chTab()` ferme `_rapportOpen` et réinitialise `_rapportData`.
- `Historique_Cycles` doit être confirmé avant le nettoyage du cycle précédent.
- `localStorage` est un cache, pas une confirmation de persistance : toute écriture Sheets doit retourner `ok:true`.
- Les seuls classeurs utilisés sont Fondateur et Gérant. `Config_Cycle`, `Config_App`, `Suivi_Marche`, `Suivi_Aliments` et `Ventes_Betes` ont pour source le Fondateur ; les ventes et prix d'aliments y sont également ajoutés. Une source illisible bloque la confirmation ; le Gérant ne reçoit que date/ID des ventes. Le nettoyage de cycle conserve les ventes. Les anciennes données du classeur Commercial ne sont pas importées.
- Les journaux terrain en miroir sont fusionnés entre les classeurs accessibles avec déduplication des copies; l’auto-refresh recharge aussi les prix toutes les cinq minutes.

### Guides imprimables
- **Onglet Guide** conservé uniquement pour le Gérant — contenu opérationnel calibré pour le terrain
- **4 guides HTML imprimables** dans `/guides/` — exportables en PDF depuis le navigateur :
  - `guides/fondateur.html` — checklist cycle, pilotage hebdo, décision vente, limites du modèle
  - `guides/gerant.html` — rythme quotidien, urgences, contacts à remplir (plastifiable)
  - `guides/rga.html` — contrôle hebdo/mensuel, lexique économique, escalade
  - `guides/commerciale.html` — cadence relevés, lire un prix foirail, signaux vente

---

## Structure du projet

```
Boan-app/
├── index.html              SPA complète (HTML + CSS + JS inline, ~9 600 lignes)
├── vercel.json             Rewrites SPA (exclut /api/ et /manifest.json)
├── manifest.json           Web App Manifest (PWA — icône, nom, display:standalone)
├── sw.js                   Service Worker (cache offline)
├── README.md               Ce fichier
│
├── api/
│   ├── auth.js             Login multi-rôle + SID multi-sheet par rôle
│   ├── token.js            Service Account → Google OAuth2 access token
│   ├── sheets.js           Proxy lecture/écriture Google Sheets
│   ├── change-password.js  Modification credentials (fondateur)
│   ├── ai.js               Proxy Anthropic Claude
│   ├── notify-immediate.js Notification immédiate (vente -> alerte CNAAS)
│   ├── cron.js             Cron sécurisé (rappels CNAAS)
│   └── _notify.js          Helpers email SendGrid
│
├── guides/
│   ├── fondateur.html      Guide PDF imprimable — Direction
│   ├── gerant.html         Guide PDF imprimable — Gérant terrain
│   ├── rga.html            Guide PDF imprimable — RGA
│   └── commerciale.html    Guide PDF imprimable — Commerciale
│
├── docs/
│   ├── BOAN_APP_DOCUMENTATION.md   Documentation complete produit/fonctionnelle
│   ├── DOCUMENTATION_TECHNIQUE.md   Architecture et référence développeur
│   ├── AI_RESUMPTION_PROMPT.md      Prompt de reprise IA (contexte session)
│   ├── NOTIFICATIONS_ROADMAP.md     Roadmap notifications CNAAS + vétérinaire
│   ├── NOTIFICATIONS_RUNBOOK.md     Runbook validation + hardening notifications
│   └── VERCEL_ENV_CHECK_3MIN.md     Checklist express des variables Vercel
│
└── scripts/
    └── boan_sheets_format.gs        Script Google Apps Script (mise en forme Sheets)
```

---

## Google Sheets requis

| Onglet | Spreadsheet | Description |
|---|---|---|
| `Config_Cycle` A1:S1 | Fondateur | dateDebut, nbBetes, poidsDepart, race, ration, capital, objectifPrix, budgetSante, vétérinaire, foirail, commission, contactUrgence, peseeFreq, betes(JSON), stockLines(JSON), dureeMois, simCharges(JSON), prixAlim, **numCycle** |
| `Config_App` A:B | Fondateur | Clé-valeur : objectifs, prix, **feedPlanVersion**, protocole SOP, dates de cycle, **numCnaas**, **numCycle** |
| `Historique_Cycles` A:AC | Fondateur | A:AB : synthèse de clôture (28 colonnes); AC : snapshot JSON complet de `CYCLE` et des données de clôture |
| `Fiche_Quotidienne` A5:G9999 (en-tête A4:G4) | Gérant + Fondateur | Date, nombre de bêtes, nourris, eau, enclos, incident, indication vers le registre Incidents |
| `SOP_Check` A:D | Gérant + Fondateur | Contrôle SOP : désinfection, stock, santé, tous les 14 jours |
| `Pesees` A:I | Gérant + Fondateur | Date, ID, race, poids actuel, poids précédent, gain (kg), statut, sopLabel, sopId |
| `Stock_Nourriture` A:G | Gérant + Fondateur | Date, aliment, quantité (kg), ration troupeau/jour, semaines, alerte, type de mouvement (`INVENTAIRE` pour une correction) |
| `Incidents` | Gérant + Fondateur | Signalements incidents |
| `Sante_Mortalite` A:K | Gérant + Fondateur | Soins + décès (col G = OUI), BCS, muqueuse, sopLabel (J), sopId (K) |
| `Hebdomadaire` A:H | Gérant + Fondateur | Bilans hebdomadaires |
| `KPI_Mensuels` A:K | Fondateur | Journal KPI; stock (D), poids (G), trésorerie réelle (H), alertes (I) |
| `KPI_Hebdo` A:J | Fondateur | Semaine, effectif, stock (semaines), incidents, nourris et alerte |
| `Ventes_Betes` A:K | Fondateur | Lecture Fondateur/Commerciale/RGA; date/ID uniquement pour Gérant |
| `Suivi_Marche` A:E | Saisie commerciale; source Fondateur | Prix foirail (Date, Foirail, Bas, Moy, Haut), lus par Fondateur/Commerciale/RGA |
| `Suivi_Aliments` A:C | Fondateur | Prix par type, lecture Fondateur/Commerciale/RGA |

---

## Configuration Vercel

Variables d'environnement → Settings → Environment Variables :

```
PWD_FONDATEUR     Mot de passe fondateur
PWD_GERANT        Mot de passe gérant
PWD_RGA           Mot de passe RGA
PWD_FALLOU        Mot de passe commerciale

SID_FONDATEUR     ID Google Spreadsheet fondateur
SID_GERANT        ID Google Spreadsheet gérant

SA_PRIVATE_KEY    Clé privée RSA Service Account (\n pour les sauts de ligne)
SA_CLIENT_EMAIL   Email du Service Account Google

SESSION_SECRET    Secret HMAC session (>= 32 caractères aléatoires)
UPSTASH_REDIS_REST_URL   URL REST Upstash Redis — verrou atomique des journaux financiers
UPSTASH_REDIS_REST_TOKEN Jeton REST Upstash Redis — requis avec l’URL ci-dessus
KV_REST_API_URL, KV_REST_API_TOKEN Alternative fournie automatiquement par Upstash via Vercel Marketplace
ALLOWED_ORIGINS   Optionnel: liste CSV d'origines additionnelles autorisées (ex: https://boan.example.com,https://staging.example.com)
ANTHROPIC_API_KEY Clé Anthropic (optionnel — IA fondateur)

CRON_SECRET         Secret de protection de /api/cron (>= 32 caractères aléatoires)
SENDGRID_API_KEY    Clé API SendGrid (optionnel en simulation)
SENDGRID_FROM_EMAIL Expéditeur vérifié SendGrid (Single Sender ou domaine)
SENDGRID_TO_FONDATEUR Email destinataire fondateur (ou liste CSV)
SENDGRID_TO_RGA       Email destinataire RGA (ou liste CSV)
NOTIFY_TO             Optionnel: liste CSV additionnelle de destinataires

# Optionnel: alias destinataires global
SENDGRID_TO         Optionnel: liste CSV de destinataires
```

Les écritures de trésorerie et d’épargne échouent volontairement si le verrou Upstash n’est pas configuré ou indisponible; elles ne passent jamais en mode non verrouillé.

---

## Déploiement

```powershell
git clone https://github.com/diopcmd/Boan-app.git
cd Boan-app

# Après toute modification
git add index.html
git commit -m "type: description"
git push origin main
# Vercel déploie automatiquement en 30-60 secondes
```

---

## Historique des commits récents

| Commit | Description |
|---|---|
| `e1aa293` | optim: -1 readSheet Sante Vague2, TTL cache 5 min loadPrix/loadAlimPrix, flag _configAppTabOk skip addSheet |
| `9766040` | fix: saveObjectifs sync SOP sheet automatique + champ CNAAS dans modal init cycle |
| `ff578e2` | fix: SOP reset — _sopResetAt filtre les validations antérieures au reset |
| `61fc2c0` | fix: sopLabel sur entrées SOP — Vitamine ADE et Déparasitage ne se valident plus mutuellement |
| `f95b166` | fix: variables persistantes à l'init cycle — gonogo, simCharges, _mktUpdated, S._sop*, LIVE._histCycles |
| `c357a07` | fix: numCycle input sans r() (clavier stable) + suppression carte SOP dans Objectifs |
| `d44e161` | fix: lire Historique_Cycles A:O (colonne numCycle ajoutée) |
| `6fb1b19` | feat: numCycle manuel — init modal, dashboard, IDs bêtes, archivage, Config_App/Cycle |
| `32c081e` | feat: SOP per-bête — badge 🔄 X/N, Toutes les bêtes restantes, _sopInlineSave(idx, tous) |
| `8599ed6` | feat: SOP veto inline form + seuil 21j + compteur double |
| `2d7eebe` | fix: cohérence GMQ — toutes les formules inline unifiées vers MOCK.gmq (source canonique) |
| `7acd693` | fix: SOP véto validation — 3 niveaux selon délai (OK / avertissement 8-14j / bloqué >14j) |
| `85d7e9f` | fix: cohérence dashboard KPI vs sidebar — tréso seuil dynamique, score santé gmqCible, cycle N° |
| `75f1f1e` | feat: guide retour dashboard, fix C003 deceased cycle, SOP véto valider gérant, formules PDF |
| `176d369` | docs: mise à jour avril 2026 — commit dd5c3c7, 7436 lignes |
| `2100d30` | fix: Ventes_Betes lu depuis sidFondateur (fallback SID.commerciale) + wipe cycle efface sold_debut + _depReal corrigé (inclut revenus ventes) |
| `4b41bad` | feat: vente bêtes — formulaire Dashboard, Ventes_Betes Sheets, LIVE.ventes/sold, sub=ventes Livrables |
| `dd5c3c7` | fix: MOCK.betes seed depuis localStorage au démarrage + guides MAJ |
| `14468d4` | feat: onglet Guide par rôle + 4 guides HTML imprimables en PDF |
| `7db6560` | feat: Objectifs — card Marché & Ration (prixAlim + objectifPrix + mix ration lié + badge date) |
| `5a0ca03` | feat: Historique_Cycles — snapshot avant reset + vue fondateur/rga |
| `c737d6c` | audit: 14 recommandations experts — sécurité, SOP, BCS, GMQ adaptatif, alertes prix |

---

## Documentation

| Fichier | Contenu |
|---|---|
| [DOCUMENTATION_TECHNIQUE.md](DOCUMENTATION_TECHNIQUE.md) | Architecture détaillée, patterns de code, référence API |
| [AI_RESUMPTION_PROMPT.md](AI_RESUMPTION_PROMPT.md) | Prompt de reprise pour continuer avec une IA |
| [guides/fondateur.html](guides/fondateur.html) | Guide opérationnel PDF — Direction |
| [guides/gerant.html](guides/gerant.html) | Guide opérationnel PDF — Gérant terrain |
| [guides/rga.html](guides/rga.html) | Guide opérationnel PDF — RGA |
| [guides/commerciale.html](guides/commerciale.html) | Guide opérationnel PDF — Commerciale |
