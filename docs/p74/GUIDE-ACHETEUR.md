# Sudo Studio — guide court (installation, administration, limites)

Document destiné à l'acheteur. Tout ce qui est affirmé ici est mesuré soit par
un test, soit par un script PC fourni. Ce qui n'est pas mesuré est écrit
« non mesuré » — jamais comblé par une estimation.

## 1. Installation (Windows)

1. Lancer `SudoStudioSetup-<version>.exe`.
2. Au premier démarrage, le produit **exige la création d'un compte** : il n'y a
   aucun compte livré avec un mot de passe connu. Le mot de passe doit faire au
   moins 10 caractères, avec lettres et chiffres.
3. `start.bat` (ou le raccourci) démarre le backend (`127.0.0.1:5000`), le
   runtime local (`127.0.0.1:6000`) et l'interface.
4. État local du produit : `%LOCALAPPDATA%\SudoStudio\`
   - `backend\secret.key`, `backend\token`, `backend\accounts.json` : signature
     des sessions et jeton local, propres à **cette** installation (mode 0600) ;
   - `logs\` : journaux du produit ;
   - `agent\logs\agent.log`, et à côté `analysis.log`, `autofix.log`, `sdk.log`,
     `runtime_crash.log` (même dossier, plus de journaux éparpillés).

## 2. Administration

- **Comptes** : `GET /api/auth/status`, `POST /api/auth/register` (une seule
  fois), `POST /api/auth/login`. Les sessions durent 12 h.
- **Mode étanche strict** : barre d'état « Bouclier » ou commande
  `Sudo Studio : activer/desactiver le mode etanche strict`
  (`Administration > Mode etanche strict` dans la barre latérale).
  Activé, toute connexion hors `127.0.0.1` est refusée **avant** d'être
  ouverte, par le backend et par l'agent (http, https, sockets, fetch). Un
  compteur et un journal (`logs\network_audit.log`) enregistrent chaque refus.
  *Limite* : le runtime Python et les binaires tiers ne sont pas couverts par ce
  garde ; c'est mesuré au banc par `Get-NetTCPConnection`
  (`scripts\verify-sale-ready.ps1`).
- **Catalogue de modèles** : une seule source, `models-manifest.json`. Licence
  et éditeur sont affichés pour chaque modèle. Les modèles sous licence non
  commerciale ou dont la licence n'a pas pu être vérifiée **ne sont pas
  proposés** (motif affiché). `THIRD_PARTY_NOTICES.md` en est généré.
- **Politiques** : `GET/POST /api/policies` (mode étanche), plus les politiques
  centrales existantes (modèles autorisés, règles de l'agent).

## 3. Limites connues (à dire au client)

- **Aucune clé d'avis signés de production** n'est embarquée : l'import d'avis
  est désactivé et l'interface l'indique (`docs/p74/cle-avis.md`).
- **Pas de recherche de marque** effectuée : les noms et logos de tiers cités
  (Qwen, Meta, Mistral, DeepSeek, Microsoft) le sont à titre d'information
  technique, sans clearance juridique.
- **Pas de revue juridique** des licences : les mentions de licence sont
  reproduites depuis les dépôts des éditeurs ; un avocat doit valider la
  redistribution commerciale.
- **Linux n'est pas livré** dans cette version (reporté).
- Les performances affichées proviennent **uniquement** de `scripts\bench-pc.ps1`
  exécuté sur la machine ; ailleurs, l'écran affiche « non mesuré ».

## 4. Démonstration en 5 minutes

| Minute | Action | Ce qu'il faut montrer |
|---|---|---|
| 0:00 | Lancer le produit, créer le compte | Création forcée, mot de passe refusé s'il est faible |
| 0:40 | Ouvrir Project Analysis sur un petit projet | Recommandations **déterministes** en moins de 2 s, chacune avec sa preuve (fichier ou compteur), sans aucun modèle |
| 1:40 | Cliquer « AutoFix » sur une recommandation | Diff affiché, bouton Approuver, puis vérification sur disque et ré-analyse |
| 2:30 | System Doctor | Node et npm détectés **au premier** diagnostic, versions affichées |
| 3:00 | Barre d'état : activer le mode étanche | Badge « Étanche : ON », compteur à 0 ; demander un téléchargement de modèle → refus immédiat avec motif |
| 3:40 | Security Audit sur un projet contenant un faux secret | Rapport produit **sans modèle**, secret masqué, export HTML/JSON |
| 4:20 | Runtime & Models | Licence + éditeur affichés par modèle ; le modèle 3B sous licence de recherche n'apparaît pas |
| 4:40 | `verify-sale-ready.ps1` | Fichier PASS/FAIL sur le poste, avec les preuves |
