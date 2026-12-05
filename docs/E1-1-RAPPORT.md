# E1-1 — Moteur de décision : résolution des chemins, suppression fichiers et dossiers

Étape 1/3 du mode agent. Principe appliqué : **le moteur décide, le modèle rédige**.
Une demande traitée par le moteur ne passe **jamais** par le modèle.

- Branche : `main` (aucun nouveau workflow, aucune nouvelle suite lourde).
- Preuve : `scripts/e1/e1-run.js` — **produit réel lancé comme en production**
  (`sudo-agent/src/server.js`), sans `SUDO_P70_FASTPATH`, avec un fournisseur
  **stub** dont le seul rôle est de **compter les appels** (il ne sait rien faire).
- Vérification unitaire : `backend/tests/test-e1-1.js` (ajoutée à `run-all.js`).
- Non-régression : `node backend/tests/run-all.js` → **92 suites, 0 échec**.

---

## 1. Ce qui est PROUVÉ sur cette machine (Linux, sortie collée)

Commande : `node scripts/e1/e1-run.js` (projet Next.js temporaire contenant
`.github/workflows/{ci-cd,deploy}.yml`, `.git/`, `docs/`, `notes.txt`, `src/app`,
`web/app`).

```
projet   : /tmp/e1-projet-8Y8XVx
session  : 16695cd54e70bdda
serveur  : sudo-agent/src/server.js (port 7412), fournisseur stub sur 43373

[A] "que sais-tu faire ?"
   duree=33 ms | appelsModele=0 | statut=TERMINE | approbations=0
   disque : -[] +[]
   reponse : Termine : Je peux faire ces operations sans modele (le moteur decide, le modele redige) : 1. Lire un fichier du projet - ex. : "lis <fichier>" 2. Lister un dossier du projet - ex. : "liste" 3. Creer un fichier - ex. : "c

[B] "supprime le dossier github"
   duree=31 ms | appelsModele=0 | statut=TERMINE | approbations=1
   disque : -[".github/",".github/workflows/",".github/workflows/ci-cd.yml",".github/workflows/deploy.yml"] +[]
   reponse : Termine : Supprime : le dossier ".github" et ses 2 fichier(s) ne sont plus sur le disque (verifie). Point de retour : 2026-12-05T23-43-41-684Z-f2ce25 (annulable).

[C] "supprime le fichier notes.txt"
   duree=22 ms | appelsModele=0 | statut=TERMINE | approbations=1
   disque : -["notes.txt"] +[]
   reponse : Termine : Supprime : "notes.txt" n'est plus sur le disque (verifie). Point de retour : 2026-12-05T23-43-41-711Z-1a8563 (annulable).

[D] "efface docs"
   duree=19 ms | appelsModele=0 | statut=TERMINE | approbations=1
   disque : -["docs/","docs/README.md","docs/guide.md"] +[]
   reponse : Termine : Supprime : le dossier "docs" et ses 2 fichier(s) ne sont plus sur le disque (verifie). Point de retour : 2026-12-05T23-43-41-731Z-841dbd (annulable).

[E] "supprime .git"
   duree=19 ms | appelsModele=0 | statut=PARTIEL | approbations=1
   disque : -[] +[]
   reponse : En attente de votre choix : Cible PROTEGEE : ".git" exige une confirmation distincte de l approbation. Ecrivez "je confirme la suppression de .git" pour l autoriser, ou "non".

[E2] "oui"
   duree=14 ms | appelsModele=0 | statut=PARTIEL | approbations=0
   disque : -[] +[]
   reponse : En attente de votre choix : Cible PROTEGEE : ".git" ne se supprime pas sur un simple "oui". Ecrivez "je confirme la suppression de .git" pour l autoriser, ou "non" pour annuler.

[E3] "je confirme la suppression de .git"
   duree=16 ms | appelsModele=0 | statut=TERMINE | approbations=0
   disque : -[".git/",".git/HEAD",".git/config"] +[]
   reponse : Termine : Supprime : le dossier ".git" et ses 2 fichier(s) ne sont plus sur le disque (verifie). Point de retour : 2026-12-05T23-43-41-782Z-d3a3b6 (annulable).

[G] "supprime app"
   duree=16 ms | appelsModele=0 | statut=PARTIEL | approbations=0
   disque : -[] +[]
   reponse : En attente de votre choix : Je ne choisis pas a votre place : 2 cibles correspondent. 1. web/app 2. src/app Repondez par le numero, ou donnez le chemin complet.

[F] "annule le run"
   duree=14 ms | appelsModele=0 | statut=TERMINE | approbations=0
   disque : -[] +[".git/",".git/HEAD",".git/config",".github/",".github/workflows/",".github/workflows/ci-cd.yml",".github/workflows/deploy.yml","docs/","docs/README.md","docs/guide.md","notes.txt"]
   reponse : Termine : Annule : 4 cible(s) restauree(s) (".git", "docs", "notes.txt", ".github") et verifiee(s) sur le disque.

--- controle : restauration identique a l etat initial ---
etat initial  : 24 entrees
avant annulation : 13 entrees
apres annulation : 24 entrees
IDENTIQUE (empreintes) : OUI
```

