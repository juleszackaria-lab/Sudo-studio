# scripts/ - quel script sert a quoi

Une page. Si un script n'est pas ici, il est dans `scripts/archive/` (phases
anterieures a P70, plus appeles par rien) ou c'est un oubli : dis-le.

Regle : **un script archive ne casse rien** ; un script vivant est cite par un
workflow, un test, `package.json` ou un document d'exploitation.

## Recette et verification du produit (Windows / PC)

| Script | Ce qu'il fait | Appele par |
|---|---|---|
| `agent-final.ps1` | Recette finale sur le paquet INSTALLE (16 phrases, gros prompt, MCP+skill, plantage/reprise) ; ecrit `SUDO-RECETTE-FINALE-<date>.txt` sur le Bureau | a la main (E3-3) |
| `agent-e1.ps1` | Recette E3-1 (phrases du moteur sur une copie de projet) | a la main |
| `agent-e2e.ps1` | Recette de bout en bout de l'agent (modele reel) | a la main |
| `pc-verify.ps1` | Primitives de la sandbox L1 (Job Object, jeton restreint, watchdog) | a la main, rapporte dans SECURITY.md |
| `verify-sale-ready.ps1` | Controles « pret a vendre » (V1..Vn) | a la main |
| `collect-and-verify-p74.ps1` | Collecte et verification P74 (auth, panneaux) | a la main |
| `keygen-advisory.ps1` | Paire de cles des avis signes + signature/verification d'un `advisories.json` (**sur le PC du mainteneur uniquement**) | a la main (H1-D) |
| `customize-vscodium.ps1` | Personnalisation du binaire editeur (icone, marque) | packager (copie) |
| `devops-recette.ps1` | **D1** : recette DevOps sur un vrai Docker Desktop (build mesure, run, sante, logs, compose up/down, arret, suppression, historique, audit, refus) ; ecrit `scripts/devops-recette-resultat.txt` (PASS/FAIL) | a la main, sur le PC Windows |

## Bancs et mesures

| Script | Ce qu'il fait |
|---|---|
| `bench-agent.ps1` | Banc de l'agent sur le PC (modeles reels) |
| `bench-pc.ps1` | Mesures de la machine (RAM, CPU) pour le profil de modele |
| `agent-bench.ps1` / `agent-bench.sh` | Lancement du banc `scripts/ci/agent-bench.js` |
| `agent-p72.ps1`, `agent-p73.ps1` | Recettes des phases P72 / P73 |
| `security-scan.js` | Recherche de secrets dans le code et l'historique |

## Analyse du moteur (E4-11)

| Script | Ce qu'il fait | Appele par |
|---|---|---|
| `ci/loop-requires.js` | Liste chaque `require` de `sudo-agent/src/loop.js` avec son nombre de references : `appele` ou `JAMAIS APPELE` (mort prouve -> sortie 1) ; `--sortie` ecrit `docs/E4-11-REQUIRES.md` | a la main / `backend/tests/test-e4-11.js` |

## Journal d'audit (E4-9)

| Script | Ce qu'il fait | Appele par |
|---|---|---|
| `audit-export.js` | Exporte le journal d'audit en texte lisible et chaine SHA-256 (qui a approuve quoi, quand, diff, verdict) ; `--verify` detecte une entree modifiee ou supprimee | a la main / `backend/tests/test-e4-9.js` |

## scripts/ci/ - ce que la CI appelle

| Script | Role |
|---|---|
| `build-manifest.ps1` | Ecrit `build-manifest.json` (SHA des composants, version lue dans `version.json`) |
| `check-runtime-fresh.ps1` | Refuse un `runtime.exe` plus vieux que le dernier changement de `backend/runtime` |
| `check-exe-icon.ps1` | Verifie l'icone embarquee dans l'exe |
| `agent-bench.js` | Banc de l'agent en CI (faux fournisseur) |
| `panel-render-test.js`, `test-p56-panel.js`, `test-p57-extensions.js`, `scenario-p5*.js` | Rendus et scenarios de panneaux |
| `sync-editions.js` | **H1-E** : ecrit/verifie `backend/editions.json` et `sudo-ai-extension/src/editions.json` depuis `editions.json` |
| `sync-version.js` | **H1-E** : ecrit/verifie la version dans `installer.iss`, `start.bat`, `src/productVersion.js` depuis `version.json` |
| `check-deps-blacklist.js` | **H1-A** : echoue si une dependance cloud/analyse revient en production |
| `build-models-manifest.js`, `gen-model-catalog.js` | Catalogues de modeles |
| `linux-e2e-test.js`, `p47-installed-launch-test.js`, `p63-*`, `p65-repro-t1.js`, `p67-real-model-bench.js`, `p68-*`, `repro-l3.js` | Reproductions et bancs de phases passees, toujours utilises ponctuellement |
| `fixtures/mcp-render-server.js` | Serveur MCP d'exemple utilise par trois tests |

## scripts/verify/ et scripts/smoke/

`verify/` : `run-matrix.js` + `matrix.json` (lignes de preuve P36/smoke/manifeste)
et les tests unitaires associes (`test-*.js`). `smoke/` : fumee locale.

## scripts/e1, e2, e3/

Les modules des etapes E1/E2/E3 : `agent-e3-2-distant.js`, `e3/e3-final.js`
(moteur de la recette finale), `e3/faux-fournisseur.js` (faux runtime OpenAI
local, `--port --nctx --delai`). Ce sont des outils de RECETTE, pas du produit.

## scripts/archive/

Scripts de phases anterieures a P70 que plus rien n'appelle (verifie par
recherche du nom dans les workflows, tests, `package.json`, scripts) :

| Script | Phase |
|---|---|
| `bisect-p55-toolchoice.js` | P55 |
| `replay-p55-incident.js` | P55 |
| `diagnostic-veille-ram.ps1` | surveillance de veille (P62) |
| `p66-verify-installed.ps1` | P66 |

Ils restent dans l'historique et restent lisibles. Les deplacer ne les a pas
modifies : seuls les chemins cites dans d'anciens rapports (`docs/P6x-*`,
`docs/p64/inventaire-reseau.json`) designent maintenant `scripts/archive/`.
