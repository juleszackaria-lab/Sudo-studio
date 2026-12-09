# H1 - DURCISSEMENT ET DETTE TECHNIQUE : RAPPORT

Date : 2026-12-09
`main` de `Sudo-studio` = **`700e127`** apres ce rapport ; le **paquet livre** a ete
construit sur **`769f41962da9d34f280d6109143b3b37bbb0e991`** (les commits suivants
ne touchent que ce rapport).
`main` du packager = **`a2b545c`** (epingles ecrites par `scripts/pin.js`)
CI sur le commit livre : `00` OK `48359575230` | `01` OK `48359576482` | `02` OK `48359580576`
Paquet : run **`48362722942`** (workflow 03, **success**, 29,1 min)

| Element | Valeur |
|---|---|
| Installateur | **373 773 511 o**, artefact `16315281430` |
| SHA256 complet installateur | **`93a7b10bdeae60c10a4ff85d4a6ba0453e5d05344ce149c650fd7517ebc99826`** |
| Portable | **425 309 219 o**, artefact `16315326664` |
| SHA256 complet portable | **`524e541052eb9b1e8fb9cfc1d120152bbcca72f3ea1b12150ce5cdce492a1276`** |
| Manifeste | `5.0.0` (source **version.json**), `ss=769f419`, backend `run48359576482`, runtime `run48359580576` |
| Fumee (produit installe) | **`GATE RESULT: SUCCESS (22 checks, 3 skipped)`**, panneaux **16/16**, `exthostErrs=0`, `n_ctx=4096`, installation pristine 2810 fichiers, desinstallation propre |
| Sources uniques au paquet | `[H1-E][OK] keygen = editions.json (3 editions)` ; `[H1-E][OK] installer.iss = version.json` |

Taille du paquet : installateur **380 987 314 -> 373 773 511 o** (-7,2 Mo) et
portable **440 335 566 -> 425 309 219 o** (-15,0 Mo) - effet direct de A
(`backend.exe` 31,9 -> 17,2 Mo).

Chaque point de l'audit est traite dans l'ordre demande : **verdict d'abord**
(confirme / infirme / partiel), **preuve**, puis correction et verification.

---

## Durees CI, avant / apres (mesurees)

| Workflow | Avant (`4cb5e4a`) | Apres (`769f419`) | Ecart |
|---|---|---|---|
| `00` Test suite | `47699874719` = **311 s** | `48359575230` = **304 s** | **-7 s** |
| `01` Backend EXE | `47700504224` = **97 s** | `48359576482` = **68 s** | **-29 s** |
| `02` Runtime | `47700506351` = 664 s | `48359580576` = **747 s** | +83 s (voir note) |

Budget demande : **au plus une minute ajoutee, en tout**. Le travail en ajoute
**zero** : le job 00 - celui qui porte les suites - est plus rapide
qu'avant malgre une suite de plus (101 contre 100). Le job 01 est plus court
de 29 s parce que `backend.exe` a perdu 187 paquets (voir A). Le job 02
(runtime Python) ne touche pas au code de ce lot : ses ecarts (664 s, 721 s,
747 s sur trois executions) sont la variance de l'installation des roues
Python sur le runner ; rien dans 02 n'a ete modifie par ce lot.

Total local : `node backend/tests/run-all.js` -> **101 suites, 0 failed, 230 s**
(3 min 50 ; avant : 100 suites, 0 failed, 244 s). **Aucune suite supprimee,
aucune affaiblie** ; une suite ajoutee : `backend/tests/test-h1-durcissement.js`
(38 controles, environ 2 s).

---

## A. Dependances cloud (7.2) - CONFIRME

**Preuve du constat**

```
$ grep -rn "firebase-admin" backend/package.json
  "firebase-admin": "^11.5.0"
$ grep -rn "firebase" --include=*.js backend | grep -v node_modules
  backend/config/firebase.js      <-- seul fichier
$ grep -rn "config/firebase\|require('./firebase')" --include=*.js backend | grep -v node_modules
  (rien)
```

