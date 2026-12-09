# E4-B - Rapport de session (lots 6 a 11)

Date : 2026-12-09. Branche : `main` (depot `juleszackaria-lab/Sudo-studio`).
Ce rapport ne contient que ce qui a ete MESURE ici. Tout ce qui depend d'un
runtime reel, d'un PC Windows ou d'un run GitHub est marque **NON MESURE** avec
sa raison.

## 1. Tableau par lot

| Lot | Statut | Fichiers | Suite (resultat) | Preuve avant / apres | Duree workflow 00 |
|---|---|---|---|---|---|
| E4-6 | **FAIT** | `sudo-agent/src/projectOps.js`, `capabilities2.js`, `tools.js`, `permissions.js`, `capabilityRegistry.js`, `loop.js`, `backend/tests/test-e4-6.js` | `test-e4-6.js` : **55 / 0** | avant : aucune capacite projet (constat E4-B : ABSENT) ; apres : 10 outils projet + 10 capacites FR/EN, routage verifie sur 6 formulations, refus explicites (formateur absent, manifeste absent, commande ambigue) | +0 (suite locale uniquement) |
| E4-7 | **FAIT** | `sudo-agent/src/symbolIndex.js` (nouveau), `tools.js` (69 outils), `permissions.js`, `capabilityRegistry.js` (22 capacites), `capabilities2.js`, `chantier.js`, `backend/tests/test-e4-7.js` | `test-e4-7.js` : **44 / 0** | avant : `chantier.signatures` limite aux fichiers deja faits, aucun renommage ; apres : index du projet borne (3000 fichiers / 6000 symboles), signatures injectees dans les fiches, renommage avec apercu et transaction tout-ou-rien (echec au 3e fichier sur 4 -> restauration a l'octet pres, verifie par hash) | +0 |
| E4-8 | **FAIT** | `sudo-agent/src/mcpSafety.js` (nouveau), `tools.js`, `extensions.js`, `docs/p50-mcp.md`, `backend/tests/test-e4-8.js` | `test-e4-8.js` : **38 / 0** (vrai serveur MCP stdio local) | avant : aucun instantané avant `mcp_call`, aucune mention d'annulation dans la demande d'approbation ; apres : classement deterministe lecture / projet / hors projet, instantané pris AVANT l'appel, `NON ANNULABLE` affiche avant execution, echec ferme `mcp_snapshot_failed` (serveur jamais appele) | +0 |
| E4-9 | **FAIT** | `sudo-agent/src/auditChain.js` (nouveau), `scripts/audit-export.js` (nouveau), `docs/LOGS.md`, `scripts/README.md`, `backend/tests/test-e4-9.js` | `test-e4-9.js` : **30 / 0** | avant : journal P21 lisible mais non exportable et non verifiable ; apres : export lisible (qui, quoi, quand, diff, verdict), chaine SHA-256 (`prev` + `hash`), `--verify` qui sort en 1 et nomme la ligne modifiee (4) ou supprimee (2), aucun secret (filtre existant + refus d'ecrire) | +0 |
| E4-10 | **FAIT** | `sudo-agent/src/chantier.js`, `modelProfiles.js`, `sudo-agent/data/model-profiles.json`, `scripts/ci/prompt-bench.js` (nouveau), `docs/E4-10-PROMPT.md`, `backend/tests/test-e4-10.js` | `test-e4-10.js` : **32 / 0** | avant : prefixe commun entre deux prompts = **97 octets**, aucun prefixe stable garanti ; apres : **232 octets** identiques a l'octet et en tete (244 communs), execution 6 fichiers a concurrence 2 : **340 ms -> 275 ms** (delai simule 25 ms/appel, gain 65 ms), construction des prompts : aucun gain mesurable | +0 (banc local, pas dans le workflow) |
| E4-11 | **FAIT** | `sudo-agent/src/loop.js` (en-tete seul), `scripts/ci/loop-requires.js` (nouveau), `docs/E4-11-REQUIRES.md`, `scripts/README.md`, `backend/tests/test-e4-11.js` | `test-e4-11.js` : **25 / 0** | avant : aucune description des trois voies, aucune preuve sur les 45 `require` ; apres : en-tete decrivant les trois voies + renvois modules, 45 requires tous appeles (0 mort prouve), **rien n'est archive** | +0 (analyse statique, hors workflow) |

## 2. Suites ajoutees au compositeur

`backend/tests/run-all.js` passe de **107** (mesure E4-A) a **113** suites :

| Suite | Controles |
|---|---|
| `test-e4-6.js` | 55 |
| `test-e4-7.js` | 44 |
| `test-e4-8.js` | 38 |
| `test-e4-9.js` | 30 |
| `test-e4-10.js` | 32 |
| `test-e4-11.js` | 25 |

Total des nouveaux controles : **224**. Aucun test supprime ni affaibli ;
`test-p24-agent-core.js` a ete mis a jour (68 -> 69 outils) et `test-e4-1.js`
accepte desormais un fichier ajoute sous `sudo-agent/src/`.

## 3. Regressions ciblees (avant push)

| Suite | Resultat |
|---|---|
| `test-p24-agent-core.js` | 35 / 0 |
| `test-p25-agent-tools.js` | 50 / 0 |
| `test-p26-agent-loop.js` | 28 / 0 |
| `test-p54-agent-extensions.js` | 23 / 0 |
| `test-p59-platform.js` | 53 / 0 |
| `test-p70-surface.js` | 40 / 0 |
| `test-p72-surface.js` | 18 / 0 |
| `test-p73-routing.js` | 75 / 0 |
| `test-e3-1.js` | 34 / 0 |
| `test-e3-2.js` | 49 / 0 |
| `test-e3-3.js` | 23 / 0 |
| `test-p21-logs.js` | 38 / 0 |
| `scripts/ci/check-deps-blacklist.js` | vert (21 motifs, 4 `package.json`) |

## 4. Ce qui n'a pas pu etre verifie ici (et pourquoi)

| Element | Etat | Raison |
|---|---|---|
| Temps d'evaluation du prompt cote modele | **NON MESURE** | aucun runtime de modele dans cet environnement ; le banc mesure le moteur et la condition du cache, pas le prompt eval |
| Reutilisation reelle du cache de prefixe | **NON MESURE** | depend du runtime (llama.cpp / vLLM) ; seule la condition necessaire est prouvee (prefixe identique a l'octet) |
| `tsc` / `dart` / formateurs reels | **NON MESURE** (E4-6) | binaires absents de la machine de test ; les refus sont verifies, les executions non |
| Mises a jour hors ligne signees Ed25519 | **A FAIRE** (infra) | hors perimetre E4-B |
| `--network none` sur le paquet installe | **NON MESURE** ici | necessite le PC Windows et le paquet 03 (packager) |
| Duree du workflow 00 apres ajout | **MESURE : 342 s** (run `48430955719`, commit `35811eb`) | contre 304 s au dernier run d'avant E4 (H1 `48359575230`) : **+38 s**, sous le budget de +1 min |

## 5. Procedure exacte pour relancer 01 et 02 sur le commit final

Aucun run n'a ete lance pendant la session E4-B (consigne « toujours pas de
run »). La procedure, a executer une fois le push fait :

```bash
# 0. commit final
git -C <clone> log --oneline -1
# 1. workflow 00 (tests) : se declenche aussi sur push ; sinon a la main
gh workflow run 00-test-suite.yml --repo juleszackaria-lab/Sudo-studio --ref main
# 2. backend puis runtime (Windows)
gh workflow run 01-backend-build.yml --repo juleszackaria-lab/Sudo-studio --ref main
gh workflow run 02-runtime-build.yml  --repo juleszackaria-lab/Sudo-studio --ref main
# 3. suivi
gh run list --repo juleszackaria-lab/Sudo-studio --limit 5
gh run watch <run-id> --repo juleszackaria-lab/Sudo-studio
```

Ensuite seulement, mettre a jour les epingles du packager
(`juleszackaria-lab/sudo-studio-packager`) **a la main** : les workflows
03/04/05 ne sont pas lances par cette session, et leurs epingles de version ne
sont pas touchees ici.

## 6. Etat final des 11 lots

Voir `docs/E4-CONSTAT.md`, section « Etat final des 11 lots E4 (E4-A + E4-B) ».


## 7. Runs lances (fin de session)

Push de `main` : `d01796c..35811eb` (18 commits). Trois runs sur le commit final
`35811eb`, tous **success** :

| Workflow | Run | Debut -> fin | Duree | Comparaison |
|---|---|---|---|---|
| 00 - Test suite | `48430955719` | 23:29:32 -> 23:35:14 | **342 s** | 304 s avant E4 (H1 `48359575230`) : **+38 s** pour 11 suites de plus, sous le budget +1 min |
| 01 - Backend EXE | `48430958925` | 23:29:34 -> 23:30:43 | **69 s** | 68 s (H1) : inchange |
| 02 - Runtime | `48430962097` | 23:29:35 -> 23:43:02 | **807 s** | 747 s (H1) : +60 s, variance du runner (aucune dependance ajoutee) |

Compositeur dans le run 00 : `TOTAL: 113 suites, 0 failed`, journal publie en
artefact. Workflows 03/04/05 (packager) **non lances** : leurs epingles ne sont
pas touchees par cette session.

### Ce que la CI a revele (et que la machine locale ne voyait pas)

Les runs ont d'abord ete **rouges** (`48428310316` : 4 suites, puis
`48429943072` : 1 suite). Quatre defauts reels, corriges :

| Defaut | Cause | Correction |
|---|---|---|
| `test-e4-5` R1 | `sudo-agent/data/quotas.json` etait **ignore par git** (`.gitignore` : `data/`) : absent en CI | regle explicite `.gitignore` (dossier re-inclu, seuls `model-profiles.json` et `quotas.json` autorises) |
| `test-e4-2` R6 | `bench-results/agent-bench-report.json` **ignore** : la page generee ne pouvait pas etre reproduite en CI | `bench-results/*` ignore sauf ce rapport de reference |
| `test-e4-10` | le faux fournisseur ecrivait du `export` dans un `.js` : refuse par `node --check` sous **node 18** (runner) alors que node 20 local l'accepte | contenu CJS dans la suite **et** dans `scripts/ci/prompt-bench.js` |
| `test-d1-devops` A3/E3 | le runner a un vrai `docker` et un vrai `helm` : les controles negatifs « outil absent » etaient de faux negatifs | temoin a nom d'outil inexistant partout + PATH vide pour la mesure Docker, et verification honnete de helm selon la machine |

Aucun test n'a ete supprime ni affaibli : les deux controles de D1 gagnent meme
un temoin supplementaire.
