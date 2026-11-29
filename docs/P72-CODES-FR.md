# P72 - Table des codes internes -> francais

Source unique : `sudo-agent/src/msgFr.js`. Le code machine reste dans le journal
et dans le JSON (pour les tests et le diagnostic) ; l'interface affiche la
phrase. Un code **non repertorie** n'affiche jamais le code brut : il affiche
« Statut interne non repertorie (le journal garde le code exact) ».

Regle : aucun code interne a l'ecran (panneau agent, messages, notifications).

## Statuts de tour

| Code interne | Phrase affichee |
| --- | --- |
| `TERMINE` | Termine |
| `PARTIEL` | Partiel : la demande n'est pas terminee |
| `ECHEC` | Echec : rien de valide n a ete produit |
| `en cours` | En cours |

## Raisons d'arret

| Code interne | Phrase affichee |
| --- | --- |
| `await_choice` | Une question attend votre reponse |
| `loop` | Arret : la meme action se repetait sans progresser |
| `max_iters` | Arret : nombre maximal d etapes atteint |
| `declared` | Arret : le modele a declare avoir termine sans preuve sur le disque |
| `aborted` | Arret a votre demande |
| `runtime_offline` | Le runtime IA ne repond pas (port 6000) |
| `budget` | Arret : budget de temps ou d appels atteint |
| `need_approval` | Une autorisation est necessaire pour continuer |

## Codes d'erreur d'outil

| Code interne | Phrase affichee |
| --- | --- |
| `not_file` | La cible n'est pas un fichier (dossier ou chemin invalide) |
| `not_found` | La cible n'existe pas |
| `not_dir` | La cible n'est pas un dossier |
| `not_a_repo` | Ce dossier n'est pas un depot git |
| `already_exists` | La cible existe deja |
| `locked` | Fichier verrouille ou en lecture seule |
| `outside_project` | Cible hors du projet : refusee |
| `protected` | Cible protegee : confirmation explicite exigee |
| `ambiguous` | Plusieurs cibles correspondent : il faut choisir |
| `too_big` | Trop volumineux pour etre restaure sans confirmation |
| `offline` | Pas de reseau : installation impossible pour le moment |
| `timeout` | Delai depasse sur cette operation |
| `denied` | Refuse par l'operateur |

## Ou la traduction est appliquee

1. `sudo-agent/src/server.js` : chaque evenement emis passe par
   `msgFr.describeEvent()` et porte donc `statusText`, `reasonText` et
   `error.text` en plus du code.
2. `sudo-ai-extension/src/agent/AgentPanel.js` (`renderDone`) : affiche
   `d.statusText || d.status` et `d.reasonText || d.reason`. Le repli sur le
   code brut ne sert qu'a un serveur plus ancien.
3. `loop.js` (tour avec question en attente) : l'evenement `turn.done` porte
   deja `statusText` et `reasonText`, donc le panneau n'affiche plus
   `await_choice`.

## Preuves

- `backend/tests/test-p72-acceptance.js` : couverture des codes, absence du code
  dans la phrase, **controle negatif** (table amputee d'une entree -> le
  controle de couverture rougit), et verification que le panneau lit bien
  `statusText`/`reasonText`.
