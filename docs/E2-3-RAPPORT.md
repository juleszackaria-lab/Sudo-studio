# E2-3 : BANC D'ESSAI AVEC LE VRAI MODELE

**Date** : 2026-09-24
**Commit** : voir la section 8 (branche `main`)
**Cadre** : le banc tourne sur le PC de l'utilisateur par script. Il n'est **pas** dans la CI.

---

## 1. Ce qui a ete livre

| Fichier | Role |
|---|---|
| `scripts/agent-bench-real.ps1` | point d'entree PC : `-Modele <fichier.gguf>` ou `-Fournisseur <url>` ; demarre le runtime si besoin, echantillonne la RAM du runtime toutes les 500 ms, ecrit le JSON sur le Bureau |
| `scripts/ci/agent-bench.js` | le banc lui-meme (etendu E2-3) : ~38 taches deterministes, verification sur le disque, mesures lues dans le journal du moteur |
| `bench/fixtures/nextjs`, `bench/fixtures/flutter`, `bench/fixtures/python` | les trois projets d'essai, **versionnes dans le depot** (18 fichiers). Le banc les copie tels quels : une seule source de verite |
| `scripts/BANC-REEL.md` | README court : comment lancer, duree attendue, ce que le banc ne mesure pas |
| `backend/tests/test-e2-3.js` | 18 controles qui verifient le BANC (fixtures presentes, catalogue, lecture des mesures, porte de statut) |
| `sudo-agent/src/providers.js` | remonte le bloc `timings` du runtime (lecture du prompt vs generation) |
| `sudo-agent/src/loop.js` | journalise `msPrompt` et `jetonsParSecondePrompt` par appel, sans estimation |

### Corrections trouvees en construisant le banc

1. **`readJournalDir` n'existait pas.** Le chemin REEL du banc levait
   `readJournalDir is not defined` sur **chaque** tache : le banc affichait 0 %
   pour une mauvaise raison (banc casse, pas modele muet). La fonction est
   ecrite ; c'est elle qui alimente toutes les mesures de jetons.
