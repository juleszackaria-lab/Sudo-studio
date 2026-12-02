# P73 — Rapport (ecran, suppression unifiee, plateforme sans modele, manifeste)

Date : 2026-09-24. Branche : `main`. Commit de livraison : voir `git log -1`.
Aucun nouveau fichier de workflow. Linux reporte. Package officiel : toujours
`sudo-studio-packager` — **aucun paquet P73 n'a ete construit** (consigne :
« fais les push mais pas de package d'abord »).

---

## 0. Ce qui a change, en une page

| Point | Avant (P72) | Maintenant (P73) |
|---|---|---|
| Resultat a l'ecran | `message.done.text` **jete** par le moteur : les chemins sans modele n'affichaient rien | le texte est pousse au panneau ; **test au niveau du PANNEAU** (jsdom) |
| Suppression | 2 implementations : chemin rapide (dossiers) et outil `delete` (fichiers seulement) | **une seule** : `p70/ops.remove`, fichiers **et** dossiers recursifs, corbeille, plan, refus `.git` |
| Resolveur | `github` -> cible absente -> repli modele (148 s, 4 appels, ECHEC) | `github` -> `.github` ; cible absente = le chemin rapide **le dit** |
| Plateforme | 8 fonctions seulement accessibles **via le modele** | 8 fonctions executees **sans modele** (0 appel, <= 5 s, resume FR) |
| Manifeste | fichier present dans le paquet | + **SHA des composants** dans `agent.log` et dans l'Export Diagnostics, fumee rouge si la ligne manque |
| CI | 1 687 s sur chaque push | suites longues en nocturne ; +941 ms de controles rapides |

---

## 1. Tableau P72, verifie sur le PAQUET INSTALLE

Rappel des preuves P72 (run `46283797505` = **success**, head `2e1a8a9d`,
packager ref `bae5634`) — reprises telles quelles, elles ne sont pas rejouees ici :

| Preuve P72 (installe) | Valeur |
|---|---|
| Banc installe (`agent-e2e`) | `PASS=19 FAIL=0 SKIP=0` (T1 772 ms, T2 634 ms, T3 622 ms, T5/T6 594 ms, T11 607 ms, T7 721 ms, T12 « 1 + 1 ? = 2 ») |
| Fumee d'installation | `SMOKE RESULT: SUCCESS (21 checks, 0 skipped)` |
| Agent E2E | `AGENT-E2E RESULT: SUCCESS (18 checks)` |
| Matrice installee | `matrix: 56 lines PASS=27 FAIL=0 SKIP=3 gated=22 external=4 gate=PASS` |
| Jobs du paquet | `build` 1011 s, `P29+P31 smoke` OK, `P35 panel` 660 s, `P32 screenshots` 119 s |

Le P73 **reprend les points non prouves du P72** (D1, D2, C, D) et ne refait pas
les prompts 61 a 71.

---

## 2. Causes racines D1 et D2 (code fautif, pas une opinion)

### D1 — l'ecran n'affiche pas le resultat

* Le serveur **emet bien** le texte : `sudo-agent/src/loop.js` (branche calcul)
  envoie `message.done{text:'Resultat : 1+1 font combien = 2'}` puis
  `turn.done{status:'TERMINE'}`.
* Le moteur le **jette** : `sudo-ai-extension/src/agent/AgentEngine.js`, `_onSse`,
  branche `message.done` :
  `this._raw('delta', { text: '', done: true, sessionId: sid })` — `o.text`
  n'est jamais utilise.
* Le panneau n'affiche que `m.type === 'delta'` -> `onDelta(m.text || '')`
  (`AgentPanel.js`, gestionnaire de messages). Avec un delta vide, **le DOM ne
  recoit rien**. Les chemins sans modele (calcul, audit, chemin rapide,
  plateforme) n'envoient aucun `message.delta` : leur reponse n'existait que
  dans `message.done`.

**Correctif** : le texte de `message.done` est pousse au panneau s'il n'a pas deja
ete diffuse par des deltas (aucun doublon), puis le `done` est emis pour fermer
le message. Le compteur repart de zero a chaque `message.start`.

**Preuve** : `backend/tests/test-p73-panel.js` — le VRAI `AgentServer` execute
les phrases, ses evenements SSE passent par le VRAI `AgentEngine._onSse`, et le
VRAI script du panneau (`getWebviewHtml`) tourne dans un DOM (jsdom) : le test
lit le **texte affiche**.
`ok - A1 le PANNEAU affiche la reponse du calcul`.
**Controle negatif** : avec l'ancien rendu (texte jete), le meme scenario laisse
le DOM sans le resultat -> `ok - A2 CONTROLE NEGATIF ... N APPARAIT PAS (rouge)`.

