# Runbook — notifications CNAAS

Mis à jour le 23 décembre 2026. Ce document décrit la configuration et les vérifications autorisées du flux de notifications CNAAS. Une réponse simulée ou un test local ne valide pas la livraison en production. Les rappels du calendrier sont distincts : ils s'affichent uniquement dans l'application ouverte, sans courriel ni notification système ; voir le [README](../README.md#calendrier).

## Flux

- Après une vente, `index.html` appelle `api/notify-immediate.js`. Le serveur vérifie la session, le rôle, la vente et le cycle, puis déduplique l'envoi dans Redis avant SendGrid.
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
- `UPSTASH_REDIS_REST_URL` et `UPSTASH_REDIS_REST_TOKEN`, ou `KV_REST_API_URL` et `KV_REST_API_TOKEN` : Redis requis pour les verrous et déduplications protégés. Les écritures concernées échouent en cas d'indisponibilité ; aucun mode non verrouillé n'est utilisé.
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
