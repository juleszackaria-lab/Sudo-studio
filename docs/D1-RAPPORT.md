# D1 - DEVOPS REEL : RAPPORT

Date : 2026-12-09
Branche : `main` (depot `Sudo-studio`). Aucun nouveau workflow.
Ce lot **n'a pas lance de run CI** (consigne : "ne lance pas de run d'abord").
Toutes les preuves ci-dessous viennent de l'execution locale, collee telle quelle.

---

## 0. Le constat, verifie avant de coder

```
$ grep -n "api/devops" backend/routes/devops.routes.js   (avant D1)
26:router.post('/api/devops/generate', ...)     <- une seule route
```

Le module ne contenait qu'un generateur de texte ; les routes factices
(`/deploy`, `/rollback`, `/metrics`) avaient deja ete supprimees au P28. Cote
extension, deux commandes de palette ne faisaient **rien** :

```
$ grep -n "buildDocker\|optimizeDocker" -A 3 sudo-ai-extension/extension.js
async function buildDocker()   { vscode.window.showInformationMessage('Docker build feature coming soon'); }
async function optimizeDocker() { vscode.window.showInformationMessage('Docker optimization feature coming soon'); }
```

Constat **confirme** : l'interface promettait des operations qu'aucun code
n'executait.

---

## 1. Ce qui a ete construit

| Element | Fichier | Ce qu'il fait |
|---|---|---|
| Moteur d'execution | `backend/devops/runner.js` | spawn sans shell, liste blanche d'outils, delai, annulation, journal disque, audit JSONL, masquage des secrets, environnement assaini |
| Plans / approbations | `backend/devops/plans.js` | commande exacte, jeton **a usage unique**, lie a l'empreinte, expire en 180 s |
| Docker local | `backend/devops/docker.js` | build, images, ps, run, stop, rm, logs, stats, compose config/up/down, sante HTTP, validations (privileged, montage hors projet, secret en argument, noms, ports) |
| Dockerfile | `backend/devops/dockerfile.js` | 10 regles deterministes, score, Dockerfile candidat + diff, **mesure par vraie construction** |
| Kubernetes | `backend/devops/k8s.js` | contextes, liste blanche, diff, dry-run serveur, apply (plan), rollout status, logs, undo |
| Deploiement | `backend/devops/deploy.js` | cibles declarees, `net_policy` obligatoire, mode etanche, sante + retour arriere automatique |
| Pipelines | `backend/devops/pipeline.js` | detection de stack, generation, validation structurelle + actionlint, `remote_executed: false` |
| Routes | `backend/routes/devops.routes.js` | 20 routes : plan, execute, cancel, runs, audit, outils, docker, dockerfile, k8s, cibles, pipelines |
| Panneau | `sudo-ai-extension/src/panels/DevOpsPanel.js` | section "Executer" : outils, Docker, Compose, K8s, deploiement, historique, journal, plan + approbation |
| Commandes | `sudo-ai-extension/extension.js` | `buildDocker` et `optimizeDocker` **reelles** (plus aucun "coming soon") |
| Service | `sudo-ai-extension/src/services/BackendService.js` | 12 methodes DevOps (plan, execute, runs, lecture, cibles, pipelines) |
| Agent | `sudo-agent/src/capabilityRegistry.js` + `platform.js` | 6 capacites declarees (build, compose up, stop, logs, deploiement, rollback) + 1 lecture d'outils |
| Recette Windows | `scripts/devops-recette.ps1` | rejoue la recette sur un vrai Docker Desktop et ecrit PASS/FAIL |
| Doc | `docs/D1-DEVOPS.md` | modele, API, regles de securite, exemple de cibles |

---

## 2. Preuves executees (sorties reelles)

### 2.1 Suite dediee : 40 controles