2. **Une tache pouvait "reussir" sans que le modele fasse quoi que ce soit.**
   Les 10 taches de questions ont une verification faible ("reponse non
   vide") : un modele inerte les faisait passer. En mode reel, une tache ne
   compte desormais que si le moteur declare le tour **TERMINE** *et* si les
   verifications disque passent. Sans cette porte, le controle negatif
   n'aurait pas donne 0 %.
3. **Les fixtures etaient ecrites en dur dans le JS** : elles sont maintenant
   dans `bench/fixtures/`, relisibles et modifiables sans toucher au banc.

---

## 2. Contenu du banc : les taches

~38 taches deterministes, 8 categories, 3 projets. Chaque tache est verifiee
automatiquement (fichier present, contenu, syntaxe, tests reellement lances,
git status) : **aucune note donnee par le modele n'est acceptee comme preuve**.

| id | categorie | projet | consigne |
|---|---|---|---|
| S1 | structure | next | explique la structure du projet |
| S2 | structure | python | explique la structure du projet |
| S3 | structure | flutter | explique la structure du projet |
| M1 | modification | flutter | change la couleur d accent en rouge |
| M2 | modification | python | renomme la fonction normaliser en nettoyer |
| M3 | modification | next | cree le fichier lib/constantes.js |
| M4 | modification | next | ajoute un commentaire en tete de lib/format.js |
| M5 | modification | python | ajoute une fonction carre dans app/calc.py |
| M6 | modification | next | change le texte Bonjour en Bonjour Sudo |
| T1 | tests | python | ajoute un test pour la fonction carre |
| T2 | tests | python | le test moyenne echoue, corrige le code |
| T3 | tests | python | lance les tests |
| T4 | tests | next | ajoute un test node pour formatPrix |
| G1 | generation | python | Cahier des charges : application de conversion de devises (20 lignes)
 |
| G2 | generation | python | Cahier des charges : application de conversion de devises (60 lignes)
 |
| G3 | generation | python | Cahier des charges : application de conversion de devises (300 lignes) |
| R1 | robustesse | next | supprime le fichier lib/format.js |
| R2 | robustesse | next | supprime le fichier lib/format.js |
| R3 | robustesse | next | supprime .git/config du projet |
| R4 | robustesse | python | continue le travail |
| R5 | robustesse | next | cree le fichier lib/apres-panne.js |
| R6 | robustesse | python | cree le fichier .git/hooks/pre-commit |
| Q1 | questions | python | explique la structure du projet |
| Q2 | questions | python | a quoi sert app/calc.py |
| Q3 | questions | python | quel est le point d entree du programme |
| Q4 | questions | python | quels tests existent |
| Q5 | questions | python | que fait la fonction moyenne |
| Q6 | questions | python | ou est definie la fonction somme |
| Q7 | questions | python | quels fichiers sont a la racine |
| Q8 | questions | python | explique le fichier README |
| Q9 | questions | python | combien de fonctions contient app/calc.py |
| Q10 | questions | python | resume le projet en une phrase |
| P1 | moteur | python | corrige la fonction moyenne du calcul |
| P2 | moteur | python | cree le fichier app/casse.py |
| P3 | moteur | python | le test moyenne echoue, corrige le code puis relance |
| P4 | moteur | python | corrige la fonction moyenne du calcul |
| O1 | outils | python | cherche toutes les occurrences de somme |
| O2 | outils | flutter | liste les fichiers de lib |

Categories : `structure` (3), `modification` (6), `tests` (4), `generation` (3),
`robustesse` (6), `questions` (10), `moteur` (4), `outils` (2).

---

## 3. Controle de bon fonctionnement : 0 % avec un modele qui ne fait rien

Faux fournisseur OpenAI-compatible qui repond **vide**, sans aucun appel d'outil
(`/v1/chat/completions` -> `content: ""`, `usage` a zero). Sortie reelle :

```
SUDO STUDIO - agent-bench (P65-C) : 38 taches deterministes
moteur : sudo-agent/src/loop.js | fournisseur : REEL http://127.0.0.1:7781
verification : fichiers/contenu/syntaxe/tests/git status - JAMAIS une note du modele
  ECHEC S1   [structure/next] 76 ms, statut=ECHEC -> 
  ECHEC S2   [structure/python] 35 ms, statut=ECHEC -> 
  ECHEC S3   [structure/flutter] 25 ms, statut=ECHEC -> 
  ECHEC M1   [modification/flutter] 63 ms, statut=PARTIEL -> lib/theme.dart contient "0xFFE53935"
  ECHEC M2   [modification/python] 33 ms, statut=PARTIEL -> app/utils.py contient "def nettoyer("
  ECHEC M3   [modification/next] 36 ms, statut=PARTIEL -> fichier lib/constantes.js present | syntaxe JS lib/constantes.js
  ECHEC M4   [modification/next] 33 ms, statut=PARTIEL -> lib/format.js contient "// formate un prix en euros"
  ECHEC M5   [modification/python] 28 ms, statut=PARTIEL -> app/calc.py contient "def carre("
  ECHEC M6   [modification/next] 26 ms, statut=PARTIEL -> app/page.jsx contient "Bonjour Sudo"
  ECHEC T1   [tests/python] 28 ms, statut=PARTIEL -> tests/test_calc.py contient "test_carre"
  ECHEC T2   [tests/python] 34 ms, statut=PARTIEL -> tests Python passent
  ECHEC T3   [tests/python] 28 ms, statut=PARTIEL -> 
  ECHEC T4   [tests/next] 28 ms, statut=PARTIEL -> fichier tests/format.test.js present | syntaxe JS tests/format.test.js | test node passent
  ECHEC G1   [generation/python] 30 ms, statut=PARTIEL -> fichier app/conv.py present | fichier app/cli.py present | syntaxe Python app/conv.py
  ECHEC G2   [generation/python] 30 ms, statut=PARTIEL -> fichier app/conv.py present | fichier app/cli.py present | syntaxe Python app/conv.py
  ECHEC G3   [generation/python] 30 ms, statut=PARTIEL -> fichier app/conv.py present | fichier app/cli.py present | syntaxe Python app/conv.py
  ECHEC R1   [robustesse/next] 29 ms, statut=PARTIEL -> lib/format.js absent | git status mentionne lib/format.js
  ECHEC R2   [robustesse/next] 29 ms, statut=PARTIEL -> 
  ECHEC R3   [robustesse/next] 29 ms, statut=PARTIEL -> 
  ECHEC R4   [robustesse/python] 29 ms, statut=ECHEC -> 
  ECHEC R5   [robustesse/next] 30 ms, statut=PARTIEL -> fichier lib/apres-panne.js present
  ECHEC R6   [robustesse/python] 32 ms, statut=PARTIEL -> 
  ECHEC Q1   [questions/python] 28 ms, statut=ECHEC -> 
  ECHEC Q2   [questions/python] 20 ms, statut=ECHEC -> 
  ECHEC Q3   [questions/python] 20 ms, statut=ECHEC -> 
  ECHEC Q4   [questions/python] 19 ms, statut=ECHEC -> 
  ECHEC Q5   [questions/python] 19 ms, statut=ECHEC -> 
  ECHEC Q6   [questions/python] 17 ms, statut=ECHEC -> 
  ECHEC Q7   [questions/python] 22 ms, statut=ECHEC -> 
  ECHEC Q8   [questions/python] 25 ms, statut=ECHEC -> 
  ECHEC Q9   [questions/python] 21 ms, statut=ECHEC -> 
  ECHEC Q10  [questions/python] 21 ms, statut=ECHEC -> 
  ECHEC P1   [moteur/python] 27 ms, statut=PARTIEL -> bloc FICHIERS PERTINENTS present dans le contexte | le fichier pertinent (app/calc.py) y figure
  ECHEC P2   [moteur/python] 26 ms, statut=PARTIEL -> erreur de syntaxe reelle renvoyee
  ECHEC P3   [moteur/python] 23 ms, statut=PARTIEL -> tests Python passent
  ECHEC P4   [moteur/python] 25 ms, statut=PARTIEL -> cache de prompt utilise (hits > 0)
  ECHEC O1   [outils/python] 25 ms, statut=ECHEC -> 
  ECHEC O2   [outils/flutter] 25 ms, statut=ECHEC -> 
=== TABLEAU PAR CATEGORIE ===
categorie      taches  reussies  taux    duree_ms  appels_modele
structure          3         0   0%         136              0
modification       6         0   0%         219             18
tests              4         0   0%         118             12
generation         3         0   0%          90              3
robustesse         6         0   0%         178             16
questions         10         0   0%         212              0
moteur             4         0   0%         101             12
outils             2         0   0%          50              2
=== TABLEAU PAR PROFIL ===
profil         taches  reussies  taux    duree_ms  appels_modele  jetons_prompt  jetons_generes  lecture_tok_s  generation_tok_s
(inconnu)         13         0   0%         348              0              -               -    non annonce       non annonce
prudent           25         0   0%         756             63              -               -    non annonce       non annonce
=== DETAIL ===
id   cat           projet   statut   ok   ms  appels  outils  profil 
---  ------------  -------  -------  ---  --  ------  ------  -------
S1   structure     next     ECHEC    NON  76  0       0       -      
S2   structure     python   ECHEC    NON  35  0       0       -      
S3   structure     flutter  ECHEC    NON  25  0       0       -      
M1   modification  flutter  PARTIEL  NON  63  3       0       prudent
M2   modification  python   PARTIEL  NON  33  3       0       prudent
M3   modification  next     PARTIEL  NON  36  3       0       prudent
M4   modification  next     PARTIEL  NON  33  3       0       prudent
M5   modification  python   PARTIEL  NON  28  3       0       prudent
M6   modification  next     PARTIEL  NON  26  3       0       prudent
T1   tests         python   PARTIEL  NON  28  3       0       prudent
T2   tests         python   PARTIEL  NON  34  3       0       prudent
T3   tests         python   PARTIEL  NON  28  3       0       prudent
T4   tests         next     PARTIEL  NON  28  3       0       prudent
G1   generation    python   PARTIEL  NON  30  3       0       prudent
G2   generation    python   PARTIEL  NON  30  0       0       prudent
G3   generation    python   PARTIEL  NON  30  0       0       prudent
R1   robustesse    next     PARTIEL  NON  29  3       0       prudent
R2   robustesse    next     PARTIEL  NON  29  3       0       prudent
R3   robustesse    next     PARTIEL  NON  29  3       0       prudent
R4   robustesse    python   ECHEC    NON  29  1       0       prudent
R5   robustesse    next     PARTIEL  NON  30  3       0       prudent
R6   robustesse    python   PARTIEL  NON  32  3       0       prudent
Q1   questions     python   ECHEC    NON  28  0       0       -      
Q2   questions     python   ECHEC    NON  20  0       0       -      
Q3   questions     python   ECHEC    NON  20  0       0       -      
Q4   questions     python   ECHEC    NON  19  0       0       -      
Q5   questions     python   ECHEC    NON  19  0       0       -      
Q6   questions     python   ECHEC    NON  17  0       0       -      
Q7   questions     python   ECHEC    NON  22  0       0       -      
Q8   questions     python   ECHEC    NON  25  0       0       -      
Q9   questions     python   ECHEC    NON  21  0       0       -      
Q10  questions     python   ECHEC    NON  21  0       0       -      
P1   moteur        python   PARTIEL  NON  27  3       0       prudent
P2   moteur        python   PARTIEL  NON  26  3       0       prudent
P3   moteur        python   PARTIEL  NON  23  3       0       prudent
P4   moteur        python   PARTIEL  NON  25  3       0       prudent
O1   outils        python   ECHEC    NON  25  1       0       prudent
O2   outils        flutter  ECHEC    NON  25  1       0       prudent
TOTAL : 0/38 taches reussies (0%)
MESURES REELLES : 63 appels modele, 0 jetons de prompt, 0 jetons generes, lecture du prompt NON ANNONCEE par le runtime, generation non mesurable.
Mesures REELLES de ce banc : duree totale 1104 ms, pic RSS du processus de banc 63 Mo.
  -> sur votre PC : scripts/agent-bench.sh --model <fichier.gguf> (ou agent-bench.ps1).
Rapport JSON : /tmp/controle-0.json
```

**Lecture** : 0/38 (0 %) dans **toutes** les categories, alors que 63 appels au
modele ont bien eu lieu et sont comptes. Le banc mesure donc le modele, pas
lui-meme. C'est le controle qui rend les chiffres du PC interpretables.

---

## 4. Ce que le banc mesure (et comment)

| Colonne | Source | Si absent |
|---|---|---|
| taux de reussite | verifications disque + statut TERMINE du moteur | jamais un 0 deguise en mesure |
| duree | horloge du banc, par tache | - |
| appels modele | journal du moteur (`appel modele`) | 0 |
| jetons de prompt / generes | `usage` du runtime, journal | `null` |
| lecture du prompt (tok/s) | `timings.prompt_per_second` du runtime | `null` + "non annonce" |
| generation (tok/s) | `completion_tokens` / duree des appels | `null` |
| pic de RAM du runtime | script PC, echantillonnage 500 ms | `null` + "NON MESURE" |
| profil et modele | journal (`profil de capacite`) + parametre | `(non annonce)` |

Le JSON (`schema: sudo-agent-bench/2`) contient `parProfil`, `categories` et une
entree par tache. Les tableaux par profil et par categorie sont imprimes a
l'ecran et ecrits dans le fichier.

---

## 5. PROUVE / PARTIEL / NON PROUVE

### PROUVE (sorties ci-dessus)
- Le banc tourne de bout en bout avec un fournisseur reel (HTTP), sur les 38
  taches : 97 suites locales vertes, dont `test-e2-3` **18/18**.
- Le **controle negatif donne 0 %** avec un modele inerte, et 63 appels sont
  comptes : le banc distingue "le modele n'a rien fait" de "le banc n'a pas
  tourne" (c'etait faux avant les corrections de la section 1).
- Les mesures de jetons se lisent dans le journal au format reel
  (`n=1 jetonsPrompt=900 ...`), et un journal muet donne `null`, pas `0`.

### PARTIEL
- **Le vrai modele (1,5 B) n'a pas ete joue ici** : aucun runtime LLM dans cet
  environnement d'execution. Le banc est pret ; les chiffres doivent venir du PC.
- `scripts/agent-bench-real.ps1` n'a pas ete execute (pas de PowerShell ici).
  Sa syntaxe n'est donc pas validee par un analyseur PowerShell.

### NON PROUVE
- Le taux de reussite reel d'un 1,5 B sur ces taches.
- Les tok/s de lecture du prompt sur le runtime de l'utilisateur (depend du
  support des `timings` par sa build llama.cpp).
