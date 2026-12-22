# BOAN App

Application web mobile de gestion d'élevage bovin pour la Ferme BOAN (Thiès, Sénégal). L'application accompagne quatre rôles — Direction, Gérant, RGA et Commerciale — avec une interface terrain résiliente au réseau intermittent.

- Production : https://boan-app-9u5e.vercel.app
- Client : SPA JavaScript intégrée à `index.html`, sans dépendance npm côté navigateur.
- Serveur : fonctions Vercel dans `api/`, données Google Sheets.

## Développement et tests

Les tests automatisés utilisent Node.js et des classeurs/services simulés. Ils n'écrivent pas dans les données de production.

```powershell
node scripts/test-gmq-sop.cjs
node scripts/test-table-row-write.cjs
node scripts/test-table-row-handler.cjs
node scripts/test-parcours-death-report.cjs
node scripts/test-parcours-quarantine.cjs
node scripts/test-commercial-routing.cjs
node scripts/test-change-password.cjs
node scripts/test-treasury-assignments.cjs
```

Ces simulations ne remplacent pas les validations autorisées sur appareils, services ou classeurs réels.

## Documents maintenus

- [Documentation technique](docs/DOCUMENTATION_TECHNIQUE.md) — architecture, règles métier, données, API et maintenance.
- [Audit général](docs/AUDIT_GENERAL.md) — constats, décisions, améliorations et validations encore ouvertes.
- [Runbook notifications](docs/NOTIFICATIONS_RUNBOOK.md) — variables Vercel, contrôles et diagnostic CNAAS.
- Les [guides par rôle](guides/) sont des documents opérationnels imprimables utilisés par l'application.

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

Après les tests :

```powershell
git status
git add <fichiers concernés>
git commit -m "type: description"
git push origin main
```

Vérifier le déploiement Vercel séparément du résultat des tests locaux. Les écritures financières échouent volontairement si leur verrou Redis n'est pas disponible.
