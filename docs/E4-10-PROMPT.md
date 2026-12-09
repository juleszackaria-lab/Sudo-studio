# E4-10 - Prompt d'un chantier de 6 fichiers (mesure)

Cette page est ecrite a la main : elle ne fait PAS partie de la page generee
`docs/AGENT-BENCH.md` (qui doit rester exactement le produit de
`scripts/ci/bench-report.js`, verifie par `test-e4-2.js`). Les chiffres
ci-dessous viennent de `node scripts/ci/prompt-bench.js`.

## Mesure du 2026-12-09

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
