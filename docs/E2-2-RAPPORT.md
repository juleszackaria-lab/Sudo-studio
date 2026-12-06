# E2-2 — MODE AGENT, ÉTAPE 2 (2/3) : MODÈLE GUIDÉ, AIDE AU MODÈLE, BOUCLE DE VÉRIFICATION

**Date** : 2026-09-24
**Branche** : `main` (commit local, voir §9)
**Périmètre** : le modèle ne produit plus de JSON d'outil pour les profils `petit` et `standard` ;
le moteur pose des questions étroites, applique lui-même, vérifie, et rend un rapport honnête.

---

## 1. Ce qui a été livré

| Fichier | Rôle | Lignes |
|---|---|---|
| `sudo-agent/src/guided.js` | **protocole guidé** : question à choix numérotés (`askChoice`/`parseChoice`), champ (`askField`/`parseField`), blocs texte (`consigneBloc`/`promptGuided`/`parseBlocs`), réparation du format historique `FICHIER:`, refus explicite `AUCUN BLOC`, chemins sains, 8 blocs / 512 Ko maximum | 330 |
| `sudo-agent/src/editReliable.js` | **édition fiable** : `localiser` (exact unique / ambigu / approche par lignes / introuvable), `remplacer`, `diffMarque`, `controlerSyntaxe` (json, js via `node --check`, ts, py via `ast.parse`, yaml, html, css, dart ; format inconnu = aucun contrôle annoncé), `appliquerBloc`/`appliquerBlocs` (écriture atomique, relecture, approbation obligatoire si correspondance approchée, **retour arrière** si la vérification échoue) | 400 |
| `sudo-agent/src/verifyLoop.js` | **boucle de vérification** : `detecterCommandes` (npm test/build/lint, flutter analyze, pytest, cargo check, go build), `verifier` (spawnSync sans shell, délai 120 s, outil absent ≠ échec), `tronquer` (40 dernières lignes / 2000 c.), `boucle` (**2 cycles maximum**), verdicts `fait` / `partiel` / `non_fait` / `non_verifiable` | 300 |
| `sudo-agent/src/aide.js` | **aide au modèle** : `schemasCourts` (avec **mesure avant/après**), `prefixeStable` (ordre fixe système/carte/exemples/consigne, empreinte sha256 12 c.), `indexLexical`/`rechercher`, `carteProjet`, `exemples`, `temperature`, `choixNumerotes` | 290 |
| `sudo-agent/src/guidedTurn.js` | **orchestration d'un tour guidé** : carte + recherche locale + préfixe → un appel → blocs → application fiable → vérification → **un seul** tour de réparation → rapport + mesures | 190 |
| `backend/tests/test-e2-2.js` | 49 contrôles, aucun réseau sortant, aucun modèle réel | 400 |
| `scripts/e2/e2-2-demo-vrai-modele.ps1` | démonstration **sur le PC** avec le vrai modèle (3 tâches, mesures, rapport `E2-2-MESURES.md`) | 120 |

### Branchement dans le moteur existant

1. `sudo-agent/src/loop.js` — le **format de secours** (« FICHIER: chemin ») qui rendait
   `files=0 chars=13` **est remplacé** : le texte de secours passe désormais par
   `guided.parseBlocs`. Les blocs `FICHIER` suivent le chemin d'outil normal (approbation,
   journal, vérification) ; les blocs `EDITION` (`ANCIEN`/`NOUVEAU`) sont appliqués par
   `editReliable` (remplacement exact vérifié, contrôle de syntaxe, retour arrière).
   Le journal dit maintenant **pourquoi** il n'y a rien : `format`, `fichiers`, `editions`,
   `refuses`, `raison`, `bavardage`.
2. `sudo-agent/src/server.js` — nouvelle route `POST /guided`
   (`{ task, root, mode, approve, maxCycles, profilId }`), qui rend le rapport **et les mesures**
   (jetons estimés du prompt, empreinte du préfixe, durée du 1er et du 2e tour, verdict de
   vérification). C'est elle qu'utilise le script PC.
