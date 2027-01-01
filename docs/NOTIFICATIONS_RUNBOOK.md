# Runbook — notifications CNAAS

Ce document décrit les flux CNAAS et les rappels du calendrier. Une réponse simulée ou un test local ne valide pas la livraison en production.

## Flux

- Après une vente, `index.html` appelle `api/notify-immediate.js`. Le serveur vérifie la session, le rôle, la vente et le cycle, puis déduplique l'envoi dans Redis avant SendGrid.
- Dans la correction locale non publiée, la notification immédiate exige en plus l'identité de cycle inscrite sur la ligne de vente. Une ancienne vente sans identité ne déclenche pas d'envoi ; elle doit être vérifiée sans relance automatique.
- `api/cron.js`, planifié quotidiennement par `vercel.json`, lit toute la grille `Ventes_CNAAS`. L'âge est calculé à partir de minuit UTC à la date de vente, pas de son heure effective.
- La consultation CNAAS de l'application couvre également toute la grille. Sous verrou Redis, l'allocation ajoute 100 lignes lorsque la grille est pleine, puis vérifie son extension. La Commerciale ne peut lire que la colonne A.
- Les lectures vérifient les dimensions de la grille avant et après ; une modification concurrente, une réponse tronquée ou malformée est une erreur, pas une liste vide. Les modifications directes dans Sheets contournent les verrous de l'application.

## Variables Vercel

Vérifier les noms et la présence des valeurs dans **Settings → Environment Variables**, environnement `Production`. Ne pas copier les valeurs dans un ticket, un terminal partagé, une URL ou un journal.

### Application et accès Google

- `PWD_FONDATEUR`, `PWD_GERANT`, `PWD_RGA`, `PWD_FALLOU` : identifiants initiaux des rôles, selon le mode d'authentification configuré.
- `SESSION_SECRET` : secret de session d'au moins 32 caractères aléatoires.
- `SID_FONDATEUR`, `SID_GERANT` : identifiants des classeurs utilisés.
- `SA_PRIVATE_KEY`, `SA_CLIENT_EMAIL` : clé et adresse du compte de service Google ; représenter les sauts de ligne de la clé avec `\n`.
- `UPSTASH_REDIS_REST_URL` et `UPSTASH_REDIS_REST_TOKEN`, ou `KV_REST_API_URL` et `KV_REST_API_TOKEN` : Redis requis pour les connexions, verrous et déduplications protégés. Les nouvelles connexions et les écritures concernées échouent en cas d'indisponibilité ; les jetons existants ne sont pas invalidés. Aucun mode non verrouillé n'est utilisé.
- `ALLOWED_ORIGINS` : optionnel, origines HTTPS exactes séparées par des virgules ; ne jamais utiliser de wildcard.
- `ANTHROPIC_API_KEY` : optionnel, service IA.

### Notifications

- `CRON_SECRET` : secret d'au moins 32 caractères aléatoires pour `/api/cron`.
- `SENDGRID_API_KEY` et `SENDGRID_FROM_EMAIL` : nécessaires à un envoi réel.
- Au moins un destinataire autorisé : `SENDGRID_TO_FONDATEUR`, `SENDGRID_TO_RGA`, `NOTIFY_TO` ou `SENDGRID_TO`.

## Vérification sans risque

1. Préférer un environnement de test séparé avec classeurs fictifs et destinataires contrôlés.
2. Les appels sans secret ou avec un secret erroné doivent renvoyer `401`. Le secret cron en query string n'est pas accepté. L'endpoint de notification sans session doit également refuser la requête.
3. Ne pas enregistrer une vente de test, marquer une tâche `DONE` ou appeler manuellement le cron en production pour une recette. Le cron peut envoyer des courriels réels ; une vérification production exige une fenêtre autorisée et des destinataires prévenus.
4. En test, vérifier l'ajout de la tâche CNAAS, son affichage au rôle RGA, son passage à `DONE`, et le résultat du cron en présence ou absence de tâches en retard.
5. Les tests locaux pertinents sont `node scripts/test-gmq-sop.cjs`, `node scripts/test-table-row-handler.cjs` et `node scripts/test-table-row-write.cjs`. Ils simulent Google Sheets, Redis et SendGrid.

## Lire la réponse du cron

Un HTTP `200` ne garantit pas qu'un message a été envoyé. Examiner les champs `job` :

