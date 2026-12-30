# Dossier de cession : Sudo Studio

Ce dossier décrit le produit tel qu'il est dans le dépôt à la date de rédaction. Chaque
chiffre renvoie à sa source. Ce qui n'est pas vérifié est écrit **À RENSEIGNER** ou **NON PROUVÉ** :
il ne faut pas le présenter comme acquis.

Date de rédaction : 2026-09-24. Dépôt de référence : `juleszackaria-lab/Sudo-studio`, branche `main`.
Le SHA exact est celui du dernier commit de `main` au moment de la cession ; à reporter ici.

---

## 1. Périmètre

| Élément | Contenu | Source |
|---|---|---|
| Produit | Assistant de code IA local : éditeur marbré (VSCodium), backend Node.js, runtime Python (GGUF), extension, agent local | [README.md](../README.md) |
| Plateforme cible | Windows x64 (installeur et portable). Linux et macOS : développement et tests seulement | [README.md](../README.md), section « Limites connues » |
| Éditions | Community, Team, Enterprise (11 fonctionnalités réparties) | [`editions.json`](../editions.json) |
| Panneaux | 16 panneaux dans l'extension | [`FEATURES.md`](FEATURES.md) |
| Commandes | 60 commandes déclarées dans l'extension | `sudo-ai-extension/package.json` |
| SDK gérés | 11 (nodejs, python, git, docker, flutter, java, rust, go, pip, transformers, android-sdk) | `sudo-ai-extension/src/panels/SDKPanel.js` |
| Code | environ 133 000 lignes de JS, Python et PowerShell, hors `node_modules` | comptage du dépôt |

## 2. Actifs et dépôts

| Actif | Emplacement | État |
|---|---|---|
| Code du produit | `juleszackaria-lab/Sudo-studio` (public) | `main`, dernier commit : voir section 6 |
| Paquet (installeur, workflow 03) | `juleszackaria-lab/sudo-studio-packager` (public) | `main`, épinglé sur `Sudo-studio` par `scripts/pin.js` |
| Ancien dépôt | `emstronglezin-cmd/Sudostudio` | un seul commit « Initial commit », README de 12 octets : **vide**. Archivé pour ne pas rediriger les acheteurs vers un dépôt vide (voir section 8) |
| Clé privée de licence | **hors dépôt**, sur le PC du propriétaire (dépôt `license-keygen` séparé) | jamais dans le code ni en CI |
| Documentation | `docs/` (79 fichiers classés dans [`INDEX.md`](INDEX.md)), `ARCHITECTURE.md`, `BUILD.md`, `LICENSING.md`, `SECURITY.md` | à jour au commit de référence |
| Jetons d'accès | aucun dans le dépôt | voir section 7 (rotation avant transfert) |

## 3. Transfert de la clé de licence Ed25519

Les licences sont signées hors ligne avec une paire Ed25519. Seule la clé publique est
intégrée au produit. La procédure complète est dans [`LICENSING.md`](../LICENSING.md),
section 3 (« cérémonie des clés »).

**Point bloquant avant toute cession.** `LICENSING.md` note une exception du 17/10/2026 :
faute de configuration locale, une paire et des clés de production **temporaires** ont été
générées par l'agent. La rotation est donc conseillée et doit être faite avant le transfert.

Étapes proposées (à valider par le propriétaire) :

1. Le propriétaire régénère une paire sur son PC (cérémonie de `LICENSING.md` §3).
2. La clé publique est remplacée dans `license.js` (backend et extension) ; `editions.json` est
   resynchronisé par `scripts/ci/sync-editions.js`.
3. Les anciennes licences émises avec la paire temporaire sont **révoquées** via `revoked.json`,
   distribué avec la mise à jour.
4. Le repreneur reçoit la **clé publique** et la procédure, jamais la clé privée, sauf
   décision écrite du propriétaire de transférer la capacité de signature.
5. Les clés clients sont réémises hors ligne par le nouveau titulaire.

Limite assumée : l'installeur livré **n'est pas signé** (choix P23, `LICENSING.md` §3). Un
acheteur doit le savoir avant l'achat.

## 4. Inventaire des tiers et des modèles

**Composants tiers (code).** Inventaire généré : `docs/sbom/` contient les licences npm
(backend, sudo-agent, extension), les licences PyPI (runtime) et un SBOM CycloneDX
(`sbom-sudo-studio.cdx.json`). Notices : [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)
et les fichiers équivalents dans `sudo-ai-extension/` et `sudo-agent/`.
- `vscodium/` : licence MIT d'origine, conservée (`vscodium/LICENSE`).

**Modèles (non redistribués : téléchargés par l'utilisateur chez l'éditeur).** Source :
`models-manifest.json`, 12 modèles.

| Point d'audit | Détail |
|---|---|
| Modèle par défaut | Qwen2.5-Coder-1.5B-Instruct-GGUF, Apache-2.0 |
| Modèles sous licence Llama, DeepSeek | Licences `LicenseRef-*` : conditions à lire avant de les proposer |
| Modèles sans licence identifiée | **3 modèles** (CodeLlama-7b, CodeLlama-13b, Meta-Llama-3.1-13B) ont `license_spdx` = `null` : à vérifier avant de les proposer aux acheteurs |
| Empreintes de licence | certaines `license_sha256` sont `null` (valeur non vérifiée, voir `_meta.note` du manifeste) |