3. `recovery.js` reste exporté et compatible : ses blocs historiques sont toujours acceptés
   (contrôle 1m).
4. `backend/tests/run-all.js` — `test-e2-2.js` enregistré.

---

## 2. PROUVÉ (sorties réelles)

### 2.1 Suite E2-2 : 49/49

```
$ node backend/tests/test-e2-2.js
   schemas : avant 4111 car / 1028 tokens estimes ; apres 1172 car / 293 tokens estimes (gain 71%)
   schemas reels du produit (12 outils) : avant 3874 car / 969 tokens estimes ; apres 1162 car / 291 tokens estimes (gain 70%)
   carte du projet (146 car / 37 tokens estimes) :
     projet : e2-2-npm-...
     fichiers indexes : 5
     dossiers : src/3 (racine)/1 docs/1
     types : .js:2 .json:1 .css:1 .md:1
     entrees connues : package.json
   tour guide : {"prompt":{"caracteres":1005,"tokensEstimes":252},"prefixe":"d0016fe703ea",
                 "dureePremierTourMs":30,"dureeSecondTourMs":0,"temperature":0.1}
   reparation : duree 1er tour 30 ms, duree 2e tour 31 ms, cycles=2
E2-2 : 49 checks passed, 0 failed
```

Contrôles les plus importants (extraits) :

```
ok - 1n une reponse sans bloc est refusee AVEC sa raison (regression files=0 chars=13)
ok - 1o le bavardage est reconnu comme tel
ok - 1l le format historique "FICHIER:" est REPARE (plus de files=0)
ok - 1f un numero hors bornes ne choisit RIEN (aucun defaut silencieux)
ok - 2c deux occurrences = AMBIGU, rien n est ecrit
ok - 2d correspondance approchee -> approbation exigee, RIEN d ecrit
ok - 2f JSON invalide -> ECHEC DE SYNTAXE, fichier inchange (retour arriere)
ok - 2h erreur de syntaxe JS attrapee par node --check
ok - 2i chemin hors projet refuse
ok - 3b la verification est REELLEMENT executee et passe
ok - 3c un echec reel est remonte, tronque, avec l erreur du projet
ok - 3e une reparation suivie d une reussite donne "fait" en 2 cycles
ok - 3f projet sans commande -> "non_verifiable", pas un echec invente
ok - 4c le prefixe stable a la meme empreinte d un tour a l autre (cache de prefixe)
ok - 4e la recherche locale place un fichier PERTINENT en tete et ecarte le hors-sujet
ok - 5e apres un echec, un 2e tour repare et la verification passe
ok - 5f jamais plus de 2 cycles de verification
```

### 2.2 Démonstration des TROIS TÂCHES, par le vrai chemin HTTP (faux modèle local)

Serveur réel (`node sudo-agent/src/server.js`, port 7396), fournisseur OpenAI-compatible local
qui répond en **blocs guidés** (aucun appel d'outil), projet jetable avec un `npm test` réel :

```
=== TACHE: change la couleur accent en bleu
 verdict : fait | ecrits: 1 | blocs: 1
 prompt  : 982 car / 246 tokens estimes | usage reel: {'prompt_tokens': 900, 'completion_tokens': 120}
 durees  : 1er tour 10 ms | 2e tour 0 ms | prefixe 2c42215bcb0d
 verif   : fait | FAIT : theme.css (applique) - edition appliquee (exact) et verifiee sur le disque
                 | Verifie : npm test passe (141 ms, 1 cycle(s)).
=== TACHE: ajoute une fonction double
 verdict : fait | ecrits: 1 | blocs: 1
 prompt  : 910 car / 228 tokens estimes | durees : 1er tour 3 ms | 2e tour 0 ms
 verif   : fait | FAIT : math.js (applique) - edition appliquee (exact) et verifiee sur le disque
                 | Verifie : npm test passe (151 ms, 1 cycle(s)).
=== TACHE: cree un petit fichier note
 verdict : fait | ecrits: 1 | blocs: 1
 prompt  : 910 car / 228 tokens estimes | durees : 1er tour 2 ms | 2e tour 0 ms
 verif   : fait | FAIT : note.txt (applique) - fichier cree (33 caracteres) | Verifie : npm test passe (145 ms)
=== fichiers:
math.js  note.txt  package.json  theme.css
:root { --accent: #1f6feb; }        <- la couleur a bien change
function double(x) {                <- la fonction a bien ete ajoutee
petit fichier cree par le modele    <- le fichier a bien ete cree
```

Et le refus honnête, quand la tâche ne correspond plus au fichier (après le 1er passage) :

```
$ tache "change la couleur accent en vert" (le fichier ne contient plus #ff0000)
 verdict : non_fait | ecrits: 0
 bilan   : Aucun fichier ecrit : theme.css : le passage ANCIEN n existe pas dans le fichier
```

**Réserves explicites** : ces trois tâches ont été jouées avec un **faux modèle** (réponses fixes).
Ce qui est prouvé ici, c'est le **mécanisme complet** (prompt → blocs → application → syntaxe →
vérification réelle → rapport). Ce n'est **pas** une preuve de la qualité du 1,5 B réel.

