# Prompt de reprise — Projet BOANR
> Colle ce prompt au début d'une nouvelle conversation avec n'importe quelle IA
> pour reprendre le projet exactement où il en est.

---

## Contexte projet

Tu travailles sur **BOANR**, une application web mobile de gestion d'élevage bovin pour la Ferme BOAN au Sénégal (région de Thiès). L'app est une **SPA vanilla HTML/CSS/JS** déployée sur **Vercel**. Le pilotage s'effectue à distance depuis la France.

- **Production** : https://boan-app-9u5e.vercel.app
- **GitHub** : https://github.com/diopcmd/Boan-app (branche `main`)
- **Dossier local** : clone local de travail du dépôt
- **Langue** : Tout en français (code, UI, communications)
- **État courant** : branche `main` (Septembre 2026) — navigation par rôle, stock par aliment, historique des cycles et notifications CNAAS
- **Webhook Vercel** : actif → auto-déploiement sur push `main`

## Règles fonctionnelles actuelles

### Synchronisation multi-appareils

`SID.fondateur` est la source commune confirmée. Ne jamais republier un cache ancien pendant `loadLiveData()`, ni retenir arbitrairement la plus grande date/numéro de cycle. `_readSharedRows()` ne fusionne pas de miroirs si la lecture centrale réussit, même vide. Respecter les valeurs zéro et les effacements. En panne réseau : signaler le mode partiel/cache et conserver les saisies en attente. Tester les caches contradictoires et tous les rôles avec `node scripts/test-gmq-sop.cjs`.

Google OAuth reste côté serveur : le navigateur ne reçoit aucun access token. Toutes les lectures/écritures passent par `/api/sheets`, qui applique les scopes par rôle; `/api/token` retourne `410`.

### Correctif Pesées / SOP du 27 Octobre 2026

- `_peseeReference()` fournit le poids et la date de référence au formulaire, à la sauvegarde et au calcul. Première pesée depuis le début du cycle (ou arrivée ultérieure), suivantes depuis la dernière pesée antérieure du cycle. Garder les pertes de poids ; intervalle nul = GMQ indisponible.
- Le GMQ est en kg/j, indépendamment de la fréquence de rappel ; le gain est en kg. Conserver la pondération par jours réels introduite dans `5353512`.
- `sopLabel` et `sopId` sont persistés en H:I de `Pesees` et J:K de `Sante_Mortalite`. Ne pas décaler les anciennes colonnes, ne pas effacer l'historique existant.
- Le formulaire principal `Saisie > Pesée` écrit dans `Pesees!A:I`; « Estimer avec le ruban » écrit dans `Pesees_Suivi!A:I`. Les deux sources alimentent `LIVE.pesees`, `MOCK.gmq` et les vues qui les consomment. Une mesure balance prime sur une estimation ou une ligne historique le même jour; une estimation valide entre dans le GMQ jusqu’à une pesée plus fiable. L’étiquette devient « GMQ mixte » si une estimation contribue. Conserver la méthode, filtrer le cycle et ne pas supprimer ni migrer les anciennes lignes.
- `services/weight-estimation.js` isole la formule indicative `(TP × TP × LC) / 10840`; les estimations valides de `Pesees_Suivi` contribuent au GMQ et aux projections, avec leur méthode conservée.
- Ne pas valider une autre étape par proximité de date si l'acte a déjà un identifiant. Respecter cycle, reset et toutes les bêtes actives ; les actes distincts du même jour ne sont pas des doublons.
- Exécuter `node scripts/test-gmq-sop.cjs` avant publication. Le test couvre la syntaxe et les scénarios métier avec Sheets simulé ; il ne remplace pas un contrôle de production authentifié.

- Guide intégré : Gérant uniquement.
- Trésorerie : Direction et RGA ; budgets et épargnes Direction uniquement, dépenses enregistrables par les deux rôles. Go/No-Go : Fondateur uniquement.
- Cycles : cycle actif visible et cycles clôturés archivés.
- Rapports : aucun chargement Marché dans le rendu ; `chTab()` ferme `_rapportOpen` et `_rapportData`.
- Cycle : aucune suppression opérationnelle avant confirmation de l’archive précédente.
- Plan alimentaire : le Fondateur configure dans `Saisie > Aliments` les quantités quotidiennes par tête des phases M1 et M2+, avec une date d’effet future. Les versions sont stockées dans `Config_App` (`feedPlanVersions`) et `_feedPlanForDate()` sélectionne le plan applicable sans recalcul rétroactif. Ripas, Maïs pilé, Koray et Ruminant sont configurables ; Ruminant reste une ligne quotidienne distincte dans l’affichage. Le Gérant consulte la prescription en lecture seule et n’a qu’un signalement « Signaler une difficulté » ; il ne modifie ni ration ni stock et ne peut pas substituer d’aliment. Les arrivages restent Fondateur uniquement. Ne pas renommer Ripas en catégorie générique sans confirmation fournisseur.
- Couverture de stock : objectif vert à partir de **4 semaines** ; orange de **2 à moins de 4 semaines** (préparer le réapprovisionnement) ; rouge sous **2 semaines** (appeler la Direction). Distinguer « stock inconnu » d’un zéro confirmé. Le drapeau `Stock_Nourriture` signale sous l’objectif (`<4`). L’alerte de fraîcheur d’inventaire (>14 jours) reste indépendante de la couverture.

---

## Stack technique

| Couche | Technologie |
|---|---|
| Frontend | Vanilla JS (ES5 `var`), HTML/CSS inline dans `index.html` (~9 600 lignes) |
| Backend | Vercel Serverless Functions (ES Module `export default async function handler`) |
| Auth | Session token custom HMAC-SHA256 (`base64(payload).hmac_hex`), 8h |
| Données | Google Sheets API v4 via Service Account RS256 JWT |
| Déploiement | GitHub → Vercel (auto sur push `main`) |
| IA | Anthropic Claude (proxy via `/api/ai`) |
| Météo | Open-Meteo API (Thiès 14.79°N, -16.93°E) |

---

## Fichiers du projet

```
Boan-app/
├── index.html              SPA complète (~9 600 lignes)
├── vercel.json             Rewrites SPA (exclut /api/ et /manifest.json)
├── manifest.json           Web App Manifest (PWA — icône, nom, display:standalone)
├── sw.js                   Service Worker
├── README.md
├── api/
│   ├── auth.js             Login → session token HMAC + SID multi-sheet par rôle
│   ├── token.js            Endpoint retiré (410) — aucun jeton Google côté navigateur
│   ├── sheets.js           Proxy CRUD Sheets
│   ├── change-password.js  Override mots de passe/identifiants (fondateur)
│   ├── ai.js               Proxy Anthropic Claude
│   ├── notify-immediate.js Notification immédiate (vente -> CNAAS)
│   ├── cron.js             Relances CNAAS (digest >=24h)
│   └── _notify.js          Helpers SendGrid/destinataires
├── guides/
│   ├── fondateur.html
│   ├── gerant.html
│   ├── rga.html
│   └── commerciale.html
├── docs/
│   ├── DOCUMENTATION_TECHNIQUE.md
│   ├── AI_RESUMPTION_PROMPT.md (ce fichier)
│   └── NOTIFICATIONS_ROADMAP.md
└── scripts/
    └── boan_sheets_format.gs
```

---

## Variables d'environnement Vercel

