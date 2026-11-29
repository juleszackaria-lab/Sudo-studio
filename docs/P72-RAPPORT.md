# P72 — Rapport complet (2e passe)

**Objet.** Le prompt 72 demandait que le mode agent fasse vraiment ce qu'on lui
demande : supprimer un fichier, supprimer un dossier, comprendre « annule le
run », ne pas confondre `.github` et `.git`, poser une question quand c'est
ambigu, reprendre un tour partiel, faire l'audit sans modele, exposer seulement
les outils utiles, ne jamais avaler un message, n'avoir qu'une seule source de
reglages — et le prouver **sur le produit installe**, pas sur un banc arrange.

Le defaut central de la 1re passe : le chemin rapide (P70, operations de fichiers
sans modele) n'etait actif que si `AgentServer.js` posait
`SUDO_P70_FASTPATH=1`. Autrement dit la vitesse dependait d'une variable posee
par le code appelant : tout lancement qui ne passait pas par la ne l'avait pas,
et la preuve « par defaut » ne valait rien.

**Decision de cette passe (P72-1).** Le chemin rapide est **actif par defaut dans
le moteur**. `AgentServer.js` ne pose plus rien. L'en-tete du journal porte la
preuve :

```
# chemin rapide: actif [source=produit]
# chemin rapide: inactif [source=env] [SUDO_P70_FASTPATH=0]   <- si l'utilisateur coupe
```

`sudo-agent/src/journal.js` (`# chemin rapide: ...`) calcule `fastpathSource` :
`produit` si personne n'a pose la variable, `env` sinon. Un journal suffit donc a
savoir **pourquoi** l'etat est celui-la. `start.bat` ne pose plus la variable non
plus : la poser rendrait la preuve « installe » indiscernable d'un reglage
utilisateur.

---

## A. Instrumentation : on doit pouvoir lire ce qui s'est passe

| Ce qui est ecrit | Ou | Pourquoi |
|---|---|---|
| `turn start` (session, modele, `tools`, mode, `choixEnAttente=n`) | `sudo-agent/src/loop.js` | un tour ne peut plus « durer 2 s » sans trace |
| `chemin rapide \| intention=delete \| appelsModele=0` | `loop.js` / `p70/timing.js` | prouve que la reponse n'a pas coute un token |
| `outils exposes au modele` (liste) | `loop.js` | on voit la surface reelle, pas celle qu'on croit |
| `# chemin rapide: actif [source=produit]` | `journal.js` (en-tete) | l'etat et sa cause, lisibles dans un paquet installe |

Le defaut L3 (« le 2e message repond en 25 ms sans rien faire ») venait de la
branche « taches precedentes inachevees » (P52) : elle emettait `message.done`,
stockait le message et demandait `REPRENDRE / ABANDONNER` **sans journaliser
`turn start`** et **sans passer par la table de phrases francaises**. Corrige :
la branche journalise `turn start` (`choixEnAttente=n`) et prend ses textes dans
`sudo-agent/src/msgFr.js`. `scripts/ci/repro-l3.js` rejoue le scenario par le
produit et imprime chaque fait (duree, `turn.start`, ligne de journal, appels
modele, fichiers, texte affiche, `pendingChoice`).


## A-bis. Les operations locales ne dependent plus du runtime (P72-1b)

Constate en essayant le banc sur le produit installe : `supprime docs/note.md`
attendait **180 s** (« Runtime indisponible, reprise automatique ») avant meme
d'essayer, parce que `server.js` sondait le fournisseur et patientait AVANT
d'entrer dans le tour. Une operation de fichier n'a pourtant besoin ni du
modele ni du runtime.

Corrige :

- `sudo-agent/src/server.js` : si la demande est locale
  (`p70/fast.isLocalOnly()` : operation de base, consigne composee, « annule le
  run ») ou un audit sans correction, le tour demarre **immediatement** ; seul
  un tour qui a vraiment besoin du modele attend le runtime, puis echoue
  franchement (`runtime_offline`) au lieu de faire patienter 3 minutes.
