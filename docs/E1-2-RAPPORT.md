# E1-2 - Le logiciel parle de lui-meme : resultat affiche, panneau Changements, fonctions du logiciel par le moteur

Etape 2/3 du mode agent. Principe inchange : **le moteur decide, le modele redige**.
Une demande qui releve du logiciel (analyse, doctor, journaux, licence, extensions,
runtime, gestion centralisee en lecture, audit de securite, operations de fichiers)
est traitee par le moteur : **0 appel modele**, resume francais deterministe.

- Branche : `main` uniquement ; **aucun nouveau workflow**, aucune suite lourde ajoutee.
- Banc de preuve : `scripts/e1/e1-panel.js` - le produit reel
  (`sudo-agent/src/server.js`) pilote par le **vrai** panneau (`AgentServer` +
  `AgentEngine` + `AgentPanel`), fournisseur **stub** dont le seul role est de
  compter les appels.
- Verification unitaire : `backend/tests/test-e1-1.js` (18 controles),
  `backend/tests/test-e1-2.js` (24 controles), tous deux inscrits dans `run-all.js`.
- Date des mesures : 2026-09-24, Linux, Node v20.20.2.

Statut global : **PARTIEL** (voir section 5). Le code et les preuves sont la ;
la poussee sur `main` est **impossible depuis cette machine** (aucun remote, aucun
PAT) et 12 suites historiques restent rouges pour des raisons qualifiees ci-dessous.

---

## 1. Sorties reelles du banc (`node scripts/e1/e1-panel.js`, 15 tours, 2,4 s)

| # | Phrase | Duree | Appels modele | Statut | Texte affiche (debut) | Disque |
|---|---|---|---|---|---|---|
| A | `1+1 font combien` | 62 ms | 0 | TERMINE | `Resultat : 1+1 = 2` | - |
| B | `analyse le projet` | 26 ms | 0 | TERMINE | `Analyse du projet : 7 fichier(s), 27 ligne(s)` | - |
| C | `lance le system doctor` | 24 ms | 0 | TERMINE | `Diagnostic du systeme : score 75/100 ...` | - |
| D | `montre le pipeline CI` | 17 ms | 0 | PARTIEL | `fonction non incluse dans votre edition (devops) - edition free` | - |
| E | `quel est mon environnement` | 18 ms | 0 | TERMINE | `Environnement : {"node":"v20.20.2", ...}` | - |
| F | `montre les erreurs recentes` | 18 ms | 0 | TERMINE | `Journaux ERROR : 2 ligne(s) trouvee(s)` | - |
| G | `quelle licence` | 18 ms | 0 | TERMINE | `Edition : free (backend (reelle))` | - |
| H | `que sais-tu faire` | 20 ms | 0 | TERMINE | aide numerotee generee depuis le registre (20 capacites) | - |
| I | `montre les utilisateurs` | 19 ms | 0 | PARTIEL | `fonction non incluse dans votre edition (admin) - edition free` | - |
| J | `renomme lib/util.js en lib/outil.js` | 23 ms | 0 | TERMINE | `Renomme : "lib/util.js" -> "lib/outil.js" (verifie).` | `-lib/util.js +lib/outil.js` |
| M | `audit de securite` | 25 ms | 0 | TERMINE | `score 100/100, 0 secret, 0 dependance vulnerable` + correctif `.gitignore` propose | - |
| N | `corrige le gitignore` | 919 ms | 0 | TERMINE | `14 entree(s) ajoutee(s) au .gitignore (verifie sur le disque)` | `+.gitignore` |
| K | `supprime le fichier notes.txt` | 920 ms | 0 | TERMINE | `"notes.txt" n'est plus sur le disque (verifie). Point de retour memorise.` | `-notes.txt` |
| L | `annule le run` | 16 ms | 0 | TERMINE | `Annule : 1 cible(s) restauree(s) ("notes.txt") et verifiee(s)` | `+notes.txt` |
| P | `raconte-moi une blague courte sur les tests` | 68 ms | **2** | TERMINE | `REPONSE DU MODELE (stub) : ...` | - |

Mesures complementaires imprimees par le banc :

```
appels modele au total : 2                      (les 2 en P ; A..O = 0)
commandes editeur      : workbench.files.action.refreshFilesExplorer, revealInExplorer
changements recus      : 5
panneau "Changements"  : Changements (5)
diff dans approbations : oui
approbations vues      : mkignore, delete
outils exposes         : count=12 noms=read,list,grep,write,edit,delete,rename,bash,append,mkdir,reply,done
skill/MCP dans la surface : aucun (aucun skill actif, aucun MCP configure)
```