- `sent: true` : le fournisseur a accepté l'envoi ; cela ne prouve pas la livraison au destinataire.
- `simulated: true` : aucun envoi réel, souvent faute de destinataire ou de configuration SendGrid.
- `skipped: true` et `reason` : traitement ignoré, par exemple classeur Fondateur absent.
- `overdueCount`, `invalidDateCount`, `invalidCycleDateCount`, `missingIdCount` et `warnings` : tâches en retard ou données à examiner.
- Un échec Google, une réponse Sheets malformée ou une anomalie qui ne peut pas être notifiée doit remonter en erreur HTTP ; consulter aussi les journaux Vercel.

Le digest présente au maximum 25 tâches en retard et signale le surplus. Les dates de début de cycle absentes ou invalides et les lignes non vides sans identifiant sont des anomalies distinctes, pas des retards confirmés.

## Résultats d'envoi incertains

Une réponse réseau perdue, un timeout ou une erreur fournisseur `408`/`5xx` ne prouve ni l'envoi ni son absence. La réservation de déduplication est conservée pour éviter un doublon. Ne pas supprimer une réservation Redis et ne pas relancer à l'aveugle ; vérifier les journaux du fournisseur et les destinataires, puis faire décider la reprise par un responsable. Un arrêt du processus peut aussi laisser une réservation alors qu'aucun appel fournisseur n'a abouti. Les anciennes réservations de la version avec expiration peuvent encore expirer.

## Diagnostic rapide

| Symptôme | Vérifications |
|---|---|
| `401` | `CRON_SECRET` ou session, sans communiquer leur valeur |
| `google_token_unavailable` | présence/format de `SA_PRIVATE_KEY` et `SA_CLIENT_EMAIL` |
| `sid_fondateur_missing` | présence de `SID_FONDATEUR` dans le bon environnement |
| `simulated: true` | `SENDGRID_API_KEY`, expéditeur vérifié et destinataires |
| `job.warnings` non vide | inspecter les lignes et dates indiquées ; ne pas assimiler l'avertissement à une livraison |
| Résultat réseau incertain | vérifier SendGrid et conserver la réservation jusqu'à décision autorisée |

## Rappels push du calendrier

Ces rappels sont distincts des courriels CNAAS. Ils exigent une configuration explicite, un déploiement, puis une activation par appareil. Les rôles Direction, RGA et Commerciale peuvent activer les rappels dans le calendrier et les reçoivent selon chaque événement ; le parcours du Gérant ne propose plus de bouton d'accès aux invitations et le Gérant ne reçoit pas de rappel d'événement. CNAAS, Véto et Autre sont des mentions sans notification. Sur iPhone, utiliser iOS 16.4 ou ultérieur et ouvrir l'application ajoutée à l'écran d'accueil avant d'autoriser les notifications.

Le titre de l'événement est envoyé aux abonnements des rôles concernés et affiché dans la notification, y compris potentiellement sur l'écran verrouillé. Aucun lien Meet n'est inclus. Les anciens messages encore en transit restent lisibles avec un libellé générique.

Le Gérant reçoit un rappel distinct à partir de 18 h Dakar afin de répondre aux questions du jour. À chaque connexion, le Gérant, la RGA et la Commerciale voient une invitation si les notifications ne sont pas actives sur l'appareil. Ils peuvent continuer sans les activer ; un bandeau de rappel reste visible sans bloquer l'accès, y compris en cas de refus, d'incompatibilité ou d'indisponibilité du service. L'activation exige une action de l'utilisateur.

Si l'application indique que les notifications sont bloquées, autoriser les notifications pour le site dans les paramètres du navigateur (sur ordinateur, via les paramètres du site près de la barre d'adresse). Sur iPhone, vérifier aussi les notifications de BOANR dans les réglages iOS. Revenir au bandeau et appuyer sur « Réessayer », puis sur « Activer » si nécessaire. Une permission refusée ne peut pas être rétablie par l'application ; elle est propre au navigateur et à l'appareil.

### Configuration

Dans Vercel, conserver Redis et les variables Google du calendrier existants, puis définir pour l'environnement concerné :

- `WEB_PUSH_PUBLIC_KEY` et `WEB_PUSH_PRIVATE_KEY` : paire VAPID stable, générée dans un environnement privé avec `npx web-push generate-vapid-keys`. Ne pas exposer la clé privée ; sa rotation impose de réabonner les appareils.
- `WEB_PUSH_SUBJECT` : adresse de contact `mailto:` valide pour le fournisseur push.
- `QSTASH_CURRENT_SIGNING_KEY` et `QSTASH_NEXT_SIGNING_KEY` : clés de signature QStash actuelle et suivante ; les renouveler dans Vercel lors d'une rotation.
- `QSTASH_PUSH_URL` : URL HTTPS publique exacte, sans paramètres, terminée par `/api/calendar-push-job`, identique à la destination QStash.