```
PWD_FONDATEUR, PWD_GERANT, PWD_RGA, PWD_FALLOU
SID_FONDATEUR, SID_GERANT, SID_RGA, SID_FALLOU
SA_PRIVATE_KEY        (clé RSA avec \n escapés en \\n)
SA_CLIENT_EMAIL
SESSION_SECRET        (>= 32 chars)
ANTHROPIC_API_KEY     (optionnel — fonctionnalité IA)
CRON_SECRET
SENDGRID_API_KEY
SENDGRID_FROM_EMAIL
SENDGRID_TO_FONDATEUR
SENDGRID_TO_RGA
NOTIFY_TO
SENDGRID_TO
```

---

## Rôles et accès

| Rôle | Identifiant | Onglets | SID reçu au login |
|---|---|---|---|
| Fondateur / Direction | `fondateur` | Dashboard, Saisie, Livrables, Marché, Rapports | `{fondateur, gerant, fallou}` |
| Gérant terrain | `gerant` | Dashboard, Saisie | `{gerant, fondateur}` |
| RGA | `rga` | Dashboard, Livrables | `{rga, gerant, fondateur}` |
| Commerciale | `fallou` | Dashboard, Marché (+ fiche commerciale) | `{fallou, fondateur}` |

> **Renommage** : le rôle `fallou` s'appelle désormais "commerciale" dans l'UI et les variables internes (`_sigComm`, guard `u==='fallou'` inchangé). Identifiants Vercel/Sheets inchangés.

> **Règle de cohérence** : les configurations et journaux terrain conservent leur source centrale Fondateur et leurs copies miroir. `Suivi_Marche` reste chez Fondateur. Les nouvelles saisies `Suivi_Aliments` et `Ventes_Betes` vont uniquement dans `SID_FALLOU`; `readCommercialHistory` combine obligatoirement l'historique Fondateur et Commercial, sans double comptage. Ne jamais effacer ces historiques au changement de cycle. Le Gérant reçoit uniquement date/ID des ventes, sans accès général au classeur Commercial. Source requise indisponible ou conflit : erreur explicite, pas d'arbitrage silencieux. Le gérant conserve `SID_FONDATEUR` pour les écritures opérationnelles.

---

## Architecture index.html

### Variables globales JS

```js
var MOCK  = {betes:4, gmq:1.1, stock:6, treso:680000, incidents:0, sem:1, _tresoFromSante:null};
// MOCK.gmq = SOURCE CANONIQUE — toutes les formules inline (dashboard, PDF, guides) lisent MOCK.gmq
// NE PAS recalculer le GMQ directement depuis LIVE.pesees dans les vues
var CYCLE = lsGet('cycle') || {
  nbBetes:4, dateDebut:'', dureeMois:8, peseeFreq:30,
  gmqCible:1.0, gmqWarn:0.8, poidsCible:400, poidsVenteMin:340, tauxMortMax:3,
  coutRevientMax:1100, margeParBeteMin:80000, alerteSeuilTreso:150000,
  simCharges:{}, prixAlim:0, sopProtocol:null, ...
};
var SID   = {};  // {fondateur, gerant, rga, fallou} — peuplé au login
var HISTORY    = [];  // saisies fusionnées local + Sheets
var LIVE = {
  pesees:    [],   // [{date, id, poids, gain, gmq, intervalDays}]
  beteIds:   [],   // IDs actifs (décédés filtrés) — peuplé dans loadPesees()
  deceased:  [],   // IDs décédés — depuis Sante_Mortalite col G='OUI', persisté localStorage 'boanr_deceased'
  prix:      [],   // [{date, foi, bas, moy, haut}] depuis Suivi_Marche
  alimPrix:  [],   // [{date, type, prix}] depuis Suivi_Aliments
  incidents: [],   // [{date, id, type, grav, desc, act, clos}] depuis Vague 2
  loaded:    false,
  source:    'cache'
};
var SPARK = { gmq:[], stk:[], treso:[], betes:[] };
// ── State temporaire SOP Véto ──
// S._sopCtx        : {label, j}|null — contexte pesée SOP (bannière form pesée, nettoyé après submit)
// S._sopInlineIdx  : number|null — index acte SOP en saisie inline (onglet Protocole)
// S._sopInlineData : {id, res} — données du mini-form inline

var _lastSyncTS      = 0;
var _lastFondVisitTS = lsGet('fondateur_last_visit') || 0;
```

### Durée de cycle — règle impérative

```js
// JAMAIS /35 hardcodé — toujours :
var totalSemCycle = Math.round((CYCLE.dureeMois || 8) * 4.33);
var pct = Math.round((sem / totalSemCycle) * 100);
var joursRestants = Math.max(0, (totalSemCycle - sem) * 7);
```

### ES5 strict — règles syntaxe

```js
// JAMAIS : const, let, ?., =>, ??
// TOUJOURS : var, obj&&obj.prop, function(){}, obj||default
// Pas de double virgule ,, dans les objets/arrays — erreur JS fatale silencieuse (page blanche)
```

### Procédure obligatoire avant modification

1. Lire le rendu concerné et sa fonction d’écriture distante.
2. Formuler une hypothèse locale et un contrôle discriminant avant le premier patch.
3. Valider immédiatement après chaque patch.
4. Vérifier `git diff --check`, les réponses `{ok:true}` de Sheets et l’onglet touché.

### Méthode de travail recommandée — simulation live + correction en continu

Méthode validée avec le Fondateur (Octobre 2026) : ouvrir l'app dans un navigateur piloté, simuler des scénarios réalistes avec des chiffres fictifs, observer valeurs et rendu, corriger, puis re-simuler avant de commiter.

**1. Ouvrir l'app en local, jamais la production en écriture**
- Ouvrir `file:///<dossier>/index.html?simulation=reset-review` dans le navigateur intégré (Playwright).
- Remplacer `window.fetch` par un faux backend en mémoire avant toute action ; les opérations applicatives passent par `/api/sheets` sur un objet `store[sid][feuille]` (lignes/colonnes A1). `/api/token` est retiré; toute autre URL est refusée. Journaliser les actions pour vérifier ce qui aurait été écrit.
- Utiliser des SID fictifs (`F`, `G`…). Aucune écriture, aucun effacement et aucune initialisation sur les classeurs réels. La production ne se consulte qu'en lecture, avec accord explicite.

**2. Simuler comme un utilisateur réel**
- Injecter un état fictif cohérent (`CYCLE`, `MOCK`, `LIVE`, `STOCK_MVTS`, `HISTORY`), puis changer de rôle (`S.user`), d'onglet (`S.tab`, `S.sub`) et appeler `r()`.
- Pour un scénario multi-appareils (ex. réinitialisation de cycle) : sauvegarder le `localStorage` et l'état du Gérant, exécuter l'action Fondateur, restaurer l'appareil Gérant, puis `loadLiveData()`. Comparer l'état avant/après des variables et des feuilles simulées.
- Les champs lus dans le DOM (ex. `#stk-kg-inp` dans `addStockLigne()`) doivent être remplis dans le DOM, pas seulement dans `S`.
- Neutraliser `showConfirm` (appeler directement le callback) pour tester un envoi complet.

**3. Évaluer la pertinence des valeurs avec l'utilisateur**
- Présenter un tableau « valeur affichée / source / avis » et signaler les valeurs par défaut arbitraires.
- Poser les choix métier sous forme de sondage (questions à options), puis implémenter seulement ce qui est tranché.
- Recouper les calculs à la main (ex. coût ration M1/M2+, prime CNAAS 4 × 475 000 → 100 000 FCFA, seuil de rentabilité ≈ bénéfice net 0).