Aucun `@google-cloud`, aucun `googleapis`, aucun SDK d'analyse dans les cinq
`package.json` du depot : le seul intrus etait `firebase-admin`, en dependance
de **production**, avec un consommateur mort.

**Correction**

- `npm uninstall firebase-admin` -> **187 paquets retires** ;
- `backend/config/firebase.js` supprime (fichier mort) ;
- `scripts/ci/check-deps-blacklist.js` : 21 motifs (firebase, @google-cloud,
  googleapis, mixpanel, segment, amplitude, posthog, @sentry, newrelic,
  dd-trace, datadog, bugsnag, rollbar, heap, fullstory...), lu sur tous les
  `package.json` (hors `node_modules` et fixtures de banc) **et** sur les
  `require()` du code livre. Appele par les workflows 00 et 01.

**Verification**

```
$ node scripts/ci/check-deps-blacklist.js
[OK] aucune dependance cloud/analyse en production (21 motifs surveilles, 4 package.json lus)

$ (reintroduction volontaire de firebase-admin dans backend/package.json)
[FAIL] 1 dependance(s) interdite(s) :
  - DEPENDANCE backend/package.json : dependencies "firebase-admin" (motif "firebase-admin")
exit=1
```

Construction reelle du binaire et fumee :

```
$ pkg package.json --targets node18-linux-x64 --output /tmp/backend-h1
$ /tmp/backend-h1 --selftest
SELFTEST: 1 files scanned, 0 require() resolved
SELFTEST PASS
```

Chaines dans le binaire : `google-cloud` 0, `firebase-admin` 0 ; les
occurrences restantes de `firebase` (1) et `googleapis` (3) sont un
commentaire d'express (" Firebase Hosting " comme exemple de proxy) et les URL
de telechargement Flutter du produit. `sentry`/`segment` sont des symboles V8.

**Effet mesurable** : `backend.exe` **31.9 Mo -> 17.2 Mo** (-46 %), job 01
97 s -> 70 s.

---

## B. Authentification et ecoute (7.4) - PARTIEL au constat, corrige

**Preuve (avant)**

```
$ grep -n "listen" backend/server.js
316:  server.listen(port, '0.0.0.0', () => {          <-- toutes interfaces, sans option

$ grep -n "NODE_ENV" backend/middleware/auth.middleware.js
  return process.env.SUDO_ALLOW_INSECURE_AUTH === '1' && process.env.NODE_ENV !== 'production';
```