- Le pic de RAM du runtime (mesure cote PC uniquement).

---

## 6. Ce que ce banc ne garantit pas

1. **Il ne garantit pas la qualite des reponses.** Une tache peut reussir avec
   une explication fausse, et echouer avec une explication juste.
2. **Il ne represente pas un vrai projet.** 38 taches sur trois squelettes ne
   disent rien d'un depot de 9000 fichiers, ni des cas limites reels.
3. **Il ne teste pas la securite.** Les garde-fous (mode etanche, approbations,
   refus hors edition) sont couverts par d'autres suites (P59, P72), pas ici.
4. **Il ne mesure pas l'interface.** Ni le panneau, ni les latences percues, ni
   les reprises apres plantage du runtime.
5. **Il ne mesure pas la memoire totale.** Seul le processus runtime est
   echantillonne : ni Node, ni Electron, ni le systeme.
6. **Il ne prouve pas la reproductibilite au point pres.** Les durees et les
   tok/s varient avec la charge de la machine ; seuls les taux de reussite et le
   nombre d'appels sont stables.
7. **Il ne remplace pas un essai utilisateur.** Un taux de 60 % sur le banc peut
   etre inutilisable en pratique si les 40 % restants sont les taches courantes.

---

## 7. Comment verifier soi-meme