**4. Vérifier le rendu visuel (thèmes clair et sombre)**
- Viewport téléphone `400 px` ; basculer le thème avec `toggleLight()` et remettre le thème initial à la fin.
- Captures d'écran ciblées ; attendre ~800 ms après l'ouverture de la sidebar (animation).
- Audit automatique sur toutes les vues et la sidebar : débordement horizontal (élément au-delà de `innerWidth` hors conteneur défilant) et contraste WCAG texte/fond (< 2,5 à corriger). Le fond effectif se lit en remontant les parents jusqu'au premier fond opaque ou dégradé.
- Pièges connus : `.stitle` est en majuscules CSS, utiliser `textContent` plutôt que `innerText` ; une règle `@media` placée avant la règle de base est écrasée ; en thème clair, `body.light div[style*="background:#0a150a"] *` force le texte en sombre, donc ajouter des règles plus spécifiques pour les couleurs de statut et les boutons.

**5. Valider puis publier par petits commits**
- Après chaque correctif : `node scripts/test-gmq-sop.cjs`, `get_errors`, `git diff --check`, re-simulation du scénario.
- Ajouter un test Node pour chaque règle métier corrigée. Le harnais charge les fonctions d'`index.html` dans une VM, et certains tests remplacent des fonctions par des stubs (ex. `_feedStockStatus`) : les recharger depuis le HTML si besoin.
- Préserver l'encodage UTF-8 avec BOM et les fins de ligne LF d'`index.html` lors d'éditions par script.
- `git fetch`, vérifier l'absence de divergence, commit conventionnel, push `main`. Documenter la règle dans `docs/DOCUMENTATION_TECHNIQUE.md`.
- Dans le compte rendu, distinguer ce qui a été vérifié en simulation de ce qui ne l'a pas été (vrais téléphones, autorisations Google de production, déploiement Vercel).

### Interdits de maintenance

- Ne pas modifier les rôles sans vérifier `USERS`, `_getSubtabsForTab`, `pageApp()` et `chTab()` ensemble.
- Ne pas considérer `localStorage` comme une persistance confirmée.
- Ne pas vider un cycle avant son archivage confirmé.
- Ne pas ajouter `r()` dans `oninput` de champs texte ou numériques.
- Ne pas déclencher le chargement d’un autre onglet depuis Rapports.

### loadLiveData — 3 vagues

```
Étape 1 (bloquante) → Config_Cycle!A1:S1 fusionné depuis les SIDs disponibles; Config_App!A:B canonique Fondateur → synchronise CYCLE

Vague 1 (parallèle) → KPI temps réel :
  Pesees, Stock_Nourriture, KPI_Mensuels, Sante_Mortalite → MOCK.gmq/betes/stock/treso, SPARK.*
  + MOCK._tresoFromSante = capital - somme coûts santé (fallback si KPI vide)

Vague 2 (parallèle) → fusion des SIDs opérationnels accessibles via `_readFromAny()` :
  7 onglets → buildHistoryFromSheets → HISTORY[]
  Après succès : _lastSyncTS = Date.now()
```

### buildHistoryFromSheets

Fusionne 7 onglets Sheets avec HISTORY local. Déduplication par clé `type|date|champ`. Sheets prime.

---

## Google Sheets — Noms d'onglets EXACTS

| Onglet exact | Spreadsheets | Colonnes |
|---|---|---|
| `Fiche_Quotidienne` | Gérant + Fondateur | **A5:G9999**, en-tête A4:G4 : Date, NbBetes, Nourris, Eau, Enclos, Incident, renvoi vers Incidents |
| `SOP_Check` | Gérant + Fondateur | **A:D**, ligne 4+ : Date, désinfection, stock vérifié, santé vérifiée |
| `Stock_Nourriture` | Gérant + Fondateur | **A:G**, ligne 5+ : Date, aliment, quantité kg, ration/jour, semaines, alerte, mouvement (`INVENTAIRE` pour correction; vide pour mouvement normal) |
| `Incidents` | Gérant + Fondateur | **A:G**, ligne 5+ : Date, IdBete, Type, Gravite(1-3), Description, Action, Cloture |
| `Pesees` | Gérant + Fondateur | **A:I**, ligne 4+ : Date, IdBete, Race, Poids, PoidsPrec, Gain, Statut, sopLabel, sopId |
| `Pesees_Suivi` | Gérant + Fondateur | **A:I**, ligne 4+ : Date, Heure Dakar, IdBete, Type (`RÉELLE`/`ESTIMÉE`), Poids kg, TP cm, LC cm, Observation, Cycle début; feuille auto-créée à la première saisie typée |
| `Sante_Mortalite` | Gérant + Fondateur | **A:K**, ligne 5+ : Date, IdBete, Symptome, Traitement, Cout, Resultat, Deces (`OUI`), BCS, muqueuse, sopLabel, sopId |
| `Hebdomadaire` | Gérant + Fondateur | **A:H**, ligne 4+ : Semaine, NbBetes, Nourris, Stock (semaines), Incidents, Poids, Alerte, Msg |
| `KPI_Mensuels` | Fondateur | **A:K**, ligne 4+ : A=date, B=événement, D=stock net kg, G=poids kg, H=trésorerie FCFA, I=incidents/décès, K=note; E:F:J réservées |
| `KPI_Hebdo` | Fondateur | **A:J**, ligne 4+ : Semaine, NbBetes, Stock (semaines), D:E réservées, incidents, G réservée, nourris, I réservée, alerte |
| `Config_Passwords` | Fondateur | role, pwd_scrypt (nouveaux changements), updated_at, login_override; les anciennes valeurs Base64 restent lues jusqu'à migration autorisée |
| `Config_Cycle` | Fondateur | **A1:S1** — A=dateDebut, B=nbBetes, C=poidsDepart, D=race, E=ration, F=capital, G=objectifPrix, H=budgetSante, I=vétérinaire, J=foirail, K=commission, L=contactUrgence, M=peseeFreq, N=betes(JSON), O=stockLines(JSON), P=dureeMois, **Q=simCharges(JSON)**, **R=prixAlim**, **S=numCycle** |
| `Config_App` | Fondateur | A=clé, B=valeur — extensible (gmqCible, gmqWarn, poidsCible, poidsVenteMin, tauxMortMax, coutRevientMax, margeParBeteMin, alerteSeuilTreso, sopProtocol, dureeMois, lastFicheDate…) |
| `Historique_Cycles` | Fondateur | **A:AC**, ligne 2+ : A:AB synthèse de clôture; AC snapshot JSON |
| `Suivi_Marche` | Commerciale + Fondateur | **A:E**, ligne 4+ : Date, Foirail, Bas, Moy, Haut |
| `Suivi_Aliments` | Fondateur + RGA + Commerciale | **A:C**, ligne 4+ : Date, Type, Prix/kg — onglet à créer manuellement |

---

## Patterns critiques

### _syncCycle / updateDureeMois / updatePeseeFreq

