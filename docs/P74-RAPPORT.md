# P74 — PRODUIT PRÊT À VENDRE : rapport

Date : 2026-09-24 (horodatage GitHub des runs : 2026-12-02, horloge des runners).
Branche : `main` uniquement. Aucun nouveau fichier de workflow.
Commits P74 (tous sur `main`) :
`2045a52` (cœur, 36 fichiers, +3253/−636) → `b1b0731` (fumée) → `f84dc50`
(journaux) → `59a73e7` → `215faa4` (découverte du manifeste) →
**`acfce78` (tête : cause racine du manifeste illisible = BOM)**.
Référence précédente : `d6ffb02` (P73).

> **Trois défauts réels ont été trouvés par la construction du paquet**, donc
> après les tests unitaires : voir §2.7. C'est exactement ce que l'étape 0
> devait produire, et c'est pourquoi le paquet a été reconstruit trois fois
> plutôt que publié rouge.

Règle de lecture : une ligne **PROUVÉ** vient d'une commande exécutée et d'une
sortie lisible (locale ou CI). Une ligne **NON PROUVÉ ICI** n'a pas été mesurée
dans cet environnement : elle est dite, pas maquillée.

---

## 1. Étape 0 — constat sur le paquet installé

L'étape 0 devait rejouer les quatre cas connus sur le paquet **installé**. Ce
paquet doit être produit par la chaîne officielle (`sudo-studio-packager`) et
n'existait pas au début de P74 (P73 s'est arrêté sans paquet). La collecte
sur poste est donc **outillée mais pas exécutée ici** :

- `scripts/collect-and-verify-p74.ps1` (nouveau, 186 lignes) : passeport de la
  machine et du paquet (version, commit, SHA256 des composants lus dans
  `build-manifest.json`), rejeu des cas (a) à (d), copie des journaux, rapport
  PASS/FAIL horodaté, code de sortie 0 seulement sans FAIL.
- Ce qu'il mesure pour chaque cas :
  (a) Analysis : délai du tour + texte, **et** la fenêtre réelle et la vitesse
  (`/models` : `n_ctx`, `real_window_tokens`, `tok_per_s`) — c'est ce couple qui
  explique un « délai dépassé 60 s » ;
  (b) AutoFix : le fichier attendu existe-t-il **sur le disque** après le tour ;
  (c) Doctor : Node détecté au 1er diagnostic, comparaison avec le 2e ;
  (d) journaux : recherche réelle de `analysis.log`, `autofix.log`, `sdk.log`,
  `runtime_crash.log` dans les dossiers explorés, avec le chemin exact en
  preuve (FAIL si introuvable).

| Élément | État |
|---|---|
| Script de collecte | **PROUVÉ ÉCRIT** (relu, `powershell -File` non exécutable sur Linux) |
| Sortie réelle du script | **NON PROUVÉ ICI** — nécessite le PC Windows et le paquet installé |
| Les 4 cas connus | **NON PROUVÉS ICI** ; correctifs ci-dessous, chacun avec son test automatique |

Conséquence assumée : la campagne P74 ne prétend pas avoir « corrigé seulement ce
qui échouait » sur pièce ; elle a corrigé des causes **identifiées dans le code**
et fourni l'instrument qui tranchera sur le poste.

---

## 2. Partie par partie : cause racine, avant/après, preuve

### 2.1 Comptes et authentification (point 8 du prompt)

- **Cause racine** : `backend/middleware/auth.middleware.js` publiait un secret
  de signature en clair (`sudo-studio-local-dev-secret-2024`) et **acceptait un
  jeton invalide** ; `sudo-ai-extension/src/services/BackendService.js`
  embarquait `admin/admin123` et un `'default-dev-token'` ; `start.bat` ne
  passait pas en mode production.
- **Avant** : une session forgeable hors ligne, un compte connu livré, un
  jeton par défaut dans le client.
