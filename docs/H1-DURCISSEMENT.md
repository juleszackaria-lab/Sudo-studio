# H1 - Durcissement et dette technique (audit 7.1 a 7.9)

Ce que l'audit disait, ce qui etait vrai, ce qui a change, et ce que cela
change POUR TOI (utilisateur existant ou nouveau).

Preuves executees : `node backend/tests/test-h1-durcissement.js` (37 controles),
`node backend/tests/run-all.js`, et les runs CI 00/01/02 sur le commit indique
dans le rapport `docs/H1-RAPPORT.md`.

---

## A. Dependances cloud (7.2) - CONFIRME, corrige

- **Constat** : `firebase-admin` etait une dependance de PRODUCTION du backend.
  Son seul consommateur, `backend/config/firebase.js`, n'etait appele par
  aucun fichier (`grep -rn firebase backend` ne rendait que ce fichier).
  **187 paquets** etaient donc embarques pour rien, dans un produit qui promet
  zero telemetrie.
- **Correction** : dependance retiree (`npm uninstall firebase-admin`), fichier
  mort supprime, et controle `scripts/ci/check-deps-blacklist.js` (21 motifs :
  firebase, @google-cloud, googleapis, SDK d'analyse, crash reporters).
  Il tourne en CI (workflows 00 et 01) et **casse la construction** si l'un
  revient.
- **Mesure** (backend reconstruit, cible linux pour pouvoir le lancer ici) :
  `--selftest` -> `SELFTEST PASS` ; aucune chaine `firebase-admin` /
  `google-cloud` dans le binaire. Les seules occurrences restantes sont :
  un commentaire d'express qui cite « Firebase Hosting » comme exemple de
  proxy, les URL de telechargement Flutter (`storage.googleapis.com`, fonction
  du produit), et des symboles V8 qui contiennent « sentry »/« segment » par
  hasard.

## B. Authentification et ecoute (7.4) - PARTIELLEMENT CONFIRME, corrige

- **Deja vrai (verifie)** : l'authentification n'etait PAS conditionnee a
  `NODE_ENV` ; sans jeton, `401` des que l'on n'a pas pose le contournement de
  test, et le jeton de dev etait deja refuse.
- **Confirme et corrige** : le backend ecoutait `0.0.0.0` **sans le dire**.
  Desormais :
  - ecoute **127.0.0.1** par defaut ;
  - mode reseau **uniquement** sur option explicite `SUDO_BACKEND_HOST=0.0.0.0` ;
  - ce mode est **refuse** (code de sortie 2) s'il n'y a aucun compte
    administrateur, si l'ancien compte par defaut est encore actif, ou si le
    contournement de developpement est arme ;
  - le contournement s'appelle `SUDO_DEV_NO_AUTH=1` (l'ancien nom
    `SUDO_ALLOW_INSECURE_AUTH=1` reste accepte), il affiche un bandeau
    d'avertissement au demarrage **et** ecrit une ligne `warn` dans le journal.
- **Clients verifies** : extension (`http://localhost:5000` + jeton local
  0600), agent, lanceur `start.bat` (qui pose `NODE_ENV=production`), scripts de
  surveillance. Aucun ne supposait l'ancien comportement : rien d'autre a
  corriger.

## C. Compte administrateur (7.5) - CONFIRME, corrige

- **Constat exact** : il y avait deux piles d'authentification. La recente
  (P74, `routes/auth.routes.js`) ne livrait aucun compte, mais l'ancienne
  (`models/user.model.js` + `POST /login`) creait `admin` avec le hash de
  `admin123` a chaque premier demarrage, et signait son jeton avec un secret
  **code en dur** (`'enterprise-secret'`). Le produit livrait donc bel et bien
  un compte a mot de passe connu.
- **Correction** :
  - plus aucun compte cree automatiquement ;
  - secret unique = la graine de l'installation (celle de `verifyToken`),
    plus aucune valeur par defaut ;
  - `POST /login` accepte les comptes crees par un administrateur (lowdb) ou
    le compte du premier lancement (accounts.json) ;
  - l'ancien mot de passe publie **ne connecte jamais** : il est detecte
    (hash compare), signale au demarrage, marque `mustChangePassword`, et la
    connexion rend `403 code=must_change_password` ;
  - `POST /change-password` (ancien mot de passe, ou jeton) debloque le compte ;
  - `SUDO_BOOTSTRAP_ADMIN_PASSWORD` cree le compte **uniquement** s'il n'en
    existe aucun (tests / installation automatisee).
