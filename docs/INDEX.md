# Index des documents

Les 78 documents d'origine de `docs/`, plus `FEATURES.md`, classés par usage. Le titre de
chaque ligne est la première ligne du fichier. Les fichiers ne sont pas déplacés : des tests
et des scripts citent leurs chemins.

Pour un aperçu produit, commencer par [`FEATURES.md`](FEATURES.md) puis le [README](../README.md).

## Produit et architecture
Ce qui est livré, comment c'est construit.

| Fichier | Titre |
|---|---|
| [`FEATURES.md`](FEATURES.md) | Fonctionnalités : un panneau, une phrase, un fichier source |
| [`REPOS.md`](REPOS.md) | Depots du projet Sudo Studio |
| [`LOGS.md`](LOGS.md) | Sudo Studio — Journaux techniques (PROMPT 21) |
| [`AGENT-FINAL.md`](AGENT-FINAL.md) | L'AGENT SUDO STUDIO - CE QU'IL SAIT FAIRE, SES PROFILS, SES LIMITES |
| [`P68-CONTEXTE.md`](P68-CONTEXTE.md) | P68 — Grammaire d'appels d'outils, fenêtre de contexte, interface |
| [`P72-CODES-FR.md`](P72-CODES-FR.md) | P72 - Table des codes internes -> francais |
| [`p47-ancien-nouvel-arbre.md`](p47-ancien-nouvel-arbre.md) | P47 - Ancien arbre -> nouvel emplacement (rien de perdu) |
| [`p47-inventaire-commandes.md`](p47-inventaire-commandes.md) | P47 - Inventaire des 58 commandes (arbre ou interne) |
| [`p50-capacites.md`](p50-capacites.md) | P50 FULL - Tableau capacite / statut / preuve (item 7) |
| [`p50-mcp.md`](p50-mcp.md) | P50 item 1 - Serveurs MCP + trousseau OS (doc) |
| [`D1-DEVOPS.md`](D1-DEVOPS.md) | D1 - DEVOPS REEL : ce que le produit fait vraiment |
| [`E4-11-REQUIRES.md`](E4-11-REQUIRES.md) | E4-11 - requires de `sudo-agent/src/loop.js` (genere) |
| [`R1-R23-INTEGRATION.md`](R1-R23-INTEGRATION.md) | Intégration R1 + R23 sur `main` — ce que contient ce commit |

## Installation et paquet
Installer, construire, publier le paquet.

| Fichier | Titre |
|---|---|
| [`INSTALL.md`](INSTALL.md) | Sudo Studio — Installation et dossiers (PROMPT 35-c) |
| [`p74/GUIDE-ACHETEUR.md`](p74/GUIDE-ACHETEUR.md) | Sudo Studio — guide court (installation, administration, limites) |
| [`p36-matrix.md`](p36-matrix.md) | P36 - Matrice des prompts 1-35 sur le paquet installe |
| [`pousser-et-lancer.sh`](pousser-et-lancer.sh) | !/usr/bin/env bash |
| [`p29-packager-patch.md`](p29-packager-patch.md) | P29 - Packager patch (sudo-studio-packager repo, workflow 03) |
| [`p29c4-packager-patch.md`](p29c4-packager-patch.md) | P29c4 - Packager patch: component manifest + refusal + P20 brand gate |
| [`p31-packager-patch.md`](p31-packager-patch.md) | P31 - Packager patch (sudo-studio-packager repo, workflow 03) |
| [`p32-packager-patch.md`](p32-packager-patch.md) | P32 - Packager patch (sudo-studio-packager repo, workflow 03) |
| [`p33-packager-patch.md`](p33-packager-patch.md) | P33 - packager patch (workflow 03): refuse stale runtime artifacts |
| [`p35-packager-patch.md`](p35-packager-patch.md) | P35 - packager patch (workflow 03): hidden launch, brand names, panel render gate |
| [`p36-packager-patch.md`](p36-packager-patch.md) | P36 - Packager patch spec (03-package.yml) |

## Sécurité et conformité
Durcissement, licences, tiers, clés, fuites.