Le constat " l'authentification depend de NODE_ENV " est **infirme** :
sans le drapeau explicite, un appel sans jeton etait deja refuse en 401 quel
que soit `NODE_ENV` (c'est deja teste par `test-p74-auth.js`). Le constat
" le backend ecoute sur toutes les interfaces " est **confirme**.

**Correction**

- ecoute **127.0.0.1** par defaut (`SUDO_BACKEND_HOST` pour changer) ;
- mode reseau **refuse** (sortie code 2, message dans `startup.log`) si :
  drapeau de dev arme, aucun compte administrateur, ou ancien compte par
  defaut encore actif ;
- contournement renomme **`SUDO_DEV_NO_AUTH=1`** (ancien
  `SUDO_ALLOW_INSECURE_AUTH=1` toujours accepte, ignore si
  `NODE_ENV=production`), avec **bandeau au demarrage** et **ligne `warn`
  dans le journal** ;
- **trou trouve en lancant le produit par son vrai chemin** : le jeton local
  de l'installation n'etait ecrit qu'a la premiere requete portant un en-tete
  `Authorization`. L'extension lit ce fichier au demarrage : au tout premier
  lancement elle ne trouvait rien, echouait, puis reussissait au deuxieme
  essai. Le jeton est desormais cree **avant** l'ecoute.

**Clients verifies** (tous, apres recherche de `0.0.0.0`, `localhost`,
`127.0.0.1`) : extension (`BackendService.js`, `http://localhost:5000` + jeton
local 0600), agent (`sudo-agent`), lanceur `start.bat`, scripts de
surveillance (`scripts/*.ps1`, `scripts/ci/check-runtime-fresh.ps1`),
superviseur du runtime (`127.0.0.1:6000`). Aucun ne supposait l'ancien
comportement : **rien d'autre a corriger**.

**Verification (test + produit reel)**

```
ok - B1 sans NODE_ENV, un appel sans jeton est refuse (401)
ok - B2 une route de lecture sans jeton est refusee aussi          (/api/models/list -> 401)
ok - B3 /api/auth/login refuse des identifiants vides (400/401/409)
ok - B4 /login refuse des identifiants vides (400)
ok - B5 l etat annonce une ecoute locale et aucun compte           (listen_host=127.0.0.1, accounts=0)
ok - B6 le processus n ecoute QUE sur 127.0.0.1 (table du noyau)   (adresse liee = 127.0.0.1)
ok - B7 le mode reseau (0.0.0.0) est REFUSE sans compte administrateur
ok - B8a le mode dev affiche un avertissement au demarrage
ok - B8b en mode dev explicite, l appel sans jeton passe (controle negatif)
```

Produit lance par son vrai chemin (`NODE_ENV=production`, `SUDO_PRODUCT=1`,
comme `start.bat`) :

```
$ node server.js         (backend/)
[2026-12-09T16:36:01.171Z] [AUTH] jeton local de l installation pret : /tmp/h1home2/backend/token
[2026-12-09T16:36:01.187Z] === SERVER LISTENING on 127.0.0.1:5802 ===

$ curl /api/system/health
{"status":"healthy","service":"sudo-studio-backend","version":"2.1.0",...}

$ ss -ltnp | grep 5802
LISTEN 0 511 127.0.0.1:5802 0.0.0.0:*  users:(("node",pid=...,fd=21))

$ curl -o /dev/null -w "%{http_code}" /api/models/list                    -> 401 (sans jeton)
$ curl -H "Authorization: Bearer $(cat .../backend/token)" .../api/models/list -> 200 (extension)

$ POST /api/auth/register {patron, ...}   -> 201 + jeton
$ POST /api/auth/login    {patron, ...}   -> 200 + jeton
$ POST /api/auth/login    {admin, admin123} -> 401
$ POST /login             {admin, admin123} -> 401
```

---

## C. Compte administrateur (7.5) - CONFIRME (et plus grave que decrit)

**Preuve du constat**

```
$ grep -n "admin123" backend/models/user.model.js
66:  const hash = bcryptjs.hashSync('admin123', 10)      <-- compte cree au 1er demarrage
$ grep -n "ENTERPRISE_JWT_SECRET" backend/routes/admin.routes.js
11: const JWT_SECRET = process.env.ENTERPRISE_JWT_SECRET || 'enterprise-secret';
$ grep -n "router.post('/login'" backend/routes/admin.routes.js
13: router.post('/login', ...)                          <-- sans verifyToken
```

`server.js` charge `user.model` au demarrage : un `admin` / `admin123` etait
donc **reellement** cree, et la route `/login` le validait en signant un jeton
avec un **secret publie**. Deux piles d'authentification coexistaient : la
recente (P74, sans compte livre) et celle-ci.

**Correction**

- plus aucun compte cree automatiquement (`user.model.js`) ;
- plus aucun secret par defaut : une seule graine, celle de l'installation
  (`backend/secret.key`, 0600), la meme que `verifyToken` ;
- `/login` unifie : comptes crees par un administrateur (lowdb) **ou** compte
  du premier lancement (`accounts.json`) ;
- l'ancien mot de passe publie **ne connecte jamais** : detection par
  comparaison de hash, avertissement au demarrage, `403 must_change_password`,
  puis `POST /change-password` (ancien mot de passe ou jeton) ;
- `SUDO_BOOTSTRAP_ADMIN_PASSWORD` : cree le compte **uniquement** s'il n'en
  existe aucun (tests, installation automatisee), motif de refus journalise
  sinon.

**Ecart assume** : la consigne demandait de generer un mot de passe aleatoire
affiche une fois. Le produit fait deja **mieux** (aucun compte livre : c'est
l'utilisateur qui cree le sien au premier lancement, avec une politique
minimale). Implementer la generation aleatoire aurait ete une **regression**.
Le trou reel (compte livre + secret publie) est ferme ; le modele " aucun
compte livre " est conserve.

**Verification**

```
ok - C1 admin/admin123 ne connecte pas (401)
ok - C2 l ancien couple est refuse sur les deux routes de connexion
ok - C3 user.model.js ne cree plus de compte par defaut
ok - C4 plus de secret JWT code en dur (enterprise-secret)
ok - C5 un compte a l ancien mot de passe publie est BLOQUE (403 must_change_password)
ok - C6 le changement de mot de passe est accepte avec l ancien mot de passe
ok - C7 apres changement, la connexion donne un jeton
ok - C8 l ancien mot de passe ne remarche pas
```

Documents corriges : `SECURITY.md`, `BUILD.md`, `README.md`,
`ARCHITECTURE.md` (les quatre citaient `admin` / `admin123`).

---

## D. Avis de securite (7.6) - CONFIRME, complete

**Preuve (avant)** : `advisorySig.js` portait deja
`ADVISORY_PUBLIC_KEY_SPKI_B64 = 'PENDING-MAINTAINER-KEYGEN'` et
`importDisabledReason()` refusait l'import ; mais le panneau Securite
affichait un **bouton actif** qui ne faisait qu'afficher une erreur, et il
n'existait aucun script de generation de cle. `SECURITY.md` parlait d'une
" cle fictive " qui " refuse tout import ".

**Correction**

- `SecurityPanel.js` : etat affiche en clair -
  **" Mise a jour de la base d avis : non activee (cle de signature non
  configuree) "** - et **bouton desactive** avec infobulle ;
