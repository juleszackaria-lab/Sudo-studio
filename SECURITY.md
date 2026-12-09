# SECURITY — Modèle de menace

Ce qui est couvert, ce qui ne l'est pas. Lu dans le code le 17/10/2026
(P28) ; chaque limite est un fait, pas une supposition.

## Couvert

- **Authentification** : JWT (`/api/auth/*`, expiration), mots de passe
  hashés bcrypt, exigée **par défaut quel que soit `NODE_ENV`**. Le
  contournement de développement (`SUDO_DEV_NO_AUTH=1`, ignoré si
  `NODE_ENV=production`) affiche un avertissement au démarrage et écrit une
  ligne dans le journal (H1-B).
- **Durcissement HTTP** : `helmet` + `express-rate-limit` câblés dans
  `server.js` ; validation des entrées (`express-validator`).
- **Secrets** : clés de fournisseurs cloud dans le SecretStorage VSCode
  uniquement (prouvé P2 : absentes du fichier disque) ; masquage dans
  les journaux (suite P18) ; recherche de secrets code + historique
  propre en P28 (rapport de mission).
- **Agent** : sandbox **L1** toujours active (Windows : Job Object
  kill-on-close + jeton restreint + watchdog ; primitives prouvées par
  `scripts/pc-verify.ps1`). Outils fichiers confinés au projet,
  approbation requise pour les actions mutantes/hors projet (P25/P26).
- **Fournisseur cloud verrouillé par défaut** : `cloudEnabled=false`,
  liste blanche exigée, jamais de clé sur disque (P2).
- **Base d'avis signée** : **aucune clé publique de production n'est
  embarquée** (`advisorySig.js` porte la valeur de remplissage
  `PENDING-MAINTAINER-KEYGEN`). Conséquence codée et testée : l'import est
  **désactivé** (`import_disabled`), le panneau Sécurité affiche
  « Mise a jour de la base d avis : non activee (cle de signature non
  configuree) » et n'ouvre aucune boîte de sélection de fichier. Génération de
  la clé sur le PC du mainteneur : `scripts/keygen-advisory.ps1` (H1-D).
- **Zéro télémétrie** : aucun module analytics/crash-report tiers dans
  le code (`backend`, `sudo-ai-extension/src`, `sudo-agent/src`).
- **Score projet local** : `securityScore.js` pur et déterministe,
  aucune donnée ne quitte la machine (`SECURITY_SCORING.md`).

## Non couvert (à lire avant mise en vente)

1. **Secret JWT** : plus aucune valeur codée en dur. La graine est propre à
   l'installation (`%LOCALAPPDATA%\SudoStudio\backend\secret.key`, 0600, créée
   au premier démarrage) ; `JWT_SECRET` peut la remplacer explicitement.
2. **Écoute réseau** : le backend écoute **127.0.0.1** par défaut. Le mode
   serveur d'équipe demande `SUDO_BACKEND_HOST` explicite et il est **refusé**
   s'il n'y a aucun compte administrateur ou si l'ancien compte par défaut est
   encore actif (H1-B). Le runtime IA reste en `127.0.0.1:6000`.
3. **Compte initial** : **aucun compte n'est livré**. Le premier lancement
   annonce `first_launch` et permet de créer le compte administrateur
   (`/api/auth/register`, mot de passe ≥ 10 caractères). L'ancien couple
   `admin` / `admin123` des versions antérieures ne connecte plus : il est
   détecté au démarrage, signalé, et le changement de mot de passe est
   obligatoire (H1-C).
4. **Pas d'isolation L2** : la sandbox docker/Sandbox (P27) est
   supprimée ; L1 ne restreint **ni lectures/écritures disque ni réseau**
   (prouvé par les tests d'évasion `pc-verify.ps1` §8–§10).
5. **Installeur non signé** (choix P23 assumé) : SmartScreen alertera ;
   vérifier le hash publié avant installation.
6. **Données au repos non chiffrées** : `data/enterprise.json`,
   `~/.sudo_studio/*.json`, journaux — protégés par les ACL du compte
   uniquement (chiffrement disque conseillé).
7. **Cloud = sortie de données** : si l'administrateur active un
   fournisseur cloud, les prompts quittent la machine (liste blanche +
   SecretStorage limitent le risque, sans l'annuler).
8. **Dépendances non épinglées** : versions `^` dans `package.json`
   (lockfile commité). Une liste noire de dépendances cloud/analyse fait
   désormais échouer la CI (`scripts/ci/check-deps-blacklist.js`, H1-A) ;
   ce n'est pas un audit de vulnérabilités complet.
9. **Émulateur docker** : réservé admin, mais le contenu des conteneurs
   lancés relève de la responsabilité de l'opérateur.

## Signaler une faille

Contacter le propriétaire (adresse à compléter avant vente) en chiffré
si possible ; ne pas ouvrir d'issue publique pour une vulnérabilité.
Délai de correction visé : 30 jours.
