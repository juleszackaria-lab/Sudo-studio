# P72 — PARTIE 0 : vérité sur ce qui est installé

Commit de ce rapport : `f146e4a` (Sudo-studio main) — suite `00` 14/14 verte sur ce commit · Paquet de référence : run `45894761137`, `SudoStudio-Setup.exe`, SHA256 `22b34fc373255d6caf728119af1d8982fdd0e897731f10e0ce8b31fe2f0173c4`

---

## 0.1 Identifiant de build — état et preuve

| Où | Avant | Maintenant |
|---|---|---|
| `startup.log` (produit) | `SUDO STUDIO v5.0.0` + `Build commit: 57ba937…` | inchangé (déjà présent) |
| `agent.log` — en-tête | `# build: sudo-agent/1.0.0 | node: v20.18.1 | os: …` — **aucun commit** | `# commit: agent=<40> backend=<40> runtime=<40> | source=<40> | manifest=<chemin ou absent>` |
| `agent.log` — chemin rapide | absent | `# chemin rapide: actif|inactif (SUDO_P70_FASTPATH=…, source=produit|env|defaut)` |
| Interface | pas d'identifiant | le champ est dans le journal + `build-manifest.json` livré dans le paquet (`Export Diagnostics` l'inclut) |

**Contrôle négatif (prouvé en local, `backend/tests/test-p72-build-id.js`, 12/12)** :

- sans `build-manifest.json` → `agent=inconnu backend=inconnu runtime=inconnu` et `manifest=absent`, `found=false` (aucune valeur inventée) ;
- sans `SUDO_P70_FASTPATH=1` → `# chemin rapide: inactif` ;
- avec une variable d'environnement explicite `SUDO_P70_FASTPATH=0` → le produit la **respecte** (`source=env`).

---

## 0.2 Tableau de rapprochement (annoncé en 70/71 → réalité dans l'INSTALLÉ)

Log de référence : `agent.log` du 28/11/2026, projet *maquis pos*, paquet postérieur aux rapports 70/71.

| Point annoncé | Où est le code (main) | Dans la tête de main | Dans le paquet INSTALLÉ | Preuve / cause |
|---|---|---|---|---|
| **Chemin rapide sans modèle** (supprimer/lire/lister) | `sudo-agent/src/p70/fast.js`, `ops.js`, `paths.js`, `intent.js` ; porte `loop.js:461` | **oui** | **fichiers OUI, ACTIF NON** | `innosetup.log` liste bien `sudo-agent/src/p70/*.js` ; mais la porte exige `SUDO_P70_FASTPATH=1`, posée **uniquement par `start.bat`**, or l'agent est lancé par l'extension (`AgentServer.js`). Le log du 28/11 ne contient **aucune** ligne de chemin rapide → il était inactif. **Cause de L1 et L3.** |
| **Suppression de dossiers** | `p70/ops.js` : `isDirectory`, parcours récursif, `count`, corbeille, restauration | oui | oui (code) mais **jamais atteint** | l'outil `delete` du tour modèle refuse : `delete refuse : .github n'est pas un fichier` (L1) — c'est l'outil **de la boucle modèle**, pas le chemin rapide |
| **Rapports vérifiés par le moteur** | `loop.js` (tour PARTIEL, `gen_report`) | oui | partiellement observé | « turn done status=PARTIEL stopReason=loop » : le tour se termine bien, mais sur une boucle |
| **Détection des outils** (« outils PC ») | `sudo-agent/src/p70/env.js:127` | oui | **oui** | L5 : `outils PC | trouves=6 node=… ; npm=…` — la ligne existe dans l'installé |
| **Une seule source pour l'environnement** | deux sources coexistent : `p70/env.js` (`outils PC`) et un détecteur historique (`environnement | absents=…`) | **non** (les deux sont dans main) | **non** | L5 : 3 s après `trouves=6`, on lit `absents=node,npm,python3,pip,pip3,docker,…`. **Contradiction réelle, à corriger (partie E).** |
| **Outil `skill` exposé seulement s'il existe un skill** | `profiles.js:9` `FULL_TOOLS` contient `'skill'` sans condition | **non** | **non** | L2 : `0 MCP, 0 skill actif` à l'écran, et le modèle appelle `skill` → `not_found`. **Garde absente (partie C).** |
| **Message jamais avalé / choix périmé** | `loop.js` (gestion `stale`, `await_choice`) | partiel | **non** | L3 : tour terminé en 2 s, pas de `turn start`, `await_choice` affiché brut à l'écran. **À reproduire et corriger (partie D).** |
| **Codes internes jamais affichés** | aucune table de correspondance trouvée | **non** | **non** | `await_choice`, `loop`, `not_found`, `not_file` apparaissent tels quels dans l'interface |

**Conclusion de ce tableau, sans défense :** le code existe et il est **bien empaqueté** (le manifeste et `innosetup.log` le prouvent), mais **deux fonctions annoncées comme actives ne l'étaient pas dans l'installé** : le chemin rapide (désactivé par une variable posée au mauvais endroit) et l'unicité de la détection d'environnement (contradiction visible dans le log). Deux autres (garde `skill`, table des codes internes) **n'ont jamais été implémentées**. Le rapport 71 disait « chemin rapide 0 appel modèle » : c'était vrai **en CI** (variable posée par le workflow), **faux dans le paquet**.

---

## 0.3 Cause racine de la divergence paquet ↔ main

**Écartée :** une mauvaise référence du packager. Preuves lues **dans le paquet installé** :

- `build-manifest.json` : `commit=57ba937d09bbd8e2970d1f49c7894617b2b596a2, components=5` ;
- `startup.log` : `Build commit: 57ba937d09bbd8e2970d1f49c7894617b2b596a2` ;
- `backend.log` : `build: commit=57ba937… version=5.0.0` ;
- artefacts backend/runtime acceptés par comparaison de sources (aucun fichier `backend/**` ni `backend/runtime/**` modifié depuis leurs runs).

**Retenue :** une **activation** dépendante d'une variable d'environnement posée par un script que le produit n'exécute pas. C'est un défaut de conception, pas de paquetage. Corrigé au commit `e818570` (le produit pose la variable, la source est journalisée, l'état est écrit dans `agent.log`).

---

## Ce qui reste (parties A à H)

| Partie | État |
|---|---|
| 0.1 identifiant de build | **fait + contrôles négatifs** |
| 0.2 rapprochement | **fait** (tableau ci-dessus) |
| 0.3 cause racine | **fait + corrigé** (`e818570`) |
| 0.4 banc d'acceptation sur le paquet installé (T1–T12 en CI Windows) | **à faire** |
| A instrumentation (outils exposés + ligne « chemin rapide ») | ligne « chemin rapide » = journal `p70` existant ; reste la liste des outils exposés avec raison, par tour |
| B suppression fichiers/dossiers par le chemin rapide | code présent ; reste T2/T3/T4 sur l'installé, et le message après erreur d'outil |
| C outils exposés (skill/mcp conditionnels, plafond, alias) | **à faire** (`profiles.js:9`) |
| D messages jamais avalés + codes internes en français | **à faire** |
| E une seule source d'environnement | **à faire** (deux détecteurs coexistent) |
| F vitesse / cache de préfixe | à mesurer |
| G `scripts/agent-p72.ps1` + T1–T12 | à écrire |
| H paquet final | à refaire après A–G |

Aucune preuve « installé » n'est avancée pour A–G : rien n'y est déclaré fait.
