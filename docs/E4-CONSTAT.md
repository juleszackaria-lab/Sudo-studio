# E4 - CONSTAT AVANT MODIFICATION (point de depart de E4-B)

Date : 2026-12-09
Commit de depart : `d01796c` (main, Sudo-studio)
Methode : lecture du code reel, puis une ligne par lot (DEJA FAIT / PARTIEL /
ABSENT) avec le fichier et la ligne a l'appui. Le code a raison : quand il
contredit une hypothese du prompt, c'est signale ici.

---

## 0. Verification des hypotheses du prompt

| Hypotheses du prompt | Etat reel | Preuve |
|---|---|---|
| `sudo-agent` en stdlib pure, zero dependance npm | **CONFIRME** | `sudo-agent/package.json` : `"dependencies": {}`, `"devDependencies": {}` |
| Backend sans module natif | **CONFIRME** | `backend/package.json` : axios, bcryptjs, cors, express, express-rate-limit, express-validator, helmet, jsonwebtoken, lowdb, socket.io, winston |
| `controlerSyntaxe` existe | **CONFIRME** | `sudo-agent/src/editReliable.js:168` |
| `editReliable` : bloc exact, occurrence unique, ecriture atomique, relecture, retour arriere | **CONFIRME** | `localiser()` ligne 76, `ecrireAtomique()` ligne 259, relecture ligne 279 |
| Le compositeur `npm test` est `backend/tests/run-all.js` | **CONFIRME** | `backend/package.json` -> `"test": "node tests/run-all.js"` |
| Le README annonce un nombre de suites exact | **FAUX** | README.md:9 et README.md:77 annoncent **25** suites ; le compositeur en execute **102** (mesure : `node -e "require('./backend/tests/run-all.js').listeSuites({verbose:false}).length"`) |
| `docs/AGENT-FINAL.md` existe | **CONFIRME** | `docs/AGENT-FINAL.md` |

---

## LOT E4-1 - README veridique : **ABSENT**

Le README annonce 25 suites (README.md:9, README.md:77) alors que le
compositeur en execute 102. Aucune phrase n'indique comment verifier un
chiffre. Aucun test ne relie le README au compositeur.

Action : reecrire la section d'etat a partir de faits verificables + test
`backend/tests/test-e4-1.js`.

Note de mise en oeuvre : `run-all.js` executait son corps a l'import ; il
expose maintenant `listeSuites()` pour que le test compte **exactement** ce que
le compositeur execute, au lieu de recopier un nombre.

---

## LOT E4-2 - Banc agent versionne : **PARTIEL**

Ce qui existe :

* `scripts/ci/agent-bench.js` ecrit deja un JSON (`--json`, defaut
  `bench-results/agent-bench-report.json`) avec `schema: 'sudo-agent-bench/2'`
  (ligne 629) et un bloc `measures` (ligne 636) ou les colonnes non mesurables
  sont explicitement `NON MESURE ICI` (lignes 646-647).
* `scripts/bench-agent.ps1` ecrit `results.jsonl` (ligne 508) et
  `summary.json` (ligne 544).
* `scripts/agent-final.ps1` ecrit un JSON de recette (ligne 80).

Ce qui manque :

* aucun generateur de `docs/AGENT-BENCH.md` ;
* aucune agregation **par profil** (petit / standard / grand / externe) ;
* pas de colonne verdicts fait / partiel / non_fait ni duree mediane par
  fichier dans une page unique.

Action : `scripts/ci/bench-report.js` (JSON -> markdown), champs ajoutes aux
bancs, cellules `NON MESURE` quand la mesure n'existe pas.

---

## LOT E4-3 - Controle de syntaxe TypeScript et Dart : **PARTIEL**

Ce qui existe :