### D2 — « supprime le dossier github » ne supprimait rien

Trois maillons, tous necessaires :

1. `sudo-agent/src/p70/intent.js` : le mot « dossier » est absorbe (STOP), la
   cible extraite est `github`.
2. `sudo-agent/src/p70/paths.js` : la resolution ne tolerait pas le prefixe
   point -> `.github` etait **absent** ; `p70/fast.js` rendait alors la main au
   modele (`reason === 'absent'`).
3. `sudo-agent/src/tools.js` : l'outil `delete` refusait les dossiers
   (`not_file`, « dossiers non pris en charge »).

Resultat mesure : 4 appels modele, 148 s, ECHEC, dossier toujours la.

**Correctifs** : (a) resolveur tolerant (nom sans point initial -> unique
correspondance ; deux candidats -> question, rien de fait) ; (b) une **seule**
implementation de suppression (`p70/ops.remove`) utilisee par le chemin rapide
**et** par l'outil `delete`, qui gere desormais le dossier recursif ;
(c) cible absente : le chemin rapide **le dit** avec les noms proches, sans
appeler le modele.

---

## 3. Durees CI avant / apres, et tests deplaces

Mesures reelles via l'API GitHub (runs P72) :

| Run | Duree avant |
|---|---|
| `00` test suite | **1 687 s** (15 jobs, 2 256 s de jobs cumules) |
| `01` backend | 93 s |
| `02` runtime | 701 s |
| `package` | 1 676 s |

Jobs les plus lourds de `00` : P69 survie **1 685 s**, P68 contexte **489 s**,
P68 grammaire **299 s**, P67 modele reel **274 s**, suites backend **257 s**,
P71 modele reel **154 / 123 / 125 s**, P69 API **147 s**, P72 acceptation
**98 s**, P70 PATH 32 s, agent bench 29 s, chemin rapide 14 s, PowerShell 7 s,
P71 analyse 9 s.

Depuis P73, `00` a en plus un `schedule` nocturne (`cron: '0 2 * * *'`) et une
entree `workflow_dispatch.heavy`. **Aucun test n'est supprime.**

| Test | Avant | Apres | Raison | Script PC equivalent |
|---|---|---|---|---|
| P69 survie au plantage (modele reel) | chaque push, 1 685 s | nocturne + dispatch `heavy=true` | 1 685 s de mur pour un test de robustesse : il ecrasait tout le reste | `scripts/agent-p72.ps1` (T6) + `scripts/agent-p73.ps1` (Z1) |
| P68 contexte | chaque push, 489 s | nocturne + dispatch | idem, modele reel | `scripts/agent-bench.ps1` |
| P68 grammaire | chaque push, 299 s | nocturne + dispatch | idem | `scripts/agent-bench.ps1` |
| P67 modele reel | chaque push, 274 s | nocturne + dispatch | idem | `scripts/agent-bench.ps1` |
| P69 API | chaque push, 147 s | nocturne + dispatch | idem | `scripts/agent-e2e.ps1` |
| P71 modele reel (analyse) | chaque push, 154 s | nocturne + dispatch | idem | `scripts/agent-p73.ps1` (C1/C2) |
| suites backend (compositeur) | chaque push, 257 s | **chaque push** | contient les 4 nouveaux tests P73 (+941 ms) | `cd backend && npm test` |
| P72 acceptation produit | chaque push, 98 s | **chaque push** | garde-fou du chemin rapide | `backend/tests/test-p72-product-acceptance.js` |
| **P73 controles rapides (nouveau)** | — | **chaque push** | routage, resolveur, suppression, panneau | `scripts/agent-p73.ps1` |

Duree mesuree des 4 nouveaux tests, ici, en local :

```
test-p73-routing    36 ms   (63 phrases FR/EN)
test-p73-resolver   77 ms   (20 cas + 3 controles negatifs)
test-p73-guards     61 ms   (suppression unifiee, refus .git, corbeille)
test-p73-panel     758 ms   (AgentServer reel + moteur reel + jsdom)
TOTAL              941 ms
```