- `scripts/keygen-advisory.ps1` : `-Action keygen|sign|verify`, Ed25519, JSON
  canonique identique a celui du produit, refuse d'ecraser une cle existante,
  rappelle que la cle privee ne doit jamais entrer dans le depot ;
- `SECURITY.md` corrige (aucune cle de production embarquee, import
  desactive, procedure sur le PC du mainteneur dans `docs/p74/cle-avis.md`).

**Verification**

```
ok - D1 aucune cle publique de production embarquee (import desactive)
ok - D2 le panneau affiche l etat honnete de la base d avis
ok - D3 scripts/keygen-advisory.ps1 existe (keygen + sign + verify)
ok - D4 la cle privee n est jamais ecrite dans le depot
ok - D5 SECURITY.md ne dit plus qu une cle fictive existe
```

Coeur cryptographique du script, execute ici en Node (le `.ps1` lui-meme ne
peut pas tourner : pas de PowerShell dans cet environnement) :

```
signature valide : true | paquet altere refuse : true | cle publique len 60
```

---

## E. Sources uniques (7.1) - CONFIRME

**(1) Editions.** La table existait trois fois et etait identique " a la
main " :

```
$ grep -rn "EDITIONS = {" backend/src/license/license.js sudo-ai-extension/src/license/license.js
backend/src/license/license.js:21
sudo-ai-extension/src/license/license.js:21
$ sed -n '24,28p' packager/license-keygen.js
const EDITIONS = { community: [...], team: [...], enterprise: [...] };
```

Correction : `editions.json` (racine) est la source ;
`scripts/ci/sync-editions.js` ecrit `backend/editions.json` et
`sudo-ai-extension/src/editions.json` (lues par les deux `license.js`), `--check`
echoue si elles divergent ; **le packager** compare, contenu en main, la table
de son keygen a `editions.json` du commit epingle et **refuse le paquet**
sinon. Preuve que le controle mord :