```js
// _syncCycle() = helper partagé : réécrit Config_Cycle!A1:S1 dans les classeurs autorisés au rôle
// Champs CYCLE synchronisés automatiquement : dateDebut, nbBetes, poidsDepart,
//   race, ration, capital, objectifPrix, budgetSante, veterinaire, foirail,
//   commission, contactUrgence, peseeFreq, betes[], stockLines[], dureeMois,
//   simCharges{}, prixAlim, numCycle
// Règle : ne JAMAIS faire `CYCLE.peseeFreq=v;lsSet('cycle',CYCLE)` sans appeler _syncCycle()
```

### updateDureeMois — synchro durée cycle

```js
// Modifie CYCLE.dureeMois localement ET réécrit Config_Cycle!A1:S1 sur les classeurs autorisés
// Disponible fondateur uniquement depuis la sidebar
// Même effet que saveCycle() sur ce seul paramètre
function updateDureeMois(v) { /* v = 1–60 */ }
```

### msgHtml — convention préfixe ok:

```js
// Succès : S.msg = 'ok:✅ texte affiché'   → détecté avec S.msg.indexOf('ok:')===0
// Erreur  : S.msg = 'err:texte erreur'       → affiché en rouge après .replace('err:','')
// Chargement : S.msg = 'load'
```

### appendRow — read-then-PUT

```js
// encode sheetName UNIQUEMENT — jamais la plage entière :
var enc = encodeURIComponent(sheetName);
var rows = (d.values || []).filter(function(r){ return r && r.length > 0 && r[0] !== ''; });
var targetLine = Math.min(tr.start + rows.length, tr.end);
// PUT exact — PAS INSERT_ROWS
```

### Détection thème / sidebar

```js
var _sbLt  = document.body.classList.contains('light');  // TOUJOURS classList
var _sbSub = _sbLt ? '#445533' : '#88aa88';
```

---

## ⚠️ AVANT DE TOUCHER AU CODE — Architecture et zones de risque

> **Lire impérativement avant toute modification.** Ce projet a un couplage global élevé : une modification mal ciblée peut casser silencieusement plusieurs parties sans erreur JS visible.

### Modèle de rendu

`r()` est la fonction de re-rendu global. Elle reconstruit **tout le DOM** à chaque appel. Il n'y a aucun VDOM, aucun diff : tout est recalculé. Conséquence : **toute variable globale modifiée est immédiatement visible partout** — y compris dans les vues qui ne sont pas l'objet de la modification.

```js
// r() = function r(){ document.getElementById('app').innerHTML = pageApp(); }
// pageApp() appelle viewDash() | viewSaisie() | viewLiv() | viewMarche() | viewGuide()
// Chaque vue lit directement MOCK.*, CYCLE.*, LIVE.*, HISTORY, STOCK_MVTS
```

### Globaux mutables — carte des dépendances

| Variable | Écrite par | Lue par | Risque |
|---|---|---|---|
| `MOCK.gmq` | `loadPesees()`, `loadLiveData()` Vague 1 | dashboard KPI, sidebar, PDF, IA, alertes, simulateur | **CRITIQUE** — source canonique unique, ne jamais recalculer inline dans les vues |
| `MOCK.betes` | `loadLiveData()` Vague 1+2, `buildHistoryFromSheets()` | dashboard, sidebar, Go/No-Go, PDF, simulateur, WhatsApp | **CRITIQUE** — seedé depuis `CYCLE.nbBetes` au démarrage |
| `MOCK.stock` | `calcStockLocal()`, `loadLiveData()` | dashboard, sidebar, PDF, alertes, IA | **HAUTE** — recalculé depuis `STOCK_MVTS` |
| `MOCK.treso` | `loadLiveData()` Vague 1, `_submitActual` | dashboard, sidebar, PDF, simulateur, Go/No-Go | **HAUTE** |
| `CYCLE.*` | `saveCycle()`, `_syncCycle()`, `lsSet('cycle')`, `loadLiveData()` step1 | partout — pratiquement chaque fonction | **TRÈS HAUTE** — objet central, toute modification doit être suivie de `lsSet('cycle', CYCLE)` |
| `STOCK_MVTS` | `_submitActual('stock')`, `loadLiveData()` Vague 2, `saveCycle()` | `calcStockLocal()`, `calcStockParAliment()`, `stockSyntheseHtml()`, PDF, IA | **HAUTE** — persisté localStorage + Sheets |
| `HISTORY` | `addHistory()`, `buildHistoryFromSheets()`, `saveCycle()` | anti-doublons (`ficheDejaSoumise`, `bilanDejaFaitCetteSemaine`, `joursSince`...), dashboard, sidebar, WhatsApp | **HAUTE** — trié desc par date |
| `LIVE.pesees` | `loadPesees()` | dashboard (GMQ live + fraîcheur), section Bêtes, SOP véto pesée, `peseeDejaFaite()`, fiche commerciale poids moyen, guide situationnel `_dpjG` | **MOYENNE** — `[0]` = plus ancienne pesée, `[length-1]` = plus récente |
| `LIVE.incidents` | `buildHistoryFromSheets()` | dashboard alertes, sidebar score santé, closeIncident | **MOYENNE** |
| `LIVE.deceased` | `loadLiveData()` Vague 1, `saveCycle()` | `beteSelect()`, `beteDropdown()`, `loadPesees()` | **MOYENNE** |
| `S` (state UI) | partout | partout | **NORMALE** — temporaire, re-render only |

### Fonctions à fort impact — ne modifier qu'avec précaution

| Fonction | Impact si modifiée incorrectement |
|---|---|
| `r()` | Tout le rendu cesse |
| `loadLiveData()` | Données Sheets non chargées — app en mode cache |
| `buildHistoryFromSheets()` | Anti-doublons cassés, HISTORY incohérent |
| `_submitActual()` | Soumissions silencieusement perdues |
| `calcSemaine()` | Semaine fausse dans PDF, bilan, KPI, alerte vendredi |
| `calcStockLocal()` | Stock affiché faux sur dashboard + sidebar + alertes |
| `appendRow()` / `readSheet()` | Toutes les lectures/écritures Sheets |
| `doLogin()` / `_sessionReady()` / `sheetsProxy()` | Session ou accès Sheets impossible — app en erreur |
| `saveCycle()` | Reset cycle corrompu — données cycle perdues |

### Patterns sûrs à suivre

```js
// ✅ BIEN — fonction pure, entrées explicites, pas de mutation globale
function calcStockLocal() {
  var net = {};
  (STOCK_MVTS||[]).forEach(function(m){ ... });
  return Math.round(totalNet / (rationJour * 7) * 10) / 10;
}

// ✅ BIEN — lecture globale en début de fonction, une seule mutation à la fin
function loadPesees() {
  readSheet(...).then(function(rows) {
    var raw = rows.filter(...).map(...);
    // ... calculs ...
    LIVE.pesees = raw;   // une seule mutation à la fin
    MOCK.gmq = _gmqReel; // idem
    r();
  });
}

// ❌ DANGEREUX — mutation globale inline dans une vue
function viewDash() {
  MOCK.gmq = LIVE.pesees.reduce(...); // NE PAS FAIRE — casse les autres vues
  return '<div>...';
}

// ❌ DANGEREUX — modifier CYCLE sans persister
CYCLE.ration = 15; // NE PAS FAIRE sans lsSet('cycle', CYCLE) + _syncCycle()
```

### Règle des mutations CYCLE

Toute écriture dans `CYCLE` doit être suivie de :
```js
lsSet('cycle', CYCLE);      // persiste localStorage
_syncCycle();               // écrit Config_Cycle!A1:S1 sur les classeurs autorisés au rôle
// OU pour les champs Config_App seulement :
_syncConfigApp();           // écrit Config_App!A:B dans sheet fondateur
```

