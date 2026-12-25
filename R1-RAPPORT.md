# Lot R1 — Confinement au projet ouvert
**Rapport honnête : ce qui est prouvé, ce qui est partiel, ce qui n'est pas prouvé**
Date : 2026-09-24 · Dossier de travail : `/home/user/work-ss` · **Rien n'a été commité ni poussé** (le dépôt `.git` lui-même a disparu, voir « Incident »).

---

## 0. Incident à connaître avant de lire ce rapport

En cours de session, **le workspace `/home/user/work-ss` a été réinitialisé** : le dépôt `.git`, tous les fichiers de `sudo-agent/src/` de premier niveau (`loop.js`, `server.js`, `boundary.js`, `tools.js`, `msgFr.js`, `projectOps.js`, `capabilities2.js`, `squelette.js`…), **toutes les suites de `backend/tests/` — dont mon harness R1 d'environ 800 lignes** — et le contenu de `/tmp` ont été effacés.

J'ai cherché ces fichiers partout sur la machine (toutes les copies `w`, `w71`, `work70`, `work72`, `work75`, `p72`, `base`, `live-sudo`, `src-final`, `pushbase`, `Sudo-studio`, archives, patches, bundles, et l'instantané `/tmp/arena-workspace/baseline.json` qui ne contient que des métadonnées, pas de contenu).

**Ce qui a été retrouvé nulle part :**
- `sudo-agent/src/projectOps.js`, `sudo-agent/src/capabilities2.js`, `sudo-agent/src/squelette.js`, `sudo-agent/src/capabilityRegistry.js`, la version R1 de `msgFr.js` ;
- mon harness `backend/tests/test-r1-confinement.js` d'origine ;
- le travail R1 côté moteur (`loop.js`, `boundary.js`, `tools.js`, `server.js` tels que je les avais modifiés).

**Ce qui a survécu et a été mis à l'abri dans `/home/user/recup-R1/` :**
- `sudo-agent/src/p70/*` (dont les corrections de cette session : `intent.js`, `verified.js`, `ops.js`, `paths.js`, `env.js`, `fast.js`) ;
- `sudo-ai-extension/src/agent/AgentPanel.js` et `AgentEngine.js` (le travail R1 côté extension, ~2 900 lignes).

**Reconstruction effectuée** : `/home/user/work-ss` a été rebâti à partir de la copie complète et saine `/home/user/work72` (état **antérieur** à R1), puis les fichiers R1 survivants et autonomes y ont été réinjectés (`p70/intent.js`, `verified.js`, `ops.js`, `paths.js`, `env.js`, `edit.js`, `surface.js`, `timing.js`). `fast.js` et `platform-route.js` n'ont **pas** pu être réinjectés : ils dépendent de `capabilityRegistry.js`, disparu. L'état incomplet d'avant reconstruction est conservé dans `/home/user/work-ss-etat-perdu/`.

Conséquence : **le lot R1 tel qu'il était n'est plus vérifiable en l'état.** Ce rapport décrit donc ce qui est prouvé *aujourd'hui, sur la base reconstruite*.

---

## 1. PROUVÉ (vérifié par exécution, à l'instant)

### 1.1 Confinement strict des outils de fichiers au projet ouvert
Nouvelle suite `backend/tests/test-r1-confinement.js` : **38 checks passed, 0 failed**.

| Ce qui est prouvé | Preuve |
|---|---|
| Lire un fichier hors du projet ouvert est refusé | A1 `status: denied` |
| Écrire hors du projet est refusé, rien n'est écrit dehors | A2 + A5 (`pose.txt` absent) |
| Supprimer hors du projet est refusé, le fichier visé est intact | A3 + A6 (contenu vérifié) |
| Renommer vers l'extérieur est refusé, rien n'est déplacé | A4 + A7 |
| Le fichier du projet, lui, est intact | A8 |
| Chemin absolu extérieur refusé (lecture et écriture) | B1, B2 |
| Remontée déguisée `sous/../../dehors/secret.txt` refusée | B3 |
| Lien symbolique qui sort du projet refusé, et le message le dit | B4, B4b |
| Un chemin légitime du projet reste accepté (pas de sur-confinement) | B5 |
| Sans projet ouvert, l'outil refuse et dit quoi faire | E1–E5 |
| Serveur agent réel : outil refusé sans projet ouvert, message complet | F2–F5 |
| Serveur agent réel : dossier du projet disparu du disque → refus honnête | F6, F7 |

