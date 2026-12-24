# Passage en privé (demandé par M. Gouin le 22/12/2026)

Même montage que l'application Pilotage. Ordre à respecter : ne jamais fermer l'ancienne adresse avant d'avoir vérifié la nouvelle.

1. Cloudflare › Pages : nouveau projet relié au dépôt `budget-maison-v4` (accès GitHub limité aux dépôts choisis), branche `main`, sans commande de construction, dossier `/`.
2. Cloudflare › Zero Trust › Access : protéger l'adresse principale ET les adresses de prévisualisation (`*.<projet>.pages.dev`), code reçu par mail, session d'un mois, seules adresses autorisées : M. Gouin et la Directrice Générale. À faire avant de communiquer l'adresse.
3. Vérifier : sans connexion, aucune page ni aucun fichier ne s'ouvre ; après connexion, l'application affiche les données ; réinstaller l'icône sur les deux téléphones.
4. GitHub › Settings : dépôt en privé. L'ancienne adresse GitHub Pages s'éteint.
5. Changer les codes d'accès de l'application (classeur › menu Budget Maison › Codes d'accès) : l'adresse du serveur a été publique.

## État au 22/12/2026
Étapes 1 à 3 (accès) faites : projet Pages `budget-maison-v4`, Access « Budget Maison » (adresse principale et `*.`), règle « Budget maison - foyer », session d'un mois. Reste : adresse de la Directrice Générale à ajouter, essai sur téléphone, puis étapes 4 et 5.
À chaque version : même numéro dans `version.json`, `engine.js` (VERSION), `index.html` et `sw.js` (sinon le bandeau de mise à jour ne s'affiche pas ou reste affiché).

## 24/12/2026 — v5.3 : lecture directe des banques (Enable Banking, lecture seule)
Demande de M. Gouin : comptes mis à jour chaque jour, comme dans Pilotage. Serveur : `gs/Banque.gs` (projet Apps Script « Budget Maison v4 »), clé dans la propriété `BQ_CLE`, déclencheur `bq_matin` (vers 6 h 10), registre des lignes lues dans l'onglet masqué BANQUE_LU. Accès séparé de celui de la pharmacie.
Tant que la clé n'est pas installée, l'application n'affiche rien de nouveau. `gs/Code.gs` du dépôt n'est pas à jour : le programme en ligne fait foi (onglet PLAN, rattachement des échéances de prêt, ImportCSV.gs).