| Fichier | Titre |
|---|---|
| [`H1-DURCISSEMENT.md`](H1-DURCISSEMENT.md) | H1 - Durcissement et dette technique (audit 7.1 a 7.9) |
| [`P64-CONFORMITE-MODELES.md`](P64-CONFORMITE-MODELES.md) | Conformite des modeles livres (P64, parties D a F) |
| [`p74/cle-avis.md`](p74/cle-avis.md) | Clé d'avis signés : état réel et procédure |
| [`sbom/README.md`](sbom/README.md) | SBOM et inventaire des licences (P64, partie A) |
| [`sbom/sbom-sudo-studio.cdx.json`](sbom/sbom-sudo-studio.cdx.json) | (donnée JSON, générée par un outil) |
| [`sbom/npm-licenses-backend.json`](sbom/npm-licenses-backend.json) | (donnée JSON, générée par un outil) |
| [`sbom/npm-licenses-sudo-agent.json`](sbom/npm-licenses-sudo-agent.json) | (donnée JSON, générée par un outil) |
| [`sbom/npm-licenses-sudo-ai-extension.json`](sbom/npm-licenses-sudo-ai-extension.json) | (donnée JSON, générée par un outil) |
| [`sbom/pypi-licenses-runtime.json`](sbom/pypi-licenses-runtime.json) | (donnée JSON, générée par un outil) |
| [`p64/gitleaks-worktree.json`](p64/gitleaks-worktree.json) | (donnée JSON, générée par un outil) |
| [`p64/inventaire-reseau.json`](p64/inventaire-reseau.json) | (donnée JSON, générée par un outil) |
| [`p64/provenance-opencode.json`](p64/provenance-opencode.json) | (donnée JSON, générée par un outil) |

## Rapports par lot
Ce qui a été fait, lot par lot, avec ce qui reste ouvert.

| Fichier | Titre |
|---|---|
| [`E1-1-RAPPORT.md`](E1-1-RAPPORT.md) | E1-1 — Moteur de décision : résolution des chemins, suppression fichiers et dossiers |
| [`E1-2-RAPPORT.md`](E1-2-RAPPORT.md) | E1-2 - Le logiciel parle de lui-meme : resultat affiche, panneau Changements, fonctions du logiciel par le moteur |
| [`E1-3-RAPPORT.md`](E1-3-RAPPORT.md) | E1-3 - Tracabilite du paquet, script de recette, package |
| [`E1-3-ETAT-GITHUB.md`](E1-3-ETAT-GITHUB.md) | E1-3 - Etat reel de GitHub, et pourquoi je ne peux ni pousser ni lancer le paquet |
| [`E2-1-RAPPORT.md`](E2-1-RAPPORT.md) | E2-1 - MODE AGENT, ETAPE 2 (1/3) : PROFILS DE MODELE, MATERIEL, FOURNISSEUR DU CLIENT |
| [`E2-2-RAPPORT.md`](E2-2-RAPPORT.md) | E2-2 — MODE AGENT, ÉTAPE 2 (2/3) : MODÈLE GUIDÉ, AIDE AU MODÈLE, BOUCLE DE VÉRIFICATION |
| [`E3-1-RAPPORT.md`](E3-1-RAPPORT.md) | E3-1 : TRAVAILLER REELLEMENT SUR UN GROS PROMPT |
| [`E3-2-RAPPORT.md`](E3-2-RAPPORT.md) | E3-2 - MCP LOCAUX ET DISTANTS, SKILLS : RAPPORT HONNETE |
| [`E3-3-RAPPORT.md`](E3-3-RAPPORT.md) | E3-3 - MODE AGENT, ETAPE 3 (3/3) : RECETTE FINALE SUR MON PC ET PACKAGE |
| [`E4-CONSTAT.md`](E4-CONSTAT.md) | E4 - CONSTAT AVANT MODIFICATION (point de depart de E4-B) |
| [`E4-B-CONSTAT.md`](E4-B-CONSTAT.md) | E4-B - CONSTAT DE DEPART (lots 6 a 11) |
| [`E4-B-RAPPORT.md`](E4-B-RAPPORT.md) | E4-B - Rapport de session (lots 6 a 11) |
| [`D1-RAPPORT.md`](D1-RAPPORT.md) | D1 - DEVOPS REEL : RAPPORT |
| [`H1-RAPPORT.md`](H1-RAPPORT.md) | H1 - DURCISSEMENT ET DETTE TECHNIQUE : RAPPORT |
| [`p63-rapport.md`](p63-rapport.md) | P63-B - Correction du rapport P63 : installateur perdu, non-regression, preuves |
| [`P69-RAPPORT.md`](P69-RAPPORT.md) | P69 — LE RUNTIME MEURT EN PLEINE GÉNÉRATION |
| [`P70-RAPPORT.md`](P70-RAPPORT.md) | P70 - MODE AGENT : operations de base sans modele, rapports verifies |
| [`P71-RAPPORT.md`](P71-RAPPORT.md) | P71 — Analyse de projet (IA), Doctor et AutoFix : rapport final |
| [`P72-PARTIE0.md`](P72-PARTIE0.md) | P72 — PARTIE 0 : vérité sur ce qui est installé |
| [`P72-RAPPORT.md`](P72-RAPPORT.md) | P72 — Rapport complet (2e passe) |
| [`P73-RAPPORT.md`](P73-RAPPORT.md) | P73 — Rapport (ecran, suppression unifiee, plateforme sans modele, manifeste) |
| [`P74-RAPPORT.md`](P74-RAPPORT.md) | P74 — PRODUIT PRÊT À VENDRE : rapport |
| [`R24-RAPPORT.md`](R24-RAPPORT.md) | R24 — fumée du paquet : reprise après approbation (cause et correction) |
| [`p66/RAPPORT-P66-VERIFICATION.md`](p66/RAPPORT-P66-VERIFICATION.md) | P66 - VERIFICATION INDEPENDANTE (LECTURE SEULE) |

