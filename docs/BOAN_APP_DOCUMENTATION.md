# BOAN — Documentation Complète de l'Application
> Version 1.4 — Mise à jour Septembre 2026 (navigation par rôle, stock et historique des cycles)
> Branche de référence : `main` · App en prod : `https://boan-app-9u5e.vercel.app`
> Codebase : `index.html` ~9 600 lignes · ES5 strict (`var`, pas `const`/`let`/arrow)

---

## Philosophie de l'application

BOAN doit rester une application de gestion d'élevage concentrée sur la production, la santé et la décision. Ses principes clefs sont :

- **Simplicité d'usage** pour le gérant terrain, avec une navigation claire et des formulaires rapides.
- **Fiabilité multi-acteurs** : les données saisies par le gérant sont visibles et exploitables par le fondateur, le RGA et la commerciale.
- **Résilience hors réseau** : les saisies sont persistées localement, puis automatiquement synchronisées dès que la connexion revient.
- **Traçabilité des processus vétérinaires** : le protocole SOP n'est pas seulement une checklist, c'est un suivi d'actions temporelles réelles avec labels et règles de reset.
- **Pilotage stratégique** : le tableau de bord et les livrables doivent fournir à la direction des signaux clairs, des alertes actionnables et une vue de cycle cohérente.

## Audit et correctifs récents

Le correctif actuel renforce la cohérence entre le flux de saisie SOP et le suivi des livrables :

- Les saisies SOP santé héritent d'un `sopLabel` explicite et sont désormais liées au protocole vétérinaire dans `Livrables > SOP Véto`.
- Le reset cycle du fondateur efface correctement les états persistés (`CYCLE._last*`, `sopResetAt`, contexte SOP) pour éviter les marqueurs obsolètes.
- La documentation produit est mise à jour pour refléter ces règles de comportement et renforcer la confiance du directeur général dans l'application.

## Table des matières

