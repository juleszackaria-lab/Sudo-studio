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
