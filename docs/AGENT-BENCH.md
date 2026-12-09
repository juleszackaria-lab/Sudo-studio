# AGENT - BANC VERSIONNE

Page generee par `node scripts/ci/bench-report.js` a partir des resultats
JSON des bancs. **Aucun chiffre n'est saisi a la main** : chaque cellule
vient d'un fichier de resultats, et une mesure absente s'ecrit `NON MESURE`.
Les lignes vides (petit/standard/grand/externe) signifient qu'aucun banc
n'a tourne avec ces profils dans ce depot.

Genere le : 2026-12-09T22:20:53.766Z

## Tableau par profil

| Profil | Blocs appliques | Syntaxes refusees | Retours arriere | Reparations | Duree mediane / fichier | fait | partiel | non_fait | Modele | Machine | Date | Commit | Source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| petit | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | aucun resultat |
| standard | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | aucun resultat |
| grand | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | aucun resultat |
| externe | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | NON MESURE | aucun resultat |
| prudent | 18 | 0 | 0 | 0 | 118 ms | 15 | 5 | 5 | fake-model (faux fournisseur) | NON MESURE | 2026-12-09T22:20:17.782Z | NON MESURE | bench-results/agent-bench-report.json |
| (non annonce) | 0 | 0 | 0 | 0 | 31 ms | 13 | NON MESURE | NON MESURE | fake-model (faux fournisseur) | NON MESURE | 2026-12-09T22:20:17.782Z | NON MESURE | bench-results/agent-bench-report.json |

## Comment remplir cette page sur votre PC (Windows, modele reel)

```powershell
# 1. runtime + backend demarres, modele charge (voir docs/INSTALL.md)
cd <depot Sudo-studio>
powershell -ExecutionPolicy Bypass -File scripts\bench-agent.ps1
#    -> ecrit bench-results\summary.json + bench-results\results.jsonl

# 2. banc deterministe du moteur (faux fournisseur, sans modele)
node scripts/ci/agent-bench.js --json bench-results\agent-bench-report.json

# 3. recette sur le paquet INSTALLE
powershell -ExecutionPolicy Bypass -File scripts\agent-final.ps1

# 4. generation de cette page
node scripts/ci/bench-report.js
git add docs/AGENT-BENCH.md bench-results
```

## Coherence : taux du banc contre statuts du moteur

| Source | taches | verifications vertes | TERMINE | PARTIEL | ECHEC |
| --- | --- | --- | --- | --- | --- |
| bench-results/agent-bench-report.json | 38 | 38 | 28 | 5 | 5 |

Une tache peut avoir toutes ses verifications vertes et un statut
`PARTIEL`/`ECHEC` : les verifications disent ce qui est sur le disque,
le statut dit ce que le moteur a conclu. Les deux sont affiches pour
qu'aucun des deux ne soit pris pour l'autre.

Le profil se lit dans le journal du moteur (`profil de capacite`). Les
compteurs `blocs appliques`, `syntaxes refusees`, `retours arriere` et
`reparations` viennent des appels d'outils reels du tour (champ `compte`) ;
s'ils manquent, la cellule vaut `NON MESURE` plutot qu'un zero trompeur.

Etat actuel : 2 ligne(s) de mesure lue(s) dans bench-results/agent-bench-report.json.

ATTENTION : au moins une source vient d'un **faux fournisseur**
(banc deterministe, sans modele charge). Ces chiffres disent ce que le
MOTEUR fait, pas ce qu'un modele sait faire : la recette sur un modele
reel reste `NON MESURE` tant que `scripts/bench-agent.ps1` n'a pas
tourne sur une machine avec le modele charge.

## E4-10 - Prompt d'un chantier de 6 fichiers (mesure du 2026-12-09)

Banc : `node scripts/ci/prompt-bench.js` (moteur seul, fournisseur inerte,
aucun reseau ; `--json` ou `--sortie <fichier>` pour la version machine).

Scenario : cahier Next.js de gestion de stock, **6 fichiers qui demandent le
modele** (deux paires de meme rang : `routes/*` rang 2, `lib/*` rang 6, plus
`tests/*`), delai simule 25 ms par appel.

| Mesure | Avant E4-10 | Apres E4-10 |
|---|---|---|
| Prefixe stable en tete des prompts | non : chaque fiche recalculait sa partie stable, **0 octet commun garanti** | **232 octets** identiques a l'octet, en tete des 6 prompts (272 octets avec les conventions du chantier) |
| Prefixe commun entre deux prompts | **97 octets** | **244 octets** |
| Empreinte du prefixe | NON MESURE | `86e037e1a077` (identique d'un chantier a l'autre a conventions egales) |
| Construction des prompts (moteur) | 0,02 ms | 0,03 ms - **aucun gain mesurable** (ecart sous le bruit) |
| Execution sequentielle (concurrence 1) | 340 ms | 340 ms (inchange : 6 groupes, 0 appel parallele) |
| Execution concurrence 2 | non disponible | **275 ms** (4 groupes, 2 appels paralleles) - **gain 65 ms** sur 6 appels a 25 ms simules |
| Concurrence declaree par les profils | champ absent (implicite 1) | `petit/standard/grand/externe/prudent = 1` (defaut), borne 1..4 |

Ce qui reste **NON MESURE** et pourquoi :

- **temps d'evaluation du prompt cote modele (prompt eval)** : il depend du
  runtime et du materiel, aucun runtime reel ne tourne dans cet environnement ;
- **reutilisation reelle du cache de prefixe** : le banc prouve la condition
  necessaire (prefixe identique a l'octet, en tete), pas la reutilisation ;
- **debit reel du modele** : idem.

Le parallelisme ne s'active que si le profil declare une concurrence > 1
(defaut 1) ; les fichiers sont groupes **par rang seulement** (jamais deux rangs
melanges), et les ecritures restent **sequentielles** (une transaction a la
fois).