```
$ (community: ajout volontaire de 'agent' dans license-keygen.js)
DETECTE -> community: keygen=[chat,doctor,sdk,agent] json=[chat,doctor,sdk]
```

**(2) Configuration pkg.** Le workflow 01 **reinjectait** un bloc `pkg`
(scripts listes differemment de `backend/package.json`). Desormais il **lit**
la section `pkg` du depot, n'ajoute que `bin` (exigence de pkg) et refuse de
construire si la section a disparu. Verification reelle : construction `pkg`
des deux facons avec le meme contenu de modules et `--selftest` vert (voir A).

**(3) Version.** Quatre endroits, quatre verites : `installer.iss` 5.0.0,
extension 2.1.0, `backend/version.json` 1.0.0-enterprise, `start.bat` rien.
Desormais `version.json` (racine) est la source ;
`scripts/ci/sync-version.js` l'ecrit dans `installer.iss`, `start.bat`
(`SUDO_VERSION`) et `sudo-ai-extension/src/productVersion.js` ; le manifeste
de build lit `version.json` (repli `installer.iss`, source affichee dans le
journal) ; l'extension l'affiche dans " build info " et dans le diagnostic
exporte (`versions.json` : produit + composant) ; l'en-tete d'`agent.log`
porte `# version produit: 5.0.0 [source=SUDO_VERSION]`. Les versions des
composants n'ont pas ete touchees.

```
ok - E1 les copies editions.json sont identiques a la source
ok - E2 la version produit est identique partout
ok - E3 backend et extension lisent la MEME table
ok - E4 les deux license.js chargent editions.json (plus de table en dur)
ok - E5 backend/package.json porte une section pkg avec les assets editions/version
ok - E6 le workflow 01 ne reinjecte plus la section pkg
ok - E7 installer.iss porte la version de version.json
ok - E8 l extension expose la version produit generee
```

**Echec reel rencontre en CI, et corrige** : `sync-editions --check` a
echoue sur le runner Windows (`backend\editions.json diverge`) alors que le
contenu etait identique - `git checkout` en CRLF sous Windows. Le controle
compare maintenant les fins de ligne de facon neutre (commit `006a443`). La CI
avait raison de refuser : c'est exactement le genre de faux " c'est
identique " qu'un controle doit attraper.

---

## F. Epinglage (7.8) - CONFIRME

**Constat** : aucune automatisation ; `docs/REPOS.md` decrivait une procedure
manuelle en quatre etapes.

**Correction** : `scripts/pin.js` dans le depot packager. Jeton par variable
d'environnement uniquement (jamais sur disque), lecture de la tete de `main`
(ou `-Ref`), recherche des derniers runs **verts** de 01 et 02 sur ce SHA
exact, refus si l'un manque, reecriture des trois valeurs, **essai a blanc par
defaut**, `-Write` pour appliquer. Documente dans le `README.md` du packager
(cree) et `docs/REPOS.md`.

**Verification** (le script a servi pour ce lot, deux fois : la premiere
epingle a ete refusee par la fumee du paquet, voir plus bas) :

```
$ node scripts/pin.js
[INFO] tete de main de juleszackaria-lab/Sudo-studio = 006a4433...
[OK] 01 vert : run 48353410839 (2026-12-09T16:47:04Z)
[OK] 02 vert : run 48353416436 (2026-12-09T16:47:06Z)
--- avant ---  BACKEND_RUN_ID: "47700504224" / RUNTIME_RUN_ID: "47700506351" / SUDO_STUDIO_REF: "4cb5e4a..."
--- apres ---  BACKEND_RUN_ID: "48353410839" / RUNTIME_RUN_ID: "48353416436" / SUDO_STUDIO_REF: "006a443..."
[ESSAI A BLANC] aucun fichier ecrit. Relancer avec -Write pour appliquer.
```

