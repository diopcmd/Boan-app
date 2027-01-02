# BOAN App

Application web mobile de gestion d'élevage bovin pour la Ferme BOAN (Thiès, Sénégal). L'application accompagne quatre rôles — Direction, Gérant, RGA et Commerciale — avec une interface terrain résiliente au réseau intermittent.

- Production : https://boan-app-9u5e.vercel.app
- Client : SPA JavaScript intégrée à `index.html`, sans dépendance npm côté navigateur.
- Serveur : fonctions Vercel dans `api/`, données Google Sheets.

## Développement et tests

Les tests automatisés utilisent Node.js et des classeurs/services simulés. Ils n'écrivent pas dans les données de production. Les services réels, la livraison des notifications et les appareils terrain nécessitent des validations distinctes.

```powershell
npm ci
node scripts/test-gmq-sop.cjs
node scripts/test-table-row-write.cjs
node scripts/test-table-row-handler.cjs
node scripts/test-online-direct-saves.cjs
node scripts/test-parcours-death-report.cjs
node scripts/test-parcours-quarantine.cjs
node scripts/test-commercial-routing.cjs
node scripts/test-change-password.cjs
node scripts/test-treasury-assignments.cjs
node scripts/test-calendar.cjs
node scripts/test-calendar-reminders.cjs
node scripts/test-calendar-push.cjs
```

Ces simulations ne remplacent pas les validations autorisées sur appareils, services ou classeurs réels.

À la clôture, le récapitulatif reprend le nombre de bêtes actives et affiche le GMQ seulement si un intervalle de pesée est disponible. La recette doit être renseignée, même si elle est nulle. Le bénéfice archivé est une estimation, pas un solde bancaire ni un P&L complet.

## Stock alimentaire

Le Fondateur enregistre les arrivages, les inventaires et la consommation hors ration ; la date doit appartenir au cycle en cours. Les aliments de la ration sont déduits selon le plan, sans ressaisie manuelle. Le relevé du Gérant indique les quantités après les repas. Le tableau de bord, le panneau latéral et le PDF utilisent les mêmes soldes estimés ; un aliment sans stock connu reste indiqué comme indisponible, et une couverture n'est pas calculée sans bête active ni ration prévue. Après une vente ou un décès, actualiser l'inventaire : les estimations utilisent l'effectif actuel. Une écriture miroir ou un indicateur KPI non confirmé est signalé, sans prétendre qu'il est synchronisé.

## Rapport KPI

Les boutons PDF du tableau de bord et de l’onglet KPI exportent le même rapport : indicateurs du cycle, projections indicatives, informations configurées, synthèse de stock et activité récente disponible. Le flux du cycle provient des ventes encaissées moins les dépenses, comme sur le tableau de bord ; une donnée non confirmée est indiquée comme indisponible. Les projections, couvertures et consommations de stock sont des estimations. Ce rapport KPI ne remplace pas un P&L mensuel.

## Prix et évolution annuelle

Dans Marché, « Prix du kg de viande » et « Prix ration » présentent les douze mois d’une année civile, avec choix de l’année et du foirail ou de l’aliment. Chaque mois affiche son dernier relevé ; les mois sans donnée restent vides. Les relevés du foirail sont exprimés en FCFA/kg vif, sans conversion en viande ; les prix de ration sont ceux des aliments individuels, pas le coût total de la ration.

Les historiques restent dans les feuilles `Suivi_Marche` et `Suivi_Aliments` du classeur Fondateur, indépendamment de la clôture d’un cycle. Les calculs propres au cycle continuent d’utiliser uniquement ses relevés de marché. En cas de lecture indisponible, l’interface signale que les éventuelles données en cache ne sont pas confirmées.

## Calendrier

Le calendrier est accessible à la Direction, à la RGA et à la Commerciale. Chaque vue affiche uniquement les événements organisés par son rôle, auxquels il est invité ou pour lesquels il est sélectionné dans les rappels. Le filtrage est effectué sur le serveur, y compris pour chaque occurrence modifiée. L’espace Gérant ne propose pas de bouton d’accès aux invitations ; l’API conserve ses droits limités aux événements auxquels il est invité, sans création ni modification. L’API vérifie le rôle de la session signée : la Direction peut gérer les événements visibles dans sa vue, et la RGA ou la Commerciale ne peuvent modifier, annuler ou supprimer que les événements de leur rôle. Dans l’interface, chaque acteur ne peut modifier que ses propres événements ; ceux des autres s’ouvrent dans une fiche compacte.

Quand la Direction sélectionne la vue RGA ou Commerciale, les actions du calendrier sont limitées à ce rôle et les créations lui sont attribuées. Ce choix limite les actions de la vue, mais ne change pas l’identité de la session Direction : celle-ci conserve la possibilité de reprendre sa propre vue et ses droits. Une session RGA ou Commerciale ne peut pas demander les droits d’un autre rôle. Une ancienne version de l’application doit être actualisée pour envoyer le rôle de la vue.