```
$ node backend/tests/test-d1-devops.js
ok - A1 detection partagee : docker present via le PATH
ok - A2 docker compose detecte (sonde compose version)
ok - A3 outil absent : honnete, pas d exception
ok - B1 execution reelle d une commande autorisee + journal + audit
ok - B2 aucun shell : un argument piege reste UN argument
ok - B3 environnement assaini : un secret du backend ne part pas au processus fils
ok - B4 masquage des secrets dans la sortie et les journaux
ok - B5 refus : outil non autorise / arguments non tableau / dossier absent
ok - B6 sortie d erreur et code non nul : rapportes tels quels
ok - B7 delai maximum respecte
ok - B8 annulation d un run en cours
ok - C1 plan : jeton unique, expire, empreinte liee
ok - C2 plan : empreinte differente refusee
ok - C3 plan : expiration
ok - D1 Docker : tag d image invalide refuse
ok - D2 Docker : options interdites refusees
ok - D3 Docker : montage hors du projet refuse, sauf confirmation explicite
ok - D4 Docker : secret en argument refuse, nom et port invalides refuses
ok - D5 Docker : le plan affiche la commande exacte (args tableau, sans shell)
ok - D6 Docker : lecture reelle (images, ps, logs, stats) via le moteur
ok - D7 Docker : un plan approuve puis execute passe vraiment par le moteur
ok - E1 Dockerfile : analyse deterministe (regles reelles)
ok - E2 Dockerfile : proposition + diff (aucune ecriture)
ok - E3 Dockerfile : mesure honnete quand Docker est absent
ok - F1 kubectl : contextes lus et liste blanche respectee
ok - F2 kubectl : contexte non autorise refuse, production exige le nom
ok - F3 kubectl : manifeste hors du projet refuse
ok - F4 kubectl : diff et dry-run ne modifient rien
ok - G1 deploiement : refuse sans politique administrateur
ok - G2 deploiement : refuse sans cible declaree
ok - G3 deploiement : plan complet (commande, sante, retour arriere)
ok - G4 deploiement execute + controle de sante reel
ok - G5 sante en echec : retour arriere automatique execute
ok - G6 mode etanche : cible locale acceptee, cible distante refusee
ok - H1 pipeline : stack detectee sur le disque
ok - H2 pipeline : generation validee, jamais presentee comme executee
ok - H3 pipeline : la validation attrape une tabulation et une cle dupliquee
ok - I1 routes : edition unique, CI/CD garde, execution apres approbation
ok - I2 registre des capacites : les operations DevOps sont declarees (moteur)
ok - I3 paquet : le dossier devops est embarque dans backend.exe

RESULTAT : 40 passed, 0 failed
```

Duree mesuree : **11,6 s**. Faux executables `docker` et `kubectl` places dans
le `PATH` (scripts POSIX qui journalisent leurs arguments) : aucune dependance
a un vrai Docker pour prouver la logique.

### 2.2 Suite complete : aucune regression

```
$ node backend/tests/run-all.js
TOTAL: 102 suites, 0 failed          (259 s ; avant D1 : 101 suites, 0 failed, 230 s)
```

### 2.3 Produit lance pour de vrai, parcours complet en HTTP

Backend demarre sur `127.0.0.1:5911` avec un `PATH` contenant un faux `docker`.
Jeton lu dans `backend/token` (jamais affiche).

```
== sans jeton :
401
== outils :
{"success":true,"tools":{"docker":{"present":true,"path":"/tmp/d1proof/bin/docker",
 "version":"Docker version 27.0.0-fake, build deadbeef"}, ...,
 "kubectl":{"present":false,"reason":"binaire introuvable dans le PATH"}, ...}}
== plan build :
success True
cmd {'tool': 'docker', 'args': ['build', '-t', 'd1-demo:1.0', '.'], 'cwd': '/tmp/d1proof/home/projet'}
expires 2026-12-09T22:12:08.110Z
single True
== execute (approbation) :
success True | exit 0 | run docker.build-20261209T220913-40e06e
commande {'tool': 'docker', 'args': ['build', '-t', 'd1-demo:1.0', '.'], 'cwd': '/tmp/d1proof/home/projet'}
stdout: Step 1/3 : FROM node:20 / Successfully built cafe1234
== rejeu du meme jeton :
409 {"success":false,"error":"plan inconnu ou expire (redemander le plan)","code":"unknown_plan"}
== commande reellement lancee :
--version
compose version
build -t d1-demo:1.0 .
== runs :
  docker.build-20261209T220913-40e06e docker docker.build ok= True
== audit :
  2026-12-09T22:09:08.110Z local-user devops.plan docker True
  2026-12-09T22:09:13.156Z local-user docker.build docker True
  2026-12-09T22:09:13.157Z local-user devops.execute docker True
== journal du run sur disque :
home/devops/runs/docker.build-20261209T220913-40e06e/meta.json
{"id":"docker.build-20261209T220913-40e06e","tool":"docker","args":["build","-t","d1-demo:1.0","."],
 "cwd":"/tmp/d1proof/home/projet","user":"local-user","action":"docker.build",
 "plan_id":"plan-463112dff18e","edition":"team","timeout_ms":300000,...}
```

Lecture : le jeton d'approbation **a servi une fois**, la commande a vraiment
ete lancee (elle apparait dans le journal du faux docker), le run et l'audit
sont sur le disque.

### 2.4 Refus, par HTTP (etat inchange)

```
tag invalide                     -> 400  tag d image invalide : Mon Image! (ex. mon-app:1.0)
montage hors projet              -> 400  outside_project  montage hors du projet refuse : /etc
secret en argument               -> 400  secret_in_args
cwd absent                       -> 400  le dossier de travail n existe pas : /tmp/nexiste-pas
pipeline en edition Team         -> 403  Necessite l'edition Enterprise (cicd)
dockerfile/analyze               -> 200  score 68/100, 4 constats
k8s/contexts (kubectl absent)    -> 200  kubectl indisponible ou sans contexte
deploiement sans politique       -> 400  net_policy_refused (fichier net_policy.json absent)
```

