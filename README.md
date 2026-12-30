# Sudo Studio

[![CI](https://github.com/juleszackaria-lab/Sudo-studio/actions/workflows/00-test-suite.yml/badge.svg)](https://github.com/juleszackaria-lab/Sudo-studio/actions/workflows/00-test-suite.yml)
[![Licence](https://img.shields.io/badge/licence-propriétaire-lightgrey)](LICENSE)

<!-- Capture héros (panneau Agent ou Doctor) : à ajouter, par exemple docs/screenshots/hero.png -->

**Un assistant de code IA qui tourne sur votre PC.** Par défaut, aucun fournisseur
cloud n'est appelé : l'inférence s'exécute sur votre machine, avec un modèle GGUF local.

Un agent modifie votre projet après votre approbation des actions sensibles ; Doctor
diagnostique votre système et propose des corrections ; le SDK Manager installe 11 outils de développement.

Trois éditions (Community, Team, Enterprise), licence hors ligne signée Ed25519, installeur Windows x64.

**[Fonctionnalités](docs/FEATURES.md) · [Installation](#installation-développement) · [Architecture](ARCHITECTURE.md) · [Build](BUILD.md) · [Sécurité](SECURITY.md)**

## Panneaux × Éditions

<!-- BEGIN panels-editions (genere par scripts/ci/gen-panels-table.js : ne pas editer a la main) -->
**16 panneaux** dans l'extension (liste `PANELS` de `scripts/ci/panel-render-test.js`). ✓ = inclus dans l'édition, — = non inclus.

| Panneau | Ce que vous y faites | Community | Team | Enterprise |
|---|---|:---:|:---:|:---:|
| Doctor | diagnostic système, AutoFix | ✓ | ✓ | ✓ |
| SDK Manager | 11 SDK : installer, réparer, désinstaller | ✓ | ✓ | ✓ |
| SDK Install | installations suivies et journalisées | ✓ | ✓ | ✓ |
| Sudo Agent | agent qui modifie le projet, avec approbations | — | ✓ | ✓ |
| Chat IA | discussion avec lecture du projet | ✓ | ✓ | ✓ |
| Runtime & modèles | modèles GGUF, sélection, téléchargement explicite | ✓ | ✓ | ✓ |
| DevOps | Dockerfile, compose, CI/CD, Kubernetes | — | ✓ | ✓ |
| Environnements reproductibles | snapshot, export, synchronisation (clonage : Team et plus) | ✓ | ✓ | ✓ |
| Audit de sécurité | accès, secrets, dépendances | — | — | ✓ |
| Duplication entreprise | duplication d'environnements à grande échelle | — | — | ✓ |
| Gestion centrale | utilisateurs, politiques, configuration, audit | — | — | ✓ |
| Licence | activer une clé hors ligne, voir l'édition | ✓ | ✓ | ✓ |
| Fournisseurs IA | local ou compatible OpenAI, test de connexion | ✓ | ✓ | ✓ |
| Analyse de projet | stack, dépendances, sécurité, qualité | ✓ | ✓ | ✓ |
| Journaux | journaux techniques unifiés | ✓ | ✓ | ✓ |
| Extensions d'agent | MCP, skills, commandes, agents, règles | ✓ | ✓ | ✓ |

Détail par panneau, avec le fichier source : [`docs/FEATURES.md`](docs/FEATURES.md). Le « Panneau Reproductible » s'ouvre dans toutes les éditions ; seul son clonage est réservé à Team et plus (garde sur `cloneEnvironment`).
<!-- END panels-editions -->

## État du dépôt, preuves par lot

Le tableau ci-dessous est destiné aux auditeurs : chaque affirmation indique comment la vérifier.

> État du dépôt, vérifié le 2026-12-09 (commit `d01796c`, branche `main`).
> Chaque affirmation ci-dessous indique COMMENT la vérifier ; aucune n'est
> reprise d'un ancien rapport.

| Affirmation | Valeur vérifiée | Comment la vérifier |
|---|---|---|
| Suites de tests exécutées par le compositeur | **114 suites, 0 échec attendu** | `cd backend && npm test` (dernière ligne `TOTAL:`) ; le chiffre du README est tenu par `backend/tests/test-e4-1.js`, qui échoue s'il diverge |
| Lot H1 (durcissement, audit 7.1-7.9) | fait, 38 contrôles dédiés | `node backend/tests/test-h1-durcissement.js` -> `38 passed` ; rapport `docs/H1-RAPPORT.md` |
| Lots E1 / E2 / E3 (moteur, agent guidé, recettes) | faits : 76 / 104 / 106 contrôles | `test-e1-1.js` (22), `test-e2-1.js` (37), `test-e3-1.js` (34) et leurs suites soeurs ; rapports `docs/E1-1-RAPPORT.md`, `docs/E2-1-RAPPORT.md`, `docs/E3-1-RAPPORT.md` |
| Lot D1 (DevOps réel : exécution, plans, Docker, k8s) | fait, 40 contrôles | `node backend/tests/test-d1-devops.js` -> `40 passed` ; rapport `docs/D1-RAPPORT.md` |
| Recette sur paquet INSTALLÉ (Windows) | existante, exécutée par le workflow 03 sur `windows-latest` ; **non rejouée sur ce poste** | `scripts/agent-final.ps1` (PC) et portail `P46` du packager ; voir `docs/E3-3-RAPPORT.md` |
| Trois voies du moteur (E4-11) | en-tête de `loop.js` : intentions déterministes, routage, protocole guidé, avec renvois de modules ; liste générée des `require` (appelé / jamais appelé, preuve) ; rien d'archivé sans preuve de mort | `backend/tests/test-e4-11.js` ; `scripts/ci/loop-requires.js` ; `docs/E4-11-REQUIRES.md` |
| Prompt des chantiers (E4-10) | préfixe stable de 232 octets identique à l'octet et en tête des prompts (cache runtime possible), construction mesurée avant/après, concurrence déclarée par profil (défaut 1, groupe par rang) | `backend/tests/test-e4-10.js` ; `scripts/ci/prompt-bench.js` ; `docs/E4-10-PROMPT.md` |
| Journal d'audit exportable | export lisible depuis `agent.log`/`agent.jsonl` (qui a approuvé quoi, quand, diff, verdict) chaîné en SHA-256 ; `node scripts/audit-export.js --verify` détecte une entrée modifiée ou supprimée ; aucun secret | `backend/tests/test-e4-9.js` ; `sudo-agent/src/auditChain.js` |
| Annulable / non annulable (MCP) | tout appel MCP est classé avant exécution : lecture, écriture dans le projet (instantané pris avant l'appel, `/undo` restaure) ou effet hors projet (affiché **NON ANNULABLE** dans la demande d'approbation) ; échec fermé si l'instantané est impossible | `backend/tests/test-e4-8.js` ; `sudo-agent/src/mcpSafety.js` |
| Index de symboles et renommage | index lexical du projet (exports, fonctions, classes, routes) sans modèle ni embeddings, borné et rafraîchissable ; renommage précédé d'un aperçu et exécuté en transaction tout-ou-rien | `backend/tests/test-e4-7.js` ; `sudo-agent/src/symbolIndex.js` |
| Capacités du projet | moteur seul : tests (commande lue au manifeste), relance du dernier échec, formatage (formateur déjà installé), git statut/diff/branche/commit, chercher-remplacer avec aperçu, dépendances au manifeste (aucune installation) | `backend/tests/test-e4-6.js` ; formulations FR/EN dans `capabilityRegistry.js`, routage `capabilities2.js` |
| Quotas de session | fichier de données (`sudo-agent/data/quotas.json`, surchargeable) : durée/commande, durée/session, octets écrits, processus enfants ; dépassement = arrêt de l'arbre, statut `ANNULE` + motif nommé | `backend/tests/test-e4-5.js` (boucle infinie, écriture massive, bombe de processus) |
| Écriture d'une étape | tout-ou-rien : instantané des fichiers visés, registre disque, restauration vérifiée par hash si un bloc sur N échoue | `backend/tests/test-e4-4.js` (échec provoqué au 3e fichier sur 4) |
| Contrôle de syntaxe avant écriture | compilateur si présent (`node --check`, `py_compile`, `tsc` du projet, `dart analyze`), sinon `structurel` **annoncé comme tel** | `backend/tests/test-e4-3.js` ; sans `node_modules/.bin/tsc` ni `dart`, la colonne « compilateur » n'est jamais affichée |
| Recette sur MODÈLE RÉEL | banc fourni, **résultat NON MESURÉ ici** (aucun modèle réel dans ce dépôt) | `powershell -File scripts/bench-agent.ps1` (écrit `summary.json` + `results.jsonl`) ; synthèse par profil dans `docs/AGENT-BENCH.md`, générée par `node scripts/ci/bench-report.js` |
| Recette DevOps sur Docker réel | fournie, **non exécutée ici** (pas de Docker dans l'environnement de développement) | `powershell -File scripts/devops-recette.ps1` -> `scripts/devops-recette-resultat.txt` (PASS/FAIL) |
| Panneaux de l'extension | 16 panneaux rendus par le portail du paquet | `scripts/ci/panel-render-test.js` (liste `PANELS`) ; exécuté par le workflow 03 |

Ce qui n'est **pas** prouvé ici et ne doit pas être présenté comme tel :
modèle réel chargé sur un PC, paquet installé sur un poste physique, rendu
graphique des panneaux hors CI, captures d'écran.

## Contenu réel et vérifié

| Composant | Rôle réel | Port / accès | Preuve |
|---|---|---|---|
| `backend/server.js` | API REST + Socket.IO (auth, chat, licences, doctor, devops) | `:5000` | suites P1–P27 vertes |
| `backend/runtime/server.enterprise.py` | Inférence locale (GGUF via llama-cpp), API OpenAI-compatible | `:6000` | `/health`, `/v1/models` (testé avec mocks ; essai modèle réel sur PC = en attente) |
| `sudo-ai-extension/` | Extension : 16 panneaux (chat, agent, doctor, sécurité…) | F5 / VSIX | `test-extension-complete.js` 102/102 |
| `sudo-agent/` | Serveur agent local (stdlib uniquement, sandbox L1) | spawn local | `sudo-agent/README.md` |
| `vscodium/` | Sources de l'éditeur marbré à la packaging | — | workflow `03-package.yml` |
| `scripts/pc-verify.ps1` | Vérification pré-build sur PC Windows réel | PC | 12 sections, modèle L1 |

Modèle par défaut : **Qwen2.5-Coder-1.5B-Instruct-GGUF** (Q4_K_M),
téléchargé automatiquement au premier démarrage du runtime
(`--no-auto-download` pour désactiver).

## Limites connues (lues avant démo/vente)

- **Sandbox L2 supprimée (P27)** : seule la sandbox **L1** est active
  (Job Object + jeton restreint sous Windows). L'isolation système de
  fichiers/réseau de type L2 n'existe plus ; l'UI l'indique honnêtement.
- **Aucun essai modèle réel sur PC à ce jour** : les suites passent en
  CI/sandbox avec mocks ; le chargement du GGUF 1.5B sur un PC Windows
  réel reste à prouver (`SUDO_LIVE=1` + `scripts/pc-verify.ps1`).
- **Cible packaging = Windows x64** (workflows 01/02/03). Linux/macOS :
  développement et tests uniquement, installeur non fourni.
- **Base avis embarquée réduite** : `advisories.json` commité est un
  extrait (2026-10-11) ; la base complète est reconstruite à chaque
  packaging (étape 7c du workflow 03).
- **Émulateur = docker requis** : les routes `/emulator/*` exigent un
  compte admin + docker fonctionnel, sinon erreur explicite.
- **Compte admin initial** : aucun compte livré. Le premier lancement
  propose de créer le compte administrateur (`/api/auth/register`,
  mot de passe >= 10 caracteres, hache bcrypt). L'ancien couple
  `admin` / `admin123` est refuse (H1-C). Detail : `docs/H1-DURCISSEMENT.md`.

## Matériel recommandé

| Usage | RAM totale conseillée | Pourquoi |
|---|---|---|
| Backend + extension seuls | 4 Go | Node + éditeur |
| + runtime Qwen 1.5B (Q4_K_M) | **8 Go** | ~1,5 Go pour le modèle (estimation du code, **non mesurée sur PC**) |
| + variante 7B | 16 Go | ~5,5 Go modèle (même réserve) |

CPU : x86-64 récent (le build llama-cpp embarque une variante de
compatibilité pour vieux CPU, voir `backend/runtime/requirements.txt`).
Disque : ~2 Go + ~1 Go par modèle GGUF. GPU non requise (inférence CPU).

## Installation (développement)

Prérequis : Node.js 18+ (20 testé), Python 3.11+, Git.
Docker optionnel (émulateur uniquement).

```bash
# 1. Backend (port 5000)
cd backend && npm install && node server.js

# 2. Runtime IA (port 6000) — autre terminal
cd backend/runtime && pip install -r requirements.txt
python server.enterprise.py --port 6000

# 3. Extension — ouvrir sudo-ai-extension/ dans VSCodium, F5.
#    Dépendances webview : cd sudo-ai-extension && npm install
```

Vérification : `cd backend && npm test` (114 suites statiques),
puis `SUDO_LIVE=1 npm test` quand runtime + backend tournent.

## Mise à jour hors ligne

1. Télécharger le nouvel installeur (ou archive) depuis un poste en ligne.
2. L'apporter sur la machine cible (USB) et réinstaller par-dessus :
   la base `data/enterprise.json` et `~/.sudo_studio` (licence, journaux)
   sont conservés.
3. Base vulnérabilités : reconstruite à chaque packaging officiel
   (`node backend/tools/build-advisory-db.js`, étape 7c du workflow 03) ;
   le fichier embarqué porte sa date `generatedAt`, et l'UI signale
   une base périmée (> 90 jours).

## Licences

- **Produit propriétaire** : éditions Community / Team / Enterprise,
  clés hors ligne signées Ed25519. Détail et cérémonie de génération :
  [`LICENSING.md`](LICENSING.md).
- Code tiers et données (Codicons, highlight.js, Plex, avis OSV…) :
  `sudo-ai-extension/THIRD_PARTY_NOTICES.md` et
  `sudo-agent/THIRD_PARTY_NOTICES.md`.
- Sources VSCodium (`vscodium/`) : licence MIT d'origine conservée
  (`vscodium/LICENSE`).

## Documentation

| Document | Contenu |
|---|---|
| [`docs/FEATURES.md`](docs/FEATURES.md) | Un paragraphe par panneau, avec le fichier source |
| [`docs/INDEX.md`](docs/INDEX.md) | Les 78 documents classés (architecture, installation, sécurité, rapports, bench) |
| [`docs/DUE_DILIGENCE.md`](docs/DUE_DILIGENCE.md) | Dossier de cession : périmètre, transfert, inventaire tiers, métriques |
| [`LICENSE`](LICENSE) | Licence propriétaire (les composants tiers gardent leur licence) |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Composants, ports, flux de données |
| [`BUILD.md`](BUILD.md) | Reconstruction depuis zéro (dev + packaging CI) |
| [`LICENSING.md`](LICENSING.md) | Clés, éditions, cérémonie PROD |
| [`SECURITY.md`](SECURITY.md) | Modèle de menace : couvert / non couvert |
| [`SECURITY_SCORING.md`](SECURITY_SCORING.md) | Formule du score de sécurité (P10) |
| [`docs/LOGS.md`](docs/LOGS.md) | Journaux techniques unifiés (P21) |
| [`backend/tests/README.md`](backend/tests/README.md) | Suites de tests et compositeur |
| [`sudo-agent/README.md`](sudo-agent/README.md) | Serveur agent local |