Journal du même run (extrait, `chemin rapide | ...` + noms d'outils exposés) :

```
chemin rapide | intention=help   | resolu=ok                   | appelsModele=0 | total=0.3ms | outils du tour noms=[]
chemin rapide | intention=delete | resolu=ok                   | appelsModele=0 | total=3.8ms | noms=["delete/ok"]
chemin rapide | intention=delete | resolu=ok                   | appelsModele=0 | total=0.4ms | noms=["delete/ok"]
chemin rapide | intention=delete | resolu=ok                   | appelsModele=0 | total=0.5ms | noms=["delete/ok"]
chemin rapide | intention=delete | resolu=p70_approuve_en_attente | appelsModele=0 | noms=["delete/echec"]
chemin rapide | intention=delete | resolu=p70_fast             | appelsModele=0 | noms=[]
chemin rapide | intention=delete | resolu=ok                   | appelsModele=0 | noms=["delete/ok"]
chemin rapide | intention=delete | resolu=p70_fast             | appelsModele=0 | total=2.9ms | noms=[]
chemin rapide | intention=undo   | resolu=ok                   | appelsModele=0 | noms=["restore/ok","restore/ok","restore/ok","restore/ok"]
```

`--- mesures ---` du run : `appels modele au total : 0`.

### 1.1 Contrôle négatif (le gain vient du moteur, pas du banc)

Même banc, produit démarré avec le chemin rapide **coupé** :

```
$ SUDO_E1_COUPE=1 node scripts/e1/e1-run.js
[A] "que sais-tu faire ?"              duree=49 ms | appelsModele=2 | statut=ECHEC
[B] "supprime le dossier github"       duree=64 ms | appelsModele=3 | statut=PARTIEL
...
appels modele au total : 14
```

Les 9 phrases consomment **14 appels modèle** quand le moteur est coupé, **0** quand il
est actif. Le stub ne sait rien faire : les 14 appels échouent ou ne produisent rien.

### 1.2 Test unitaire (pur, sans réseau, sans modèle)

```
$ node backend/tests/test-e1-1.js
ok - 3c insensible a la casse
ok - 3d separateurs Windows acceptes
ok - 3e ambiguite : deux « app » -> question, rien n est choisi
ok - 3f cible absente -> suggestions, jamais une cible devinee
ok - 4 l outil delete et le chemin rapide appellent LA MEME fonction (p70/ops.remove)
ok - 4b cette fonction gere les DOSSIERS en recursif (fs.rmSync recursive)
ok - 4c le chemin rapide supprime un DOSSIER en recursif (2 fichiers)
ok - 4d le plan affiche AVANT dit le type, le nombre de fichiers et la taille
ok - 5 une cible PROTEGEE (.git) exige une confirmation distincte (rien n est supprime)
ok - 5b un simple « oui » ne suffit pas pour une cible protegee
ok - 5c la confirmation explicite distincte supprime, et verifie sur le disque
ok - 5d la racine du projet est refusee
ok - 6 la suppression d un dossier passe par la corbeille de l agent
ok - 6b deuxieme suppression memorisee (pile de points de retour)
ok - 6c « annule le run » restaure TOUTES les cibles du run
ok - 6d arborescence restauree A L IDENTIQUE (contenus compares par empreinte)
ok - 7 premiere suppression OK
ok - 7b « deja supprime » est un SUCCES (code absent), pas un echec silencieux
ok - 7c le message d erreur dit QUOI FAIRE (nom exact a rappeler)
ok - 8 la ligne de journal porte intention, resolu et appelsModele

E1-1 : 33 checks passed, 0 failed
```

### 1.3 Non-régression

```
$ node backend/tests/run-all.js
TOTAL: 92 suites, 0 failed
```

Les quatre suites qui testaient le comportement historique du chemin rapide et du
message « introuvable » (`test-p39`, `test-p43`, `test-p54`, `test-p61`) **passent**.
`test-e1-1.js` est ajoutée à `run-all.js` : +0,2 s de CI, aucun réseau, aucun modèle.

---

## 2. Ce qui a été construit

### 2.1 Registre des capacités — `sudo-agent/src/capabilityRegistry.js` (nouveau)

Une seule table, extensible par E1-2. Onze capacités déclarées :
`read, list, create_file, create_dir, rename, move, copy, delete, undo, resume, help`.
Chaque entrée porte : `id`, libellé FR, phrases FR/EN, paramètres, fonction
(`handler`), règle d'approbation (`aucune | toujours | si_protege | si_destructif`),
édition/validation, formatage du résultat.

- `helpText()` **génère** « que sais-tu faire ? » à partir du registre : ajouter une
  capacité suffit à la faire apparaître, aucune phrase n'est écrite en dur ailleurs.
- `matchTargetless()` reconnaît les capacités **sans cible** (aide, annulation,
  reprise) ; il ignore les commandes à barre oblique (`/resume`, `/aide`), qui
  appartiennent à l'extension.

### 2.2 Analyseur d'intention déterministe

Verbes FR/EN (supprime, efface, enlève, retire, delete, remove, rm, crée, lis, montre,
liste, renomme, déplace, copie…), tolérant aux fautes, demandes composées
(`puis`, `et ensuite`, `;`). Un verbe fichier a priorité sur tout autre domaine :
« supprime la politique de sécurité » reste une suppression de fichier, pas du
`security`. Si la demande n'est pas traitable, le tour écrit
`chemin rapide | non applicable | raison=…` **avant** le modèle.

### 2.3 Résolveur de chemins

Relatif au projet, insensible à la casse, séparateurs Windows et POSIX, correspondance
**UNIQUE** exigée :

- `github` → `.github` (règle du point initial), `README MD` → `README.md` ;
- plusieurs candidats → question FR avec les cibles numérotées, **rien n'est fait** ;
- aucun candidat → suggestions (noms proches + contenu du dossier parent) et une
  **ACTION** : « le nom exact sur le disque est ".github" » ;
- `.github` ≠ `.git` : deux entrées distinctes, jamais confondues.

### 2.4 Suppression : une seule fonction

Le chemin rapide et l'outil `delete` appelent **la même fonction** `p70/ops.remove`
(vérifié par test : deux appels textuels, un seul code). Elle gère fichiers **et**
dossiers (récursif), calcule le plan (type, nombre de fichiers, taille) **avant**,
déplace dans la corbeille de l'agent (`%LOCALAPPDATA%\SudoStudio\agent\trash\<empreinte>\<horodatage>`),
puis **vérifie le disque après coup** et rend le rapport final.

- Cibles protégées (`.git`, `node_modules`, racine du projet, hors projet, dossier
  personnel) : confirmation **distincte** (« je confirme la suppression de .git »).
  Un « oui » ne suffit pas — c'est une règle du moteur, pas une consigne d'interface.
- Liens symboliques jamais suivis.
- « Déjà supprimé » = **succès**, pas une erreur.
- Chaque suppression empile un point de retour ; « annule le run » restaure **toutes**
  les cibles du run et le vérifie par empreintes (24 entrées identiques).

### 2.5 Erreurs d'outil et boucle

Un `not_found` renvoyé au modèle dit désormais **quoi faire autrement** (nom exact à
rappeler, liste courte). La boucle n'arrête plus un tour sur un échec que le moteur
sait résoudre : elle corrige la cible ou liste une seule fois, puis abandonne la cible
au 2e échec avec sa raison (comportement P61 conservé).

---

## 3. Cause racine du non-déclenchement du chemin rapide sur « supprime le dossier github »

Trois causes distinctes, dans cet ordre :

1. **Le portillon du chemin rapide n'a pas pris le tour.** L'`agent.log` du 02/12 ne
   contient **aucune** ligne `chemin rapide |`, alors qu'un tour du moteur en écrit une
   systématiquement (cas traité comme cas « non applicable »). À cette date, le chemin
   rapide n'était actif que si le lanceur posait `SUDO_P70_FASTPATH=1` ; c'est **P72-1**
   qui l'a rendu actif par défaut (`SUDO_P70_FASTPATH=0` étant le seul interrupteur).
   *Statut : déduit du journal et de l'historique du code, non rejoué sur la version du
   02/12 → HYPOTHÈSE pour ce qui est de la cause exacte de l'absence de la variable.*
2. **Le résolveur ne faisait aucune correspondance « nom sans le point ».** Le modèle a
   donc enchaîné `delete(github)` (« introuvable »), puis `delete(.github)` (« n'est pas
   un fichier ») : le résolveur exigeait le nom exact et le `delete` ne traitait pas les
   dossiers. D'où 4 appels et 148 s. *Statut : PROUVÉ par le banc — les deux défauts
   sont reproduits et corrigés (cas B, 31 ms, 0 appel).*
3. **Un « oui » valait approbation d'une cible protégée.** Défaut découvert au banc :
   `hold`/`executeApproved` ne portaient pas l'information « cible protégée », donc une
   approbation ordinaire supprimait `.git`. Corrigé par `hold.protected` +
   `PENDING.protected` + `PROTECT_CONFIRM_RE`. *Statut : PROUVÉ (cas E/E2/E3).*

Défauts annexes trouvés et corrigés pendant la preuve :

- `SUPPRIME_RE` de confirmation acceptait « supprime … » : « supprime .git » était pris
  pour la confirmation de la suppression précédente (le moteur re-supprimait `docs`).
  Une confirmation est maintenant un **mot seul** (`oui`, `ok`, `supprime`).
- `LAST_CKPT` seul ne restaurait qu'une cible : pile `RUN_CKPTS` (+ `rememberCkpt`),
  utilisée aussi par la confirmation ordinaire.
- `matchTargetless` capturait « resume ce projet » et `/resume README.md` : une reprise
  ne se déclenche plus que sur le verbe seul ou suivi de `run/tour/pause/travail`.

---

## 4. Limites connues (non prouvées ici)

1. **Windows non rejoué.** Le banc tourne sous Linux : le chemin de corbeille
   `%LOCALAPPDATA%\SudoStudio\agent\trash` et les séparateurs `\` sont couverts par test
   unitaire, pas par une exécution produit sur Windows. `verify-sale-ready.ps1` /
   `collect-and-verify-p74.ps1` sur le paquet installé restent **non prouvés ici**.
2. **Liens symboliques** : le code refuse de les suivre ; non exercé par le banc (droits
   de création de liens variables selon la machine).
3. **Fournisseur réel non utilisé** : la preuve porte sur le moteur, avec un stub qui
   compte les appels. Qu'un vrai modèle rédige ensuite ne change pas le nombre d'appels
   pour ces phrases (elles ne l'atteignent jamais), mais ce n'est pas mesuré avec un
   fournisseur distant.
4. **Périmètre E1-1** : seules les phrases de suppression, l'aide, l'annulation et la
   reprise sont prouvées de bout en bout. `read/list/create/rename/move/copy` sont
   déclarés au registre et couverts par le test unitaire et les suites existantes, mais
   pas par un scénario produit dédié dans ce run.
5. **Réponses tronquées** dans la sortie du banc à 300 caractères (lisibilité) ; la
   réponse complète est dans le session store et dans `/tmp/e1-run-resultat.json`.
6. **Ambiguïté après question** : le banc ne rejoue pas la réponse « 1 » à la question
   posée (cas G). Le choix par numéro est couvert par le test unitaire, pas par le banc.
7. **Pas de nouveau workflow CI** (consigne) : la suite E1-1 est rejouée par `run-all.js`
   (déjà exécuté par la CI existante), budget +0,2 s.

---

## 5. Commandes

```bash
# preuve produit (serveur réel + stub compteur, sans variable de confort)
node scripts/e1/e1-run.js
# contrôle négatif (même banc, chemin rapide coupé : les phrases partent au modèle)
SUDO_E1_COUPE=1 node scripts/e1/e1-run.js
# vérification unitaire du moteur de décision
node backend/tests/test-e1-1.js
# non-régression
node backend/tests/run-all.js
```

Fichiers touchés : `sudo-agent/src/capabilityRegistry.js` (nouveau),
`sudo-agent/src/p70/fast.js`, `sudo-agent/src/loop.js`, `sudo-agent/src/projectmap.js`,
`scripts/e1/e1-run.js` (nouveau), `backend/tests/test-e1-1.js` (nouveau),
`backend/tests/run-all.js`.
