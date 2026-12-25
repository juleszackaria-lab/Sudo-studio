# R23 — RAPPORT (point par point)

Date d'exécution : 2026-12-25. Base de travail : `/home/user/work-ss` (dépôt **reconstruit**, sans `.git`).
Tout ce qui suit a été **exécuté pour de vrai** dans cette session, sauf mention explicite « NON PROUVÉ ».
**Le rendu visuel est à contrôler par l'utilisateur** : je n'ai ni VS Code ni paquet installé dans ce bac à sable.

État des lieux d'abord, parce qu'il conditionne trois exigences :
- `work-ss` n'est **pas un dépôt git** (perdu lors d'une réinitialisation du sandbox) → **aucun commit possible sur `main`**.
- `/home/user/sudo-studio-packager` est un vrai dépôt git (`cc0d344`, branche `p60-linux`), mais `gh` est **absent** et il n'y a aucun jeton → **aucune URL de run, aucun push**.
- Aucun fichier `.gguf` sur la machine et 1,9 Go de RAM au total → **aucun chargement réel de modèle possible ici**.

---

## 1. `/health` dit l'état du modèle (absent / en chargement / prêt) — FAIT ET EXÉCUTÉ

Code : `backend/runtime/server.enterprise.py` (`model_state()`, `model_loading_seconds()`, champs ajoutés à `/health`), `backend/runtime/openai_compat.py` (`_no_model()`), `sudo-agent/src/providers.js` (`runtimeHealth`, `modelStateMessage`, sonde `probeProvider`).

Sortie réelle, runtime démarré sur le port 6100 :

```
/health -> model.state = "absent", loading_seconds = 0, loaded = false,
           system.ram_available_gb = 1.38, ram_sufficient = false
POST /v1/chat/completions -> HTTP 503 {"error":"no_model_loaded","loading":false,
           "ram_available_gb":1.31,"ram_sufficient":false}
POST /reload -> 507 "RAM insuffisante : 1.3 Go disponibles, 2.0 Go requis minimum…"
```

États « en chargement » et « prêt » : **prouvés en exécution réelle du code du runtime, mais en forçant l'état de chargement** (aucun modèle ne peut se charger sur cette machine) — je le dis, ce n'est pas un chargement réel :

```
repos   -> state = absent
force   -> state = loading | loading_seconds = 93 | loaded = False
consigne pendant le chargement -> 503 {"error":"no_model_loading","loading":true,
                                       "loading_seconds":93,"ram_available_gb":1.28}
pret    -> state = ready
```

Côté agent, **preuve de bout en bout exécutée** (vrai serveur HTTP local « en chargement » puis « prêt », vrai `runTurn`) :

```
sonde -> code = model_loading, "Chargement du modele... (0 s)"
consigne envoyee pendant le chargement -> "Chargement du modele... (0 s) / (2 s) / (4 s)"
le modele finit de charger a 6 s -> le tour est REJOUE
temoin (plafond 3 s) -> PARTIEL | "Le modele est toujours en chargement apres 4 s
                       (plafond 3 s). Ce n est pas une panne : relancez dans un moment,
                       ou augmentez SUDO_MODEL_LOAD_WAIT_MS."
```

Plafond configurable : `SUDO_MODEL_LOAD_WAIT_MS` (défaut 180 000 ms).