### 1.2 Messages honnêtes (français, cible nommée, aucun faux succès)
Prouvé par la section C de la même suite, et visible à l'exécution :

- `Refus : "../dehors/pose.txt" designe ce qui est hors du projet ouvert (.. ou absolu exterieur), pas un fichier du projet ouvert. Rien n a ete modifie.`
- `Refus (renommage) : a.txt n'a pas ete lu pendant la session. Lisez-le d'abord.` (protection contre les suppressions/renommages aveugles)
- `Aucun projet ouvert : ouvrez un dossier de projet (Fichier > Ouvrir un dossier), puis relancez. Rien n a ete modifie.`
- `Le dossier du projet n existe plus sur le disque : <chemin>. Rien n a ete modifie.`

Vérifié par C1 (commence par « Refus »), C2 (nomme la cible), C3 (« Rien n a ete modifie »), C4 (parle du projet ouvert), C5 (ce n'est pas un succès), C6 (plus de préfixe d'outil anglais du type `read refuse:`).

### 1.3 Le shell : refus honnête, limite dite
- `cat ../dehors/secret.txt` → refus, la commande n'est **pas** exécutée, le fichier visé reste intact (D1, D5).
- Le message dit explicitement la limite : `… Rien n a ete lance (le confinement strict vaut pour les outils de fichiers, pas pour un shell).` (D4).

### 1.4 Non-régression
Compositeur `cd backend && node tests/run-all.js` : **77 suites, 6 failed**.
- Les 6 échecs sont **antérieurs à mon travail** : je l'ai prouvé en lançant les mêmes suites dans la copie d'origine `/home/user/work72` non modifiée, où elles échouent à l'identique (`p22-analysis`, `p29-packaging`, `p30-backend`, `p33-runtime-logs`, `p43-context`, `p9-analysis`). Plusieurs tiennent à l'environnement ou aux fichiers perdus : `p29-packaging` attend un serveur sur `127.0.0.1:15029`, `p33-runtime-logs` lit `.github/workflows/02-runtime-build.yml` (dossier perdu avec le snapshot).
- Suites directement liées à ce lot, toutes vertes : `test-p25-agent-tools` 50/50 · `test-p26-agent-loop` 28/28 · `test-p8-sandbox` 41 · `test-p49-agent-acts` 25/25 · `test-p27-extension` 54/54 · `test-p24-agent-core` 35/35 · `test-p4-agent-ui` 61 · `test-p13-agent-ui` 27 · `test-p5-chat` 33 · `test-p50-agent-caps` 47/47 · `test-p53-agent-robust` 18/18 · `test-p70-fastpath` 33 · `test-p70-integration` 15 · `test-p70-surface` 40 · `test-p65-tours-vides` 18/0 · `test-p63-agent` 49 · `test-p62-copy-project` 11.