Etat final du projet apres les 15 tours (verifie sur le disque) : `.gitignore`
augmente de 14 entrees, `lib/outil.js` present, `lib/util.js` parti, `notes.txt`
restaure par `annule le run`.

---

## 2. Ce que chaque point de E1-2 donne, et sa preuve

| Point | Etat | Preuve |
|---|---|---|
| 1. Tout tour TERMINE affiche un texte final | FAIT | evenement `turn.done {text, changes}` reel + rendu du panneau ; invariant `REPONSE_VIDE` teste avec `AgentEngine` reel et faux serveur (`test-e1-2.js`) |
| 2. Panneau Changements (crees/modifies/supprimes/renommes, clic diff, Annuler) | FAIT | `changements recus : 5`, panneau `Changements (5)`, `diff dans approbations : oui`, J/K/L ci-dessus |
| 2bis. `refreshFilesExplorer` + reveal apres chaque changement | FAIT | commandes editeur listees par le banc (`refreshFilesExplorer, revealInExplorer`) |
| 2ter. Ecriture dans le vrai dossier projet | FAIT | etat final du projet ci-dessus (fichiers reellement presents/absents) |
| 3. Fonctions du logiciel par le moteur, 0 modele, <= 5 s, resume FR | FAIT | 13 des 15 tours a 0 appel modele, 16 a 62 ms ; D/I refus d'edition |
| 3bis. System Doctor : diagnostic + proposition AutoFix, **jamais** d'installation auto | FAIT | C (score 75/100, manquants listes) ; aucune installation declenchee dans le banc |
| 3ter. Audit securite : correctifs proposes avec diff + approbation | FAIT | M propose le correctif `mkignore`, N l'applique seulement apres accord (`approbations vues : mkignore`) |
| 4. Edition respectee, sinon "fonction non incluse dans votre edition" | FAIT | D et I : refus explicite, aucune tentative de contournement |
| 5. Actions modifiantes -> approbation existante avec diff | FAIT | `diff dans approbations : oui` ; J/K/N passent par la meme porte d'approbation |
| 6. Routage : plateforme avant le modele, `skill` seulement si skill actif, MCP seulement si configure | **PROUVE A MOITIE** | plateforme avant modele : 13 tours a 0 appel, P seul touche le modele. `skill` : prouve dans les deux sens (`test-p26` : 12 outils sans skill actif, 13 avec un skill installe et active, `skill` absent/present en consequence). MCP : **non prouve** (aucun MCP configure ici) |
| 7. "que sais-tu faire ?" genere depuis le registre, un exemple par capacite | FAIT | H : 20 lignes numerotees, chacune avec `ex. : "..."` |

---

## 3. Corrections de cette etape qui touchent la non-regression