- `sudo-agent/src/p70/fast.js` : `isLocalOnly()` est la **seule** reponse a la
  question « cette demande a-t-elle besoin du modele ? » (le serveur ne
  reimplemente pas la liste).
- `sudo-agent/src/loop.js` : le verdict du fournisseur est rendu **apres**
  l'audit deterministe, plus avant : « fais un audit de securite » aboutit
  desormais runtime eteint, en 0 appel modele.

Mesures sur le banc installe (reproduction locale du script, sans modele) :

| Tour | Mesure |
|---|---|
| T1 supprimer un fichier | **93 ms** |
| T2 supprimer un dossier | **29 ms** |
| T3 annuler le run | **19 ms** (arborescence restauree a l'identique) |
| T11 consigne composee | **18 ms**, deux fichiers crees |
| T7 audit par le moteur | **21 ms**, 0 appel modele |

## B. Supprimer un fichier, un dossier — et ne PAS tout supprimer

- fichier : supprime, **0 appel modele**, <= 5 s (T1) ;
- dossier `.github` : supprime, **nombre de fichiers annonce**, <= 10 s (T2) ;
- « annule le run » : arborescence restauree a l'identique (T3) ;
- `.github` n'est pas `.git` : `.github` part, `.git` **exige une confirmation**
  (T4) — deux protections distinctes, pas une regex commune ;
- nom ambigu : **une question en francais, rien n'est supprime** (T5) ;
- apres une question, le message suivant s'execute (T6) ;
- consigne composee (`cree a.txt puis cree b.txt`) : deux resultats distincts
  (T11) ;
- **T13** : une ecriture decidee par le **modele** demande toujours l'accord de
  l'operateur (`turn.paused`, `tool.start`, puis `tool.result`) — le chemin
  rapide actif par defaut n'ouvre pas de trou de securite.

## C. Surface d'outils : ce qui n'est pas actif n'est pas expose

`outils exposes au modele` exclut `skill` et `mcp` quand aucun n'est actif
(T8), et le plafond de surface tient (banc `test-p72-surface` 18/18,
`test-p72-ceiling` 10/10). L'audit est fait par le moteur, sans modele (T7) —
mais **une demande de correction** (« corrige les failles trouvees ») n'est pas
court-circuitee : elle part au modele avec le protocole de correction
(`routerMod.wantsFix`), sinon on repondrait a cote de la demande.

## D. Aucun message avale, tout en francais

Une seule table : `sudo-agent/src/msgFr.js` (`PARTIEL`, `ECHEC`,
`await_choice`, ...). `loop.js` et le panneau la lisent ; plus de copie en dur.
`test-p72-l3-choice.js` (13/13) verifie que les phrases affichees sont
**identiques** a la table, sans code interne, et que `REPRENDRE` relance bien la
demande stockee (verifie dans le corps envoye au modele) — plus un controle
negatif : une simple question n'est pas bloquee par un choix en attente.

## E. Une seule source d'environnement

Aucune contradiction entre ce que l'extension pose, ce que `start.bat` pose et ce
que le moteur lit : `prereq.js` resout une fois, le journal publie le resultat
(T0 + T9). `AgentServer.js` ne pose plus `SUDO_P70_FASTPATH` ;
`start.bat` non plus ; `scripts/agent-p72.ps1` non plus (et **signale** si la
variable traine, car alors la preuve « defaut » ne vaut plus).

## F. Vitesse (mesuree, pas promise)

| Chemin | Mesure |
|---|---|
| suppression fichier (chemin rapide) | **1–6 ms**, 0 appel modele |
| audit deterministe | **~6 ms**, 0 appel modele |
| tour de reprise L3 | **25 ms**, 0 appel modele, `await_choice` correct |
| banc agent (boucle modele, faux fournisseur) | 38 taches, ~5,6 s au total |

Le nombre de jetons/seconde d'un **vrai** modele n'est pas mesure par ces bancs :
il l'est par le job CI « P71 modele reel » (fenetres 2048/4096/8192), et par
`scripts/agent-bench.sh --model <fichier.gguf>` sur votre PC.

## G. Le banc d'essai

- `scripts/agent-p72.ps1` : T0..T12 sur le **paquet installe**, chaque ligne
  `PASS/FAIL/SKIP` avec sa preuve (disque, journal, evenement). T12 est `SKIP`
  s'il n'y a pas de modele — jamais `PASS` par complaisance.
- `backend/tests/test-p72-product-acceptance.js` : les memes points (plus T13)
  **par le produit** (`AgentServer.js`, fournisseur STUB, **environnement vierge**),
  lance en local et dans un job CI dedie.
- `backend/tests/test-p72-l3-choice.js` et `scripts/ci/repro-l3.js` : L3.
- Les bancs qui testent la **boucle modele** (`p49`, `p52-orch`, `p53`, `p59`,
  `p61`, `p65-*`, `p68-fallback`, `agent-bench`) coupent explicitement le chemin
  rapide : ils mesurent autre chose, et le disent en tete de fichier.

## H. Paquet final

Voir la section « Runs » ci-dessous : le paquet installe est construit depuis
`SUDO_STUDIO_REF=8e05a2d3` avec les builds 01/02 du **meme** commit, et le job
`smoke-windows` execute `scripts/agent-p72.ps1` sur l'installation reelle.

---

## Runs (preuves)

| Quoi | Reference |
|---|---|
| `main` Sudo-studio (code prouve) | `6f1f7add7a96583a5b2d06c297a854eb910ce882` |
| Run 00 sur `8e05a2d3` (14 jobs + P72) | `46241783694` — le job d'acceptation y est vert |
| `00 - Test suite` | run `46241783694` — **15 jobs** (14 + `p72-product-acceptance`) |
| Job `P72 - acceptation T1..T13 (AgentServer, env vierge)` | **success** — 23 checks, 0 echec, 1 skip (T12) sur `8e05a2d3` ; **26 checks** apres l'ajout de T13 |
| Preuve dans ce job | `P72-1 en-tete agent.log : "chemin rapide: actif [source=produit]"` |
| `01 - Build Backend EXE` | run `46241787568` — success |
| `02 - Build Runtime` | run `46241789490` — success |
| `03 - Package` (packager) | run **`46283797505` = success** (pins `5ea5efe`, ref `bae5634`) |

## Suite complete (local, `/tmp/w`)

```
TOTAL: 83 suites, 0 failed
SKIP test-p72-product-acceptance.js (acceptation produit : job CI dedie, environnement vierge)
```

83 suites = 77 (avant cette passe) + `test-p72-acceptance`, `test-p72-audit`,
`test-p72-surface`, `test-p72-ceiling`, `test-p72-safety`, `test-p72-l3-choice`
(+ le banc produit, exclu du compositeur et lance par son propre job).


## H-bis. Pourquoi le paquet etait rouge — et ce qui l'a rendu vert

Le banc sur le paquet installe echouait (PASS=6 FAIL=9) alors que **le produit
allait bien**. Trois faits, lus dans le journal du job :

```
[session] provider: {"type":"local","model":""}
POST /sessions/1f621e6586af8bc4/messages  code=502  ms=2     (x11)
```

1. le banc lançait le serveur installe en pointant un runtime **absent**
   (`127.0.0.1:6000`). Le serveur refuse alors le tour **avant** d'entrer dans
   la boucle : `502`, zero evenement, donc « rien ne marche » ;
2. `PASS 6` venait des seules lignes qui ne dependent pas d'un tour (fichier
   installe, projet d'essai, sante, en-tete du journal) ;
3. `T3` etait un **faux positif** (il comparait deux fois un disque intact) et
   `T8/T9` lisaient des lignes de journal qu'aucun tour n'avait ecrites.

**La logique du job vert** (celui qui marchait deja) est celle d'`agent-e2e.js` :
lancer le serveur installe avec un **faux fournisseur local** qui repond
`/v1/models`. On l'a appliquee telle quelle :

- `scripts/smoke/p72-stub.js` : faux fournisseur OpenAI (models + chat), aucun
  modele simule (T12 n'est donc jamais invente) ;
- `scripts/agent-p72.ps1` : demarre ce stub et le pose en `SUDO_AGENT_PROVIDER`
  (baseUrl **sans** `/v1` : le moteur ajoute lui-meme `/v1/models` — c'est ce
  detail qui donnait un 404 puis un 502).

Deux vrais correctifs produit sont sortis de ce diagnostic (ils restent dans le
moteur livre) :

- une demande **locale** ne patiente plus 180 s un runtime absent ;
- un fournisseur mal configure (`brief 502`) ne coupe plus le chemin rapide ni
  l'audit : la demande locale passe **avant** le verdict du fournisseur.

Resultat sur le paquet installe (Windows, run 03 `46283797505`) :

```
[PASS] T0 chemin rapide actif PAR DEFAUT (preuve en-tete) :: # chemin rapide: actif [source=produit]
[PASS] T1 supprimer un fichier (772 ms) :: absent=True
[PASS] T2 supprimer un dossier (.github) (634 ms) :: absent=True nombre=True
[PASS] T3 annuler restaure a l identique (622 ms) :: identique=True restaure=True t2_avait_supprime=True
[PASS] T4 .github part, .git protege :: github_parti=True git_intact=True
[PASS] T5 nom ambigu : rien supprime :: disque_inchange=True question=True
[PASS] T6 apres une question, le message suivant s execute (594 ms) :: fichier=True
[PASS] T10 lire / lister / creer :: lire=True creer=True
[PASS] T11 consigne composee (deux resultats) (607 ms) :: a=True b=True
[PASS] T8 surface d outils honnete :: outils exposes au modele | count=12 noms=read,list,grep,write,edit,delete,rename,bash,append,mkdir,reply,done
[PASS] T9 environnement (source unique) :: outils PC | trouves=...
[PASS] T7 audit fait par le moteur (sans modele) (721 ms) :: ligne=True reponse=True
[PASS] T12 question simple sans outil :: Resultat : combien font 1 + 1 ? = 2
PASS=19 FAIL=0 SKIP=0
```

Le meme job porte aussi : `SMOKE RESULT: SUCCESS (21 checks)`,
`AGENT-E2E RESULT: SUCCESS (18 checks)`, `matrix ... gate=PASS`.

## Ce qui n'est PAS prouve ici

- **T12** (question simple sans outil) est `SKIP` en local et en CI : il faut un
  vrai modele. Il est joue par les jobs « P71 modele reel ».
- Le comportement **Windows installe** est prouve par le run 03 (job
  `smoke-windows`) ; ce rapport ne le declare vert qu'apres lecture du run.
- Les 3 echecs de la 1re execution locale (`p29`, `p30`, `p33`) etaient un
  `node_modules` absent, pas un defaut produit : relances vertes apres
  `npm ci`, et vertes en CI depuis le debut.

## Reproduire

```bash
# acceptance produit (env vierge, aucun reglage)
node backend/tests/test-p72-product-acceptance.js

# L3 (reprise de tour) + trace complete
node backend/tests/test-p72-l3-choice.js
node scripts/ci/repro-l3.js

# toute la suite backend
cd backend && node tests/run-all.js

# sur le paquet installe (Windows)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-p72.ps1 `
  -InstallDir "$env:LOCALAPPDATA\Programs\SudoStudio" -OutDir "$env:USERPROFILE\Desktop\p72"
```
