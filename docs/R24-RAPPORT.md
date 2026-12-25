# R24 — fumée du paquet : reprise après approbation (cause et correction)

Date : 2026-12-25. Contexte : le premier paquet construit après R1+R23 (run
`51703488486`, `sudo-studio-packager`) était **complet et installable**, mais le job
`P29+P31 smoke` était ROUGE sur un seul contrôle :

```
[AGENT-E2E] e2e-turn1   PASS paused, nothing written
[AGENT-E2E] e2e-approve FAIL want resumed TERMINE, got ECHEC
AGENT-E2E RESULT: FAIL (1 failed)
```

Le 09/12 (run `48362722942`, pin `769f4196`), ce même contrôle était
`e2e-approve PASS resumed, scripted content`, `AGENT-E2E RESULT: SUCCESS (18 checks)`.

## 1. Ce n'était PAS une régression de R1/R23 (prouvé)

Le test e2e a été reproduit à l'identique sous Linux (`docs/REPRO-e2e-approbation.js` :
même fournisseur bouchonné, même séquence pause → approbation → reprise), puis exécuté
sur trois états du dépôt :

| code testé | résultat du tour après approbation |
|---|---|
| `769f4196` (pin du 09/12, fumée VERTE ce jour-là) | `TERMINE`, `hello.txt = "bonjour e2e\n"` |
| `e1dfebf` = `origin/main` **intact, avant R1/R23** | `ECHEC` `p70_approuve_echec`, « aucun dossier de projet sur cette session » |
| `73a1dc2` (R1+R23) | `ECHEC`, identique |

La casse était donc **déjà sur `main`** : elle est apparue dans les 26 commits entre
`769f4196` et `e1dfebf`. R1+R23 n'avaient fait que la révéler, parce que la fumée du
paquet n'avait pas été relancée depuis le 09/12.

## 2. Les deux défauts, et leur correction

**Défaut A — le chemin rapide perdait la racine du projet.**
`sudo-agent/src/loop.js` : le bloc « chemin rapide sans modèle » connaissait la racine
(`root70`, l.569) mais appelait les outils avec `opts.toolsCtx` — construit par
`server.js` l.561 comme `{ home, pending, sessionRules, waiters }`, **sans `root`**.
Conséquence : toute opération du chemin rapide passant par un outil réel (dépendances,
chercher-remplacer, git…) échouait, y compris **après une approbation de l'opérateur**,
sur « aucun dossier de projet sur cette session » alors que la session avait bien un
projet ouvert.
*Correction* : un contexte d'outil complet est construi une fois pour le bloc
(`ctxOutils70`, avec `root`, `sessionId`, `session`, `store`, `log`, `corr`, `home`) et
utilisé aux **deux** appels — exécution directe et reprise après approbation.

**Défaut B — « module » était traité comme un mot de dépendance.**
`sudo-agent/src/capabilities2.js`, règle 6 : `ajoute|ajouter|add…` + `dependance|
dependency|paquet|package|module|librairie` → `dep_add`. « **ajoute un module de calcul
au projet** » — une demande de code — était donc détournée vers l'ajout d'une
dépendance, qui réclamait ensuite un nom de paquet. C'est précisément la phrase que le
test e2e utilise pour exercer la pause d'approbation par le modèle.
*Correction* : `module` est retiré de la liste. Les vraies demandes de dépendance sont
inchangées (vérifié) : « ajoute la dependance lodash », « ajoute le paquet left-pad »,
« ajoute une librairie de dates » → toujours `dep_add` ; « ajoute un module de calcul au
projet » et « cree un module de calcul » → plus interceptés.

## 3. Preuve d'exécution (avant / après, même harnais, même bouchon)

```
AVANT (origin/main intact)  : TOUR 1 -> status=ECHEC  reason="p70_approuve_echec"
                              hello.txt existe ? false
APRES (ce commit)           : TOUR 1 -> status=TERMINE
                              hello.txt existe ? true contenu="bonjour e2e\n"
```

C'est exactement ce qu'exige le contrôle `e2e-approve` du produit installé.

## 4. Non-régression

- `test-e4-6` 55/55, `test-p70-fastpath` 33/33, `test-p70-integration` 15/15,
  `test-e1-1` 22/22, `test-p31-agent` 23/23, `test-p24-agent-core` 35/35,
  `test-p4-agent-ui` 61/61, `test-p13-agent-ui` 27/27, `test-r1-confinement` 38/38,
  `test-e4-7` 44/44, `test-e4-11` 25/25.
- Suite complète : `TOTAL: 114 suites, 6 failed` — **les six mêmes échecs préexistants**
  qu'avant correction (`p29-packaging`, `p30-backend`, `p33-runtime-logs`, `p73-panel`,
  `p74-auth`, `h1-durcissement`), prouvés tels sur un témoin `origin/main` intact.

Aucune suite de tests ni aucun workflow n'a été ajouté : le harnais de preuve vit dans
`docs/`, comme ceux de R23.