## Protocoles de preuve (PC, paquet installé)
Ce qu'il faut exécuter sur un vrai poste pour prouver un point.

| Fichier | Titre |
|---|---|
| [`p38-protocole-preuves.md`](p38-protocole-preuves.md) | P38 - PROTOCOLE DE PREUVES (PC, paquet installe) |
| [`p39-protocole-preuves.md`](p39-protocole-preuves.md) | P39 - Protocole de preuves (Agent et Chat repondent toujours) |
| [`p40-protocole-preuves.md`](p40-protocole-preuves.md) | P40 - Protocole de preuves PC (Windows reel) |
| [`p41-protocole-preuves.md`](p41-protocole-preuves.md) | P41 - Protocole de preuves PC (projet "maquis pos") |
| [`p42-protocole-preuves.md`](p42-protocole-preuves.md) | P42 - PROTOCOLE DE PREUVES (paquet installe, cause racine prouvee) |
| [`p43-protocole-preuves.md`](p43-protocole-preuves.md) | P43 - Protocole de preuves (PAQUET INSTALLE, PC owner) |
| [`p44-protocole-preuves.md`](p44-protocole-preuves.md) | P44 - Protocole de preuves (PAQUET INSTALLE, PC owner) |
| [`p46-protocole-preuves.md`](p46-protocole-preuves.md) | P46 - PROTOCOLE DE PREUVES (porte de livraison, produit installe) |
| [`p48-titlebar-runtime.md`](p48-titlebar-runtime.md) | P48 - Titlebar brand text + app-first title + English tree + runtime wait |

## Bench et mesures
Chiffres mesurés et leur protocole. Un chiffre n'est valable que sur le modèle et la machine indiqués.

| Fichier | Titre |
|---|---|
| [`AGENT-BENCH.md`](AGENT-BENCH.md) | AGENT - BANC VERSIONNE |
| [`E2-3-RAPPORT.md`](E2-3-RAPPORT.md) | E2-3 : BANC D'ESSAI AVEC LE VRAI MODELE |
| [`E4-10-PROMPT.md`](E4-10-PROMPT.md) | E4-10 - Prompt d'un chantier de 6 fichiers (mesure) |
| [`p49-mesure.md`](p49-mesure.md) | P49 - L'agent EXECUTE : protocole de mesure reelle (20 demandes x 3 projets) |
| [`p65/RAPPORT-P65.md`](p65/RAPPORT-P65.md) | RAPPORT P65 - MODE AGENT : TOURS VIDES, ADAPTATION AU MODELE, BANC D'ESSAI, PUISSANCE DU MOTEUR |
| [`p63/preuve-avant.txt`](p63/preuve-avant.txt) | G1 statut rendu           : TERMINE |

## Preuves exécutables (scripts)
Harnais qui exécutent le produit ; ne sont pas des suites de tests.

| Fichier | Titre |
|---|---|
| [`R4-PREUVES.js`](R4-PREUVES.js) | 'use strict'; |
| [`R23-PREUVE.js`](R23-PREUVE.js) | const { spawn } = require('child_process'); |
| [`R23-PREUVE-CHARGEMENT.js`](R23-PREUVE-CHARGEMENT.js) | const http = require('http'); |
| [`REPRO-e2e-approbation.js`](REPRO-e2e-approbation.js) | 'use strict'; |

_Total : 79 fichiers classés, 79 présents dans docs/._