Les formulaires de création et de modification, ainsi que les fiches de présence, s’ouvrent au premier plan et se ferment avec Échap ou en cliquant à l’extérieur. Les heures sont saisies au format 24 h, en heure de Dakar. Un rafraîchissement interne de l’application conserve le calendrier et la saisie en cours ; un rechargement complet de la page ne conserve pas le brouillon. Une réponse tardive d’une période précédente ne remplace pas la période sélectionnée.

Sur téléphone, la liste « À l’agenda » masque les événements dès leur fin et se met à jour automatiquement ; les événements en cours restent visibles. Les événements terminés restent consultables dans la grille du calendrier.

Sur téléphone, les vues mensuelle et hebdomadaires tiennent sur la largeur de l’écran. Les points et les blocs colorés signalent les événements ; toucher une date occupée ouvre l’événement ou le choix entre plusieurs événements. La liste sous la grille permet aussi de les ouvrir.

Les nouveaux événements n’invitent personne par défaut ; seul l’organisateur est sélectionné pour les rappels. Les autres acteurs doivent être ajoutés dans les participants ou les rôles concernés selon le besoin. Le Gérant, CNAAS, Véto et Autre peuvent être ajoutés ponctuellement ; aucun ne reçoit de rappel d’événement. Les participants externes CNAAS, Véto et Autre sont des mentions, sans compte ni réponse dans l’application. Les invités disposant d’un compte répondent « Disponible », « Peut-être » ou « Indisponible » dans la fiche, qui se ferme après confirmation de l’enregistrement ; ils peuvent rouvrir l’événement pour modifier leur réponse. En cas d’échec, la fiche reste ouverte et affiche l’erreur. Pour une série, la réponse est propre à chaque occurrence. Le lien Meet est facultatif et saisi par le créateur : aucune réunion Google n’est générée automatiquement.

Après connexion, le calendrier est ouvert pour la Direction, la RGA et la Commerciale ; le parcours du Gérant reste prioritaire et ne reçoit pas de rappels de calendrier. Les rôles concernés par les rappels sont distincts des invitations, mais disposent eux aussi de la visibilité. Les anciens événements sans rôles enregistrés restent considérés comme concernant tous les rôles autorisés aux rappels ; les événements qui sélectionnaient déjà tous les rôles restent visibles par ceux-ci. Modifier individuellement leurs participants et rôles pour restreindre leur visibilité : aucune donnée existante n’est modifiée automatiquement. Les rappels correspondent au rôle authentifié, même lorsque la Direction consulte une autre vue.

Lorsque l’application est ouverte, une pastille indique les événements à venir dans les 24 heures. Une carte temporaire résume l’événement le plus proche ; à plus de 30 minutes, elle disparaît six secondes après l’ouverture de l’application, hors pauses par interaction. À 15 minutes du début, un rappel reste affiché jusqu’à sa fermeture. Les rappels simultanés sont affichés un par un. Le clic ouvre directement Google Meet si un lien est renseigné, sinon il ouvre l’événement dans le calendrier. Les données sont actualisées au plus toutes les cinq minutes en usage normal, au retour au premier plan si elles sont anciennes, et après une modification locale. Les changements effectués ailleurs peuvent donc être visibles avec ce délai. Aucune carte ne s’affiche en cas d’erreur de chargement.

