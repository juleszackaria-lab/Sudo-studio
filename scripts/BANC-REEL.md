# Banc d essai avec le vrai modele (E2-3)

Ce banc mesure le **moteur Sudo Studio pilote par un vrai modele** sur ~38 taches
deterministes, reparties sur trois projets de test versionnes dans le depot
(`bench/fixtures/nextjs`, `bench/fixtures/flutter`, `bench/fixtures/python`).

La reussite n est jamais une phrase du modele : elle est verifiee **sur le disque**
(fichier present, contenu attendu, syntaxe, tests reellement lances, git status).

## Lancer

```powershell
# 1) avec un fichier de modele (le script demarre le runtime)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-bench-real.ps1 `
  -Modele "C:\modeles\qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"

# 2) avec un runtime deja lance, ou un fournisseur OpenAI-compatible
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-bench-real.ps1 `
  -Fournisseur "http://127.0.0.1:6000/v1" -NomModele "qwen2.5-coder-1.5b"

# 3) une seule categorie (structure, modification, tests, generation, robustesse, questions, moteur, outils)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-bench-real.ps1 -Modele "..." -Only tests
```

Sortie : `Bureau\e2-3-banc\banc-<date>.json` + le journal console a cote.
Code retour : `0` = banc execute (meme si le taux est bas : c est une mesure),
`2` = modele/runtime injoignable (NON MESURE, aucun chiffre invente),
`1` = erreur du banc.

## Duree attendue

| Modele | Duree indicative (38 taches) |
|---|---|
| 1,5 B Q4 sur un PC portable | 12 a 25 min |
| 7 B Q4 | 25 a 60 min |

Chaque tache coute plusieurs appels au modele (tools, verification, reparation).
`-Only <categorie>` divise la duree par le nombre de categories laissees de cote.

## Ce que le JSON contient

- `profil` et `modele` utilises ;
- `measures` : taches, reussies, taux, duree totale, appels modele, jetons de
  prompt, jetons generes, lecture du prompt en tok/s, generation en tok/s,
  pic de RAM du runtime (`ramPicRuntimeMo`, echantillonne toutes les 500 ms) ;
- `parProfil` et `categories` : taux, duree, appels, jetons et vitesses
  agreges par profil de capacite et par categorie de tache ;
- `tasks` : une entree par tache, avec les verifications une par une.

## Ce que ce banc ne mesure pas

- **La qualite litterale** des reponses (une phrase juste mais inutile ne fait
  pas une tache reussie, et une tache reussie ne prouve pas une bonne phrase).
- **Le ressenti** (latence percue par l utilisateur, confort du panneau).
- **Les cas hors catalogue** : 38 taches ne couvrent pas un vrai projet.
- **La generation de gros fichiers** : les taches restent petites (fenetre 4 096).
- **La RAM totale du systeme** : seule la memoire du processus runtime est
  echantillonnee, pas celle du moteur Node ni de l interface.
- **La securite** : le banc ne teste pas les garde-fous (voir les suites P59/P72).

## Controle negatif (obligatoire)

Avec un fournisseur qui ne fait rien (reponse vide, aucun appel d outil), le banc
doit afficher **0 %** :

```bash
node scripts/ci/agent-bench.js --real http://127.0.0.1:7781 --model faux-rien
# TOTAL : 0/38 taches reussies (0%)
```

Si ce controle n est pas a 0 %, le banc mesure autre chose que le modele.