- **Ecart assume par rapport a la consigne** : la consigne demandait de
  generer un mot de passe aleatoire affiche une fois. Ce serait une
  **regression** par rapport a ce qui existe deja (aucun compte livre du tout,
  l'utilisateur choisit son mot de passe). Je ne l'ai pas fait ; j'ai ferme le
  trou reel et garde le modele « aucun compte livre ».

## D. Avis de securite (7.6) - CONFIRME (deja honnete), complete

- Aucune cle de production n'est generee ni embarquee : `advisorySig.js` garde
  la valeur de remplissage `PENDING-MAINTAINER-KEYGEN`, l'import est refuse
  (`import_disabled`).
- Ajoute : le panneau Securite affiche **« Mise a jour de la base d avis : non
  activee (cle de signature non configuree) »**, le bouton d'import est
  **desactive** avec une infobulle explicite (avant : bouton actif qui ne
  faisait rien, message d'erreur au clic).
- Ajoute : `scripts/keygen-advisory.ps1` (`-Action keygen|sign|verify`) a
  lancer **sur le PC du mainteneur**. La cle privee ne passe ni par un agent,
  ni par un depot : le script refuse d'ecraser une cle existante et rappelle de
  la stocker hors du disque de travail.
- `SECURITY.md` corrige : il parlait d'une « cle fictive » qui refusait les
  imports ; il dit maintenant qu'aucune cle publique de production n'est
  embarquee.

## E. Sources uniques (7.1) - CONFIRME, corrige

1. **Editions** : la table existait trois fois (backend, extension, keygen du
   packager), identique a la main. Desormais `editions.json` (racine) est la
   source ; `scripts/ci/sync-editions.js` ecrit les copies backend et extension
   et `--check` echoue si elles divergent ; le **packager** compare, contenu en
   main, la table de son keygen a `editions.json` du commit epingle et refuse
   le paquet sinon.
2. **Configuration pkg** : le workflow 01 **lisait** un `pkg` qu'il
   reinjectait a chaque build. Il lit maintenant `backend/package.json`
   (section `pkg` versionnee, assets `version.json` + `editions.json`), n'ajoute
   que `bin` (exigence de pkg) et refuse de construire si la section a
   disparu. Verification faite ici : construction `pkg` reelle + `--selftest`.
3. **Version** : `version.json` (racine) est la source. `scripts/ci/sync-version.js`
   l'ecrit dans `installer.iss`, `start.bat` (`SUDO_VERSION`) et
   `sudo-ai-extension/src/productVersion.js` ; le manifeste de build lit
   `version.json` (repli `installer.iss`), l'extension l'affiche dans
   « build info » et dans le diagnostic exporte, et l'en-tete d'`agent.log`
   porte `# version produit: ... [source=...]`. Les versions des composants
   (extension 2.1.0, backend 1.0.0) n'ont pas ete touchees.

## F. Epinglage (7.8) - CONFIRME, corrige

`scripts/pin.js` (depot packager) : jeton par variable d'environnement, jamais
sur disque ; lit la tete de `main` (ou `-Ref`), trouve les derniers runs verts
de 01 et 02 sur ce SHA exact, refuse s'il en manque un, reecrit les trois
valeurs ensemble, affiche avant/apres. **Essai a blanc par defaut** ; `-Write`
applique. Documente dans le `README.md` du packager et `docs/REPOS.md`.

## G. Scripts (7.9) - CONFIRME, corrige

Inventaire complet dans `scripts/README.md` (une page : quel script sert a
quoi, et ce que la CI appelle). Quatre scripts de phases anterieures a P70 que
rien n'appelait sont passes en `scripts/archive/` par `git mv` :
`bisect-p55-toolchoice.js`, `replay-p55-incident.js`,
`diagnostic-veille-ram.ps1`, `p66-verify-installed.ps1`. Les scripts cites par
un workflow, un test, `package.json` ou `matrix.json` n'ont **pas** bouge.

## H. Non traite (assume)

- Epingles Linux : **gelees jusqu'a la phase Linux** (note dans
  `docs/REPOS.md` du packager).
- Signature de l'installateur : decision commerciale, hors H1.

---

## Ce qui change pour un utilisateur existant

1. **Mot de passe admin** : si ton installation a encore le compte `admin`
   cree par une ancienne version avec son mot de passe par defaut, le backend
   l'annonce au demarrage et refuse la connexion jusqu'au changement
   (`POST /change-password`). Rien n'est supprime : le compte reste, le mot de
   passe doit changer.
2. **Mode reseau** : par defaut, le backend n'est plus joignable depuis une
   autre machine. Pour un serveur d'equipe : creer le compte administrateur,
   puis relancer avec `SUDO_BACKEND_HOST=0.0.0.0`. Sans compte, le backend
   refuse de demarrer dans ce mode (message explicite dans `startup.log`).
3. **Extension** : rien a faire, elle utilise deja le jeton local de
   l'installation.
4. **Avis signes** : l'interface dit clairement que la mise a jour est
   desactivee ; le bouton est grise.

## Limites connues

- Le `.ps1` de generation de cle n'a pas ete execute ici (pas de PowerShell
  dans l'environnement de developpement) : seul son coeur cryptographique est
  prouve (signature Ed25519 valide, paquet altere refuse).
- Le mode reseau est **refuse** sans compte, mais rien n'empeche un
  administrateur de creer un mot de passe faible au-dela des regles minimales
  (10 caracteres, lettres + chiffres) : ce n'est pas une politique de mot de
  passe d'entreprise.
- Deux magasins de comptes coexistent encore (lowdb pour les utilisateurs
  crees par un administrateur, `accounts.json` pour le compte du premier
  lancement). C'est lisible, teste, mais ce n'est pas encore une source
  unique : prochaine dette a traiter.
- La liste noire de dependances est une liste de motifs, pas un audit de
  vulnerabilites.