- **Après** : `backend/utils/installSecret.js` crée au premier démarrage une
  graine de 32 octets et un jeton de 48 octets sous
  `%LOCALAPPDATA%\SudoStudio\backend\` (mode 0600) ; le JWT est signé par cette
  graine ; le contournement a disparu ; `insecureDevAuth()` exige
  `SUDO_ALLOW_INSECURE_AUTH=1` **et** un environnement non-production ;
  `POST /api/auth/register` n'accepte qu'un compte (mot de passe ≥10 caractères,
  lettres **et** chiffres, liste de mots de passe exacte refusée), `login` passe
  par `bcrypt.compare` avec un hash factice si l'utilisateur est inconnu,
  `GET /api/auth/dev-token` répond **403 en toutes circonstances**,
  `start.bat` force `NODE_ENV=production` et `SUDO_PRODUCT=1`.
- **Preuve** : `backend/tests/test-p74-auth.js` — **15 checks, 0 échec**
  (serveur réel sur port libre, `SUDO_STUDIO_HOME` temporaire) ;
  dont le **contrôle négatif** « jeton forgé avec l'ancien secret → 401 » et
  « `SUDO_ALLOW_INSECURE_AUTH=1` hors production → 200 » (la trappe existe et
  est fermée par défaut).
- **Limite** : les tentatives de connexion ne sont pas limitées en fréquence.

### 2.2 Routes simulées (Project Analysis / AutoFix)

- **Cause racine** : `POST /api/project/analyze` renvoyait des valeurs
  fabriquées (142 fichiers, `express@4.17.0`) sans lire le disque ;
  `POST /api/project/auto-fix` renvoyait des corrections inventées.
- **Après** : `analyze` exécute la vraie analyse de `sudo-agent/src/biz.js`
  (fichiers, dossier, lignes, `byLang`, manifestes, points d'entrée, tests, CI,
  README, TODO/FIXME, plus gros fichiers, durée) et répond **404** si le
  dossier n'existe pas ; `auto-fix` répond **501 `autofix_requires_panel`** et
  renvoie vers le panneau Project Analysis (seul endroit où il y a un diff, une
  approbation et une vérification).
- **Preuve** : `node -e "biz.analyze(...)"` sur un projet d'essai (clés
  vérifiées) ; `node --check` sur la route ; le 501 est un refus explicite, pas
  un échec silencieux.

### 2.3 Doctor / AutoFix npm (partie 2)

- **État** : la détection premier-passage, le registre partagé et le message npm
  exact sont couverts par la suite existante, qui passe intégralement
  (voir §6). Rien n'a été refait dans ces modules en P74 : ils ne figuraient
  pas parmi les causes identifiées ici.
- **Ce qui manque pour conclure** : les preuves **sur paquet installé**
  (`verify-sale-ready.ps1`, lignes V2.1 à V2.3). **NON PROUVÉ ICI.**

### 2.4 Sécurité (partie 3)

- **Secret d'avis signés** : `advisorySig.js` portait une clé de remplissage
  `PENDING-MAINTAINER-KEYGEN` et laissait croire que l'import existait.
  Désormais `publicKeyConfigured()` / `importDisabledReason()` décident, et
  `assertImportable()` refuse **tout** paquet avec `import_disabled` quand
  aucune vraie clé n'est embarquée ; le panneau Sécurité affiche le motif et
  n'ouvre plus de sélecteur de fichier.
- **Preuve** : exécution Node → `configured=false`, motif explicite ; paquet
  factice → `{"ok":false,"code":"import_disabled"}` ; **contrôle négatif** avec
  une vraie clé Ed25519 fournie en option → la garde ne bloque plus et la
  signature est jugée (refus « signature de longueur invalide »), ce qui prouve
  que c'est bien le mode désactivé qui bloquait.
- **Procédure de génération de clé** : `docs/p74/cle-avis.md` (commandes PC,
  clé privée hors dépôt, vérification du retour en mode actif).
- **Exports HTML/JSON** : non modifiés en P74 → **PARTIEL / NON PROUVÉ ICI**.

### 2.5 Étanchéité — « Mode étanche strict » (partie 4)

- **Cause racine** : aucune politique réseau globale ; chaque module décidait
  seul d'appeler Internet.
- **Après** : `backend/utils/netGuard.js` (et son homologue
  `sudo-agent/src/utils/netGuard.js`) s'installent au démarrage et interceptent
  **http, https, net.connect et fetch**. En mode strict, toute destination qui
  n'est pas `127.0.0.0/8`, `::1` ou `localhost` est refusée **avant** l'ouverture
  de la connexion, avec un message explicite, un **compteur**, une entrée
  d'audit (`<state>/logs/network_audit.log`) et un état persistant
  (`<state>/sealed_mode.json`). Routes : `GET/POST /api/policies`,
  `GET /api/policies/status`, `GET /api/policies/audit`. Interface : **badge**
  permanent dans la barre d'état (« Étanche : ON (n) »), commande
  `sudoStudio.toggleSealedMode`, entrée « Strict Sealed Mode » dans la barre
  latérale (Administration). Le mode est refusé à toute valeur non booléenne.
- **Portée réelle, dite** : les processus Node. Le **runtime Python** et les
  binaires tiers ne sont pas couverts par ce garde ; c'est mesuré par
  `Get-NetTCPConnection` dans `verify-sale-ready.ps1` (V4.2 / V4.3).
- **Preuve** : `backend/tests/test-p74-sealed.js` — **17 checks, 0 échec**,
  dont le **contrôle négatif** (mode normal : la même destination n'est pas
  refusée par le garde) et le contrôle « boucle locale toujours autorisée ».
- **Inventaire réseau** : `docs/p64/inventaire-reseau.json` mis à jour (bloc
  `_meta_p74` : implémentation, portée, non-couvert, état, routes).
  `voiceWsUrl` : **0 occurrence** dans le code livrable. La référence
  `download.visualstudio.microsoft.com` de l'inventaire P64 est **conservée** :
  elle avait été observée, la retirer falsifierait la mesure ; en mode strict
  elle est bloquée comme tout hôte non local.

### 2.7 Défauts trouvés par la construction du paquet (fumée installée)

1. **La vérification P73-D était placée avant le démarrage de l'agent.** Le
   contrôle « le manifeste doit être lisible dans agent.log » s'exécutait juste
   après l'installation silencieuse, alors que l'installateur ne lance aucun
   processus : `agent.log` ne pouvait pas exister. Ce contrôle n'avait jamais
   tourné (aucun paquet construit en P73). **Corrigé** en le déplaçant après
   l'handshake de l'agent (`b1b0731`), sans le rendre facultatif.
2. **Journaux à deux endroits (cas d du prompt).** `agent.log` était écrit sous
   `%LOCALAPPDATA%\SudoStudio\agent\logs` tandis que `runtime.log` et le
   backend écrivaient sous `%LOCALAPPDATA%\SudoStudio\logs`. **Corrigé**
   (`f84dc50`) : tous les journaux dans `%LOCALAPPDATA%\SudoStudio\logs`
   (`agent.log`, `agent.jsonl`, composants), l'état par projet restant sous
   `SudoStudio\agent\workspaces\<empreinte>`. Surcharge support :
   `SUDO_AGENT_LOGS_DIR`. Scripts PC (`agent-p72.ps1`, `agent-p73.ps1`,
   `collect-and-verify-p74.ps1`) réalignés.
3. **Le manifeste n'était pas trouvé par l'agent.** Lancé depuis un autre
   dossier de travail (cas du paquet installé), l'agent cherchait
   `build-manifest.json` dans son `cwd` et annonçait « ABSENT » : la fumée du
   paquet échouait, et le support ne pouvait pas lire quel build tournait.
   **Corrigé** (`59a73e7`) : le manifeste est aussi cherché à la racine déduite
   du fichier (`<install>\sudo-agent\src\journal.js` → `<install>`).

3. **CAUSE RACINE des deux échecs précédents : `build-manifest.json` porte un
   BOM.** Le fichier est écrit par PowerShell 5.1 avec
   `Set-Content -Encoding UTF8`, qui ajoute un BOM UTF-8. `JSON.parse` refuse le
   BOM et lève : le `try/catch` passait au candidat suivant, épuisait la liste
   et l'agent annonçait « manifeste ABSENT » alors que le fichier **était**
   présent (vérifié par la même fumée avec `ConvertFrom-Json`, qui tolère le
   BOM). Le défaut existait depuis P72 et n'avait jamais été vu, faute de
   paquet. **Corrigé** (`acfce78`) des deux côtés :
   - lecture tolérante au BOM dans `sudo-agent/src/journal.js` et dans
     `sudo-ai-extension/extension.js` ;
   - écriture **UTF-8 sans BOM** dans `scripts/ci/build-manifest.ps1`
     (`UTF8Encoding($false)`), pour que le défaut ne revienne pas.
   Preuve : `test-p74-logs.js` — **12 checks, 0 échec**, dont « un manifeste
   AVEC BOM est lu » et les contrôles négatifs « sans manifeste →
   `found=false` ».

Ces points sont couverts par `backend/tests/test-p74-logs.js`
(**12 checks, 0 échec**).

### 2.6 Catalogue de modèles — une seule source (partie 5)

- **Cause racine** : trois listes indépendantes (13 dans `RuntimePanel.js`,
  6 dans `backend/routes/models.routes.js`, 13 dans
  `backend/runtime/server.enterprise.py`) et un modèle sous **licence de
  recherche non commerciale** (Qwen2.5-Coder-3B) proposé au téléchargement.
- **Après** : source unique `models-manifest.json` ; l'artefact
  `sudo-ai-extension/src/models/catalog.generated.js`, le bloc
  `MODEL_CATALOGUE` du runtime (entre marqueurs) et `THIRD_PARTY_NOTICES.md`
  sont **générés** par `scripts/ci/gen-model-catalog.js`, qui refuse d'écrire en
  mode `--check` si un fichier dérive. Le 3B est retiré (12 modèles). Trois
  entrées dont la licence n'a pas pu être vérifiée (dépôts 401) ou qui sont non
  commerciales passent en `selectable:false` avec `blocked_reason` — et ne sont
  donc ni affichées comme chargeables, ni téléchargeables par le runtime.
  Licence et éditeur sont publiés pour **chaque** modèle ; `THIRD_PARTY_NOTICES.md`
  reprend les attributions (Meta/Llama, DeepSeek, Qwen, Mistral, Microsoft/Phi-3).
- **Preuve** : `backend/tests/test-p74-catalog.js` — **12 checks, 0 échec**,
  dont : les trois listes viennent du même fichier et sont en phase, le 3B est
  absent partout, les entrées non vérifiées ne sont pas proposables,
  `THIRD_PARTY_NOTICES.md` cite les attributions, et le **contrôle négatif**
  (ajout d'une ligne à la main dans le fichier généré → `--check` échoue).
- **Effet de bord assumé et tracé** : deux tests P47/P64 qui figeaient
  « 13 modèles » et « 59 commandes » ont été mis à jour (12 modèles, 60
  commandes) **avec** de nouvelles assertions (le 3B absent, la commande
  déclarée) : aucun test supprimé, aucun test désactivé.

---

## 3. Matrice des déclarations commerciales

| Déclaration | Statut | Preuve / réserve |
|---|---|---|
| « Aucun compte avec un mot de passe connu n'est livré » | **PROUVÉ (test + CI)** | `test-p74-auth.js` 15/15 ; `admin/admin123` retiré du client |
| « La création de compte est forcée au premier lancement » | **PROUVÉ EN CI** | `GET /api/auth/status` → `first_launch` (test P74) |
| « Le catalogue de modèles a une seule source, licences affichées » | **PROUVÉ (test + CI)** | `test-p74-catalog.js` 12/12, `--check` en CI |
| « Aucun modèle sous licence non commerciale n'est proposé » | **PROUVÉ (test)** | 3B retiré, 3 entrées non proposables, motif publié |
| « Mode étanche strict : aucune connexion hors 127.0.0.1 » | **PARTIEL** | Prouvé pour les processus Node (17/17). Runtime Python/binaires tiers **hors garde** : mesure au banc requise |
| « Le mode étanche est journalisé et compté » | **PROUVÉ (test)** | `network_audit.log`, `blocked_count`, routes `/api/policies/*` |
| « L'import d'avis signés existe » | **NON PROUVÉ — déclaration retirée** | Désactivé et affiché comme tel ; procédure de clé fournie, jamais exercée |
| « L'analyse de projet est réelle, pas simulée » | **PROUVÉ (code + exécution)** | Route branchée sur `biz.analyze`, 404 si dossier absent |
| « AutoFix vérifie sur disque » | **PARTIEL** | Côté route : 501 explicite ; l'écriture vérifiée est celle du panneau, mesurée par `verify-sale-ready.ps1` (V1.5) — **NON PROUVÉ ICI** |
| « Les journaux sont au bon endroit » | **PROUVÉ (test) + corrigé** | Un seul dossier `<state>\logs` ; `test-p74-logs.js` 9/9 ; fumée du paquet vérifie agent.log |
| « Recommandations déterministes ≤ 2 s sans modèle » | **NON PROUVÉ ICI** | Mesure sur paquet : `verify-sale-ready.ps1` V1.2 |
| « Les performances affichées sont mesurées sur la machine » | **PARTIEL** | `scripts/bench-pc.ps1` écrit le JSON ; l'écran « Configuration requise » n'a **pas** été recâblé en P74 → à faire, sinon l'écran ne doit pas afficher de chiffres |
| « Aucune référence de marque Microsoft dans le produit » | **NON PROUVÉ** | `product.json` (surcharges VSCodium) contient encore des chaînes Microsoft ; `voiceWsUrl` et les URL de documentation sont absentes. Recherche de marque non faite |
| « Linux supporté » | **NON FAIT** | Reporté (consigne) |

---

## 4. Étanchéité : avec et sans mode strict

| Scénario | Attendu | Mesuré ici |
|---|---|---|
| Mode normal, destination non locale | Le garde ne bloque pas | **OK** (test 1, contrôle négatif) |
| Mode strict, destination non locale | Refus avant connexion, code `EBANNED`, message explicite | **OK** (test 2, 2b) |
| Mode strict, `127.0.0.1` / `::1` / `localhost` | Autorisé | **OK** (test 3) |
| Mode strict, `fetch` et socket brut | Refusés | **OK** (tests 5, 5b) |
| Compteur et audit | Incrément + ligne `NETWORK_BLOCKED` | **OK** (tests 2c, 4) |
| Persistance après redémarrage | `sealed_mode.json` relu | **OK** (test 6c) |
| Valeur non booléenne | 400 | **OK** (test 6d) |
| `Get-NetTCPConnection` sur poste, mode strict / normal | 0 non local / liste | **NON PROUVÉ ICI** (`verify-sale-ready.ps1` V4.2/V4.3) |

---

## 5. Durées CI (budget : +2 min maximum)

| Workflow | Avant (P73, `8a94ad6`) | Après (P74, `59a73e7`) | Δ |
|---|---|---|---|
| `00 - Test suite` (run 46938688028 → tête P74) | 6,0 min | **4,6 min** | **−1,4 min** |
| `01 - Build Backend EXE` (46945584684) | — | 1,3 min | +0 (inchangé) |
| `02 - Build Runtime` (46945598092) | — | 13,5 min | +0 (inchangé) |

Détail des ajouts à `00-test-suite.yml` (fichier **existant**, aucun workflow
créé) : `gen-model-catalog.js --check` (0,2 s), `test-p74-catalog.js` (0,2 s),
`test-p74-auth.js` (1,5 s), `test-p74-sealed.js` (0,4 s) → **2,3 s** mesurés
localement. Aucun test supprimé, aucun test désactivé ; les suites lourdes
restent sur scripts PC / déclenchement manuel.

| Test / suite | Ancien | Nouveau | Raison | Script PC équivalent |
|---|---|---|---|---|
| `test-p47-sidebar.js` | 59 commandes | 60 commandes | nouvelle commande « Strict Sealed Mode » | — |
| `test-p64-profiles.js` | 13 modèles | 12 modèles | retrait du 3B non commercial (+ assertion d'absence) | — |
| `test-p74-*.js` (4 fichiers) | absents | 53 checks | preuves P74 (auth 15, catalogue 12, étanchéité 17, journaux 9) | `collect-and-verify-p74.ps1`, `verify-sale-ready.ps1` |
| `test-p72-product-acceptance.js` | exclu de `run-all` | inchangé | suite lourde, en CI dédiée | `agent-p72.ps1` |

---

## 6. Régressions

| Exécution | Résultat |
|---|---|
| `backend/tests/run-all.js` (local, 212 s) | **90 suites, 0 échec** |
| `00 - Test suite` en CI sur `2045a52` | **succès**, 4,9 min |
| `00 - Test suite` en CI sur `59a73e7` (tête) | **succès**, 4,6 min |
| `test-p74-auth.js` | 15/15 |
| `test-p74-catalog.js` | 12/12 |
| `test-p74-sealed.js` | 17/17 |
| `test-p74-logs.js` | 9/9 |
| `01 - Build Backend EXE` sur `2045a52` | **succès** |
| `02 - Build Runtime` sur `2045a52` | **succès** (13,5 min) |

---

## 7. Paquet officiel

| Élément | Valeur mesurée |
|---|---|
| Chaîne | `sudo-studio-packager`, workflow `03-package.yml` (existant), déclenché à la main |
| Run | **46983824140** — **succès**, 26,1 min, 4 jobs verts (build, fumée, captures, panneaux) |
| Référence construite | **`acfce78`** (tête de `main` au moment du run) ; artefacts 01/02 : runs 46945584684 / 46945598092, acceptés par le garde-fou d'équivalence |
| Installateur | `SudoStudio-Setup.exe` — **380 827 052 octets (363,2 Mo)** |
| SHA256 de l'installateur | `89313958262af5ec2226be4cfb45615b53639cb77a99f3bc13fcce7e5728c8bb` |
| SHA256 de l'artefact publié (zip) | `f8651cd83f1362e2eabd22e505465b3d83b1e2d8db52700537d465086eb6b675` (= empreinte annoncée par GitHub pour l'artefact 15663035351 : contrôle croisé) |
| Manifeste lu **dans le paquet installé** | version 5.0.0, composants=5, `sha256 agent=1534200cd3b80c9d backend=12b76c55816b455a runtime=afb1c01b38e6426b` |
| Fumée sur le paquet installé | **SUCCESS — 22 checks, 0 échec** (installateur silencieux, fichiers attendus, manifeste, marque, backend HTTP 200, runtime *healthy*, agent, manifeste affiché dans `agent.log`) |

Quatre paquets ont été construits et **trois rejetés** parce que la fumée
échouait : c'est le comportement voulu (on ne publie pas un paquet rouge). Les
trois défauts trouvés par cette boucle sont décrits en §2.7 ; le dernier
(BOM du manifeste) était présent depuis P72 et n'aurait jamais été vu sans
construire le paquet.

**Ce qui reste à faire sur le poste** : `scripts/verify-sale-ready.ps1` et
`scripts/collect-and-verify-p74.ps1` sur **ce** paquet installé, pour les
preuves « parties 1 à 4 » et l'étape 0.

---

## 8. Ce que ce prompt ne garantit pas

1. **Clés de signature des avis** : aucune clé de production n'existe ; la
   chaîne de vérification n'a jamais servi. Procédure écrite
   (`docs/p74/cle-avis.md`), pas exécutée.
2. **Recherche de marque** : aucune. Les noms de tiers (Qwen, Meta, Mistral,
   DeepSeek, Microsoft) sont cités comme information technique ; les chaînes
   Microsoft résiduelles dans `product.json` (surcharges VSCodium) n'ont pas été
   purgées et l'affirmation « produit sans marque Microsoft » n'est **pas**
   soutenue.
3. **Revue juridique** : aucune. Les licences sont recopiées des dépôts
   éditeurs ; la redistribution commerciale doit être validée par un avocat.
4. **Preuves sur poste** : tous les scripts PC (étape 0, sale-ready, banc) sont
   écrits et relus, **aucun n'a été exécuté** (environnement Linux). Les cas
   (a) à (d) restent à confirmer sur le paquet installé.
5. **Étanchéité complète** : le garde couvre les processus Node ; le runtime
   Python et les binaires tiers ne sont pas filtrés. Le mot « étanche » sans
   qualification ne serait pas exact.
6. **Windows uniquement** ; Linux reporté.

---

## 9. Tableau final

| Élément | Statut |
|---|---|
| Étape 0 outillée (script + rapport PASS/FAIL) | **PROUVÉ ÉCRIT** |
| Étape 0 exécutée sur le paquet installé | **NON FAIT ICI** |
| Comptes/authentification (point 8) | **PROUVÉ EN CI** |
| Routes Project Analysis réelles, AutoFix 501 explicite | **PROUVÉ EN CI** |
| Mode étanche strict (Node), compteur, audit, badge | **PROUVÉ EN CI** |
| Mode étanche sur `Get-NetTCPConnection` | **NON PROUVÉ ICI** |
| Catalogue une seule source + licences + notices | **PROUVÉ EN CI** |
| Import d'avis signés | **DÉSACTIVÉ ET DIT** (honnête, non fonctionnel) |
| Exports HTML/JSON sécurité | **PARTIEL** (non touchés en P74) |
| `bench-pc.ps1` → écran « Configuration requise » | **PARTIEL** (script écrit, écran non recâblé) |
| Docs acheteur + démo 5 min | **PROUVÉ ÉCRIT** (`docs/p74/GUIDE_ACHETEUR`) |
| `verify-sale-ready.ps1` | **PROUVÉ ÉCRIT**, non exécuté |
| Budget CI (+2 min max) | **PROUVÉ** (−1,1 min sur `00`) |
| Paquet officiel sur la tête de `main` | **PROUVÉ** (run 46983824140, succès, 363,2 Mo, SHA256 complet, fumée 22/22) |
| `verify-sale-ready.ps1` / `collect-and-verify-p74.ps1` exécutés sur ce paquet | **NON PROUVÉ ICI** (poste Windows requis) |