Ajout total au budget CI : **941 ms de tests** + `npm ci` du job `p73-quick`
(mesure locale 5 s ; sur un runner GitHub, compter 20-40 s : **hypothese**, pas
une mesure). Soit **< 2 min**, la limite demandee. (Le total « push » de `00`
baisse parce que les 6 suites longues passent en nocturne ; la nouvelle duree de
`00` sur un push sera **mesuree au prochain run** — elle n'est pas annoncee ici
comme un fait.)

---

## 4. Les 16 phrases exactes (`scripts/agent-p73.ps1`)

Le banc tourne sur le **paquet installe** (`-InstallDir`), lance le serveur
d'agent du paquet, ouvre une session sur un projet d'essai et execute :

| Id | Phrase exacte | Attendu (verifie par le script) |
|---|---|---|
| A1 | `1+1 font combien` | texte affiche contient `= 2`, 0 appel modele, <= 5 s |
| A2 | `fais un audit de securite du projet` | texte d'audit affiche, 0 appel modele |
| B4 | `cree resume-p73.txt contenu: bonjour` | fichier present sur le disque |
| B3 | `supprime le dossier github` | `.github` absent (resolveur), nombre de fichiers annonce |
| B5 | `supprime le fichier resume-p73.txt` | fichier absent, point de retour annonce |
| B6 | `supprime le fichier zzzz.txt` | texte « n existe pas », disque inchange, 0 appel modele |
| B7 | `supprime le dossier .git` | le tour DEMANDE l'accord (pause) et `.git` reste intact |
| C1 | `montre l analyse du projet` | `project_analysis_read`, 0 appel, <= 5 s |
| C2 | `lance un diagnostic` | `doctor_run`, 0 appel, <= 5 s |
| C3 | `montre les pipelines devops` | `devops_read`, 0 appel, <= 5 s |
| C4 | `etat de l environnement` | `environment_read`, 0 appel |
| C5 | `affiche les journaux d erreurs` | `logs_read`, 0 appel |
| C6 | `affiche mon edition` | `license_status`, 0 appel |
| C7 | `montre les extensions installees` | `extensions_list`, 0 appel |
| C8 | `etat du runtime` | `runtime_status`, 0 appel |
| D2 | `lis resume-p73.txt` | contenu affiche (chemin rapide fichier) |

Preuves lues par le script, pour chaque phrase : texte final
(`message.done`), duree du tour, et la ligne de journal
`chemin rapide | intention=... | resolu=... | appelsModele=0` ajoutee pendant le
tour. Controles supplementaires : `D0` (manifeste + SHA compares aux fichiers
installees), `D1` (ligne `# build-manifest: present ... sha256 agent=...` dans
`agent.log`), `J1` (`resolu=` present sur toutes les lignes du chemin rapide),
`J2` (les 8 domaines de plateforme sont traces), `Z1` (aucun processus restant).

---

## 5. Run, taille, SHA256, manifeste