**Base de vulnérabilités embarquée** : `advisories.json` est un extrait ; la base complète est
reconstruite à chaque paquet. Une base de plus de 90 jours est signalée dans l'interface.

## 5. Métriques (à renseigner ou à vérifier)

| Métrique | Valeur | Source / statut |
|---|---|---|
| Suites de tests du compositeur | **114** | `test-e4-1.js` (vérifié par le test) |
| Suite complète au commit de référence | **NON VÉRIFIÉE ici** : le workflow 00 le plus récent est rouge (voir section 6) | GitHub Actions |
| Panneaux | 16 | `scripts/ci/panel-render-test.js` |
| Commandes | 60 | `package.json` |
| SDK | 11 | `SDKPanel.js` |
| Éditions | 3 | `editions.json` |
| Modèles recensés | 12 | `models-manifest.json` |
| Lignes de code | environ 133 000 | comptage du dépôt |
| Paquets construits (workflow 03) | run `52541814460` vert sur `6015669` | GitHub Actions |
| **Tests sur PC réel avec modèle GGUF** | **NON PROUVÉ** : aucun « recette modèle réel : PASS » daté | `SUDO_LIVE=1` + `scripts/pc-verify.ps1`, à faire sur un vrai poste |
| Utilisateurs actifs | À RENSEIGNER | propriétaire |
| Installations | À RENSEIGNER | propriétaire |
| Clients payants, revenus récurrents | À RENSEIGNER | propriétaire |

## 6. État technique au commit de référence

- Dernier commit de `Sudo-studio` `main` : `e16f7e3` (R5-B : plantage natif du moteur contenu).
- Workflows 01 (build backend) et 02 (build runtime) : **verts** sur ce commit.
- Workflow 00 (suite de tests) : **rouge**. Une seule étape échoue, « Agent bench (faux fournisseur) » :
  37/38 tâches. Le même job était déjà rouge sur `345db6d`. Cause non corrigée à ce jour.
- Paquet (workflow 03, run `52541814460`) : **vert** (build, P29+P31, P32, P35). Ce paquet est
  construit sur les binaires de `e16f7e3`.
- Le badge CI en tête du README reflète le workflow 00 : il est donc rouge tant que ce point n'est pas réglé.

## 7. Risques et points à traiter avant signature

1. **Clé de licence temporaire** : rotation et révocation (section 3). Bloquant.
2. **Aucun essai modèle réel sur PC** : la preuve « recette modèle réel : PASS » manque. C'est la première
   chose qu'un acheteur demandera.
3. **Suite 00 rouge** : étape « Agent bench » (37/38). À corriger ou à expliquer dans le dossier.
4. **Un test non enregistré** : `backend/tests/test-r5-crash-replay.js` (plantage injecté du runtime)
   n'est pas inclus dans le compositeur. Le compte de 114 suites ne le couvre donc pas.
5. **Écart SDK** : le panneau installe les 11 SDK par ses propres commandes. L'installeur backend
   (`backend/installers/sdkInstaller.enterprise.js`) ne configure pas `rust`, `pip`, `transformers` ni
   `android-sdk`. Les deux chemins doivent être alignés ou documentés.
6. **Garde d'édition** : le panneau Environnements reproductibles s'ouvre dans toutes les éditions ; seul le
   clonage est réservé à Team et plus. Décision à confirmer.
7. **Installeur non signé** (choix P23) : à déclarer à l'acheteur.
8. **Modèles sans licence identifiée** (section 4).
9. **Sandbox** : seule la sandbox L1 est active (L2 supprimée, P27). Déclarée dans le README.
10. **Jetons** : pendant les sessions de travail, un jeton GitHub a été passé dans des URLs de clone et de
    push. Il doit être **révoqué et remplacé** avant le transfert. Aucun jeton n'est dans le dépôt.

## 8. Transfert : liste de contrôle

- [ ] Clé de licence tournée, licences temporaires révoquées (section 3)
- [ ] Commit de référence noté ici : `____________`
- [ ] Workflow 00 vert, ou écart expliqué par écrit
- [ ] Recette « modèle réel » sur PC avec `SUDO_LIVE=1` et `scripts/pc-verify.ps1`, datée et jointe
- [ ] Captures d'écran des panneaux dans `docs/screenshots/` (à produire par le propriétaire)
- [ ] Ancien dépôt `emstronglezin-cmd/Sudostudio` : archivé, avec un renvoi vers le dépôt principal
- [ ] Transfert de propriété des dépôts `Sudo-studio` et `sudo-studio-packager`
- [ ] Jetons GitHub révoqués et remplacés
- [ ] Métriques de la section 5 renseignées
- [ ] Licence (`LICENSE`) relue par un conseil juridique ; titulaire et droit applicable renseignés