* JSON : `JSON.parse` (`editReliable.js:170-173`) ;
* JS : `node --check` (`editReliable.js:175-186`) -> `controle: 'compilateur'` ;
* Python : `ast.parse` via python3 (`editReliable.js:196-207`) ;
* TypeScript : **equilibre des parentheses/accolades seulement**
  (`editReliable.js:188-192`, `controle: 'structurel'`) ;
* Dart : idem (`editReliable.js:239-245`).

Ce qui manque : le compilateur du projet (`node_modules/.bin/tsc`), `dart
analyze`, `py_compile`, et la distinction « seules les erreurs de syntaxe du
fichier modifie bloquent » (codes TS1xxx).

Action : brancher les vrais outils, borner le delai, garder `structurel` comme
repli **annonce**, tests dans `backend/tests/test-e4-3.js`.

---

## LOT E4-4 - Transaction tout-ou-rien par etape : **ABSENT**

`appliquerBlocs` (`editReliable.js:333-347`) applique les blocs dans l'ordre et
s'arrete au premier refus bloquant : **les ecritures deja faites restent en
place**. Le retour arriere existe, mais bloc par bloc
(`editReliable.js:273-284`), jamais pour l'ensemble.

Aucun registre de transaction sur disque, donc aucune reprise apres plantage.

Action : `sudo-agent/src/transaction.js` (debut / validation / restauration,
verifiee par hash, registre disque) + branchement dans `guidedTurn` et
`chantier`, test `backend/tests/test-e4-4.js` (echec au 3e fichier sur 4).

---

## LOT E4-5 - Quotas de session : **ABSENT**

Ce qui existe (par commande ou par processus, pas par session) :

* `tools.js:705-707` : delai par commande (30 s par defaut, 120 s maximum) ;
* `exec.js:14` : `MAX_PROCS = 10` processus **suivis en parallele** dans le
  meme processus agent ;
* `exec.js:17-18` : duree maximale d'un processus lance (`DEFAULT_TIMEOUT`,
  `MAX_TIMEOUT`).

Ce qui manque : duree maximale **par session**, octets ecrits par session,
nombre de processus enfants **par session**, et l'arret de tout l'arbre au
depassement avec un statut `aborted` motive.