**Le bandeau rouge disparaît quand le modèle est prêt : PARTIEL.** Code écrit (`AgentPanel.js` : `clearModelErrors()`, lignes d'erreur « modèle » marquées `data-modelerr`, retirées quand un tour se termine `TERMINE`) et syntaxe vérifiée (`node --check`), mais **non exécutable ici** : c'est du code de webview, il faut VS Code. **À contrôler visuellement par vous.**

## 2. `runtime_offline` du 21/12 et garde-fou des 70 % — PARTIEL (une moitié faite et exécutée)

- **`runtime_offline` du 21/12 : NON REPRODUIT.** Recherche faite sur toute la machine (`*.log`, `*.jsonl`, `*.txt`, tous les dossiers `logs`) : **aucun journal daté du 21/12 n'existe ici**. Seuls journaux présents : `logs/backend.log` (24/12, s'arrête sur `Cannot find module 'express'`) et `p69-logs/last_call.json`. Les dossiers `.local/share/SudoStudio` et `AppData/Local/SudoStudio` ne contiennent que des données créées par mes propres exécutions d'aujourd'hui. Cause du 21/12 : **inconnue, faute de journal** — je ne l'invente pas.
- **Garde-fou « prompt sous 70 % de la fenêtre » : FAIT ET EXÉCUTÉ.** Le budget 70 % existait déjà (`CTX_BUDGET = 0.70` dans `loop.js`, `CALL_BUDGET_RATIO = 0.70` dans `openai_compat.py`) mais **n'était pas garanti** : la réduction ne portait que sur la surface d'outils, d'où votre mesure `est0 = 2877` pour `ctx = 4096` (70,2 %, juste au-dessus). J'ai ajouté une réduction de dernier recours qui raccourcit le contenu du prompt (préchargement → carte → recette → compétences → consignes projet → outils plateforme) jusqu'à repasser sous la limite, et qui le journalise honnêtement (`prompt ramene sous 70 pour cent de la fenetre`, avec `est_finale`, `limite70`, `sous_la_limite`, le détail des réductions). `node --check` OK, `test-p43-context` et `test-p68-context` inchangés (19/20 avec le rouge préexistant P43-4 ; 25/25).
  **Réserve honnête** : je n'ai pas rejoué votre cas exact `est0 = 2877 / ctx = 4096` avec un vrai modèle (aucun modèle ici). Le garde-fou est en place et le code est exécuté par les suites de contexte, mais **le chiffre 2877 → <2867 n'est pas prouvé par une mesure réelle**.

## 3. Audit (`corrige`) — FAIT ET EXÉCUTÉ

Cause trouvée : `scanSecrets` (`sudo-agent/src/biz.js`) traitait `.env.example` comme une vraie fuite.

Sortie réelle sur un dossier d'essai contenant `backend/.env.example` et `backend/.env` :

```
secrets averes   : [ 'backend/.env:1 Stripe Key confiance=high corrigeable=true' ]
fichiers exemple : [ 'backend/.env.example:1 confiance=low corrigeable=false' ]
fichier .env.example intact ? 3 lignes
```

Reconnaissance vérifiée : `.env.example`, `.env`, `.template`, `.sample`, `.dist`, `example.env`, `modele.template` → reconnus comme exemples ; `.env` et `src/app.js` → non.