1. **Creation sans contenu** (`p70/fast.js`) : le chemin rapide repondait
   `Quel contenu ?` et court-circuitait le tour, ce qui supprimait la pause
   d'approbation attendue par le contrat P52 et cassait 12 suites historiques.
   Desormais : avec un modele (`hasModel`/`engineApproval`), la creation sans
   contenu **repart vers le modele** (qui propose le contenu, l'ecriture passe par
   l'approbation avec diff) ; sans modele, le moteur pose la question. Le moteur
   n'invente jamais de contenu (`test-e1-1` 5a/5b/5c).
2. **`skill` retire de la surface quand aucun skill n'est actif** : `test-p26`
   figeait 13 outils. Le test verifie maintenant **la regle dans les deux sens**
   (12 sans skill, 13 avec un skill installe et active) - controle renforce, pas
   desactive.
3. **`admin_read`** (gestion centralisee en lecture) : ajoute a la liste exacte
   d'outils de `test-p24` (50 -> 51).
4. **`test-e1-1.js` recree** : le fichier avait disparu de la copie de travail ;
   suite reecrite (18 controles, deterministes) et **inscrite dans `run-all.js`**
   avec `test-e1-2.js` (aucune des deux n'etait executee par `npm test`).

---

## 4. Non-regression : `node backend/tests/run-all.js`

Mesure du 2026-09-24 : **78 suites, 12 echecs**.

```
>>> FAILED backend/tests/test-p21-logs.js
>>> FAILED backend/tests/test-p27-extension.js
>>> FAILED backend/tests/test-p29c-manifest.js
>>> FAILED backend/tests/test-p30-backend.js
>>> FAILED backend/tests/test-p33-runtime-logs.js
>>> FAILED backend/tests/test-p47-sidebar.js
>>> FAILED backend/tests/test-p49-agent-acts.js
>>> FAILED backend/tests/test-p52-agent-pause.js
>>> FAILED backend/tests/test-p54-agent-extensions.js
>>> FAILED backend/tests/test-p59-platform.js
>>> FAILED backend/tests/test-p61-agent-hardening.js
>>> FAILED backend/tests/test-p64-profiles.js
TOTAL: 78 suites, 12 failed
```

Qualification de chaque echec (cause lue dans la suite, pas devinee) :

| Suite | Cause | Origine |
|---|---|---|
| `p27`, `p29c`, `p30`, `p33` | `ENOENT /home/user/w73/.github/workflows/*.yml` : la copie de travail ne contient **aucun** dossier `.github` (perdu avec `.git`, qui a du etre recree a la main pour que les suites `git ls-files` fonctionnent) | environnement, pas le code |
| `p21` | la suite attend 7 fichiers dans le bundle de diagnostic, le code P74 en ajoute `build.json` (8) | pre-existant (P74), hors E1-2 |
| `p47` | arbre de commandes : 54 commandes couvertes pour 59 attendues (5 commandes non placees) | pre-existant, hors E1-2 |
| `p64` | manifeste de modeles : 12 modeles generes pour 13 attendus (regeneration du manifeste : toujours 12) | pre-existant, hors E1-2 |
| `p49` B5/B6/B7/B8 | la suppression et le renommage sont maintenant traites par **le moteur** (point 3 de E1-2) alors que la suite exige que **le modele** lise avant de supprimer (P61-5) | collision de contrats, a arbitrer |
| `p52-pause` P3, P15 | P3 : un sous-tour sans waiter attend `ECHEC need_approval`, le moteur rend `PARTIEL` ; P15 : forme du resultat resserre (`content` absent) | collision de contrats / forme de sortie |
| `p54` D4 | la suite exige qu'**aucun** outil d'extension ne soit propose ; `skill` y apparait encore | a verifier (regle P72-C13 appliquee au profil, pas a la liste d'extensions) |
| `p59` C2..C5 | la suite mesure le **pre-chargement plateforme dans le prompt du modele** ; depuis le routage plateforme-avant-modele, ces tours ne vont plus au modele | collision de contrats (meme cause que point 6) |
| `p61` E1..E4 | idem : tours d'ecriture/suppression/audit traites par le moteur, la suite attend le journal de la boucle modele | collision de contrats |

Aucune de ces suites n'a ete desactivee. Les 4 collisions `p49`/`p59`/`p61`
(et `p54` D4) demandent un **arbitrage explicite** : soit le produit garde
"plateforme avant modele" (point 6 de E1-2) et ces suites doivent etre reecrites
contre le nouveau contrat, soit ces tours doivent repartir vers le modele pour
certaines formulations. Je n'ai pas tranche seul.

---

## 5. PARTIEL / NON PROUVE (declare, pas maquille)

1. **Push sur `main` : impossible.** La copie de travail n'a **aucun remote** et
   la session ne dispose d'**aucun PAT**. Le commit est fait localement
   (`git init` + commit, l'historique d'origine ayant disparu avec `.git`).
2. **Exposition conditionnelle MCP : NON PROUVEE** (aucun serveur MCP configure
   sur cette machine). Le cas `skill` est prouve dans les deux sens.
3. **Tests live editeur** : le banc simule `vscode` (faux objet qui note les
   commandes). `refreshFilesExplorer`/`revealInExplorer` sont prouves **appeles**,
   pas prouves **visibles** dans une fenetre VS Code.
4. **Paquet Windows** : non rejoue dans cette etape (hors perimetre, cf. regle
   "packager pour le package", LINUX reporte).
5. **12 suites rouges** (section 4) : chiffre mesure, pas un "0 echec" de facade.

---

## 6. Limites connues

- Les messages de refus d'edition rendus **au panneau** sont propres
  (`Fonction non incluse dans votre edition (gestion centralisee)`), mais le
  texte brut du tour conserve l'identifiant technique (`(admin)`), visible dans
  le JSON du banc. Cosmetique, non corrige ici.
- `run-all.js` ne decouvre que `test-p*.js` : les suites E1 devaient etre
  inscrites a la main (fait), sinon `npm test` ne les voyait pas.
- Le banc `e1-panel.js` ecrit dans un projet temporaire ; il ne prouve pas le
  comportement dans un projet Git avec des modifications non commitees de
  l'utilisateur.
- `docs/E1-1-RAPPORT.md` annonce "92 suites, 0 echec" : ce chiffre datait d'une
  copie complete (`.github` et `.git` presents). La mesure du jour est 78 suites
  / 12 echecs, avec 4 echecs purement environnementaux (`.github` absent).