### 2.4 bis Edition : sans licence, rien ne s'execute

Backend demarre **sans** licence (edition Community), jeton local de cette
installation :

```
community sans licence, /api/devops/tools  -> 403
{"error":"Necessite l'edition Team","feature":"devops","edition":"community","need":"team"}
POST /api/devops/generate                  -> 403
{"error":"Necessite l'edition Team","feature":"devops","edition":"community","need":"team"}
```

Les routes DevOps (anciennes et nouvelles) sont derriere **un seul** point de
passage d'edition (`router.use('/api/devops', verifyToken, requireFeature('devops'))`),
et CI/CD derriere `guardFeature('cicd')` (Enterprise). Verifie aussi par le test
I1 (une seule occurrence de `requireFeature('devops')`).

### 2.5 Edition, paquet, panneau

```
$ node backend/server.js --selftest
SELFTEST PASS

$ node test-extension-complete.js
ALL TESTS PASSED! Extension is ready for use.

$ (verification du panneau hors editeur : HTML rendu + scripts inline analyses)
html bytes: 27501
section execution presente: true
bouton approbation present: true
blocs script: 3
syntaxe des scripts inline: OK (les 3 blocs passent node --check)
```

`backend/package.json` -> `.pkg.scripts` contient `devops/**/*.js` : sans cela
`backend.exe` n'embarquerait pas le moteur (test I3).

---

## 3. PARTIEL

* **Recette sur un vrai Docker** : impossible ici, `docker` n'existe pas dans
  cet environnement (`docker: command not found`). La logique est prouvee par
  les faux executables (arguments, journal, audit, annulation, refus) ; le
  parcours reel est rejoue par `scripts/devops-recette.ps1` sur le poste
  Windows. **PARTIEL**.
* **Kubernetes** : aucun cluster ici. Les appels sont prouves avec un faux
  `kubectl` (contextes, diff, dry-run, refus de contexte, confirmation de
  production), pas contre un vrai cluster. **PARTIEL**.
* **Panneau dans l'editeur** : le rendu est verifie hors editeur (HTML + scripts
  inline valides, section et bouton presents) ; le rendu graphique reel est
  mesure par le portail P46 lors du prochain paquet. **PARTIEL**.
* **`scripts/devops-recette.ps1`** : ecrit, **jamais execute** (aucun
  PowerShell ici). **NON PROUVE**.

## 4. NON PROUVE (ici)

* Deploiement reel sur un hote distant (SSH) : la configuration et le refus en
  mode etanche sont prouves, l'aller-retour reseau ne l'est pas.
* Mesure de taille avant/apres sur deux vraies constructions d'images.
* Retour arriere automatique sur un vrai orchestrateur (prouve avec un faux
  docker + un serveur de sante local reel).

---

## 5. Ce que ce module ne garantit pas

* **Il ne rend pas Docker sur.** Une image construite depuis un Dockerfile
  fautif reste une image fautive : l'analyse couvre 10 regles, pas la surface
  d'attaque d'une application.
* **Il ne verifie pas ce que fait la commande.** La liste blanche limite les
  binaires et les options dangereuses connues (`--privileged`, montages hors
  projet...) ; un `docker build` execute quand meme le Dockerfile fourni, y
  compris ses `RUN`.
* **Il ne remplace pas une revue de securite** : le masquage des secrets agit
  sur ce qui est journalise et renvoye, pas sur ce que le processus fils fait
  de son environnement.
* **Il n'a pas de vue d'ensemble du cluster.** `kubectl diff` et le dry-run
  disent ce que le serveur repond ; ils ne simulent pas un incident.
* **Il ne garantit pas la sante d'un deploiement** : il mesure une URL de sante
  declaree par la cible. Sans URL, il dit "etat non verifie".
* **L'agent ne lance rien tout seul** : il prepare un plan. Tant qu'un humain
  n'a pas approuve, la commande n'existe pas.
* **Linux et macOS** sont couverts par le code (chemins, groupes de processus,
  `taskkill` seulement sous Windows) mais ne sont pas recettes dans ce lot
  (LINUX reporte, comme demande).

---

## 6. Budget CI

Aucun workflow ajoute. Le cout mesure localement est la nouvelle suite :
**11,6 s** (faux binaires, aucun reseau, aucun Docker), soit moins d'une minute
comme demande. Les durees CI avant/apres seront collees au premier run lance
par vous (`00` portait 102 suites au lieu de 101, `01`/`02` inchanges).