Après configuration du serveur et du planificateur, les rôles autorisés peuvent aussi activer volontairement les notifications système depuis le calendrier, sur chaque appareil et navigateur. Sur iPhone avec iOS 16.4 ou ultérieur, ajouter BOANR à l’écran d’accueil et l’ouvrir depuis celui-ci avant l’activation. Le titre de l’événement figure dans la notification et peut être visible sur l’écran verrouillé ; toucher la notification ouvre l’application. Les rappels sont tentés environ 24 heures puis dans l’heure avant le début, en heure de Dakar ; leur réception et leur ponctualité ne sont pas garanties, notamment hors connexion. Un événement créé moins de 23 h 45 avant son début ne reçoit pas le rappel de 24 h. Une notification déjà reçue peut subsister si l’événement change. La configuration et les limites sont détaillées dans le [runbook](docs/NOTIFICATIONS_RUNBOOK.md#rappels-push-du-calendrier).

À la connexion, le Gérant, la RGA et la Commerciale sont invités à activer les notifications si nécessaire ; ils peuvent continuer sans les activer. Le Gérant reçoit un rappel à partir de 18 h Dakar pour les questions du jour si sa fiche n'est pas déjà enregistrée comme terminée sur le serveur. Le service peut conserver le rappel jusqu'à 2 h pour un appareil hors ligne, sans garantie de livraison. Une fiche seulement sauvegardée hors ligne ne peut pas être vérifiée par le serveur. Ce rappel est distinct du calendrier.

Les événements et exceptions sont stockés dans la feuille `Calendrier` du classeur Fondateur, avec une colonne pour les rôles concernés. Si son absence est confirmée, l’API crée automatiquement l’onglet et son en-tête en une seule opération, puis les vérifie. Une feuille existante, vide ou avec un en-tête différent n’est jamais écrasée ; une erreur de lecture ou un échec de création est signalé. Une ancienne version reconnue de l’en-tête est étendue seulement si les colonnes ajoutées sont vides ; sinon la migration est refusée. Les dates/heures sont en heure de Dakar (`Africa/Dakar`). Les répétitions sans fin peuvent être hebdomadaires, toutes les deux ou trois semaines, ou mensuelles : pour les mois trop courts, la date tombe au dernier jour, puis revient au jour initial le mois suivant. Les séries et exceptions utilisent des identifiants stables, une version optimiste et un verrou Redis partagé. Une occurrence déplacée conserve la version de sa série, même affichée hors de sa semaine d’origine. Si une écriture Sheets a un résultat incertain, le verrou reste actif sans expiration : la Direction doit vérifier les identifiants dans la feuille avant de le débloquer. Les suppressions de séries incluent leurs exceptions en une seule mise à jour ; une exception orpheline n’est pas affichée.

Les événements peuvent commencer dès 00:00 et se terminer jusqu’à 00:00, minuit à la fin de la date choisie ; ils ne peuvent pas se prolonger après minuit.

**Préparer au besoin un classeur d’essai isolé de la production :**

```powershell
$env:CALENDAR_TEST_SPREADSHEET_ID = "ID_DU_CLASSEUR_DE_TEST"
$env:CALENDAR_PRODUCTION_SPREADSHEET_ID = "ID_DU_CLASSEUR_FONDATEUR_PROD"
$env:CALENDAR_TEST_CONFIRM = "CREATE_OR_CHECK_TEST_SHEET"
node scripts/prepare-calendar-test.cjs
```

La préparation manuelle du classeur Fondateur est facultative. Pour l’effectuer, utiliser un environnement sécurisé où `SID_FONDATEUR`, `SA_PRIVATE_KEY` et `SA_CLIENT_EMAIL` sont déjà configurées :

```powershell
$env:CALENDAR_FOUNDER_CONFIRM = "CREATE_OR_CHECK_FOUNDER_CALENDAR_SHEET"
node scripts/prepare-calendar-founder.cjs
```

Les tests du calendrier utilisent de faux services en mémoire, sans accès externe. Pour un déploiement d’essai, activer `CALENDAR_TEST_MODE=1`, pointer `SID_FONDATEUR` vers le classeur d’essai, définir `CALENDAR_PRODUCTION_SPREADSHEET_ID` avec l’identifiant de production, et utiliser `CALENDAR_TEST_REDIS_URL`/`CALENDAR_TEST_REDIS_TOKEN` distincts de Redis production. Le mode test refuse les destinations qui ne sont pas explicitement isolées.

## Documents maintenus

- [Documentation technique](docs/DOCUMENTATION_TECHNIQUE.md) — architecture, règles métier, données, API et maintenance, dont l'[identité visuelle](docs/DOCUMENTATION_TECHNIQUE.md#identité-visuelle-et-interface).
- [Audit général](docs/AUDIT_GENERAL.md) — constats, décisions, améliorations et validations encore ouvertes.
- [Runbook notifications](docs/NOTIFICATIONS_RUNBOOK.md) — variables Vercel, contrôles et diagnostic CNAAS.
- Les [guides par rôle](guides/) sont des documents opérationnels imprimables. Ils ne remplacent ni les procédures validées, ni le contrat d'assurance, ni l'avis vétérinaire.

## Structure

```text
api/        API serverless et modules de persistance/sécurité
docs/       Documentation technique, audit et runbook d'exploitation
guides/     Guides HTML imprimables par rôle
scripts/    Tests automatisés et outil de mise en forme Sheets
services/   Logique métier partagée
index.html  Application web
manifest.json, sw.js
vercel.json Configuration de déploiement et cron
```

## Configuration et déploiement

Configurer les variables d'environnement dans Vercel ; la liste utile au flux CNAAS et les contrôles sont dans le [runbook notifications](docs/NOTIFICATIONS_RUNBOOK.md). Ne jamais enregistrer de secrets dans le dépôt, les issues ou les journaux.

Après les tests, vérifier les changements et créer un commit selon les conventions du dépôt. Un push sur `main` peut déclencher un déploiement Vercel : ne le faire qu'après autorisation.

```powershell
git status
git add <fichiers concernés>
git commit -m "Description concise"
git push origin main
```

Vérifier le déploiement Vercel séparément du résultat des tests locaux. Les écritures financières échouent volontairement si leur verrou Redis n'est pas disponible.