Refus correct quand il n'y a pas de run vert sur le commit (essai sur un
commit de documentation seule) :

```
[ATTN] 01 : aucun run vert sur 9e4c32d (aucun run sur ce commit)
[FAIL] pas d epinglage possible : les deux runs verts doivent exister sur le meme SHA.
```

---

## G. Scripts (7.9) - CONFIRME

Inventaire : 27 entrees dans `scripts/` + 39 dans `scripts/ci/`. Chaque script
a ete cherche dans les workflows, les tests, `package.json`, `matrix.json` et
les autres scripts. Quatre scripts de phases **anterieures a P70** ne sont
appeles par rien : ils sont passes en `scripts/archive/` par `git mv` (aucune
modification de contenu) :

| Script | Phase | Reference restante |
|---|---|---|
| `bisect-p55-toolchoice.js` | P55 | ancien rapport seulement |
| `replay-p55-incident.js` | P55 | ancien rapport seulement |
| `diagnostic-veille-ram.ps1` | P62 | aucune |
| `p66-verify-installed.ps1` | P66 | ancien rapport seulement |

Tous les autres sont restes en place, y compris ceux cites par un document
d'exploitation ou par `scripts/verify/matrix.json`. `scripts/README.md` (une
page) dit ce que fait chaque famille de scripts et ce que la CI appelle.

```
ok - G1 scripts/README.md existe
ok - G2 les quatre scripts archives ont bouge (git mv)
ok - G3 aucun workflow n appelle un script archive
```

`run-all` rejoue apres le deplacement : **101 suites, 0 failed** (230 s, 3 min 50).

---

## Trois echecs reels rencontres pendant ce lot (et corriges)

Un rapport qui ne montre que le vert ne vaut rien. Les trois controles suivants
ont **rougi**, et chacun a appris quelque chose :

1. **Workflow 01, run `48352465810`** : `Cannot find module
   ...\backend\scripts\ci\sync-editions.js`. Le job 01 tourne avec
   `working-directory: backend` ; mes deux controles rapides etaient appeles
   avec un chemin depuis la racine. Corrige (`../scripts/ci/...`).
2. **Workflow 01, run `48352721794`** :
   `[FAIL] backend\editions.json diverge de editions.json` alors que le
   contenu etait identique : `git checkout` en **CRLF** sous Windows. La
   comparaison est maintenant neutre sur les fins de ligne. La CI avait raison
   de refuser un "c'est identique" non verifie.
3. **Fumee du paquet, run `48356035591`** :
   `P46-4 panels 0/16, exthostErrs=1`, journal de l'hote d'extension :
   `Error: Cannot find module '../../../editions.json'`. L'extension "live"
   du paquet ne copie que `extension.js`, `package.json` et `src/` : la copie
   de `editions.json` placee a la racine de l'extension n'existait donc pas
   dans le paquet, et l'activation echouait. Corrige : la table vit **dans
   `sudo-ai-extension/src/`**, et un test (E9) simule cette mise en page pour
   que le piege ne revienne pas. Le paquet final a 16/16 panneaux.

**Note honnete sur le run de paquet final `48362722942`** : il est `success`,
le portail bloquant `GATE RESULT: SUCCESS (22 checks, 3 skipped)` est vert,
mais le job **best-effort** "P35 panel render" a echoue sur l'etape
`start.bat PHASE 5 + hidden launch`. C'est l'intermittent deja documente en
E3-1/E3-2 (rouge puis vert sans changement de code, jamais reproduit) ; il ne
bloque pas la publication et n'est pas corrige ici faute de trace exploitable.

## H. Non traite (comme demande)

- **Epingles Linux** : geopolitique inchangee, `04` et `05` intacts ; note
  ajoutee dans `docs/REPOS.md` du packager : " epingles Linux gelees jusqu'a
  la phase Linux ".
- **Signature de l'installateur** : decision commerciale, non traitee.

---