Action : `sudo-agent/src/quotas.js` (fichier de plafonds surchargeable par
l'administrateur) + branchement, test `backend/tests/test-e4-5.js`
(boucle infinie, ecriture massive, bombe de processus).

---

## Etat des suites au depart

```
$ node -e "const m=require('./backend/tests/run-all.js'); console.log(m.listeSuites({verbose:false}).length)"
102
```

Derniere execution complete connue (D1) : **102 suites, 0 failed, 259 s**.
Budget CI de cette session : **+1 minute maximum** sur le workflow 00. Les
suites E4 doivent rester sous 60 s **au total** ; tout test long irait dans la
tranche nocturne, aucune n'est necessaire ici.

---

## Ce que cette session ne fait pas

* Aucun paquet (workflow 03 / 04), aucune epingle du packager touchee.
* Aucun appel reseau ajoute, aucun `npx`, rien qui telecharge.
* Les comportements proteges (moteur en processus enfant P69-C7, editReliable,
  jeton obligatoire, sandbox L1, echec ferme MCP, undo par hash, statuts
  fait/partiel/non_fait) ne sont pas modifies.

## Mise a jour apres les lots (session E4-A)

| Lot | Etat au constat (etape 0) | Etat apres travaux | Preuve |
| --- | --- | --- | --- |
| E4-1 | ABSENT (README annoncait 25 suites pour 102 reelles) | **FAIT** | `backend/tests/test-e4-1.js` 7/0 ; `listeSuites({verbose:false}).length` = 104 ; commit `138add7` |
| E4-2 | PARTIEL (bancs ecrivent un JSON, aucune page derivee) | **FAIT** | `scripts/ci/bench-report.js` ; `docs/AGENT-BENCH.md` ; `backend/tests/test-e4-2.js` 23/0 |
| E4-3 | PARTIEL (ts/tsx et dart seulement structurels) | **FAIT** | `sudo-agent/src/editReliable.js` : `trouverTsc`/`controlerTs`/`controlerDart`, py -> `py_compile` ; `backend/tests/test-e4-3.js` 27/0 |
| E4-4 | ABSENT (ecritures conservees si un bloc sur N echoue) | **FAIT** | `sudo-agent/src/transaction.js` (debut/valider/restaurer/reprendre) ; `editReliable.appliquerBlocs` + `chantier.executer` ; `backend/tests/test-e4-4.js` 33/0 |
| E4-5 | ABSENT (aucun quota de session) | **FAIT** | `sudo-agent/src/quotas.js` + `sudo-agent/data/quotas.json` ; `tools.js` (bash, write, append, edit, exec_start), `exec.js`, `loop.js` (statut ANNULE) ; `backend/tests/test-e4-5.js` 28/0 |

Fait notable mesure pendant E4-2 : sur le banc deterministe (faux fournisseur),
38/38 verifications disque sont vertes mais le moteur ne declare que
28 TERMINE, 5 PARTIEL, 5 ECHEC. Les deux chiffres sont desormais affiches cote
a cote dans `docs/AGENT-BENCH.md` (section "Coherence"), pour qu'aucun des deux
ne soit pris pour l'autre.

## Rapport de session E4-A (2026-12-09)

| Lot | Statut | Fichiers | Suite + resultat | Preuve avant / apres |
| --- | --- | --- | --- | --- |
| E4-1 | FAIT | `README.md`, `backend/tests/run-all.js`, `backend/tests/test-e4-1.js` | `test-e4-1.js` : 7/0 | avant : README annoncait **25** suites pour **102** reelles ; apres : **107** annoncees, verifiees par `listeSuites()` ; le test echoue si le chiffre diverge |
| E4-2 | FAIT | `scripts/ci/bench-report.js`, `scripts/ci/agent-bench.js`, `docs/AGENT-BENCH.md`, `bench-results/agent-bench-report.json`, `backend/tests/test-e4-2.js` | `test-e4-2.js` : 23/0 | avant : 3 bancs ecrivaient 3 JSON differents, aucune page ; apres : une page generee, 8 colonnes exigees + 4 (modele, machine, date, commit), cellule sans mesure = `NON MESURE` |
| E4-3 | FAIT | `sudo-agent/src/editReliable.js`, `backend/tests/test-e4-3.js` | `test-e4-3.js` : 27/0 | avant : `ts`/`tsx` et `dart` -> structurel (parentheses) ; apres : `tsc` du projet si `node_modules/.bin/tsc`, `dart analyze` si dans le PATH, `py_compile` ; delai borne ; `compilateur` annonce seulement si un compilateur a tourne |
| E4-4 | FAIT | `sudo-agent/src/transaction.js`, `sudo-agent/src/editReliable.js`, `sudo-agent/src/guidedTurn.js`, `sudo-agent/src/chantier.js`, `backend/tests/test-e4-4.js` | `test-e4-4.js` : 33/0 | avant : echec au 3e bloc sur 4 -> 2 fichiers ecrits restaient sur le disque, `ecrits` = 2 ; apres : `ecrits` = 0, restauration verifiee par hash, registre disque pour la reprise apres plantage |
| E4-5 | FAIT | `sudo-agent/src/quotas.js`, `sudo-agent/data/quotas.json`, `sudo-agent/src/tools.js`, `sudo-agent/src/exec.js`, `sudo-agent/src/loop.js`, `backend/tests/test-e4-5.js` | `test-e4-5.js` : 28/0 | avant : 30 s/commande (120 s max), 10 processus suivis, aucun quota de session ; apres : 4 quotas lus dans un fichier, depassement = arbre tue + statut `ANNULE` + motif nomme |

### Compositeur

| Mesure | Avant E4-A | Apres E4-A |
| --- | --- | --- |
| Suites | 102 | 107 |
| Resultat | 0 failed, 259 s | 0 failed, **261 s** |
| Cout ajoute | - | **+2 s** (5 suites : 7 + 23 + 27 + 33 + 28 = 118 controles) |
| Workflow 00 (CI) | derniere mesure connue : 304 s (run H1 `48359575230`) | **NON MESURE** : aucun run dispatche (consigne) ; `check-deps-blacklist.js` vert, aucune dependance ajoutee |

### Ce qui n'a pas pu etre verifie dans cette session

- **`tsc` reel et `dart analyze` reel** : absents de cet environnement (`node_modules/.bin/tsc` = null, `dart` introuvable). Le cablage et les filtres (TS1xxx bloquants, TS2xxx non bloquants, delai borne) sont prouves avec des faux compilateurs qui imitent leur sortie ; la compilation reelle reste **NON MESUREE** ici.
- **Recette sur modele reel** : `scripts/bench-agent.ps1` n'a pas tourne (pas de modele, pas de Windows). Les cellules correspondantes de `docs/AGENT-BENCH.md` sont `NON MESURE`.
- **Recette sur paquet installe** : `scripts/agent-final.ps1` non execute (pas de paquet dans cet environnement).
- **Delai reel du workflow 00 apres E4** : aucun run lance, donc non mesure. Les commits sont locaux (`138add7`, `11c12a0`, `f6dcead`, `8762d8c`, `6b3cb78`) et **pas encore pousses** : un push declencherait le workflow 00.
- **Windows** : `taskkill`/`tsc.cmd` sont couverts par le code (branches `win32`) mais pas executes ici.

### Comportements volontairement inchanges

`editReliable` (bloc exact, occurrence unique, ecriture atomique, relecture disque, retour arriere), jeton par endpoint, sandbox L1, echec ferme MCP, undo verifie par hash, statuts fait/partiel/non_fait, moteur en processus enfant (P69-C7), epingles du packager.

## Etat final des 11 lots E4 (E4-A + E4-B, 2026-12-09)

| Lot | Etat final | Suite + resultat | Commit |
| --- | --- | --- | --- |
| E4-1 | **FAIT** | `test-e4-1.js` 7/0 | `138add7` |
| E4-2 | **FAIT** | `test-e4-2.js` 23/0 | `11c12a0` |
| E4-3 | **FAIT** | `test-e4-3.js` 27/0 | `f6dcead` |
| E4-4 | **FAIT** | `test-e4-4.js` 33/0 | `8762d8c` |
| E4-5 | **FAIT** | `test-e4-5.js` 28/0 | `6b3cb78` |
| E4-6 | **FAIT** | `test-e4-6.js` 55/0 | `5992c1a` |
| E4-7 | **FAIT** | `test-e4-7.js` 44/0 | `e822f6f` |
| E4-8 | **FAIT** | `test-e4-8.js` 38/0 | `b70619a` |
| E4-9 | **FAIT** | `test-e4-9.js` 30/0 | `546e035` |
| E4-10 | **FAIT** | `test-e4-10.js` 32/0 | `5d68e78` |
| E4-11 | **FAIT** | `test-e4-11.js` 25/0 | `4d1cfd7` |

Compositeur : **113 suites** (`listeSuites()`), aucun test supprime.
CI (commit `35811eb`) : run 00 `48430955719` **success** en **342 s**
(113 suites, 0 failed), run 01 `48430958925` **success** en 69 s, run 02
`48430962097` **success** en 807 s. Workflows 03/04/05 non lances.
Detail des lots 6 a 11, chiffres avant/apres et procedure de relance des runs :
`docs/E4-B-RAPPORT.md`.
Requires de `loop.js` (preuve, 45/45 appeles, 0 mort) :
`docs/E4-11-REQUIRES.md`.
Chiffres du prompt (E4-10) : `docs/E4-10-PROMPT.md`.