Ne jamais communiquer les valeurs secrètes dans une conversation, un dépôt ou des journaux. Ne pas activer `QSTASH_DEV` en production. La mise à disposition de nouvelles variables nécessite un redéploiement Vercel.

Configurer dans QStash une seule tâche HTTP `POST` toutes les quinze minutes (`*/15 * * * *`) vers cette URL, avec un corps vide et la signature QStash normale. Ne pas laisser simultanément l'ancienne tâche à deux minutes. Ne pas ajouter de cron fréquent dans `vercel.json` : le cron CNAAS reste inchangé. Vérifier séparément les quotas et conditions des offres au moment du déploiement : 96 déclenchements par jour, auxquels s'ajoutent les reprises et les autres usages. Vérifier aussi que le plan Vercel convient à l'utilisation de l'application.

### Limites et contrôle

Le serveur relit le calendrier avant chaque traitement et tente deux envois distincts pour les rôles concernés : le premier entre 24 h et plus de 23 h 45 avant le début, le second dans l'heure précédant le début. Avec une tâche toutes les quinze minutes, le second envoi est normalement tenté entre 60 et plus de 45 minutes avant le début ; une création tardive, un retard ou une reprise peuvent le rapprocher de l'événement. Un événement créé ou attribué après la première fenêtre ne reçoit pas le rappel de 24 h. La première fenêtre ne comprend normalement qu'un seul passage planifié : un retard ou un échec peut empêcher le rappel, même si QStash effectue des reprises. Un appareil hors ligne, l'économie d'énergie, un service tiers indisponible ou les quotas peuvent retarder ou empêcher la réception ; la durée de conservation du premier rappel expire à la fin de sa fenêtre. Un envoi accepté ne prouve pas sa réception. En cas de réponse réseau incertaine, une reprise peut produire un doublon. Les notifications déjà reçues ne sont pas rappelées si un événement est modifié ou annulé. Les cartes de rappel dans l'application ouverte restent indépendantes et peuvent encore apparaître 15 minutes avant.

Le même job vérifie le rappel quotidien du Gérant toutes les 30 minutes, à l'heure et à la demi-heure entre 18 h et 2 h Dakar, avec déduplication par appareil et par jour de questionnaire. Le job QStash est exécuté toutes les quinze minutes pour le calendrier. Une activation après une vérification attend la suivante ; une vérification manquée ou en échec est retentée au prochain créneau. Il ne l'envoie pas si la fiche du jour est enregistrée comme terminée dans le journal du cycle actif au moment de la vérification. Une fiche seulement sauvegardée sur le téléphone hors ligne n'est pas visible du serveur, et une notification déjà envoyée peut arriver après la fin de la fiche. Si les classeurs, le cycle ou le journal ne peuvent pas être vérifiés, le rappel quotidien n'est pas envoyé et le job signale une erreur pour permettre une reprise ; le traitement du calendrier reste indépendant. Un appareil hors ligne peut recevoir le rappel à sa reconnexion jusqu'à son expiration à 2 h, sans garantie de livraison. Aucun rappel d'événement n'est envoyé au Gérant.

Les abonnements sont stockés dans Redis. La Direction, la RGA et la Commerciale peuvent les désactiver dans le calendrier sur l'appareil concerné ; le Gérant ne dispose pas de bouton de désactivation dans l'application. Un endpoint expiré est supprimé après réponse `404` ou `410`. Le message affiché ne révèle ni titre ni lien de réunion. Ne jamais journaliser les endpoints ou les clés des abonnements.

Lorsqu'au moins un événement approche, les journaux Vercel contiennent un bilan `[calendar-push]` limité aux nombres d'événements concernés (`eventsDue`), d'abonnements (`subscriptions`), de correspondances (`matched`), d'envois acceptés (`sent`), d'échecs (`failed`) et d'abonnements expirés (`expired`). Une réponse HTTP `200` ne garantit pas un envoi ou sa réception. Une correspondance sans envoi ni échec peut correspondre à un rappel déjà traité ou devenu trop tardif.

Pour la recette, employer un environnement Vercel, Redis et classeur d'essai isolés, des événements fictifs et des appareils consentants. `node scripts/test-calendar-push.cjs` simule les services et vérifie notamment les signatures et les reprises, sans envoyer de push réel. Ne pas créer d'événement ni déclencher d'envoi en production pour un essai sans autorisation et destinataires prévenus.