### Signal d'alarme — double virgule `,,`

```js
// Cette erreur provoque une PAGE BLANCHE silencieuse côté mobile :
var obj = { a: 1,, b: 2 };  // ❌ fatal
var arr = [1, 2,, 3];        // ❌ fatal
// Toujours vérifier après génération automatique de code.
```

### Flux de démarrage — ordre exact

```
doLogin() → loadLiveData()
  ÉTAPE 1 (bloquante) : Config_Cycle!A1:S1 fusionné depuis les SIDs accessibles au rôle + Config_App!A:B (Fondateur canonique)
    → CYCLE.* synchronisé, MOCK.betes/treso seedés, wipe si nouveau cycle
  VAGUE 1 (parallèle) : Pesees + Stock_Nourriture A:G + KPI_Mensuels + Sante_Mortalite
    → MOCK.gmq, MOCK.stock, MOCK.treso, MOCK.betes, LIVE.deceased
    → r() — 1er rendu avec données réelles
  VAGUE 2 (parallèle) : 7 onglets → buildHistoryFromSheets() → HISTORY[]
    → LIVE.incidents, MOCK.betes recalculé
    → r() — 2ème rendu complet

Après loadLiveData() : setTimeout(loadPesees, 300)
```

### Index lignes clés — `index.html` (commit `a94b32f`)

```
L352   var USERS          L361   var MOCK           L419  var CYCLE
L484   var HISTORY        L488  var STOCK_MVTS      var ONLINE / offline_writes
L1148  var TABLE_RANGES   L2186  var LIVE

L368   _nowDakar()        L400   today()            L404  todayISO()
L412   parseISO()         L471   calcSemaine()      L584  calcStockLocal()
L663   addHistory()       L689   peseeDejaFaite()   L698  joursSince()
L751   ficheDejaSoumise() L865   bilanDejaFaitCetteSemaine()
_flushOfflineWrites()    L1009 r()
L1062  doLogin()          _sessionReady() — vérifie la session, aucun jeton Google côté client
L1163  appendRow()        L1228  readSheet()
L1247  loadLiveData()     L1585  buildHistoryFromSheets()
L1776  doSubmit()         L1871  _submitActual()
L2048  _syncConfigApp()   L2097  _syncCycle()       L2197 loadPesees()
L3766  _archiveCycle()    L3798  saveCycle()        L4349 buildSidebar()
L4957  _joursDepuisDebut() L5014 viewDash()         L5305 viewSaisie()
L6013  viewLiv()          L6776  viewMarche()
```

### Pièges Google Sheets API — gotchas critiques

```js
// 1. TOUJOURS valueRenderOption=UNFORMATTED_VALUE dans readSheet()
//    Sans ça : parseFloat("2 000") = 2 → prix/stocks/poids faux

// 2. encodeURIComponent sur le NOM DE FEUILLE UNIQUEMENT
//    encodeURIComponent('Stock_Nourriture!A5:G500') → '%3A' rejette la plage

// 3. JAMAIS INSERT_ROWS dans les onglets formatés
//    appendRow() = READ colonne A → compter lignes → PUT ligne vide exacte

// 4. Pas d'appendRow() parallèles sur le même onglet/SID
//    → tous lisent row_count=N → s'écrasent à la ligne N+1
//    → utiliser writeAll() ou batch PUT

// 5. Début de données par onglet (TABLE_RANGES L1148) :
//    ligne 4 : Fiche_Quotidienne, SOP_Check, Pesees, Hebdomadaire, Suivi_Marche/Aliments
//    ligne 5 : Stock_Nourriture, Incidents, Sante_Mortalite
//    ligne 2 : Historique_Cycles
```

### Mécanisme hors-ligne

Les ajouts de journaux sont conservés dans `boanr_offline_writes` avant envoi,
rejoués de façon idempotente après contrôle de la ligne cible et fusionnés aux
lectures pendant l'attente. Le badge signale toute écriture qui reste à synchroniser.

### Erreurs silencieuses — à connaître

| Situation | Symptôme | Cause |
|---|---|---|
| SID non configuré | "✅ Envoyé" mais rien dans Sheets | `writeAll` ok si au moins 1 SID réussit |
| Session expirée | Lectures/écritures Sheets refusées | Reconnexion requise; OAuth Google reste côté serveur |
| Double virgule `,,` | Page blanche | Erreur JS fatale non catchée |
| `CYCLE.dateDebut` vide | `calcSemaine()` = 1 | Cycle non initialisé — toujours tester avant les calculs date |

---

## Conventions strictes

1. **`var` uniquement** — Pas de `let`/`const` dans `index.html`
2. **Pas de `?.` optional chaining** — ES5 uniquement : `obj && obj.prop`
3. **Pas de double virgule `,,`** — erreur JS fatale silencieuse (page blanche)
4. **`TABLE_RANGES`** — déclaré AVANT `function appendRow()`
5. **`USERS` dans `handler()`** — PAS au niveau module (cold start Vercel)
6. **encodeURIComponent** — uniquement sur `sheetName`, JAMAIS sur la plage complète
7. **Détection thème** — TOUJOURS `document.body.classList.contains('light')`
8. **Jamais `INSERT_ROWS`** — toujours pattern read-then-PUT

---

## Features implémentées (état mars 2026)