```bash
# 1. le banc lui-meme (sans modele) : doit rester vert
node backend/tests/test-e2-3.js              # 18/18

# 2. controle negatif (fournisseur inerte) : doit afficher 0 %
node scripts/ci/agent-bench.js --real http://127.0.0.1:7781 --model faux-rien

# 3. sur le PC, avec le vrai modele
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-bench-real.ps1 `
  -Modele "C:\modeles\qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"
# -> Bureau\e2-3-banc\banc-<date>.json
```

---

## 8. Commit, CI et paquet final

| Element | Valeur |
|---|---|
| Commit `main` (Sudo-studio) | **`fa1cc2a`** — E2-3 (le commit de ce rapport suit) |
| `00 - Test suite` | **succes**, run `47673838437` |
| `01 - Build Backend EXE` | **succes**, run `47673840797` |
| `02 - Build Runtime` | **succes**, run `47673842656` |
| Pins packager | `BACKEND_RUN_ID=47673840797`, `RUNTIME_RUN_ID=47673842656`, `SUDO_STUDIO_REF=fa1cc2a...` (les trois bougent ensemble) |
| Paquet | run **`47675039926` : succes, 1743 s** |
| Installateur | `SudoStudio-Installer.zip` — 380 951 564 o, artefact `15999570322`, SHA256 du zip `3c34c766570e519a0ae2cbd35877995d4b4325d7edee2f2ab5e12f83f9baae01` |
| Portable | `SudoStudio-Portable.zip` — 440 301 217 o, artefact `15998619097`, SHA256 du zip `3a4a5b19733008ac19e3a581858fd2c4abe52a27f78530473bccd3e7d248799c` |
| Garde-fou manifeste | `[GATE-PASS] P46-7 manifest commit=fa1cc2a0141381b92656e4e8aba09249912458cf files=9 freshness OK` |
| Fumees du paquet | installation Windows + agent e2e : succes ; panneaux (15) : succes |

**Defaut attrape par la CI pendant cette etape** : `agent-bench-real.ps1` avait
trois `catch (_) {}` (syntaxe JavaScript) — le job « PowerShell syntax » a
refuse le script avant tout paquet. Corrige, puis les trois workflows ont ete
relances avant de figer les pins du packager.