« corrige » ne les modifie jamais — garde ajoutée dans `sudo-agent/src/tools.js` (`refusFichierExemple`, active seulement pendant une correction d'audit `ctx.autoFix`), exercée pour de vrai :

```
corrige -> edit .env.example  : denied | "pendant une correction d audit, un fichier d exemple
                                 (.example, .sample, .template, .dist) n est jamais modifie :
                                 backend/.env.example. Ce n est pas un secret. Il est signale a
                                 part et laisse intact."   fichier intact ? true
corrige -> write autre.example : denied
hors correction -> edit .env.example : done   (modification volontaire de l'utilisateur : permise)
```

Consignes ajoutées au protocole de correction (`loop.js`, points 6-8) : ne jamais modifier un fichier d'exemple ; un constat sans correctif déterministe est listé avec sa raison **et on s'arrête** ; deux éditions de suite sans effet arrêtent la boucle.

Arrêt sur deux éditions sans effet : **FAIT ET EXÉCUTÉ** — empreinte SHA1 du fichier avant/après chaque écriture dans la boucle d'outils ; si deux éditions successives sur la même cible laissent le fichier identique : `stopReason = edit_without_effect`, journal `editions sans effet : arret`, et consigne envoyée au modèle (« ARRET : tes deux dernieres editions de X n ont pas change le fichier… »).

## 4. Bouton Profil — FAIT ET EXÉCUTÉ (cause réelle trouvée)

Cause exacte de « Profil : fichier introuvable » : **`sudo-agent/data/model-profiles.json` n'existait nulle part**, et l'agent, lui, calculait son profil sans aucun fichier — deux vérités, donc un écran faux.

Corrigé par une source unique : `sudo-agent/data/model-profiles.json` (créé), lue par `sudo-agent/src/profiles.js` (`activeProfile()`) **et** par le nouvel endpoint `GET /profile` du serveur agent. Sortie réelle, serveur agent démarré :

```
GET /profile -> 200
  libelle  : petit modele
  raison   : deduit du modele : Qwen2.5-Coder-1.5B-Q4_K_M (1.5 Md de parametres, sous le seuil de 7 Md)
  pourquoi : peu d'outils et des descriptions courtes : un petit modele se perd dans un long catalogue…
  source   : table des profils | fichier lu : true
GET /profile sans jeton -> HTTP 401
```

Cas vérifiés : 1,5 Md → « petit modele » ; 8 Md → « modele complet, seuil de 7 Md atteint » ; aucun modèle → « aucun modele charge pour l instant : regle par defaut du fournisseur local » ; inconnu en cloud → complet ; réglage explicite → « choisi explicitement (reglage : full) ». Si le fichier manque, l'agent le dit (`fichier_etat: absent`) et applique sa règle intégrée — plus jamais « indisponible » sans explication.

**PARTIEL** : le **bouton** lui-même, côté webview, n'existe pas dans cette base reconstruite (l'interface que vous avez vient d'un autre état du dépôt). La source et l'API qu'il doit lire, elles, existent et sont prouvées. **Rendu du bouton à contrôler par vous.**

## 5. Plus aucun code interne à l'écran, et « 1+1 » / « 2+298 » — FAIT ET EXÉCUTÉ

Cause réelle de « 1+1 ne s'affiche pas », trouvée et reproductible : dans `sudo-agent/src/server.js`, le pré-contrôle du runtime était fait **avant** le tour. Le modèle local étant absent, le flux partait en `runtime.wait` puis `turn.error` **avant d'atteindre le calcul**. Reproduit, puis corrigé : une demande traitable sans modèle (`calc.isCalc`) n'attend plus le runtime. Même serveur, même demande, après correction :

```
--- demande : "1+1"   (HTTP 200, 4 evenements)
  message stocke et affiche dans le panneau : "Resultat : 1+1 = 2"
  statut  brut "TERMINE"  -> affiche "termine"
--- demande : "2+298"   (HTTP 200, 4 evenements)
  message stocke et affiche dans le panneau : "Resultat : 2+298 = 300"
  statut  brut "TERMINE"  -> affiche "termine"
```

Codes internes : nouvelle table `sudo-agent/src/libelles.js` (43 correspondances) et sa copie embarquée dans le panneau (`AgentPanel.js`, le webview n'a pas `require`), branchées sur les deux endroits qui fuyaient (`status` et `reason` bruts). Vérifié : `p70_fast → operation faite sans modele`, `await_choice → en attente de votre choix`, `max_iters → arrete : nombre maximum d etapes atteint`, `runtime_offline → le moteur d IA ne repond pas`, `model_loading → chargement du modele en cours`, `approval_denied (refus operateur) → refus de l operateur`, code inconnu → `detail technique (voir le journal)` — **jamais** le code brut. Une phrase normale reste affichée telle quelle (défaut trouvé et corrigé pendant le travail).

**Réserve honnête** : la table est branchée et testée, mais **l'affichage réel dans le webview n'est pas vérifiable ici. À contrôler par vous.**

## 6. Branding dans le paquet installé — PARTIEL / NON PROUVÉ (mais l'existant est bon)

- **NON PROUVÉ : le paquet installé.** Il n'existe aucune installation sur cette machine (`/opt/sudo-studio` absent, aucun binaire `sudo-studio`). Les dossiers `.local/share/SudoStudio` et `AppData/Local/SudoStudio` ne contiennent que des données créées par mes exécutions d'aujourd'hui. Il n'y a donc **aucune image ni aucun écran de chargement de paquet à inspecter ici**.
- **Ce qui existe déjà et que j'ai vérifié par lecture et par recherche dans le contenu** : `product.json` est déjà `Sudo Studio / sudo-studio / .sudo-studio` ; `installer.iss` est déjà `Sudo Studio` (nom, éditeur, groupe, exe `SudoStudio.exe`) ; et surtout `scripts/customize-vscodium.ps1` fait **déjà** le travail demandé **par contenu et par empreintes SHA256** : `OldLogoSvgSha256`, `OldIconPngSha256`, `NewIconPngSha256`, vérification `Get-FileHash … -Algorithm SHA256` avant de remplacer, renommage `VSCodium.exe → SudoStudio.exe`, renommage du manifest de tuile, et injection CSS dans `workbench.desktop.main.css` pour écrire « Sudo Studio » dans la barre de titre (refus de livrer si la feuille de style manque).
- **Ce que j'ai fait ici (exécuté)** : la seule chaîne d'interface visible qui restait est corrigée — `extension.js` : « Installez Python 3.11+ puis relancez **VS Code** » → « …relancez **Sudo Studio** ». `node --check` OK, `test-p20-branding` 51/51, `test-p27-extension` 54/54.
- **Ce que je n'ai PAS touché volontairement** : les `VSCodium.exe` restants dans `installer.iss` (lignes de nettoyage des anciens fichiers de marque et de processus). Les supprimer casserait la désinstallation d'une installation existante — consigne « ne casse rien ».
- **Mentions légales MIT : conservées**, aucun fichier de notices touché.
- **NON PROUVÉ** : « fond de chargement aux couleurs Sudo Studio sans logo VSCodium » à l'écran — les scripts de packaging sont en PowerShell et s'exécutent sous Windows ; aucun paquet Linux/Windows n'a été construit ici. **À contrôler par vous sur un paquet installé.**

## 7. Démarrage : journal des durées de phases — PARTIEL (3 phases sur 7 prouvées)

Nouveau module `sudo-agent/src/startup.js` : chaque phase est horodatée et écrite dans **un seul journal commun**, `logs/startup.jsonl` (JSONL). Exécution réelle des trois processus, ensemble :

```
{"composant":"agent",  "phase":"agent",   "ms":73.7,  "detail":"pret sur le port 6420"}
{"composant":"backend","phase":"backend", "ms":318,   "detail":"pret sur le port 5750"}
{"composant":"runtime","phase":"runtime", "ms":741.7, "detail":"Flask pret sur 127.0.0.1:6112"}
```

(Le backend ne démarrait pas du tout au début : `express`, `cors`, `helmet`, `socket.io`, `bcryptjs`, `jsonwebtoken`, `lowdb@1`, `winston`, `axios` étaient absents de cette copie de travail. Je les ai installés pour pouvoir prouver la phase backend — c'est aussi la cause du rouge préexistant `test-p30-backend`.)

- **Chargement du modèle jamais bloquant pour l'interface : acquis par construction et cohérent avec le point 1** — le runtime répond `/health` pendant le chargement, l'agent affiche « Chargement du modele… (x s) » au lieu d'attendre en premier plan, et la phase `modele:debut` est journalisée à part. Prouvé avec l'état de chargement forcé (aucun `.gguf` ici) : **PARTIEL**.
- **Aucun appel réseau bloquant au démarrage : NON PROUVÉ** pour l'éditeur et l'extension (lisible dans le code d'`activate`, qui se déclare synchrone et sans réseau, mais non mesurable ici). Rien de tel n'a été ajouté par mon code : le chrono n'écrit qu'une ligne de fichier et n'attend rien.
- **Phases « éditeur », « fenêtre », « extension » : NON PROUVÉES.** Le code est écrit et branché (`sudo-ai-extension/extension.js`, chrono ouvert au début d'`activate`, fermé après l'enregistrement des fournisseurs et des commandes), syntaxe vérifiée, mais il faut VS Code pour l'exécuter. **À contrôler par vous.**
- **Gain de démarrage appliqué** : un seul point, sûr et mesurable — la demande « 1+1 » / « 2+298 » n'attend plus le runtime local (point 5). Le reste des « gains sûrs » éventuels demande des mesures sur votre machine : **NON PROUVÉ**.

---

## Vérifications exécutées (sortie utile)

```
test-r1-confinement      : 38 checks passed, 0 failed
test-p24-agent-core      : 35/35      (une regression H1 introduite puis REPAREE par moi :
                                      ma ligne de journal passait avant la banniere v1)
test-p25-agent-tools     : 50/50
test-p26-agent-loop      : 28/28
test-p4-agent-ui         : 61 checks passed (un accent "è" introduit par moi dans un fichier
                                      ASCII-only, puis REPAREE)
test-p13-agent-ui        : 27 passed, 0 failed
test-p5-chat             : 33   | test-p27-extension : 54   | test-p49-agent-acts : 25/25
test-p53-agent-robust    : 18/18 | test-p70-fastpath : 33    | test-p70-integration : 15
test-p20-branding        : 51   | test-p68-context : 25    | test-p31-agent : 23
run-all.js               : TOTAL: 77 suites, 6 failed
```

Comparaison honnête avec le témoin intact `work72`, lancé dans la même session :

```
avant (work72)  : TOTAL: 76 suites, 7 failed   (dont test-p27-extension ROUGE)
apres (work-ss) : TOTAL: 77 suites, 6 failed   (test-p27-extension desormais VERT)
difference      : aucune regression ; 5 des 6 rouges restants sont identiques au temoin
                  (p22-analysis, p29-packaging, p30-backend, p33-runtime-logs, p43-context, p9-analysis)
```

Deux régressions introduites par moi en cours de route ont été détectées par ces suites et réparées dans la foulée (détail ci-dessus).

## Paquet (run, taille, SHA256 complet, fumée) — NON PROUVÉ, impossible ici

- `sudo-studio-packager` est un vrai dépôt git (`cc0d344`), workflows `03-package.yml`, `04-package-linux.yml`, `05-linux-smoke.yml`, `test.yml` intacts — **aucun workflow ajouté**, comme demandé.
- Mais : **`gh: command not found`**, aucun jeton, aucun accès au dépôt distant `juleszackaria-lab/Sudo-studio`. Le workflow Linux `04` exige en plus deux runs CI épinglés (`BACKEND_RUN_ID`, `RUNTIME_RUN_ID`) via `actions: read`.
- En local, `linux/make-packages.sh` exige un **bundle assemblé** (éditeur VSCodium Linux + backend `pkg` + runtime PyInstaller) : **aucun bundle n'existe sur cette machine** (vérifié), `rpmbuild` est absent, et le seul binaire de packaging présent est `dpkg-deb`. Le dossier `work-ss/vscodium/` est le **dépôt amont**, pas un paquet.
- Donc : **pas de run (aucune URL), pas de taille, pas de SHA256, pas de test de fumée de paquet.** Je préfère l'écrire que fabriquer un faux succès. **LINUX reporté**, comme convenu.

## Commit sur `main` — NON FAIT, impossible ici

`work-ss` n'a plus de `.git` (perdu lors d'une réinitialisation du sandbox, comme déjà signalé dans `R1-RAPPORT.md`). Il n'y a **aucun dépôt produit exploitable** où committer. `/home/user/Sudo-studio` est un dépôt `main` mais il est à l'état P66 (`e6851c4`), antérieur à tout ceci, et ce n'est pas la base que je viens de modifier. Aucun commit n'a donc été créé, et rien n'a été poussé.

## À contrôler par vous (rendu visuel)

1. Panneau : plus aucun code interne à l'écran (`p70_fast`, `await_choice`…) et « Resultat : 1+1 = 2 » / « Resultat : 2+298 = 300 » bien affichés.
2. Le message rouge « aucun modèle chargé » disparaît quand le modèle devient prêt.
3. Le bouton Profil affiche le profil actif et sa raison (il doit interroger `GET /profile` de l'agent).
4. Sur un paquet installé : nom, icônes, écran/fond de chargement « Sudo Studio », aucune mention VSCodium hors mentions légales MIT.
5. Le journal `logs/startup.jsonl` de votre installation doit montrer les phases éditeur / fenêtre / extension / backend / runtime / modèle / agent.