### Dashboard
- **KPI GMQ moyen** : utilise `LIVE.pesees` (intervalles réels inter-pesées par bête) prioritaire sur `MOCK.gmq` (toujours /7) — badge 🟢 live affiché sur la carte
- **1ère pesée par bête** : GMQ calculé sur jours réels depuis `CYCLE.dateDebut` (plus /30 fixe)
- **KPI fraîcheur pesée** : carte "Dernière pesée" — badge couleur (✅ ≤`peseeFreq`j / ⚠️ ≤2× / 🔴 >2×) — `_dernPeseeJours` lit `LIVE.pesees[LIVE.pesees.length-1]` (la plus récente)
- **Dépenses réalisées** : bannière dans le simulateur — compare dépenses réelles (`capital - tréso`) vs simulation proratisée ; badge ✓/⚠️
- KPIs live : bêtes, GMQ, stock, trésorerie (avec sparklines)
- Alerte GMQ prédictive (comparaison sem. vs sem. -1)
- Synthèse stock cycle (par type d'aliment)
- **Score santé troupeau** : GMQ (50pts) + Stock (30pts) + Bêtes actives (20pts) − malus incidents ouverts (−8/G3, −4/G2, −2/G1) — **affiché comme 4ème kcard pour le gérant uniquement** (remplace Trésorerie)
- **Bloc "📋 Tâches actives"** (viewDash gérant) : SOP, Pesée, Bilan hebdo — statuts ✅/⚠️/✗ avec libellés "Aujourd'hui / Demain / Hier / Il y a Nj"
- **Bloc "📥 Saisies gérant"** (viewDash fondateur) : SOP, Fiche, Pesée — libellés identiques
- **Alertes intelligentes** : fiche manquante, stock critique, pesée en retard, incidents ouverts, GMQ chute 2 sem., bilan retard >8j, fin cycle ≤2 sem., météo chaleur ≥38°C — toutes dismissables (bouton ×)
- **Bannières dismissables** : reset quotidien automatique
- **Coût/jour** : charges brûlées vs cible (capital/durée cycle)
- Bouton "Rapport du jour WhatsApp" (gérant uniquement)
- Bouton IA analyse troupeau (fondateur uniquement)
- Guide gérant "Quoi faire et quand"

### Saisie (gérant)
- Fiche quotidienne : pré-remplie avec OUI/NON par défaut (nourris, eau, enclos=OUI, incident=NON)
- Anti-doublons calendaires (fiche/bilan/sop/pesée/incident/santé)
- Confirmation visuelle : "✅ Envoyé dans Sheets" après soumission
- Bilan hebdo : pré-rempli (nb bêtes depuis MOCK, stock depuis MOCK/localStorage)
- `_flushOfflineWrites()` reprend les saisies au retour réseau; la confirmation distingue une saisie locale en attente de l'écriture Sheets confirmée

### Header
- Timestamp synchro en tooltip sur le point vert (live/cache)
- Badge "+X nouveaux" dans le bouton ☰ (fondateur uniquement)
- Point live/cache/loading uniquement — pas de texte encombrant

### Saisie (gérant) — onglets
- `fiche`, `SOP`, `stock`, `inc`, `pesée`, `santé`, `bilan` + **`📅 SOP Véto`** (lecture seule — calendrier protocole avec statuts ✅/⚠️/🔔/📅 calculés depuis `CYCLE.dateDebut`, compteur réalisés)

### Livrables — onglets fondateur/rga
- Fondateur : Trésorerie, KPI, Bêtes, Objectifs, SOP Véto, Cycles et Go/No-Go
- RGA : KPI, Bêtes, Incidents, Ventes, Objectifs, Contacts, SOP Véto et Cycles
- Onglet Bêtes : `poidsFinal` calculé dans les 2 branches (LIVE + démo)
- **SOP Véto** : éditeur complet du protocole (ajout/modification/suppression étapes, ↺ réinitialiser, persisté via `saveObjectifs()`)
- **Calendrier** : vue calendrier full — dates théoriques J+N avec statuts couleur, compteur complétés/total

### Simulateur de charges
- **Assurance CNAAS** (`CYCLE.simCharges.sassur`) : champ one-shot comme transport — inclus dans `_calcDepSim()` et `_calcPrixSeuil()` — ligne résultat masquée si 0
- Champs : main d'oeuvre, transport+vente, imprévus, assurance CNAAS — tous optionnels

### Dashboard gérant vs fondateur — différences de contenu
- **Gérant** : 4ème kcard = Score Santé Troupeau /100 (remplace Trésorerie) ; bloc "📋 Tâches actives"
- **Fondateur** : 4ème kcard = Trésorerie ; bloc "📥 Saisies gérant" ; accès IA

### Règle UX affichage jours (appliquée partout)
- `0j` → **"Aujourd'hui"** (jamais "Il y a 0j" ni "Dans 0j")
- `1j` → **"Hier"** ou **"Demain"** selon contexte
- Pesée IIFE sidebar : condition `peseeJ>=_pF` (pas `>_pF`) pour attraper le cas `=_pF` → "Aujourd'hui !"
- Couverts : sidebar gérant (SOP/Stock/Pesée), sidebar fondateur (SOP/Stock), viewDash tâches (SOP/Pesée/Bilan), viewDash saisies fondateur (pesée), form SOP badge

### Sidebar — logique indicateurs (refonte Avril 2026)

```
Philosophie : ✗ rouge = OBLIGATION non remplie. Jamais ✗ pour une info ou un état hors contrôle du gérant.

Gérant + Fondateur :
  🌾 Stock  → niveau physique calculé (sem.) : ≥6 sem. ✓ / 4-5 sem. ⚠ / <4 sem. ✗
              toujours recalculé depuis les mouvements + ration quotidienne (calcStockLocal())
  ⚖️ Pesée  → "dans Xj ✓" si cycle récent (joursSinceDebut < peseeFreq) — évite faux ✗ dès J+1
  ⚠️ Incidents → incidents OUVERTS (non clôturés) — PAS "N auj." (qui punissait le bon comportement)
  💊 Santé  → mortalité cycle (mort = nbBetes - MOCK.betes) — PAS nb saisies du jour
  SOP fondateur → "jamais ✗" si sopJ ≥ 999 (corrige bug cosmétique "999j ✗")

RGA :
  Données reçues → fenêtre 48h (aujourd'hui ou hier) — PAS uniquement aujourd'hui

Gérant tab today :
  Boutons raccourcis Fiche/SOP/Pesée SUPPRIMÉS (redondants avec les lignes cliquables)
  Sélecteur fréquence pesée réservé fondateur uniquement
```

### Sidebar — structure globale (sans input — évite reset au re-render) — fondateur — plage 1–60 mois — `updateDureeMois(v)` → `_syncCycle()` + `_syncConfigApp()`
- **Rappel pesée** : boutons compacts 7/14/21/30j — **fondateur uniquement** — `updatePeseeFreq(v)` → `_syncCycle()`
- Le contrôle de durée synchronise Config_Cycle et Config_App depuis le rôle fondateur; le rappel de pesée est également réservé au fondateur.
- Les écritures Config_Cycle ciblent uniquement les classeurs autorisés au rôle (fondateur : Fondateur/Gérant/Commerciale; RGA : Fondateur/Gérant/RGA).
- Durée cycle et Rappel pesée sont dans le `sb-body` scrollable (pas dans le footer fixe)

### PWA — Clavier mobile
- **Viewport** : `interactive-widget=resizes-visual` — Android adapte la mise en page quand le clavier s'ouvre
- **Manifest** : `/manifest.json` lié dans `<head>` — Android Chrome reconnaît correctement le mode standalone
- **CSS** : `touch-action: manipulation` sur inputs/buttons/a — supprime le délai 300ms iOS qui bloquait le clavier
- **iOS** : `apple-mobile-web-app-status-bar-style: black-translucent` ajouté
- **vercel.json** : regex exclut `/manifest.json` du rewrite → `/index.html` (sinon manifest inaccessible)

### Reset cycle — archivage garanti (fix Avril 2026)

```js
// L'archivage est authentifié par le proxy Sheets; aucun jeton Google n'est transmis au navigateur.
// SOLUTION : 3 couches de protection

// 1. Backup localStorage AVANT tout effacement
lsSet('_cycleToArchive', _prevCycleSnap);  // dans saveCycle(), avant CYCLE=...

// 2. Archivage en première opération du bloc asynchrone, avant tout nettoyage
var _snapToArch = lsGet('_cycleToArchive');
if (_snapToArch && _snapToArch.dateDebut) {
  _archiveCycle(_snapToArch).then(function(res){
    if (res && res.ok !== false) lsSet('_cycleToArchive', null);
  });
}

// 3. Retry au démarrage dans loadLiveData()
var _pendingArch = lsGet('_cycleToArchive');
if (_pendingArch && _pendingArch.dateDebut && SID.fondateur) {
  _archiveCycle(_pendingArch).then(function(res){
    if (res && res.ok !== false) lsSet('_cycleToArchive', null);
  });
}

// _archiveCycle() retourne maintenant la Promise de appendRow()
```

### Inputs — règle anti-saut clavier

```js
// PROBLÈME : oninput + r() = re-render DOM complet à chaque frappe → input détruit/recréé → focus perdu
// RÈGLE : sur les inputs qui mutent CYCLE/* et appellent r(), toujours utiliser :

// Option A (simu, configs) : onchange="CYCLE.x=...;r()"  (déclenche à blur/Enter seulement)
// Option B (CNAAS GoNoGo) : oninput="CYCLE.x=...;lsSet()" onblur="r()"
//   (écrit en live sans re-render, met à jour le GoNoGo quand l'utilisateur quitte le champ)

// Les inputs qui écrivent UNIQUEMENT dans S.xxx ou MODAL.data.xxx SANS appeler r()
// peuvent garder oninput — pas de re-render → pas de saut
```

### Reset cycle
- Réinitialise : HISTORY, STOCK_MVTS, LIVE, MOCK, _lastSyncTS, _lastFondVisitTS, MOCK._tresoFromSante
- Vide les onglets Sheets depuis : **A5** (Fiche_Quotidienne — en-tête ligne 4), **A4** (SOP_Check, Pesees, Hebdomadaire, KPI_*) | **A5** (Stock_Nourriture, Incidents, Sante_Mortalite — ligne 4 protégée)
- Recharge CYCLE depuis Config_Cycle Sheets après reset

### Go/No-Go (Livrables — fondateur/rga)
- Checklist **8 critères** : 3 **automatiques** (vétérinaire renseigné, N° CNAAS saisi, 0 incident ouvert) + 5 **manuels** (cash, betes, contrats, infra, securite)
- `CYCLE.gonogo = {cash, betes, contrats, infra, securite}` — réinitialisé au reset cycle
- `CYCLE.numCnaas` persisté dans `Config_App` et `Config_Cycle!S1`
- Champ saisie N° CNAAS affiché si `canEdit && !ggAssur`
- **Input CNAAS** : `oninput` stocke sans `r()`, `onblur` déclenche `r()` — évite saut clavier

### Marché
- `readSheet()` utilise `?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING` — critique pour éviter prix 2 FCFA/kg et dates sérialisées
- **Onglet Prix** : hero card prix actuel en grand + badge tendance (`↑ +150 FCFA vs préc.`) + badge vs objectif
- **Courbe simplifiée** : ligne or épaisse, seul le dernier point highlighted (cercle blanc+or), dates premier/dernier seulement, ligne objectif tiretée verte avec prix à droite
- **Bannière alerte** si dernier prix < objectif
- Pas de boutons filtre foirail (supprimés — inutiles), pas de band bas/haut, pas de labels sur chaque point
- Formulaire saisie : Date + Foirail (select) + Foirail custom si "Autre" + Prix bas/moy/haut
- **Simulateur** : seuil de rentabilité `pxSeuil = ceil(cTotal / (nb * sp * (1-comm/100)))` + badge `_vsSeuilMkt` (% vs seuil)
- **Fiche commerciale** (`S.sub='comm'`) : lecture seule pour fondateur/rga/commerciale — poids moyen actuel (`LIVE.pesees[length-1]` par bête), prix de référence, seuil rentabilité, projection poids fin cycle, signal commercial 🟢/🟡/🔴 — accessible depuis onglet Marché
- Partage WhatsApp synthèse + KPI
- Export PDF rapport mensuel

### Prix aliments (fondateur / rga / commerciale)
- Onglet "Prix aliments" dans Marché — feuille `Suivi_Aliments` (Date, Type, Prix/kg)
- `loadAlimPrix()` : lit depuis `SID.fondateur || SID.commerciale || SID.rga`, filtré par `CYCLE.dateDebut`
- Dernier prix par type affiché + historique + rapport mensuel partageable (📤)
- Formulaire saisie : Date + Type (datalist) + Prix/kg → `doSubmit('alim')`

### Calendrier SOP vétérinaire (fondateur / rga / gérant lecture)
- Protocoles calculés depuis `CYCLE.dateDebut` — J15 vaccin, J30 déparasitage, J60 balnéation…
- Statut ✅ fait / 🔔 à venir / ⚠️ en retard calculé automatiquement
- **Tolérance ±3 jours** (pas ±7j) — corrigée dans 4 endroits : sopvet calendrier, compteur `_cd`, vue protocole Saisie, `_sopInlineSave`
  - `CYCLE.gonogo = {cash, betes, contrats, infra, securite}` — réinitialisé au reset cycle
  - `CYCLE.numCnaas` persisté `Config_App` et `Config_Cycle!S1`
  - **Input CNAAS** : `oninput` stocke sans `r()`, `onblur` déclenche `r()` — évite saut clavier
- **SOP véto** tolérance **±3 jours** (pas ±7j) dans 4 endroits : sopvet calendrier, compteur `_cd`, vue protocole Saisie, `_sopInlineSave`
- **Formulaire inline (santé)** : mini-form bête + résultat directement dans la carte, SANS changer de page
  - Déclenché par `_sopValider(idx)` (sante) → `S._sopInlineIdx = idx`
  - Validé par `_sopInlineSave(idx)` → écrit dans `HISTORY` ET dans `Sante_Mortalite!A:I` (tous SIDs)
- **Pesée SOP** : `_sopValider(idx)` (pesee) → `S._sopCtx = {label, j}` + `S.sub = 'pesee'`
  - Bannière contextuelle aff ichée dans le form pesée
  - `S._sopCtx` nettoyé après soumission réussie (`_submitActual` > `if(type==='pesee') S._sopCtx = null`)
- **Compteur double** : `✅ X · ⚠️ Y / total` (à temps vs tardifs) dans l'en-tête de l'onglet
- Entier personnalisable : fondateur peut ajouter/supprimer/modifier étapes
- Protocole personnalisé persisté dans `Config_App` JSON clé `sopProtocol`
- `SOP_PROTOCOL_DEFAULT` = tableau de référence standard si pas de personnalisation
- **L'éditeur de protocole est UNIQUEMENT dans Livrables > SOP Véto** (il a été retiré de Livrables > Objectifs car doublon)

### Guide situationnel (viewGuide)
- `viewGuide()` — accessible uniquement au Gérant depuis l’onglet Guide
- Les autres rôles utilisent leurs écrans opérationnels sans onglet Guide
- **Guide gérant** : liste des actions prioritaires du jour (SOP, fiche, pesée…)
- **Guide fondateur / rga** : vue analytique synthétique + indicateurs de performance
- **Guide commerciale** : fiche de vente rapide, signal marché, poids projeté
- `_dpjG` = jours depuis dernière pesée — lit `LIVE.pesees[LIVE.pesees.length-1]` (plus récente) — badge retard pes\u00e9e

### Sécurité stock — double guard
- **`doSubmit('stock')`** : avant soumission, simule le stock résultant en replaying `STOCK_MVTS` + nouveaux mouvements du panier → bloque si solde < 0 pour un type d'aliment avec message `'err:Stock insuffisant — type...'`
- **`addStockLigne()`** : v\u00e9rifie solde actuel (`calcStockParAliment()[type]`) avant d'ajouter la consommation en panier — modale d'alerte si insuffisant
- Les deux guards sont indépendants et complémentaires

### calcSemaine() — ancre lundi
- La semaine courante est calculée depuis `CYCLE.dateDebut` en comptant les **lundis** \u00e9coul\u00e9s
- Démarrage en cours de semaine = semaine 1 jusqu'au lundi suivant
- `calcSemaine()` retourne un entier \u2265 1 (ou 1 si pas de `dateDebut`)


- Carte dans Livrables → Objectifs
- **Zootechniques** : `gmqCible` (vert), `gmqWarn` (orange), `poidsCible`, `poidsVenteMin`, `tauxMortMax`
- **Financiers** : `coutRevientMax`, `margeParBeteMin`, `alerteSeuilTreso`
- Tous lus depuis `CYCLE.*` avec fallback (défauts codés dans objet CYCLE initial)
- `saveObjectifs()` → `appendRow()` dans `Config_App` pour chaque valeur (last-wins)
- Propagation immédiate dans tous les KPI, alertes, sidebar, PDF, IA

### Bêtes décédées (tous rôles)
- `LIVE.deceased[]` : IDs des bêtes décédées ce cycle
- **Persisté** en localStorage `boanr_deceased` — survit aux reconnexions
- Peuplé dans `loadLiveData()` depuis `Sante_Mortalite` col G = 'OUI', col B = IdBete
- `LIVE.beteIds` filtré automatiquement après `loadPesees()`
- `rebuildBeteList()` filtre également `LIVE.deceased`
- Remis à zéro (localStorage + mémoire) aux 3 endroits de reset de cycle

### IC et GMQ prédictif (section Bêtes)
- IC (Indice de Consommation) = kg aliment total / kg gain — code couleur ≤8/≤12/>12
- GMQ prédictif = régression linéaire sur 4 dernières pesées → projection poids fin cycle

### Rapports mensuels partageables
- `_rapportFoirail()` : regroupé par foirail, mois courant, min/moy/max + trend
- `_rapportAlim()` : par type, delta vs mois précédent, coût ration estimé
- `shareRapport(txt, title)` : `navigator.share` → `clipboard.writeText` → `execCommand`

---

## Historique commits récents (ordre chronologique)

| Commit | Description |
|---|---|
| `2fd764a` | **fix** : `LIVE.pesees[0]` → `[length-1]` (dernière pesée) dans viewDash + viewGuide + viewMarche comm ; typo `brûlés` dans simulateur |
| `f10973a` | **fix** : double guard anti-sur-consommation stock — `doSubmit` (simule stock résultant avant accept) + `addStockLigne` (vérifie solde actuel) |
| `1adb2d1` | **feat** : KPI fraîcheur pesée (J depuis dernière pesée), dépenses réalisées simulateur, fiche commerciale lecture (viewMarche), guide situationnel (viewGuide), renommage fallou→commerciale |
| `b6bb8e6` | **fix** : init simulateur complet (toutes variables reset), reset cycle complet, Cycle N° affiché dans 4 emplacements |
| `f1ef90e` | **fix** : `calcSemaine()` ancré sur lundi (lundi = jour pivot semaine), variables simulateur init, Cycle N° dynamique |
| `a8705a8` | **audit passe 3** : 5 bugs — `_jourDepuis` NaN alertes (Date.UTC), `_betesV2 >= 0`, STOCK_MVTS kg=0, `joursSince` Date.UTC, `_joursDepuisDebut` fallback retournait 7 |
| `0580668` | **audit passe 2** : 3 bugs — `_joursDepuisDebut` helper, `_alertGmqChute` Date.UTC (2 occurrences), bouton PDF role-gated fondateur/rga |
| `51f5fee` | **audit passe 1** : 7 bugs — Go/No-Go /8, KPI `objGMQ`, `cVetPeriode` prorata, `f.sem` bilan, `Object.values` ES5, GMQ alert DST, santé décès → incident G3 |
| `55e01a2` | fix: semaine bloquée à 1 — `calcSemaine()` utilise `Date.UTC` |
| `8599ed6` | feat: SOP veto inline form + seuil 21j + compteur double, retire SOP des Objectifs (doublon) |
| `2d7eebe` | fix: cohérence GMQ — toutes formules inline unifiées vers MOCK.gmq (source canonique) |
| `7acd693` | fix: SOP véto validation — 3 niveaux selon délai (OK / avertissement 8-14j / bloqué >14j) |
| `85d7e9f` | fix: cohérence dashboard KPI vs sidebar — tréso seuil dynamique, score santé gmqCible |
| `75f1f1e` | feat: guide retour dashboard, fix C003 deceased cycle, SOP véto valider gérant, formules PDF |
| `dd5c3c7` | fix: MOCK.betes seed depuis localStorage au démarrage + guides MAJ |
| `14468d4` | feat: onglet Guide par rôle + 4 guides HTML imprimables en PDF |
| `7db6560` | feat: Objectifs — card Marché & Ration (prixAlim + objectifPrix + mix ration lié + badge date) |
| `0a96562` | **fix** : calBadge (fiche du jour + SOP) — couleurs adaptatives thème clair/sombre |
| `95c84d2` | **fix** : accordéon cycles — lisibilité thème sombre et clair (couleurs adaptatives JS) |
| `42cf4e8` | **fix** : light mode — sb-ko rouge visible + fonds accordéon cycles lisibles |
| `cadc03a` | **feat** : historique cycles — accordéon compact (tap pour déplier), `S._cycleExpanded` |
| `abb94ee` | **fix** : accolade manquante dans viewLiv sub=cycles — corrige page blanche au login |
| `8728afb` | **feat** : archives cycle enrichies — 28 colonnes (A:AB), formulaire clôture `pageClotureCycle`, bénéfice net, ROI annualisé |
| `d221b76` | fix: incident — description optionnelle, seul le type est obligatoire |
| `573e0fc` | feat: header + tabs hide-on-scroll (option B) |
| `c0f3b1e` | **fix** : CNAAS oninput→onblur (évite saut clavier) + docs mis à jour |
| `8f676ef` | fix: cycle non démarré (dateDebut vide modale), GMQ diviseur peseeFreq, parseISO dates locales |
| `79eb9a5` | refactor: suppression redondances SOP — calendrier fusionné dans sopvet (Livrables) |
| `aecfc6e` | fix: guide commerciale (auth fallou→commerciale) |
| `da21daa` | feat: sidebar statuts ✓/✗ + dates rouges |
| `66f61c1` | fix: sidebar pattern `[info] ✓` / `[info] ✗` cohérent |
| `34073f9` | fix: supprime bouton retour superflu dans viewGuide |
| `2ce5935` | fix: guides PDF accessibles (vercel.json + rename fallou→commerciale) |
| `bf18af4` | **fix** : SOP ±7j → **±3j** (4 occurrences) + **GoNoGo refonte** (3 auto + 5 manuel, /8) + supprime .py orphelins |
| `51b9020` | **fix** : audit global 6 bugs — `_syncConfigApp` incomplet, `loadLiveData` numCnaas/gonogo, `Config_Cycle!A1:S1`, 4 fonctions mortes supprimées, `resetSop()` lastSopDate |
| `01d562e` | **feat** : sidebar refonte logique indicateurs — stock=niveau, pesée=cycle, incidents=ouverts, santé=mortalité, RGA 48h |
| `45fc6ea` | **fix** : clavier ne saute plus dans les inputs — `oninput+r()` → `onchange` (simu, configs, mix ration) |
| `4334fae` | **fix** : perte cycle à la réinitialisation — backup localStorage + archivage dans getTok + retry au démarrage |
| `8512048` | **fix** : sidebar gérant — supprime boutons Fiche/SOP/Pesée inutiles + fréquence pesée réservée fondateur |
| `337c697` | **fix** : sb-foot gérant invisible — div orphelin qui fermait sb-body prématurément |
| `c0f3b1e` | **fix** : CNAAS oninput→onblur (évite saut clavier) + docs mis à jour |