### 2.3 Mesures de jetons (avant / après)

| Mesure | Avant | Après | Gain |
|---|---|---|---|
| Schémas des **12 vrais outils** du produit (`tools.js`) | 3 874 car. / **969 jetons** | 1 162 car. / **291 jetons** | **−70 %** |
| Schémas des **8** premiers outils | 2 455 car. / 614 jetons | 765 car. / 192 jetons | −69 % |
| Prompt d'un tour guidé complet (carte + exemples + fichiers pertinents + consigne) | — | **910–982 car. / 228–246 jetons** | — |
| Carte du projet | — | 146 car. / 37 jetons | — |

Méthode : jetons **estimés** à 4 caractères/jeton (aucun tokenizer dans la sandbox). La colonne
« usage réel » des démonstrations vient du champ `usage` du faux fournisseur ; avec un vrai
runtime, la même colonne donne `prompt_tokens` réel (script PC).

Cette mesure répond au point 4 du cahier des charges (« schémas courts pour le profil petit,
**mesure les tokens avant/après** »).

### 2.4 Durée du 2e tour

- Tour sans échec de vérification : **0 ms** (aucun 2e appel — c'est le comportement voulu).
- Tour avec échec puis réparation : **2e tour = 31 ms** (faux modèle, délai simulé 30 ms),
  vérification en 2 cycles, verdict `fait`.
- Avec le vrai modèle : la durée du 2e tour est renvoyée par `POST /guided`
  (`mesure.dureeSecondTourMs`) et écrite dans `E2-2-MESURES.md` par le script PC.

### 2.5 Non-régression (suites relancées après branchement)

```
test-e1-1                18 checks passed, 0 failed
test-e1-2                24 checks passed, 0 failed
test-e1-3                27 checks passed, 0 failed
test-e2-1                37 checks passed, 0 failed
test-e2-2                49 checks passed, 0 failed
test-p24-agent-core      P24: 35/35 passed
test-p25-agent-tools     P25: 50/50 passed
test-p26-agent-loop      P26: 28/28 passed
test-p53-agent-robust    18/18 P53 tests passed
test-p59-platform        P59: 49/53 passed (C2, C3, C4, C5 — échec PRÉ-EXISTANT, inchangé)
test-p63-agent           P63: 49 checks passed (all green)
test-p71-doctor          P71 doctor + autofix npm: 15 checks passed (all green)
test-p21-logs            P21: 38 checks passed (all green)
```

`node --check` passe sur les 7 fichiers touchés ; **non-ASCII = 0** dans les 10 fichiers E2-2
(les seuls fichiers non-ASCII du dépôt sont antérieurs : `test-ai-flow.js`, `smallpath.js`, etc.).

---

## 3. PARTIEL

1. **Questions à choix dans le déroulé de `loop.js`** : `guided.askChoice`/`parseChoice` existent
   et sont prouvés (1a–1f), et l'orchestrateur `guidedTurn` les utilise via la consigne ; mais
   **le chemin interactif du loop ne pose pas encore de question numérotée à l'utilisateur**
   (le mode « l'agent demande » reste à brancher côté UI). Aujourd'hui : un tour guidé = une tâche
   + un prompt étroit, sans aller-retour de clarification.
2. **Panneau Electron** : aucune modification d'interface pour E2-2 (le badge de profil E2-1 est
   inchangé). La route `/guided` est utilisable mais pas encore appelée par l'UI.
3. **Script PC (PowerShell)** : écrit, **non exécuté ici** (pas de `pwsh` dans la sandbox).
   Sa syntaxe n'a donc pas été validée par un analyseur PowerShell.
4. **Journal du tour guidé** : la ligne `tour guide` est émise côté serveur si le journal est
   activé ; elle n'a pas pu être relue dans la sandbox (le serveur lancé à la main n'ouvrait pas
   de fichier de journal).