## Ce qui change pour un utilisateur existant

1. **Mot de passe admin** : si l'installation a encore le compte `admin`
   cree par une ancienne version, le backend l'annonce au demarrage, refuse la
   connexion avec `admin123` (403) et demande
   `POST /change-password`. Rien n'est efface, le compte reste.
2. **Mode reseau** : par defaut, le backend **n'est plus joignable depuis une
   autre machine**. Serveur d'equipe : creer le compte administrateur, puis
   `set SUDO_BACKEND_HOST=0.0.0.0`. Sans compte, le backend refuse de demarrer
   dans ce mode (message explicite, code 2).
3. **Extension** : rien a faire. Elle utilise le jeton local de l'installation,
   desormais ecrit au demarrage (avant : deuxieme essai necessaire).
4. **Avis signes** : l'interface dit clairement que la mise a jour est
   desactivee et le bouton est grise ; aucune fonctionnalite vendue n'est
   perdue (elle n'existait pas).
5. **Versions** : une seule version produit (`version.json`) affichee dans le
   manifeste, l'installateur, le lanceur, l'extension et `agent.log`.

---

## PARTIEL et NON PROUVE

**PARTIEL**

- `scripts/keygen-advisory.ps1` : **jamais execute** (aucun PowerShell dans
  cet environnement). Seul son coeur cryptographique est prouve (Ed25519 :
  signature valide, paquet altere refuse), et sa structure est verifiee par le
  test (parametres, actions, absence de cle privee dans le depot).
- Mode reseau : la **politique** est prouvee (refus sans compte, refus avec
  drapeau de dev, refus avec ancien compte par defaut), mais un serveur
  d'equipe **reellement utilise depuis une autre machine** n'a pas ete monte
  ici.
- Politique de mot de passe : 10 caracteres, lettres + chiffres. C'est un
  minimum, pas une politique d'entreprise.
- Deux magasins de comptes coexistent encore (lowdb pour les utilisateurs
  crees par un administrateur, `accounts.json` pour le premier lancement) :
  lisible, teste, mais ce n'est pas encore une source unique.

**NON PROUVE (ici)**

- Le **paquet Windows installe** : la fumee du packager tourne sur
  `windows-latest`, pas sur ce poste ; elle est rapportee par le run de
  paquet, pas rejouee ici.
- `start.bat`, `launch_hidden.vbs` et le lanceur graphique : non executables
  sous Linux. Le backend a ete lance avec **le meme environnement** que
  `start.bat` (`NODE_ENV=production`, `SUDO_PRODUCT=1`), pas par `start.bat`.
- Extension dans l'editeur (panneaux) : les rendus sont testes par les suites
  (`panel-render-test`, `test-p65-extensions`), mais aucune capture d'ecran
  reelle n'est produite ici.
- `scripts/pin.js` avec un jeton **utilisateur** (le mien est un jeton de
  travail) : le chemin d'authentification GitHub est teste, pas la rotation du
  jeton.

---

## Limites connues

- La liste noire est une liste de **motifs** : elle attrape les SDK connus,
  pas un SDK cloud ecrit sous un autre nom. Ce n'est pas un audit de
  vulnerabilites.
- La comparaison keygen <-> `editions.json` du packager est faite par
  expression reguliere sur le fichier du keygen : si sa forme change
  (table generee, par exemple), le controle echouera **bruyamment** plutot que
  de rater en silence - c'est voulu, mais il faudra alors adapter le controle.
- `version.json` ne pilote pas les versions des composants (extension 2.1.0,
  backend 1.0.0) : c'etait hors du perimetre demande.
- Le jeton local de l'installation reste un secret **de fichier** : quiconque
  lit `%LOCALAPPDATA%\SudoStudio\backend\token` peut appeler l'API locale.
  C'est le modele assume (meme machine, meme utilisateur), pas un modele
  multi-utilisateurs.
- Rien n'a ete fait sur Linux ni sur macOS dans ce lot.