0. [Vue d'ensemble](#0-vue-densemble)
1. [Architecture technique](#1-architecture-technique)
2. [Stack & infrastructure](#2-stack--infrastructure)
3. [Rôles & permissions](#3-rôles--permissions)
4. [Schémas de données Google Sheets](#4-schémas-de-données-google-sheets)
5. [Variables globales & état applicatif](#5-variables-globales--état-applicatif)
6. [Cycle de vie — démarrage & rendu](#6-cycle-de-vie--démarrage--rendu)
7. [Authentification & sécurité](#7-authentification--sécurité)
8. [API serverless (Vercel)](#8-api-serverless-vercel)
9. [Navigation & routage](#9-navigation--routage)
10. [Fonctionnalités par onglet](#10-fonctionnalités-par-onglet)
11. [Système offline & synchronisation](#11-système-offline--synchronisation)
12. [PWA & Service Worker](#12-pwa--service-worker)
13. [Fonctions utilitaires — index complet](#13-fonctions-utilitaires--index-complet)
14. [Patterns de code & conventions](#14-patterns-de-code--conventions)
15. [Variables d'environnement](#15-variables-denvironnement)
16. [Déploiement & opérations](#16-déploiement--opérations)
17. [Risques connus & dette technique](#17-risques-connus--dette-technique)
18. [Inventaire des fichiers](#18-inventaire-des-fichiers)

---

## 0. Vue d'ensemble

**BOAN** (BOvin ANalytics) est une application de gestion d'élevage bovin d'embouche au Sénégal (Thiès). Elle permet à 4 profils utilisateurs de saisir, suivre et analyser un cycle d'engraissement de A à Z : achat des bêtes → suivi quotidien → pesées → santé → vente au foirail.

**Contexte terrain** :
- Gérant à Thiès (réseau mobile 3G/4G intermittent, smartphone Android budget)
- Fondateur en France (pilotage à distance, décisions financières)
- RGA à Dakar (contrôle qualité données)
- Commerciale au foirail (relevé des prix de vente)

**Contraintes techniques** :
- Zéro dépendance npm côté client — tout est dans un seul fichier HTML
- ES5 strict obligatoire (`var` uniquement — pas `const`, `let`, `=>`)
- Offline-first : le gérant doit pouvoir saisir sans réseau
- Budget Vercel Hobby (timeout 10s par function serverless)
- Budget SendGrid Free (100 emails/jour)
- Emails plain text uniquement (Orange Sénégal filtre HTML)

---

## 1. Architecture technique

```
┌──────────────────────────────────────────┐
│              CLIENT (SPA)                │
│                                          │
│  index.html (~8 623 lignes)              │
│  ├─ CSS inline (<style>)                 │
│  ├─ HTML : <div id="splash"> + <div id="app">
│  └─ JS : <script> — tout le code ES5    │
│      ├─ Globals (CYCLE, MOCK, LIVE, S...)│
│      ├─ Auth (doLogin, getTok)           │
│      ├─ Data (loadLiveData, readSheet,   │
│      │        appendRow, writeAll)       │
│      ├─ Views (viewDash, viewSaisie,     │
│      │         viewLiv, viewMarche,      │
│      │         viewGuide + sidebar)      │
│      ├─ Forms (doSubmit, _submitActual)  │
│      ├─ Exports (PDF, WhatsApp)          │
│      └─ Utilities (dates, fmt, helpers)  │
│                                          │
│  manifest.json — PWA manifest            │
│  sw.js — Service Worker (cache + offline)│
│  guides/*.html — PDF guides par rôle     │
└──────────────┬───────────────────────────┘
               │ HTTPS
               ▼
┌──────────────────────────────────────────┐
│          VERCEL (Serverless)             │
│                                          │
│  /api/auth.js      — Login + session     │
│  /api/token.js     — retiré (410)        │
│  /api/sheets.js    — Proxy Sheets API    │
│  /api/ai.js        — Proxy Claude API    │
│  /api/change-password.js — Gestion MDP   │
│                                          │
│  vercel.json — SPA rewrite rules         │
└──────────────┬───────────────────────────┘
               │ REST API
               ▼
┌──────────────────────────────────────────┐
│         SERVICES EXTERNES                │
│                                          │
│  Google Sheets API v4 — base de données  │
│  Anthropic Claude — IA analyse cycle     │
│  Open-Meteo — météo Thiès               │
│  (Futur) SendGrid — emails notifications│
└──────────────────────────────────────────┘
```

**Modèle de rendu** : `r()` reconstruit l'intégralité du DOM à chaque changement d'état via `innerHTML` sur `<div id="app">`. Pas de Virtual DOM, pas de framework. Le focus et la position du curseur sont préservés manuellement avant/après le rendu.

**Base de données** : 4 Google Spreadsheets (un par rôle), synchronisés par des écritures multi-sheets (`writeAll()`). Pas de base de données serveur.

---

## 2. Stack & infrastructure

| Couche | Technologie | Détail |
|---|---|---|
| **Frontend** | HTML/CSS/JS vanilla | Fichier unique `index.html`, ES5 strict |
| **Fonts** | Google Fonts Inter | 400/500/600/700 |
| **PDF** | jsPDF 2.5.1 | CDN `cdnjs.cloudflare.com` |
| **Backend** | Vercel Serverless Functions | 5 endpoints Node.js (CommonJS) |
| **Hosting** | Vercel Hobby | Auto-deploy depuis GitHub main |
| **BDD** | Google Sheets API v4 | 4 spreadsheets, Service Account (RS256 JWT) |
| **Auth** | HMAC-SHA256 session tokens | 8h TTL, pas de cookies |
| **IA** | Anthropic Claude (claude-sonnet-4-20250514) | Via proxy `/api/ai` |
| **Météo** | Open-Meteo API | Thiès 14.79°N, -16.93°W |
| **PWA** | manifest.json + sw.js | Standalone, portrait, cache boanr-v2 |
| **Formatage Sheets** | Google Apps Script | `boan_sheets_format.gs` (exécution manuelle) |

**Limites critiques** :
- Vercel Hobby : **10 secondes** par function serverless
- Google Sheets API : **100 requêtes/100 secondes** par utilisateur
- Pas de WebSocket — polling `loadLiveData()` toutes les 5 min

---

## 3. Rôles & permissions

### 3.1 Table des rôles

| Rôle | Login par défaut | Localisation | Accès | SID |
|---|---|---|---|---|
| **fondateur** | `fondateur` | France | Tout | `SID.fondateur` |
| **gerant** | `gerant` | Thiès, Sénégal | Dashboard + Saisie + Guide | `SID.gerant`, `SID.fondateur` |
| **rga** | `rga` | Dakar | Dashboard + Livrables | `SID.gerant`, `SID.fondateur` |
| **commerciale** | `fallou` ou `commerciale` | Foirail | Dashboard + Marché | `SID.fondateur` |

### 3.2 Matrice des onglets

| Onglet | Fondateur | Gérant | RGA | Commerciale |
|---|---|---|---|---|
| Dashboard | ✅ | ✅ | ✅ | ✅ |
| Saisie | ✅ | ✅ | ❌ | ❌ |
| Livrables | ✅ | ❌ | ✅ | ❌ |
| Marché | ✅ | ❌ | ✅ | ✅ |
| Guide | ❌ | ✅ | ❌ | ❌ |

Le Guide intégré est réservé au Gérant. Dans Livrables, les sous-onglets **Trésorerie** et **Go/No-Go** sont réservés au Fondateur ; la RGA conserve les outils de contrôle, dont **Cycles**.

### 3.3 Matrice des écritures Sheets

| Données | Gérant → | Fondateur → | RGA → | Commerciale → |
|---|---|---|---|---|
| Fiche_Quotidienne | ✅ | ✅ | — | — |
| SOP_Check | ✅ | ✅ | ✅ | — |
| Stock_Nourriture | ✅ | ✅ | — | — |
| Incidents | ✅ | ✅ | ✅ | — |
| Pesees | ✅ | ✅ | — | — |
| Sante_Mortalite | ✅ | ✅ | ✅ | — |
| Hebdomadaire | ✅ | ✅ | ✅ | — |
| Suivi_Marche | — | ✅ | — | ✅ |
| Suivi_Aliments | — | ✅ | ✅ | ✅ |
| KPI_Mensuels | — | ✅ (auto) | — | — |
| Config_Cycle | — | ✅ (sync all 4) | — | — |
| Config_App | — | ✅ | — | — |

### 3.4 Passwords

- Mots de passe initiaux : variables d'environnement Vercel (`PWD_FONDATEUR`, `PWD_GERANT`, `PWD_RGA`, `PWD_FALLOU`)
- Override possible via `Config_Passwords` dans la Sheet Fondateur. Les nouveaux changements sont hachés avec scrypt; les anciens overrides Base64 restent temporairement vérifiables jusqu'à migration autorisée.
- Identifiants login modifiables (`^[a-z0-9_]{3,}$`, min 6 chars pour le mot de passe)
- Le fondateur peut changer tous les mots de passe via le gestionnaire intégré

---

## 3.5 Simplification UI par rôle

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

## 4. Schémas de données Google Sheets

### Aliments du cycle

Les aliments configurables sont **Maïs pilé**, **Ripas**, **Koray** et **Ruminant**. Par défaut, le plan applique 4 kg Ripas + 2 kg Maïs pilé/tête/jour au mois 1, puis 3 kg de chaque/tête/jour dès le mois 2. La quantité configurée de Ruminant est donnée l’après-midi et incluse dans le stock prévisionnel ; elle est nulle par défaut. `Ripas` reste un nom commercial : sa composition doit être confirmée sur l’étiquette ou auprès du fournisseur.

### 4.1 `Config_Cycle` (A1:S1 — 1 seule ligne, 19 colonnes)

Synchronisé par `_syncCycle()` sur les classeurs autorisés au rôle actif.

| Col | Index | Clé | Type | Exemple |
|---|---|---|---|---|
| A | 0 | dateDebut | YYYY-MM-DD | `2026-03-15` |
| B | 1 | nbBetes | nombre | `50` |
| C | 2 | poidsDepart | kg/tête | `275` |
| D | 3 | race | texte | `Djakoré` |
| E | 4 | ration | kg/tête/jour de base (compatibilité M1) | `6` |
| F | 5 | capital | FCFA | `15000000` |
| G | 6 | objectifPrix | FCFA/kg | `1600` |
| H | 7 | budgetSante | FCFA | `200000` |
| I | 8 | veterinaire | texte | `Dr Diop` |
| J | 9 | foirail | texte | `Diamaguène` |
| K | 10 | commission | % | `2` |
| L | 11 | contactUrgence | texte | `+221 77 xxx` |
| M | 12 | peseeFreq | jours | `14` |
| N | 13 | betes | JSON | `[{id:"C1-001",race:"Djakoré",poidsEntree:270,dateIntro:"2026-03-15"}]` |
| O | 14 | stockLines | JSON | `[{type:"Ripas",kg:500}]` |
| P | 15 | dureeMois | mois | `8` |
| Q | 16 | simCharges | JSON | `{salim,svet,ssec,seau,smdo,strans,sassur}` |
| R | 17 | prixAlim | FCFA/kg (prix générique de repli) | `350` |
| S | 18 | numCycle | nombre | `1` |

### 4.2 `Config_App` (A:B — clé/valeur, Fondateur source canonique)

Le Fondateur peut remplacer toute la configuration. Le RGA peut lire l'onglet et mettre à jour uniquement une liste blanche de clés d'objectifs via l'API; il ne dispose pas d'un droit général d'écriture.

| Clé | Type | Description |
|---|---|---|
| `gmqCible` | nombre | Objectif GMQ kg/j |
| `gmqWarn` | nombre | Seuil alerte GMQ kg/j |
| `poidsCible` | nombre | Poids cible vente kg |
| `poidsVenteMin` | nombre | Poids minimum vente kg |
| `tauxMortMax` | nombre | Taux mortalité max % |
| `coutRevientMax` | nombre | Coût revient max FCFA/kg |
| `margeParBeteMin` | nombre | Marge min par bête FCFA |
| `alerteSeuilTreso` | nombre | Plancher de trésorerie en FCFA, 150 000 minimum et par défaut ; alerte si le solde est inférieur |
| `feedPlanVersion` | texte | Identifiant du plan de repas appliqué à tous les rôles |
| `sopProtocol` | JSON | Protocole SOP véto `[{j,ico,label,type,note}]` |
| `sopResetAt` | texte ISO | Date du dernier reset SOP (`CYCLE._sopResetAt` côté application) |
| `numCnaas` | texte | N° police CNAAS |
| `_lastFicheDate` | DD/MM/YYYY | Dernière fiche quotidienne |
| `_lastSopDate` | DD/MM/YYYY | Dernier SOP check |
| `_lastStockDate` | DD/MM/YYYY | Dernier stock |
| `_lastPeseeDate` | DD/MM/YYYY | Dernière pesée |
| `_lastIncDate` | DD/MM/YYYY | Dernier incident |
| `_lastSanteDate` | DD/MM/YYYY | Dernière entrée santé |
| `_lastBilanSem` | nombre | Dernière semaine bilan |
| `ficheFaiteAujourdhui` | DD/MM/YYYY | Marqueur anti-doublon fiche |
| `alimentTypes` | JSON | Types d'aliments personnalisés |
| `_mktUpdated` | texte | Dernière mise à jour prix foirail |
| `gonogo` | JSON | État des 8 points Go/No-Go |

### 4.3 `Config_Passwords` (A:D — auto-créé)

| Col | Nom | Contenu |
|---|---|---|
| A | role | `fondateur` / `gerant` / `rga` / `commerciale` |
| B | password_hash | `scrypt$v1$...` pour les nouveaux changements; les valeurs Base64 historiques restent reconnues temporairement |
| C | updated_at | ISO timestamp |
| D | login_override | Identifiant personnalisé (optionnel) |

### 4.4 Onglets de données (14 onglets)

| Onglet | Colonnes | Plage de saisie | Contenu |
|---|---|---|---|
| `Fiche_Quotidienne` | A:G | A5:G9999 (en-tête ligne 4) | Date, nombre de bêtes, nourris, eau, enclos, incident, renvoi vers l’onglet Incidents |
| `SOP_Check` | A:D | A4:D200 (en-tête ligne 3) | Date, désinfection, stock vérifié, santé vérifiée |
| `Stock_Nourriture` | A:G | A5:G500 (en-tête ligne 4) | Date, aliment, quantité kg (ajout ou solde réel si inventaire), ration troupeau/jour, semaines, alerte, type de mouvement (`INVENTAIRE` ou vide) |
| `Incidents` | A:G | A5:G200 (en-tête ligne 4) | Date, ID bête, type, gravité, description, action, clôturé |
| `Pesees` | A:I | A4:I200 (en-tête ligne 3) | Date, ID, race, poids actuel, poids précédent, gain kg, statut, sopLabel, sopId |
| `Pesees_Suivi` | A:I | A4:I500 (en-tête ligne 1) | Date, heure Dakar, ID bête, type (`RÉELLE`/`ESTIMÉE`), poids kg, TP cm, LC cm, observation, cycle début; créé à la première sauvegarde typée |
| `Sante_Mortalite` | A:K | A5:K200 (en-tête ligne 4) | Date, ID, symptômes, traitement, coût, résultat, décès, BCS, muqueuse, sopLabel, sopId |
| `Hebdomadaire` | A:H | A4:H200 (en-tête ligne 3) | Semaine, nombre de bêtes, nourris, stock (semaines), incidents, poids, alerte, message |
| `Suivi_Marche` | A:E | A4:E200 (en-tête ligne 3) | Date, foirail, prix bas, moyen et haut |
| `Suivi_Aliments` | A:C | A4:C200 (en-tête ligne 3) | Date, type d’aliment, prix/kg |
| `KPI_Mensuels` | A:K | A4:K50 (en-tête ligne 3) | Journal KPI : A date, B événement, D stock net kg, G poids kg, H trésorerie FCFA, I incidents/décès, K note; E:F:J réservées |
| `KPI_Hebdo` | A:J | A4:J50 (en-tête ligne 3) | Semaine, effectif, stock (semaines), champs réservés D:E, incidents, champ réservé G, nourris, champ réservé I, alerte |
| `Historique_Cycles` | A:AC | A:AB synthèse (28 colonnes); AC snapshot JSON; données dès la ligne 2 | Archive cycles source Fondateur |
| `SOP_Protocol` | A:E | J, Ico, Label, Type, Note | Protocole SOP véto |

Dans `Historique_Cycles`, le bénéfice est une estimation : recette saisie moins capital et coût alimentaire suivi; sans recette saisie, il est calculé depuis la trésorerie finale. Les autres dépenses non enregistrées séparément ne sont pas déduites.

### 4.5 Stratégie d'écriture — `appendRow()` intelligent

L'app n'utilise PAS `sheets:append` (Google API) directement car cela briserait le formatage du Google Apps Script.

Pattern `appendRow()` :
1. GET col A de la table range (`TABLE_RANGES[sheet].start` à `.end`)
2. Trouver la première ligne vide (col A vide)
3. PUT les valeurs exactement sur cette ligne

Plages définies dans `TABLE_RANGES` :

| Sheet | Start | End |
|---|---|---|
| Fiche_Quotidienne | A5 | A9999 |
| SOP_Check | A4 | A200 |
| Stock_Nourriture | A5 | A500 |
| Incidents | A5 | A200 |
| Pesees | A4 | A200 |
| Sante_Mortalite | A5 | A200 |
| Hebdomadaire | A4 | A200 |
| Suivi_Marche | A4 | A200 |
| Suivi_Aliments | A4 | A200 |
| KPI_Mensuels | A4 | A50 |
| KPI_Hebdo | A4 | A50 |
| Historique_Cycles | A2 | A200 |
| SOP_Protocol | A5 | A50 |

---

## 5. Variables globales & état applicatif

### 5.1 Variables d'état principal

| Variable | Type | Déclarée | Description |
|---|---|---|---|
| `S` | Object | L1053 | État global de l'application — page, user, tab, sub, formulaires, modales, AI |
| `CYCLE` | Object | L549 | Configuration du cycle actif — 40+ propriétés (bêtes, dates, objectifs, SOP) |
| `MOCK` | Object | L503 | KPI calculés — `{betes, gmq, stock, treso, sem, mois, incidents, kpiDate, tresoSource}` |
| `LIVE` | Object | L2327 | Données fraîches Sheets — `{pesees, beteIds, deceased, alimPrix, prix, incidents, loaded, source}` |
| `SID` | Object | L502 | Spreadsheet IDs par rôle — peuplé après auth |
| `HISTORY` | Array | L622 | 20-100 dernières activités (type, label, icon, date, time, meta) |
| `STOCK_MVTS` | Array | L625 | Mouvements stock locaux — `[{date, type, mode, kg, cycleDebut}]` |
| `SPARK` | Object | L2319 | Données sparkline — `{gmq:[7], stk:[7], treso:[7], betes:[7]}` |
| `METEO` | Object | L1008 | Météo Thiès — `{temp, rain, wind, code, loaded, error, week:[7]}` |
| `MODAL` | Object | L998 | État modal init cycle — `{open, step, data}` (4 étapes) |
| `CONFIRM` | Object | L1000 | Dialogue de confirmation — `{open, msg, cb}` |
| `SB` | Object | L1005 | Sidebar — `{open, tab, closing, _freqDone}` |
| `USERS` | Object | L494 | Mapping rôle → onglets autorisés |
| `ONLINE` | Boolean | L978 | État connexion réseau |
| `boanr_offline_writes` | localStorage | — | File persistante des ajouts Sheets en attente, rejoués après contrôle anti-doublon |
| `LIGHT_MODE` | Boolean | (init) | Mode clair/sombre |

### 5.2 Variables de cache / timestamps

| Variable | Type | Description |
|---|---|---|
| `_lastSyncTS` | Number | Timestamp dernier sync Sheets réussi |
| `_lastFondVisitTS` | Number | Dernière visite fondateur |
| `_lastAutoRefresh` | Number | Dernier auto-refresh (interval 5min) |
| `_lastPrixLoad` | Number | Dernier chargement prix (cache 5min) |
| `_lastAlimLoad` | Number | Dernier chargement prix aliments (cache 5min) |
| `_configAppTabOk` | Boolean | Flag one-shot pour création tab Config_App |
| `LAST_ACTIVITY` | Number | Timestamp dernière interaction utilisateur (auto-logout 8h) |

### 5.3 Constantes

| Variable | Description |
|---|---|
| `LOGO_SVG` | SVG inline du logo "B" vert |
| `SOP_PROTOCOL_DEFAULT` | Protocole SOP par défaut — 11 actes `[{j, ico, label, type, note}]` |
| `RACES_STD` | Races bovines standard Sénégal |
| `AI_QUESTIONS` | Questions prédéfinies pour l'assistant IA |
| `PWD_ROLES` | Labels rôles pour le gestionnaire de mots de passe |
| `TABLE_RANGES` | Plages de lignes par onglet (start/end pour appendRow) |

### 5.4 État des formulaires (sous-objets de `S`)

| Objet | Formulaire | Champs clés |
|---|---|---|
| `S.fi` | Fiche quotidienne | date, nb, nourris, eau, enclos, incident, desc |
| `S.fs` | SOP check | date, net, des, rat, eau, stk, san, prob |
| `S.fst` | Stock | date, mvts[], stockInput, stockKg, rat, _stkAutre |
| `S.fin` | Incident | date, id, type, grav, desc, act, clos |
| `S.fp` | Pesée | date, id, race, raceCustom, poids, prev, datePrev, _autoFilled |
| `S.fsa` | Santé | date, id, sym, tra, cout, res, dec, bcs, muq |
| `S.fb` | Bilan hebdo | sem, nb, nou, stk, inc, poi, msg |
| `S.fm` | Marché (prix) | date, foi, foiCustom, bas, moy, haut |
| `S.falim` | Prix aliments | date, type, prix |
| `S.sn/sp/...` | Simulateur | ~15 champs numériques |

---

## 6. Cycle de vie — démarrage & rendu

### 6.1 Flux de démarrage

```
1. HTML parse → <style> appliqué → #splash affiché
2. <script> exécuté → toutes les variables globales initialisées
   → CYCLE lu depuis localStorage (cache)
   → HISTORY lu depuis localStorage
   → STOCK_MVTS reconstruit depuis localStorage
3. r() appelé → page login rendue
4. Utilisateur saisit login/password → doLogin()
5. doLogin() → POST /api/auth → session token + SIDs
6. loadLiveData() déclenché → 3 étapes progressives :
   Step 1 (bloquant) : Config_Cycle + Config_App
   Step 2 — Vague 1 (parallèle) : Pesees + Stock + KPI + Santé
   Step 3 — Vague 2 (parallèle) : Fiches + Incidents + Bilans + SOP + reste
7. buildHistoryFromSheets() → réconciliation HISTORY local ↔ Sheets
8. fetchMeteo() → météo actuelle + prévisions 7 jours
9. r() → dashboard affiché avec données fraîches
```

### 6.2 Fonction `r()` — le cœur du rendu

```js
function r() {
  // 1. Sauvegarde le focus actuel + position du curseur
  var focusId = document.activeElement && document.activeElement.id;
  var cursorPos = focusId ? document.activeElement.selectionStart : null;

  // 2. Reconstruit tout le HTML
  var html;
  if (S.page === 'login') html = pageLogin();
  else html = pageApp(); // inclut sidebar, modals, confirm, AI, guide...

  // 3. Écrit dans le DOM
  document.getElementById('app').innerHTML = html;

  // 4. Restaure le focus + curseur
  if (focusId) { ... }

  // 5. Anime les compteurs KPI
  animateCounters();

  // 6. Initialise le swipe
  initSwipe();
}
```

> **Impact** : TOUTE mutation de `S`, `CYCLE`, `MOCK`, `LIVE`, `HISTORY`, `SB`, `MODAL`, `CONFIRM`
> suivie d'un appel `r()` provoque un re-rendu complet. C'est le modèle "React sans React".

### 6.3 Auto-refresh & auto-logout

```
setInterval(60s) :
  Si dernière activité > 8h → déconnexion automatique
  Si dernière activité < 30min ET dernier refresh > 5min → loadLiveData()
```

---

## 7. Authentification & sécurité

### 7.1 Flux d'authentification

```
Client                          Serveur Vercel
  │                                  │
  │  POST /api/auth {login,password} │
  │ ────────────────────────────────>│
  │                                  │ vérifie le compte, crée sessionToken HMAC
  │  {sessionToken, user, sid}       │
  │ <────────────────────────────────│
  │                                  │
  │  POST /api/sheets                │
  │  X-Session-Token + action/range  │
  │ ────────────────────────────────>│ vérifie session, rôle, SID et plage
  │                                  │ obtient Google OAuth token côté serveur
  │  {values?, ok, error?}           │
  │ <────────────────────────────────│
```

### 7.2 Session Token

- Format : `base64(JSON_payload).HMAC_SHA256_hex`
- Payload : `{user, exp}` (expiration = login + 8h)
- Signé avec `SESSION_SECRET` (variable d'environnement)
- Vérifié côté serveur dans chaque endpoint (`verifySession()`)
- **Pas de cookie** — stocké en mémoire JS (`S.sessionToken`)

### 7.3 Google API Token

- L’access token OAuth2 est créé et conservé côté serveur par `api/sheets.js`.
- Le navigateur ne reçoit jamais le jeton Google ; il transmet seulement son `X-Session-Token` à `/api/sheets`.
- `/api/token.js` est retiré et répond `410 Gone` pour les anciens clients.

### 7.4 Points de sécurité

| Point | Statut | Détail |
|---|---|---|
| Comparaison timing-safe des MDP | ✅ | `crypto.timingSafeEqual` dans auth.js |
| CORS auth | ✅ | Restreint à `*.vercel.app` + localhost |
| CORS autres endpoints | ✅ | Même politique que auth + `ALLOWED_ORIGINS` (CSV) |
| Stockage MDP override | ⚠️ | Nouveaux changements en scrypt; overrides Base64 historiques encore présents et à migrer |
| Session token | ✅ | HMAC-SHA256, 8h TTL, vérifié serveur |
| Fallback SESSION_SECRET | ✅ | Supprimé: `SESSION_SECRET` requis (>=32) |
| Rate limiting auth | ❌ | Aucun — brute-force théoriquement possible |
| Rôle check /api/ai | ✅ Corrigé localement | Seul le Fondateur peut appeler Claude |
| Rôle check change-password | ✅ | Double auth fondateur (session + re-saisie MDP) |
| XSS | ✅ | `_escHtml()` sur les champs affichés, `safeText` côté serveur (futur) |
| Données Sheets | ⚠️ | Les SIDs donnent accès total au spreadsheet via SA token |

---

## 8. API serverless (Vercel)

### 8.1 `/api/auth.js` (126 lignes)

| Méthode | Corps | Retour |
|---|---|---|
| POST | `{login, password}` | `{sessionToken, user, sid: {fondateur?, gerant?, rga?, fallou?}}` |

- Matching login → rôle (fondateur, gerant, rga, fallou)
- Lecture serveur de `Config_Passwords` pour les overrides de login et les mots de passe hachés; compatibilité temporaire avec les mots de passe Base64 historiques
- Chaque rôle reçoit uniquement les SIDs nécessaires :
  - fondateur : les 4
  - gerant : gerant + fondateur
  - rga : rga + fondateur
  - commerciale : commerciale + fondateur

### 8.2 `/api/token.js` (retiré)

- Répond `410 Gone`; aucun access token Google n’est distribué au navigateur.
- Tous les accès Google passent par `/api/sheets`, qui vérifie la session, le SID, le rôle et la feuille/plage demandés.

### 8.3 `/api/sheets.js` (93 lignes)

| Méthode | Corps | Retour |
|---|---|---|
| POST | `{action, sid, range, values?}` | `{values?}` ou `{updates?}` |

Actions :
- `read` : GET values (UNFORMATTED_VALUE)
- `append` : POST `:append` INSERT_ROWS
- `write` : PUT values (USER_ENTERED)

> Les appels Sheets du client passent uniquement par ce proxy. Les lectures sont limitées par rôle; `Config_Passwords` n’est accessible à aucun rôle via le proxy.

### 8.4 `/api/ai.js` (42 lignes)

| Méthode | Header | Corps | Retour |
|---|---|---|---|
| POST | `X-Session-Token` | `{model?, max_tokens?, system, messages}` | Claude response |

- Proxy vers `api.anthropic.com/v1/messages`
- Modèle par défaut : `claude-sonnet-4-20250514`
- max_tokens par défaut : 2048
- API key jamais exposée au client

### 8.5 `/api/change-password.js` (117 lignes)

| Méthode | Header | Corps | Retour |
|---|---|---|---|
| POST | `X-Session-Token` | `{role, founderPassword, newPassword, newLogin?}` | `{ok:true}` |

- Double vérification : session token + mot de passe fondateur
- Auto-crée `Config_Passwords` si absent
- Écrit/met à jour la ligne du rôle concerné
- Validation : login `^[a-z0-9_]{3,}$`, password ≥ 6 chars

---

## 9. Navigation & routage

### 9.1 Pages

| Page | Rendu par | Condition |
|---|---|---|
| Login | `pageLogin()` | `S.page === 'login'` |
| App | `pageApp()` | `S.page !== 'login'` |

### 9.2 Onglets principaux

Gérés par `S.tab`, changement via `chTab(t)`.

| Tab | Label | Rendu par |
|---|---|---|
| `dashboard` | Dashboard | `viewDash()` |
| `saisie` | Saisie | `viewSaisie()` |
| `livrables` | Livrables | `viewLiv()` |
| `marche` | Marché | `viewMarche()` |
| `guide` | Guide | `viewGuide()` |

### 9.3 Sous-onglets

Gérés par `S.sub`, changement via `chSub(s)`.

| Onglet | Sous-onglets | Détail |
|---|---|---|
| Saisie | `fiche`, `sop`, `stock`, `inc`, `pesee`, `sante`, `bilan`, `protocole` | Formulaires de saisie terrain |
| Livrables | `treso`, `kpi`, `betes`, `incidents`, `objectifs`*, `sopvet`*, `cycles`*, `gonogo` | Tableaux de bord analytiques |
| Marché | `prix`, `alim`*, `sim`, `reco`, `comm`* | Prix, simulateur, recommandations |

\* = restreint à certains rôles

### 9.4 Navigation par geste

`initSwipe()` détecte les swipes horizontaux (seuil 50px) pour changer d'onglet avec animation `slideLeft`/`slideRight`.

### 9.5 Modales & overlays

| Overlay | Variable | Déclencheur |
|---|---|---|
| Init cycle wizard | `MODAL.open` | Pas de cycle existant ou reset |
| Confirmation dialog | `CONFIRM.open` | `showConfirm(msg, cb)` |
| AI assistant | `S._aiOpen` | Bouton dashboard fondateur |
| Guide gérant | `S._guideOpen` | Bouton guide gérant |
| Password manager | `S._pwdMgrOpen` | Sidebar fondateur |
| Reset cycle | `S._resetPwdOpen` | Sidebar fondateur |
| Sidebar | `SB.open` | Bouton ☰ hamburger |

---

## 10. Fonctionnalités par onglet

### 10.1 Dashboard (`viewDash()`)

**Tous rôles** :
- En-tête cycle : nom, semaine, durée, date début
- Grille KPI 4 cartes : Bêtes vivantes, GMQ réel, Stock semaines, Tréso/Santé
- Barre de progression cycle
- Bloc alertes contextuelles (mortalité, GMQ chute, stock critique, tréso basse, incidents ouverts, prix seuil)
- Synthèse stock aliment
- Fil d'activité récente (10 dernières entrées)

**Fondateur/RGA** :
- Bloc rentabilité : CA projeté, charges, bénéfice, marge/bête, ROI
- Saisies du gérant : dernière fiche, dernier SOP, dernier stock (fraîcheur badge)
- Bouton export PDF KPI + partage WhatsApp
- Bouton analyse IA

**Gérant** :
- Tâches actives : fiches/SOP/stock manquants avec boutons d'action directs

### 10.2 Saisie (`viewSaisie()`)

8 formulaires de saisie terrain :

| Formulaire | Rôle principal | Anti-doublon | Champs clés |
|---|---|---|---|
| **Fiche quotidienne** | Gérant | 1x/jour | Date, nb bêtes, nourris/eau/enclos/incident (OUI/NON) |
| **Contrôle SOP** | Gérant | Dès le début du cycle, puis 14 jours après chaque validation | Désinfection, vérification du stock et de la santé. S’ajoute à la fiche lorsqu’il est dû et reste dû jusqu’à validation. |
| **Stock** | Gérant | Multi/jour (type unique) | Select natif aliments (6 défauts + personnalisés) + quantité + ration/j |
| **Incident** | Gérant | 1x/bête/type | **Bête optionnelle** + type + gravité (1-3) + description + action |
| **Pesée** | Gérant | 1x/bête/semaine | Bête + race + poids actuel + auto-fill précédent → calcul gain/GMQ |
| **Santé** | Gérant | 1x/bête/symptôme | Bête + symptômes + traitement + coût + résultat + décès? + BCS + muqueuse |
| **Bilan hebdo** | Gérant | 1x/semaine | Résumé semaine + message libre + partage WhatsApp |
| **Protocole SOP** | Fondateur/RGA | — | Calendrier actes vétérinaires, validation inline, CRUD actes |

### 10.3 Livrables (`viewLiv()`)

Trésorerie est disponible à la Direction et à la RGA : budgets/dotations et consommé d’ouverture Direction uniquement, dépenses réelles Direction/RGA, épargnes Direction uniquement. Le journal est append-only et le pool commun mutualise les reliquats sans les recompter dans le budget mensuel total. Le détail du suivi des enveloppes et le journal du mois sont repliables indépendamment.

Sous-onglets d'analyse (selon le rôle) :

| Sous-onglet | Contenu |
|---|---|
| **Trésorerie** | Budget mensuel par poste, pool commun reporté, dépenses réelles (Direction/RGA) et épargnes privées Direction |
| **KPI** | Barres Actuel vs Objectif (GMQ, stock, bêtes, poids) + CA projeté + coût/kg + marge/bête |
| **Bêtes** | Courbe de croissance SVG par animal + poids/projection + seuil rentabilité + IC + date vente projetée |
| **Incidents** | Liste incidents ouverts/clôturés + interface de clôture + synthèse statistique |
| **Ventes** | Livrables, ventes et suivi des tâches commerciales |
| **Contacts** | Références opérationnelles, dont le contact RGA |
| **Go/No-Go** | 8 critères (Fondateur uniquement) : véto, CNAAS, incidents, cash, bêtes, contrats, infra, sécurité |
| **Objectifs** | Éditeur d'objectifs zootechniques + financiers + marché (persistés Config_App) |
| **SOP Véto** | Éditeur de protocole vétérinaire + calendrier fusionné + historique validations |
| **Cycles** | Cycle actif et cycles clôturés depuis `Historique_Cycles` |

Les vues sont rendues indépendamment : une erreur dans Rapports ou un autre onglet ne doit pas bloquer la navigation globale. Le changement d’onglet ferme l’aperçu Rapports et Rapports ne déclenche aucun chargement Marché.

### 10.4 Marché (`viewMarche()`)

5 sous-onglets prix & simulation :

| Sous-onglet | Contenu |
|---|---|
| **Prix** | Carte prix héros + courbe SVG + historique groupé par date + alertes saisonnières + formulaire saisie |
| **Aliments** | Derniers prix par type + historique 5 dernières entrées + rapport mensuel + formulaire |
| **Simulateur** | P&L complet : 10+ paramètres (bêtes, poids, prix, charges détaillées) → CA, charges, bénéfice, marge, ROI |
| **Recommandations** | Signal vente individuel par bête (vendre/attendre) + signal global marché + saisonnalité |
| **Commission** | Résumé commercial (nb bêtes, poids, GMQ, seuil, signal) — lecture seule |

### 10.5 Guide (`viewGuide()`)

Guide opérationnel adapté au rôle :

| Rôle | Sections |
|---|---|
| **Gérant** | Tâches quotidiennes + vendredi bilan + stock livraison + pesée + règles absolues + guide interactif modal |
| **Fondateur** | Checklist démarrage + pilotage hebdo + décision vente + revue paramètres |
| **RGA** | Contrôle hebdo qualité + contrôle mensuel + préparation recommandation vente + lexique (GMQ, coût, marge, mortalité) |
| **Commerciale** | Cadence relevés + comment saisir + signaux déclenchement vente |

**PDF** : 4 fichiers HTML dans `/guides/` (fondateur.html, gerant.html, rga.html, commerciale.html)

### 10.6 Sidebar (`buildSidebar()`)

Panneau latéral droit (300px) avec 4 sous-onglets temporels :

| Sous-onglet | Gérant | Fondateur | RGA | Commerciale |
|---|---|---|---|---|
| **Aujourd'hui** | Météo + calendrier saisies + stock | KPI + saisies gérant + raccourcis | Données reçues | Dernier prix + commission |
| **Semaine** | Calendar dots + GMQ + fiches | Bilan + incidents + GMQ | GMQ + mortalité | Prix + commission |
| **Mois** | GMQ trend + SOP conformité | Dépenses + projections | SOP conformité + pesée | Commission historique |
| **Cycle** | Score santé + historique | Avancement + ROI + boutons admin | Avancement global | — |

**Pied** : Dot online/offline + toggle light/dark + bouton Actualiser + Déconnexion

---

## 11. Système offline & synchronisation

### 11.1 Détection réseau

```js
window.addEventListener('online', function() {
  ONLINE = true;
  _flushOfflineWrites().then(function() { refreshActorData(true); });
});
window.addEventListener('offline', function() { ONLINE = false; r(); });
```

### 11.2 File d'attente offline

Les ajouts aux journaux tabulaires passent par `appendRow()`. Avant l'écriture Sheets,
la ligne complète et son SID sont enregistrés dans `boanr_offline_writes`. Chaque
entrée conserve la ligne cible quand elle est connue. À la reprise, `_replayOfflineWrite()`
relit cette ligne : si elle contient déjà les valeurs attendues, l'entrée est acquittée
sans nouvel ajout; si elle est vide, elle est écrite; si elle a été prise par une autre
écriture, une nouvelle ligne libre est réservée.

La file n'est retirée qu'après confirmation ou vérification de l'écriture. Une erreur
de réseau ou une fermeture pendant la requête ne supprime donc pas la saisie. Les
écritures en attente sont également fusionnées aux lectures locales, et le badge de
synchronisation les signale. Chaque classeur conserve sa propre entrée; la reprise
n'envoie que les SIDs disponibles pour la session courante. Les écritures de
configuration de cycle suivent leur mécanisme distinct de reprise.

### 11.4 Cache localStorage

| Clé (préfixe `boanr_`) | Contenu | TTL |
|---|---|---|
| `cycle` | Objet CYCLE complet | Jusqu'au prochain loadLiveData |
| `history` | Tableau HISTORY | Idem |
| `stock_mvts` | STOCK_MVTS | Idem |
| `offline_writes` | Écritures de journaux non confirmées, avec SID et ligne cible | Jusqu'à confirmation |
| `last_fond_visit_ts` | Timestamp | Permanent |
| `light` | Boolean mode clair | Permanent |
| `sinistres_ouverts` | (Futur) Sinistres en cours | Variable |
| `deces_pending` | (Futur) Décès offline | Jusqu'au flush |
| `cfg_*` | (Futur) Cache Config_App | Jusqu'au prochain sync |

---

## 12. PWA & Service Worker

### 12.1 Manifest (`manifest.json`)

```json
{
  "name": "BOANR – Gestion élevage bovin",
  "short_name": "BOANR",
  "display": "standalone",
  "orientation": "portrait-primary",
  "start_url": "/",
  "theme_color": "#1e4a1e",
  "background_color": "#0f1a0f",
  "icons": [{ "src": "data:image/svg+xml,...", "sizes": "512x512", "purpose": "any maskable" }]
}
```

### 12.2 Service Worker (`sw.js` — 51 lignes)

**Install** :
- Cache `/` et `/manifest.json` (cache `boanr-v2`)
- `skipWaiting()` — activation immédiate

**Activate** :
- Supprime les anciens caches
- `clients.claim()` — prise de contrôle immédiate

**Fetch** :
- `/api/*` ou cross-origin → **network-only** (jamais caché)
- Tout le reste → **network-first** avec fallback cache
- Si offline et pas de cache → page HTML inline "Hors ligne — Reconnectez-vous pour utiliser BOANR"

### 12.3 Capacités PWA

| Fonctionnalité | Support |
|---|---|
| Installation (A2HS) | ✅ Android + iOS |
| Mode standalone | ✅ |
| Offline basic | ✅ (page en cache + localStorage) |
| Offline saisie | ✅ (saisies conservées localement, puis synchronisées au retour du réseau) |
| Push notifications navigateur | ❌ Non implémenté |
| Notifications email CNAAS | ✅ `notify-immediate` + `cron` (SendGrid) |
| Background sync | ❌ Non implémenté |
| Vibration (haptic) | ✅ `navigator.vibrate()` |

---

## 13. Fonctions utilitaires — index complet

### 13.1 Dates & temps

| Fonction | Ligne | Description |
|---|---|---|
| `_nowDakar()` | 509 | Retourne `{year,month,day,hour,minute,weekday}` en timezone Africa/Dakar |
| `today()` | 530 | `DD/MM/YYYY` Dakar |
| `todayISO()` | 534 | `YYYY-MM-DD` Dakar |
| `nowHeure()` | 538 | Heure actuelle Dakar |
| `nowJour()` | 539 | Jour semaine Dakar |
| `isoToFr(iso)` | 540 | `YYYY-MM-DD` → `DD/MM/YYYY` |
| `parseISO(iso)` | 542 | ISO → Date sans décalage UTC |
| `calcSemaine()` | 508 | Semaine courante depuis début cycle (lundi-ancré) |
| `semaineISO(date)` | 807 | Numéro de semaine ISO à partir d'un Date |
| `semaineDeDate(ddmmyyyy)` | 814 | DD/MM/YYYY → semaine ISO |
| `joursSince(type)` | 828 | Jours depuis dernière entrée de type donné |
| `_joursDepuisDebut()` | 5118 | Jours réels depuis début cycle |

### 13.2 Stockage local

| Fonction | Ligne | Description |
|---|---|---|
| `lsGet(k)` | 545 | Lit `boanr_[k]` depuis localStorage (JSON parse) |
| `lsSet(k,v)` | 546 | Écrit `boanr_[k]` dans localStorage (JSON stringify, gère QuotaExceeded) |

### 13.3 Formatage & affichage

| Fonction | Ligne | Description |
|---|---|---|
| `fmt(n)` | 1074 | Formatage nombre FR (séparateur milliers) |
| `gc(t,v)` | 1075 | Couleur KPI selon seuils (vert/orange/rouge) |
| `sparkline(data,color,w,h)` | 2305 | SVG sparkline inline |
| `formProgress(filled,total)` | 2296 | Barre de progression formulaire |
| `countFilled(fields)` | 2300 | Compte champs remplis |
| `_escHtml(s)` | 643 | Échappe `& < > "` pour innerHTML |
| `fl(label,input,val)` | 2574 | Wrapper floating-label input (`inputHtml` + `<label>` dans `.fl`) |
| `yn(val,k,obj)` | 2559 | Boutons radio OUI/NON |
| `calBadge(done,msg,resetFn)` | 886 | Badge calendrier fait/à faire |
| `msgHtml()` | 2577 | Message de statut envoi (loading/ok/error) |
| `meteoIcon(code)` | 1042 | Code WMO → emoji météo |
| `_gmqLabel()` | 507 | Label GMQ adaptatif selon données |

### 13.4 Données Google Sheets

| Fonction | Ligne | Description |
|---|---|---|
| `_sessionReady()` | — | Vérifie la session applicative; le jeton Google reste côté serveur |
| `readSheet(sid,range)` | 1274 | Lit une plage Google Sheets |
| `appendRow(sid,range,vals)` | 1213 | Écrit dans la prochaine ligne vide (smart append) |
| `writeAll(sids,range,vals)` | ~1986 | Écrit vers plusieurs sheets en parallèle |
| `loadLiveData()` | 1290 | Chargement progressif en 3 étapes depuis Sheets |
| `loadPesees()` | 2365 | Charge pesées + calcule GMQ |
| `loadPrix(force)` | 2418 | Charge prix foirail (cache 5min) |
| `loadAlimPrix(force)` | 2455 | Charge prix aliments (cache 5min) |
| `_syncConfigApp()` | 2189 | Écrit Config_App vers sheet fondateur |
| `_syncCycle()` | 2247 | Écrit Config_Cycle sur les classeurs autorisés au rôle actif |
| `_syncSopProtocol()` | ~6510 | Réécrit SOP_Protocol (clear + PUT) |
| `buildHistoryFromSheets(...)` | ~1630 | Reconstruit HISTORY depuis 7 sources Sheets |

### 13.5 Soumission formulaires

| Fonction | Ligne | Description |
|---|---|---|
| `doSubmit(type)` | ~1800 | Validation + anti-doublon + confirmation → `_submitActual()` |
| `_submitActual(type)` | ~1920 | Écriture effective vers Sheets |
| `kpiAppend(vals)` | ~2013 | Append KPI_Mensuels |
| `kpiHebdoAppend(vals)` | ~2018 | Append KPI_Hebdo |
| `closeIncident(i)` | 4073 | Ouvre le formulaire de clôture incident |
| `submitCloseInc()` | 4081 | Clôture un incident dans Sheets |
| `saveObjectifs()` | ~6530 | Sauvegarde objectifs vers Config_App |

### 13.6 Anti-doublons

| Fonction | Ligne | Description |
|---|---|---|
| `ficheDejaSoumise()` | 874 | Vérifie si fiche déjà soumise aujourd'hui |
| `marquerFicheAujourdhui()` | 882 | Marque fiche comme faite |
| `sopDejaFait()` | 940 | Vérifie si le SOP est déjà soumis aujourd’hui |
| `bilanDejaFaitCetteSemaine()` | 946 | Bilan soumis cette semaine |
| `peseeDejaFaite(id)` | 821 | Bête déjà pesée cette semaine |
| `faitAujourdhui(type)` | 848 | Type soumis aujourd'hui |
| `stockDejaFaitAujourdhui(type,mode)` | 853 | Stock même type+mode aujourd'hui |
| `incidentDejaEnregistre(id,type)` | 860 | Incident même bête+type |
| `santeDejaEnregistree(id,sym)` | 867 | Santé même bête+symptôme |

### 13.7 Stock & calculs

| Fonction | Ligne | Description |
|---|---|---|
| `calcStockLocal()` | 720 | Calcule semaines de stock depuis STOCK_MVTS |
| `calcStockParAliment()` | 741 | Net kg par type d'aliment |
| `stockSyntheseHtml(compact)` | 749 | Tableau HTML synthèse stock |
| `rebuildAlimList()` | 703 | Reconstruit la liste interne des aliments connus (défauts + CYCLE + STOCK_MVTS) |
| `addStockLigne(mode)` | 2936 | Ajoute une ligne de mouvement stock (lit `S.fst.stockInput` + `stk-kg-inp`) |
| `saveMvts()` | 634 | Persiste STOCK_MVTS en localStorage |

### 13.8 Bêtes

| Fonction | Ligne | Description |
|---|---|---|
| `rebuildBeteList()` | 635 | Peuple le datalist global des bêtes |
| `beteSelect(val,stateKey,extra)` | 2858 | Input autocomplete sélection bête |
| `beteDropdown(val,stateKey,extra,exclude)` | 2908 | Select dropdown sélection bête |
| `beteInputHandler(inp)` | 669 | Handler input bête (filtre dropdown) |
| `beteFocusHandler(inp)` | 681 | Handler focus bête (montre dropdown) |
| `beteBlurHandler(inp)` | 685 | Handler blur bête (cache dropdown) |
| `selectBeteId(el)` | 691 | Sélectionne un ID bête depuis dropdown |
| `_applyGmqToPesees(raw)` | 2332 | Calcule GMQ réel par animal |

### 13.9 Exports & partage

| Fonction | Ligne | Description |
|---|---|---|
| `exportKpiPDF()` | 3505 | PDF A4 dashboard KPI |
| `exportPDF()` | 4121 | PDF A4 rapport mensuel complet |
| `exportSynthesePDF()` | 3720 | PDF A4 synthèse stock |
| `partagerRapportJourWhatsApp()` | 3635 | Rapport jour via wa.me |
| `partagerKpiWhatsApp()` | 3677 | KPI via wa.me |
| `partagerSyntheseWhatsApp()` | 3802 | Synthèse stock via wa.me |
| `partagerAIWhatsApp()` | 3266 | Résultat IA via wa.me |
| `shareRapport(txt,title)` | 7247 | Web Share API / clipboard fallback |

### 13.10 Simulateur

| Fonction | Ligne | Description |
|---|---|---|
| `_calcPxSeuil()` | 5088 | Prix de revient seuil FCFA/kg |
| `_simSet(key,val)` | 5110 | Met à jour un paramètre simulateur + sync |
| `_calcDepSim()` | 5127 | Calcul prorata dépenses simulateur |

### 13.11 Cycle & SOP

| Fonction | Ligne | Description |
|---|---|---|
| `saveCycle()` | 3906 | Sauvegarde cycle (archive ancien, clear sheets, réinit) |
| `_archiveCycle(snap)` | 3878 | Archive cycle dans Historique_Cycles |
| `verifyAndReset()` | 2822 | Ouvre confirmation reset cycle |
| `confirmResetWithPwd()` | 2832 | Vérifie MDP fondateur puis ouvre modal init |
| `_sopEdit(i)` | ~6480 | Édite un acte SOP |
| `_sopDel(i)` | ~6485 | Supprime un acte SOP |
| `_sopSave(isNew)` | ~6490 | Sauvegarde un acte SOP |
| `_sopReset()` | ~6500 | Reset le timer SOP |
| `_sopValider(idx)` | ~6520 | Valide un acte SOP (±7/21j) |
| `_sopInlineSave(idx,tous)` | ~6525 | Sauvegarde santé inline pour un acte SOP |

### 13.12 Divers

| Fonction | Ligne | Description |
|---|---|---|
| `_setPath(path,val)` | 647 | Set propriété nested par chemin string |
| `_applyExtra(extra)` | 656 | Parse "path=value" et appelle _setPath |
| `addHistory(type,label,meta)` | 797 | Ajoute une entrée HISTORY |
| `resetActivity()` | 959 | Reset timestamp dernière activité |
| `haptic(type)` | 2289 | Vibration feedback |
| `toggleLight()` | 2278 | Toggle mode clair/sombre |
| `animateCounters()` | 5084 | Anime les compteurs KPI |
| `initSwipe()` | 2508 | Initialise le swipe horizontal onglets |
| `buildAIContext()` | 2991 | Construit contexte textuel pour Claude |
| `askAI(question)` | 3118 | Appelle Claude via /api/ai |
| `fetchMeteo()` | 1009 | Météo Open-Meteo Thiès |
| `b64u(str)` | 1167 | Base64 URL-safe encode (string) |
| `b64bin(str)` | 1171 | Base64 URL-safe encode (binary) |

---

## 14. Patterns de code & conventions

### 14.1 Conventions ES5 strictes

```js
// ✅ CORRECT
var x = 'hello';
arr.forEach(function(item) { ... });
arr.filter(function(b) { return b.id === id; });

// ⛔ INTERDIT
const x = 'hello';     // → var
let y = 42;             // → var
arr.map(b => b.id);     // → function(b) { return b.id; }
`template ${x}`;        // → 'template ' + x
```

### 14.2 Pattern de rendu

```js
// Toute modification d'état → r()
S.tab = 'saisie';
S.sub = 'pesee';
r(); // re-rendu complet
```

### 14.3 Pattern d'écriture multi-sheets

```js
// writeAll() écrit vers plusieurs sheets en parallèle
writeAll([SID.gerant, SID.fondateur], 'Fiche_Quotidienne!A:G', [
  today(), S.fi.nb, S.fi.nourris, S.fi.eau, S.fi.enclos, S.fi.incident, S.fi.incident === 'OUI' ? 'Voir onglet Incidents' : ''
]);
```

### 14.4 Pattern localStorage

```js
// Toujours utiliser lsGet/lsSet (préfixe boanr_ + JSON + gestion QuotaExceeded)
var data = lsGet('cycle') || {};
lsSet('cycle', CYCLE);
```

### 14.5 Pattern OUI/NON

```js
// Les toggles binaires utilisent les chaînes 'OUI'/'NON' (pas true/false)
yn(S.fi.nourris, 'nourris', 'fi');
// Génère 2 boutons radio, valeur = 'OUI' ou 'NON'
```

### 14.6 Pattern anti-doublon

```js
// Avant chaque submit, vérifier :
if (ficheDejaSoumise()) { S.msg = 'err:Déjà soumise aujourd\'hui'; r(); return; }
```

### 14.7 Pattern de validation

```js
// Validation avant submit dans doSubmit()
if (!S.fp.id) { S.msg = 'err:Sélectionnez une bête'; r(); return; }
if (!S.fp.poids || S.fp.poids <= 0) { S.msg = 'err:Poids invalide'; r(); return; }
```

### 14.8 Pièges connus

| Piège | Description | Impact |
|---|---|---|
| `,,` double virgule | Provoque une page blanche silencieuse sur mobile | Critique |
| `r()` sans mutation | Appeler `r()` sans changer l'état ne fait rien de visible | Confusion |
| `_escHtml` oublié | XSS possible si champ libre affiché sans escaping | Sécurité |
| Session expirée | Le proxy Sheets renvoie une erreur d'authentification; reconnexion requise | Fonctionnel |
| `CYCLE` non sauvé | Si `lsSet('cycle', CYCLE)` oublié → perte au rechargement | Données |
| `appendRow` row overflow | Le tableau complet est maintenant signalé explicitement; aucune ligne occupée n'est écrasée | Corrigé |
| `fl()` corps vide | Si `inputHtml`/`label` omis dans le return → tous les champs `fl()` invisibles (regression `f7a962b`, corrigé `5bad4a0`) | Critique |

---

## 15. Variables d'environnement

### 15.1 Vercel (obligatoires)

| Variable | Utilisée dans | Description |
|---|---|---|
| `PWD_FONDATEUR` | auth.js | Mot de passe fondateur |
| `PWD_GERANT` | auth.js | Mot de passe gérant |
| `PWD_RGA` | auth.js | Mot de passe RGA |
| `PWD_FALLOU` | auth.js | Mot de passe commerciale |
| `SID_FONDATEUR` | auth.js | Google Spreadsheet ID fondateur |
| `SID_GERANT` | auth.js | Google Spreadsheet ID gérant |
| `SA_PRIVATE_KEY` | auth, token, sheets, change-password | Clé privée RSA Service Account Google |
| `SA_CLIENT_EMAIL` | auth, token, sheets, change-password | Email Service Account Google |
| `SESSION_SECRET` | tous les endpoints | Secret HMAC-SHA256 pour session tokens |
| `UPSTASH_REDIS_REST_URL` | sheets | URL REST Upstash pour sérialiser les écritures financières |
| `UPSTASH_REDIS_REST_TOKEN` | sheets | Jeton REST Upstash; requis avec l’URL |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | sheets | Alternative fournie par Upstash via Vercel Marketplace; utilisée uniquement si les deux variables `UPSTASH_REDIS_REST_*` sont absentes |
| `ANTHROPIC_API_KEY` | ai.js | Clé API Anthropic Claude |

Les écritures de trésorerie et d’épargne sont refusées si le verrou partagé Upstash est absent ou indisponible. Aucun repli non atomique vers Google Sheets n’est effectué.

### 15.2 Notifications CNAAS (état réel)

| Variable | Description |
|---|---|
| `SENDGRID_API_KEY` | Clé API SendGrid (emails) |
| `SENDGRID_FROM_EMAIL` | Expéditeur vérifié SendGrid |
| `SENDGRID_TO_FONDATEUR` | Destinataire(s) fondateur (CSV possible) |
| `SENDGRID_TO_RGA` | Destinataire(s) RGA (CSV possible) |
| `NOTIFY_TO` | Destinataires additionnels (CSV) |
| `SENDGRID_TO` | Alias global optionnel (CSV) |
| `CRON_SECRET` | Secret pour sécuriser `/api/cron` |

Endpoints en place :
- `/api/notify-immediate` : envoi immédiat (vente → alerte CNAAS)
- `/api/cron` : digest CNAAS en retard (>=24h), protégé par `CRON_SECRET`
- `/api/_notify` : helpers mutualisés SendGrid/destinataires

### 15.3 GitHub Secrets (futurs)

| Secret | Description |
|---|---|
| `CRON_SECRET` | Même valeur que Vercel, pour GitHub Actions |

---

## 16. Déploiement & opérations

### 16.1 Déploiement

```
GitHub main → Vercel auto-deploy → https://boan-app-ur3x.vercel.app
```

- Chaque push sur `main` déclenche un déploiement automatique
- Pas de CI/CD custom, pas de tests automatisés
- Pas de staging — déploiement direct en production

### 16.2 Google Sheets

- 4 spreadsheets (1 par rôle), partagés en éditeur avec le Service Account
- Formatage initial via Google Apps Script (`scripts/boan_sheets_format.gs`)
- Aucune migration automatique — les colonnes doivent correspondre exactement

### 16.3 Routage Vercel (`vercel.json`)

```json
{
  "rewrites": [
    { "source": "/((?!api/|guides/|manifest\\.json|sw\\.js).*)", "destination": "/index.html" }
  ]
}
```

- Tout → `/index.html` (SPA)
- Sauf : `/api/*` (serverless), `/guides/*` (statique), `/manifest.json`, `/sw.js`

### 16.4 Opérations courantes

| Opération | Comment |
|---|---|
| Changer un mot de passe | Gestionnaire intégré (sidebar fondateur) ou variable Vercel |
| Ajouter une bête au cycle | Modal init (step 4) ou ajout manuel Config_Cycle col C |
| Modifier le protocole SOP | Saisie > Protocole (fondateur/RGA) |
| Exporter les KPI | Dashboard > PDF ou WhatsApp |
| Nouveau cycle | Sidebar fondateur > "Nouveau cycle" (Go/No-Go requis) |
| Vider le cache local | Supprimer les clés `boanr_*` dans localStorage |
| Appliquer le formatage Sheets | Exécuter `formatAllSheets()` dans Google Apps Script |

---

## 17. Risques connus & dette technique

### 17.1 Architecturaux

| # | Risque | Sévérité | Description |
|---|---|---|---|
| R-01 | Fichier unique 8 600 lignes | ⚠️ Élevé | Maintenance difficile, pas de modularité, merge conflicts |
| R-02 | Couplage global | ⚠️ Élevé | ~15 variables globales mutables, toute mutation peut casser une vue distante |
| R-03 | Rendu innerHTML complet | ⚠️ Moyen | Performance OK < 10K lignes, mais pas scalable |
| R-04 | Pas de tests | ⛔ Critique | Zéro test unitaire, zéro test e2e, régression possible à chaque commit |
| R-05 | Pas de staging | ⚠️ Moyen | Production = seul environnement |
| R-06 | Google Sheets comme BDD | ⚠️ Moyen | Limites API (100 req/100s), pas de transactions, pas d'index |
| R-07 | ES5 sans transpiler | ⚠️ Faible | Intentionnel (compatibilité max), mais verbeux et error-prone |

### 17.2 Sécurité

| # | Risque | Sévérité | Description |
|---|---|---|---|
| S-01 | Fallback SESSION_SECRET | ✅ Corrigé | Fallback supprimé, secret obligatoire |
| S-02 | Overrides Base64 historiques | ⚠️ Moyen | Les nouveaux changements sont hachés en scrypt; les anciennes valeurs restent réversibles jusqu'à migration |
| S-03 | Pas de rate limiting | ⚠️ Moyen | Auth brute-force possible (mais sur Vercel = coût) |
| S-04 | CORS large sur token/sheets/ai | ✅ Corrigé | CORS aligné sur allowlist stricte + origines configurables |
| S-05 | /api/ai sans role check | ✅ Corrigé localement | Seul le Fondateur peut appeler le proxy IA |

### 17.3 Données

| # | Risque | Sévérité | Description |
|---|---|---|---|
| D-01 | Rejeu des saisies en attente | ✅ Corrigé | Les écritures sont conservées localement, rejouées sur leurs SIDs autorisés et vérifiées avant rejeu pour éviter les doublons |
| D-02 | appendRow sur plages discontinues ou complètes | ✅ Corrigé | Recherche la première ligne vide réelle et renvoie une erreur si la plage est pleine |
| D-03 | Pas de backup Sheets | ⚠️ Moyen | Google versionne, mais pas de backup externe |
| D-04 | Sync Config multi-acteurs | ⚠️ Faible | Config_Cycle se réconcilie depuis les classeurs accessibles au rôle; pas de verrou inter-classeur |

### 17.4 UX / Fonctionnel

| # | Risque | Sévérité | Description |
|---|---|---|---|
| U-01 | Pas de push notifications navigateur | ⚠️ Moyen | Le gérant doit ouvrir l'app; relai email CNAAS déjà en place |
| U-02 | Pas de mode offline complet | ⚠️ Moyen | Lecture Sheets impossible hors ligne — uniquement les données cachées |
| U-03 | Pas de multi-cycle simultané | ⚠️ Faible | Un seul cycle actif à la fois |
| U-04 | Pas de gestion utilisateurs | ⚠️ Faible | 4 rôles fixes, pas d'ajout/suppression |

---

## 18. Inventaire des fichiers

### 18.1 Fichiers de l'application

| Fichier | Lignes | Rôle |
|---|---|---|
| `index.html` | ~8 623 | SPA — tout le code client |
| `manifest.json` | 16 | PWA manifest |
| `sw.js` | 51 | Service Worker (cache + offline) |
| `vercel.json` | 4 | Config Vercel (rewrites) |
| `api/auth.js` | 126 | Endpoint login |
| `api/token.js` | 62 | Endpoint Google OAuth2 token |
| `api/sheets.js` | 93 | Endpoint proxy Sheets API |
| `api/ai.js` | 42 | Endpoint proxy Claude API |
| `api/change-password.js` | 117 | Endpoint gestion MDP |
| `scripts/boan_sheets_format.gs` | ~400 | Google Apps Script formatage |
| `guides/fondateur.html` | — | Guide PDF fondateur |
| `guides/gerant.html` | — | Guide PDF gérant |
| `guides/rga.html` | — | Guide PDF RGA |
| `guides/commerciale.html` | — | Guide PDF commerciale |

### 18.2 Documentation

| Fichier | Rôle |
|---|---|
| `README.md` | Documentation projet (overview) |
| `docs/DOCUMENTATION_TECHNIQUE.md` | Référence développeur (risques, patterns, schémas) |
| `docs/AI_RESUMPTION_PROMPT.md` | Prompt de reprise IA (snapshot état projet) |
| `docs/NOTIFICATIONS_ROADMAP.md` | Roadmap V2.0 Notifications & Sinistres |
| `docs/BOAN_APP_DOCUMENTATION.md` | **Ce document** — documentation complète |

### 18.3 Scripts utilitaires (temporaires, non déployés)

| Fichier | Rôle |
|---|---|
| `_check.py`, `_fix_*.py`, `_search.py` | Scripts de correction ponctuels (Python) |

### 18.4 Arborescence

```
Boan-app/
├── index.html              # SPA principale (~8 623 lignes)
├── manifest.json           # PWA manifest
├── sw.js                   # Service Worker
├── vercel.json             # Config déploiement Vercel
├── README.md               # Documentation projet
├── api/
│   ├── auth.js             # Login + session
│   ├── token.js            # Google OAuth2 token
│   ├── sheets.js           # Proxy Sheets API
│   ├── ai.js               # Proxy Claude API
│   └── change-password.js  # Gestion MDP
├── docs/
│   ├── DOCUMENTATION_TECHNIQUE.md
│   ├── AI_RESUMPTION_PROMPT.md
│   ├── NOTIFICATIONS_ROADMAP.md
│   └── BOAN_APP_DOCUMENTATION.md
├── guides/
│   ├── fondateur.html
│   ├── gerant.html
│   ├── rga.html
│   └── commerciale.html
└── scripts/
    └── boan_sheets_format.gs
```