5. **Windows** : tout le code est portable (stdlib Node uniquement, `spawnSync` sans shell), mais
   les commandes détectées (`npm`, `flutter`, `pytest`, `cargo`, `go`) n'ont été exercées qu'avec
   `npm test` sur Linux.

---

## 4. NON PROUVÉ

- **Le vrai modèle 1,5 B** sur les trois tâches : aucun runtime LLM dans cet environnement.
  Le script `scripts/e2/e2-2-demo-vrai-modele.ps1` produit les chiffres réels sur le PC.
- **La qualité** des blocs produits par un 1,5 B (taux de blocs valides, taux de correction au 2e
  tour). Le mécanisme est prouvé ; la performance du modèle ne l'est pas.
- **Le cache de préfixe du runtime** : l'empreinte stable est prouvée (même entrée → même
  empreinte, ordre fixe), mais aucun gain de cache n'a été mesuré côté fournisseur.
- **Détection GPU / AVX2 sur Windows** (hérité d'E2-1, toujours non exécuté).
- **Signature de code** du paquet.

---

## 5. Limites connues — ce que le 1,5 B ne fera PAS

1. **Il ne comprendra pas une tâche vague.** « améliore le projet » ne produit pas de bloc ; le
   moteur répondra `non_fait` avec la raison. Il faut une tâche étroite (un fichier, un
   changement nommé).
2. **Il produira des blocs inexacts.** Sur un petit modèle, le passage `ANCIEN` recopié de mémoire
   ne correspond souvent pas au fichier : c'est exactement pourquoi la correspondance approchée
   **exige une approbation** et pourquoi rien n'est écrit « au jugé ».
3. **Il ne fera pas de refactorisation multi-fichiers cohérente.** 8 blocs maximum par tour,
   et un seul tour de réparation : au-delà, la tâche doit être découpée.
4. **Il ne remplacera pas la vérification.** Un `npm test` vert ne prouve pas que le comportement
   demandé est le bon ; il prouve que le projet n'est pas cassé.
5. **Il hallucinera des chemins.** Ils sont refusés (hors racine, remontée `..`), donc la tâche
   échoue proprement au lieu d'écrire ailleurs — mais elle échoue.
6. **Les gros fichiers ne tiennent pas** dans une fenêtre de 4 096 jetons : la carte et la
   recherche locale réduisent le problème, elles ne le suppriment pas.
7. **Pas de multimodal, pas de raisonnement long.** Le protocole guidé remplace les appels
   d'outils ; il n'ajoute pas d'intelligence.

## 6. Ce que cette étape ne garantit pas

- Elle ne garantit **aucune** amélioration mesurée du taux de réussite sur modèle réel.
- Elle ne garantit pas que la vérification détecte une régression **fonctionnelle** (tests
  absents = `non_verifiable`, pas « fait »).
- Elle ne garantit pas l'absence de corruption : le retour arrière couvre le cas « contrôle de
  syntaxe échoue » et « écriture partielle », pas une erreur de logique acceptée par la syntaxe.
- Elle ne garantit pas le comportement sous Windows (non exécuté ici).

---

## 7. Vérifier soi-même

```bash
node backend/tests/test-e2-2.js                 # 49/49
node backend/tests/test-e2-1.js                 # 37/37 (E2-1 intact)
```

Sur le PC (vrai modèle) :

```powershell
# 1. lancer Sudo Studio (serveur sur 7390, jeton connu)
# 2. puis :
powershell -ExecutionPolicy Bypass -File scripts\e2\e2-2-demo-vrai-modele.ps1 -Profil petit
# resultat : affichage console + %USERPROFILE%\Desktop\e2-2-demo\E2-2-MESURES.md
```

Le script crée un projet jetable sur le Bureau (aucun fichier de l'utilisateur n'est touché) et
rapporte, pour les trois tâches : verdict, jetons du prompt (estimés **et** réels), durée du 1er
tour, durée du 2e tour, empreinte du préfixe.

---

## 8. Décisions de conception (à conserver)

- **Rien n'est écrit sans contrôle** : exact unique → écrit ; ambigu → refus ; approché →
  approbation explicite avec diff marqué ; syntaxe invalide → refus + fichier intact.
- **Une seule réparation** : 2 cycles de vérification au total, pas de boucle infinie.
- **Le moteur d'abord** : les modules sont purs et testables sans fournisseur ; le fournisseur
  arrive par injection (`chat`). Aucun test n'appelle le réseau.
- **Pas de promesse non mesurée** : chaque chiffre du §2 a sa sortie ; le reste est marqué
  PARTIEL ou NON PROUVÉ.

---

## 9. Commit, publication et CI

| Élément | Valeur |
|---|---|
| Commit poussé sur `main` | **`037738f`** (parent `8ba666f`) — contient E2-1 + E2-2 |
| Correctif inclus | `sudo-agent/data/model-profiles.json` est **versionné** (`data/` étant ignoré, un clone neuf perdait les profils et retombait sur « indisponible ») |
| Correctif inclus (attrapé par la CI) | `AgentPanel.js` : le texte de l'infobulle du profil était écrit dans le **corps d'un littéral gabarit** ; le `\n` y devenait un vrai saut de ligne dans le script du panneau et cassait son analyse (`SyntaxError: Invalid or unexpected token`). Doublé en `\\n`. |
| Suites locales sur la base distante | **96 suites, 0 échec** (`run-all.js`) |
| CI | voir la ligne ci-dessous |

> Sans le job « P73 PANNEAU » de la CI, ce défaut d'échappement serait passé : le panneau
> aurait été vide en production alors que toutes les suites Node locales étaient vertes.
> C'est exactement le genre de régression que la vérification côté CI doit attraper.

### État des workflows au moment du rapport

| Workflow (commit) | Résultat | Durée |
|---|---|---|
| `00 - Test suite` `037738f` (1re passe) | **échec** : 96 suites, 1 échec = `test-p73-panel.js` (le défaut ci-dessus) | 291 s / 295 s |
| `00 - Test suite` `36ed07f` (après correctif) | **succès** | **281 s** (base : 267 s, +14 s) |
| `01 - Build Backend EXE` `037738f` | succès | 103 s |
| `01 - Build Backend EXE` `36ed07f` | **succès** | **64 s** (base : 94 s) |
| `02 - Build Runtime` `037738f` | **succès** | 752 s (base : 566 s — aucune source du runtime n'a changé ; écart de charge de la machine) |
| `02 - Build Runtime` `36ed07f` | en file d'attente à la rédaction (run `47670635204`) ; le commit ne touche ni le runtime ni son code | — |
| `06 - Smoke installé` | non déclenché pour E2-2 (aucun paquet livré dans cette étape) | — |

**Budget CI** : +14 s sur le job `00` (96 suites au lieu de 94, deux suites pures),
`01` plus rapide de 30 s, aucune suite supprimée ni affaiblie.