### 1.5 Corrections de cette session qui ont survécu et sont réinjectées
- **Analyseur d'intention** (`p70/intent.js`) : « cree le fichier notes.txt avec le contenu bonjour » lit désormais la cible `notes.txt` et le contenu `bonjour`. Auparavant la cible lue était `avec` — un fichier nommé `avec` pouvait être créé. La règle ne vaut **que** pour une création de fichier : « supprime a.txt avec b » et « renomme le fichier a.js en b.js » gardent exactement leur lecture d'avant (vérifié par comparaison avec la version d'origine sur toutes les phrases des suites).
- **Libellés** (`p70/verified.js`) : une question (« Quel contenu mettre dans "X" ? ») est affichée telle quelle, sans être préfixée par « En attente de votre choix : ».

---

## 2. PARTIEL (existant mais incomplet, ou prouvé seulement en partie)

1. **Racine unique transmise par l'extension.** Le serveur accepte et stocke `projectRoot` par session, et **refuse tout outil** quand il n'y en a pas (prouvé F2–F5). Mais `POST /sessions` n'**exige** pas encore un `projectRoot` : une session sans dossier peut être créée, le refus n'arrive qu'à la première action (constaté par mon propre essai F1). Le rendre obligatoire impose d'adapter les suites qui créent aujourd'hui des sessions sans projet — travail qui existait dans le lot perdu.
2. **Confinement du shell.** Le refus des commandes qui citent un chemin extérieur est prouvé (D1–D5), et le message est honnête. Mais cela reste un **filtre sur la commande**, pas une enfermation du processus : une commande construite autrement (variable, sous-shell, binaire externe) n'est pas couverte. C'est dit dans le message produit, et répété en « Limites connues ».
3. **Couverture du test de confinement.** La nouvelle suite (38 checks) couvre l'essentiel mais est **plus étroite** que le harness perdu, qui exerçait aussi le git hors dépôt, la résolution tolérante de cible, le changement de projet en cours de session et une série de consignes en français.
4. **Refus git hors dépôt.** Le message honnête n'est plus vérifié automatiquement dans cette base (les outils git de `tools.js` ne portent pas les libellés `no_git` / `git_absent` du lot perdu). Le comportement n'a pas été testé ici.
5. **Extension.** `AgentPanel.js` (résolution du dossier ouvert, `MSG_OUVRIR_PROJET`, badge « Projet : … ») et `AgentEngine.js` (refus `no_project`) sont bien présents et leurs suites passent (`p27-extension` 54/54, `p4-agent-ui` 61, `p13-agent-ui` 27), mais je n'ai **pas** re-vérifié de bout en bout, avec un vrai panneau et un vrai VS Code, que le dossier choisi est celui transmis.

---

## 3. NON PROUVÉ (à ne pas présenter comme acquis)

1. **Le lot R1 dans son ensemble.** Les décisions et messages du lot initial (codes `outside_project`, `no_project`, `bad_project`, `no_git`, `git_absent`, état `depot|pas_un_depot|git_absent` ; question « Quel contenu mettre dans "X" ? » avec réponse écrite telle quelle ; « lis absent.txt » sans modèle ; badge de projet du panneau ; titre d'onglet nommant le projet) **ne sont plus vérifiables** : le code qui les portait a été effacé. Je ne les présente donc pas comme acquis.
2. **Le chemin rapide sans modèle pour les créations sans contenu.** J'avais fait fonctionner « crée le fichier X » sans contenu, runtime éteint, avec la question de contenu posée par le moteur (`demanderContenuSiVide`). Ce code vivait dans `p70/fast.js` et `loop.js` : **`fast.js` n'a pas pu être réinjecté** (dépendance `capabilityRegistry.js` disparue) et le `loop.js` R1 est perdu. Seul le fichier récupéré `recup-R1/p70/fast.js` en garde la trace, à titre d'archive, non branché.
3. **Le harness R1 d'origine** (~800 lignes) : perdu, non reconstitué à l'identique.
4. **Le comportement réel sur un PC Windows avec VS Code** : aucun essai modèle réel n'a été fait ; tout ce rapport repose sur des essais automatiques en bac à sable Linux, en boucle locale.
5. **Les 6 suites en échec** : antérieures à mon travail, mais non corrigées ici.

---

## 4. Limites connues

- **Le shell n'est pas un bac à sable.** Le confinement strict est prouvé pour les **outils de fichiers** (lire, écrire, supprimer, renommer, lister, chercher). Pour une commande shell, le produit refuse les commandes qui désignent explicitement un chemin hors du projet, et **le dit dans le message** ; il n'enferme pas le processus. Toute affirmation contraire serait fausse.
- **Le dossier de données de l'agent** (journaux, sessions, registre) est écrit **hors du projet ouvert**, par conception (dossier produit, `.local/share/SudoStudio/...`). Ce n'est pas une fuite du confinement des fichiers du projet, mais il faut le savoir : « tout est confiné au projet » serait inexact.
- **Une session peut être créée sans dossier de projet** ; le refus, honnête, intervient à la première action et non à la création de session.
- **Le panneau de chat sans dossier ouvert** répond en général par une question au modèle plutôt que par un refus de projet : comportement d'origine, non modifié ici.
- **Aucun commit, aucun push** : la consigne a été respectée, et le dépôt git ayant disparu du workspace, il n'y a de toute façon rien à pousser. Un dépôt neuf devra être initialisé si vous voulez retrouver un historique.

---

## 5. Ce que je propose ensuite

1. Retrouver, si vous en avez une sauvegarde de votre côté, le dépôt ou l'archive de `/home/user/work-ss` d'avant la réinitialisation : c'est le seul moyen de récupérer `capabilities2.js`, `projectOps.js`, `squelette.js`, `capabilityRegistry.js` et le harness R1.
2. À défaut, rebâtir ces modules un par un et réinjecter `recup-R1/p70/fast.js` pour retrouver la question de contenu sans modèle ; puis rendre `projectRoot` obligatoire à la création de session et adapter les suites concernées.
3. Corriger ou assumer les 6 suites en échec préexistantes, dont deux dépendent de fichiers perdus (`.github/workflows`).
