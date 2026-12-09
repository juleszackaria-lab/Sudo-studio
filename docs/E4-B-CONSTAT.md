# E4-B - CONSTAT DE DEPART (lots 6 a 11)

Date : 2026-12-09. Base : `main` = `35c1f85` (fin de la session E4-A).
Chaque ligne s'appuie sur un fichier et une ligne verifiables. Quand le code
contredit une hypothese du prompt, c'est le code qui a raison : l'ecart est dit.

## Verification de l'etat annonce par E4-A (docs/E4-CONSTAT.md)

| Annonce E4-A | Verifie dans le code | Verdict |
| --- | --- | --- |
| README annonce le nombre reel de suites et un test le tient | `README.md:14` = 107 suites ; `backend/tests/run-all.js` expose `listeSuites()` ; `backend/tests/test-e4-1.js` 7/0 | CONFIRME |
| Banc versionne genere depuis les JSON | `scripts/ci/bench-report.js`, `docs/AGENT-BENCH.md`, `backend/tests/test-e4-2.js` 23/0 | CONFIRME |
| Controle de syntaxe par compilateur quand il existe | `sudo-agent/src/editReliable.js:179` (`trouverTsc`), `:249` (`controlerDart`), `:317` (`py_compile`) | CONFIRME |
| Transaction tout-ou-rien + reprise | `sudo-agent/src/transaction.js` (209 l.), `editReliable.js:463` (`transaction.debut`), `:485` (`restaurer`) | CONFIRME |
| Quotas de session depuis un fichier | `sudo-agent/src/quotas.js`, `sudo-agent/data/quotas.json`, `tools.js` (refus `quota`), `loop.js` (verdict ANNULE) | CONFIRME |

Aucun ecart constate : les lots E4-1 a E4-5 sont bien dans le code, pas seulement
dans le rapport.

## Constat des six lots de cette session

| Lot | Etat au constat | Preuve (fichier:ligne) |
| --- | --- | --- |
| E4-6 nouvelles capacites deterministes | **ABSENT** au constat -> **FAIT** (commit E4-6) | `sudo-agent/src/capabilityRegistry.js:25` (11 capacites) et `:121` (16 fonctions de plateforme) : aucune entree tests, git, formatage, chercher-remplacer, dependances. `sudo-agent/src/tools.js` (registre `TOOLS`, 58 outils avant ce lot) : aucun de ces outils. Le seul moyen de lancer des tests etait le `bash` libre (`tools.js:1213`), donc sans decision du moteur, sans registre du dernier echec et sans apercu. |
| E4-7 index de symboles et renommage | **PARTIEL** au constat -> **FAIT** (commit E4-7) | `sudo-agent/src/chantier.js:205` (`signatures`) extrait exports, fonctions, classes et routes, mais **uniquement pour les fichiers deja faits** (`fichiersFaits`, `sauf`) : ce n'est pas un index du projet. `sudo-agent/src/aide.js:155` (`indexLexical`) indexe des MOTS de fichiers, pas des symboles. Aucun renommage de symbole multi-fichiers (`rename` de `tools.js` renomme un fichier, `fast.js:145` `doRename`). |
| E4-8 MCP reversible | **PARTIEL** | `sudo-agent/src/checkpoints.js` existe (216 l.) et sert `delete`/`rename` (`tools.js`, `plan.js`, `server.js`) ; **aucun instantane avant un outil MCP** : `mcp.js` n'appelle jamais `checkpoints` (grep sans resultat) et `mcp_call` (`tools.js:1205`) execute l'outil sans etat d'avant. La demande d'approbation MCP ne dit pas ce qui est annulable. |
| E4-9 journal d'audit exportable | **PARTIEL** | Le journal P21 existe (`sudo-agent/src/journal.js` : `formatHuman:121`, `maskSecrets:79`, ecriture `agent.log`) et porte les approbations. **Aucun export**, aucune chaine de hash, aucune commande de verification. |
| E4-10 latence sous condition de mesure | **PARTIEL** au constat -> **FAIT** (commit E4-10) | Le prefixe stable existe (`sudo-agent/src/aide.js:98` `prefixeStable`, empreinte sha256) et est utilise par `guidedTurn.js:42`. **Aucune mesure** de son identite d'un appel a l'autre, aucune verification du cache runtime, aucun parallelisme : `gen.js`, `chantier.js` et `guidedTurn.js` ne contiennent aucun `Promise.all`. |
| E4-11 lisibilite de loop.js | **ABSENT** au constat -> **FAIT** (commit E4-11) | `sudo-agent/src/loop.js:1-10` : l'en-tete decrit P24/P25/P26/P52, pas les trois voies (intentions deterministes, routage, protocole guide), et ne renvoie a aucun module. Aucune liste des `require` avec leur usage reel. |

## Consequences pour l'ordre de travail

- E4-6 est a faire entierement (registre + outils + routage + formulations FR/EN).
- E4-7 s'appuie sur l'existant (`signatures`) qu'il etend en index de projet, et
  sur la transaction E4-4 pour le renommage.
- E4-8 s'appuie sur `checkpoints.js` et sur la transaction E4-4.
- E4-9 s'appuie sur le journal P21 et sur le filtre `maskSecrets` existant.
- E4-10 commence par MESURER ; sans chiffre avant/apres, aucun gain n'est annonce.
- E4-11 ne change aucun comportement : en-tete, liste des require, archivage
  seulement de ce qui est prouve mort.