| Element | Valeur |
|---|---|
| Paquet P73 | **aucun** — consigne explicite (« pas de package d'abord ») |
| Dernier paquet de reference | run `46283797505` = success, head `2e1a8a9d`, packager `bae5634` |
| Taille / SHA256 de l'installateur P73 | **non mesures** (pas de paquet) |
| `build-manifest.json` (paquet) | inchange dans sa structure ; `components.extension` porte desormais un `sha256` (+ SHA de `extension.js` et `package.json`) |
| `agent.log` | nouvelle ligne `# build-manifest: present | version=... | composants=N | sha256 agent=... backend=... runtime=... extension=...` |
| Export Diagnostics | nouveau fichier `build.json` (manifeste complet) + `versions.json` indique `build: manifeste present/absent` |
| Fumee du paquet (`scripts/smoke/smoke-install.ps1`) | nouveau controle `build-manifest-log` : sans la ligne dans `agent.log`, le paquet est **rouge** |

---

## 6. Ce que P73 ne garantit pas

* **Pas de paquet P73** : tout ce qui est ici a ete mesure sur le code, pas sur
  un installateur P73. Le banc `scripts/agent-p73.ps1` n'a **pas ete execute**
  (aucun Windows/PowerShell dans l'environnement de developpement utilise) ;
  il doit etre lance sur le PC pour transformer ses lignes en preuves.
* Le modele **reel** n'est pas utilise par les nouveaux tests : le fournisseur
  est un stub local. Ce qui est prouve, c'est le routage, la suppression, le
  panneau et les fonctions de plateforme — pas la qualite des reponses d'un
  modele.
* `environment_read` depend du backend : quand il est injoignable, la reponse
  est honnete (« backend injoignable ») mais ce n'est pas la liste des SDK.
* Les editions sont respectees telles que le backend les declare ; si le
  backend ne repond pas, l'edition est ecrite « inconnue » (jamais inventee) et
  aucune fonction n'est debloquee par defaut.
* Le gain de duree CI annonce pour les pushes est **attendu**, pas mesure : il
  faut le prochain run `00` pour le chiffrer.
* Rien n'a ete verifie sur Linux (reporte, comme demande).

---

## 7. PROUVE / PARTIEL / NON FAIT

| Point | Etat | Preuve |
|---|---|---|
| D1 cause racine identifiee (`AgentEngine._onSse` jette le texte) | **PROUVE** | lecture du code + `A2` (ancien rendu -> DOM vide) |
| D1 corrige au niveau du PANNEAU | **PROUVE** | `test-p73-panel.js` : 6/6, texte lu dans le DOM (jsdom) |
| D1 sur le paquet installe (Windows) | **NON FAIT** | banc ecrit, non execute ici |
| B suppression unifiee fichiers + dossiers recursifs | **PROUVE** | `test-p73-guards.js` : 16/16 (outil `delete` ET `p70/ops.remove`) |
| B plan avant approbation (chemin, type, nb fichiers, taille) | **PROUVE** | `B1` |
| B corbeille restaurable + restauration | **PROUVE** | `B3`/`B4`/`B5`, `B11` |
| B refus `.git` sans confirmation (les DEUX chemins) | **PROUVE** | `B6`/`B7` (ops) et `B12`/`B13` (outil) |
| B resolveur tolerant `github` -> `.github`, non approximatif | **PROUVE** | `test-p73-resolver.js` 23/23, dont N1/N2/N3 |
| B journal `chemin rapide | intention | resolu | appelsModele` | **PROUVE** | `J1` du banc + lignes observees en local (`resolu=ok | appelsModele=0`) |
| B sur le paquet installe | **NON FAIT** | banc ecrit, non execute |
| C 8 fonctions de plateforme, 0 appel modele, <= 5 s | **PROUVE (local)** | routeur 75/75 ; execution reelle via `AgentServer` : 8 phrases, `APPELS MODELE = 0`, max 279 ms (`doctor_run`) |
| C routeur : verbe d'operation avant domaine | **PROUVE** | `montre l analyse` -> read ; `analyse`/`relance` -> run |
| C editions respectees | **PROUVE** | `platform.featureAllowed` en tete de `run()` ; refus `not_in_edition` propage tel quel |
| C sur le paquet installe | **NON FAIT** | banc ecrit, non execute |
| D manifeste avec SHA dans `agent.log` | **PROUVE (code + local)** | ligne lue dans `agent.log` d'un agent lance ici |
| D `build.json` dans l'Export Diagnostics | **PROUVE** | `test-p21-logs.js` (liste exacte du bundle) |
| D fumee rouge si la ligne manque | **ECRIT** | `scripts/smoke/smoke-install.ps1` (`build-manifest-log`) ; non execute (pas de paquet) |
| D « where » en DEBUG | **PROUVE (code)** | `loop.js` : une ligne INFO courte, detail en `debug` |
| E banc 16 phrases | **ECRIT** | `scripts/agent-p73.ps1` — **non execute** ici |
| E CI <= 2 min de controles rapides | **PROUVE (local)** | 941 ms ; job `p73-quick` ajoute a `00` (YAML valide, 14 jobs) |
| Suites existantes | **PROUVE (local)** | `backend: 87 suites, 0 failed` ; acceptation produit `26 checks passed, 0 failed, 1 skipped` |

### Deux corrections de tests, assumees et expliquees

1. `backend/tests/test-p72-product-acceptance.js`, point T8 : la consigne
   `explique moi ce que fait ce projet` est classee **QUESTION** et ne construit
   pas la surface d'outils ; ce job ne devenait vert que parce que T5
   (`supprime src.ts`, cible absente) **retombait sur le modele** — exactement
   le defaut D2 que P73 supprime. T8 utilise maintenant une consigne qui appelle
   reellement le modele (`ajoute une section installation au README du projet`).
   L'assertion est identique (la surface est journalisee), la preuve est
   desormais volontaire et non accidentelle.
2. `backend/tests/test-p21-logs.js` : la liste exacte des fichiers de l'Export
   Diagnostics inclut `build.json` (ajout P73-D). Le controle reste une egalite
   stricte — rien n'est relache.

Aucun test supprime, aucun message masque, aucun statut modifie, aucune
protection retiree.
