# L'AGENT SUDO STUDIO - CE QU'IL SAIT FAIRE, SES PROFILS, SES LIMITES

Document court, pour l'utilisateur. La liste des capacites est GENEREe depuis
le registre (`sudo-agent/src/capabilityRegistry.js`) : elle ne peut pas
annoncer une chose que le moteur ne sait pas faire. Les profils viennent de
`sudo-agent/data/model-profiles.json` (donnees, pas de seuils codes en dur).

Rappel de la regle du produit : **le moteur fait, le modele redige.** Ce qui
est dans la liste ci-dessous est execute sans modele, avec un resultat lu sur
le disque ou dans le systeme - jamais invente. Le reste (expliquer, ecrire du
code, rediger) passe par le modele, et le moteur verifie ensuite sur le disque.

## 1. Ce qu'il sait faire (liste generee depuis le registre)

```
Je peux faire ces operations sans modele (le moteur decide, le modele redige) :
1. Lire un fichier du projet - ex. : "lis <fichier>"
2. Lister un dossier du projet - ex. : "liste"
3. Creer un fichier - ex. : "cree le fichier <nom>"
4. Creer un dossier - ex. : "cree le dossier <nom>"
5. Renommer un fichier ou un dossier - ex. : "renomme <a> en <b>"
6. Deplacer un fichier ou un dossier - ex. : "deplace <a> vers <b>"
7. Copier un fichier ou un dossier - ex. : "copie <a> vers <b>"
8. Supprimer un fichier ou un dossier (recursif) (approbation demandee avant d agir) - ex. : "supprime <cible>"
9. Annuler le run (restaurer ce qui a ete supprime) - ex. : "annule le run"
10. Reprendre le dernier run interrompu - ex. : "reprends"

Fonctions du logiciel (resultat lu, jamais invente) :
11. Analyser le projet (structure, langages, tests, CI) - ex. : "analyse le projet"
12. System Doctor (diagnostic de la machine et des outils) - ex. : "lance le system doctor"
13. DevOps du projet (pipelines CI, Dockerfile, compose) - ex. : "montre le pipeline CI"
14. Environnement de developpement (SDK, outils, versions) - ex. : "quel est mon environnement"
15. Journaux (erreurs recentes, avertissements) - ex. : "montre les erreurs recentes"
16. Licence et edition (fonctions incluses) - ex. : "quelle licence"
17. Extensions actives (MCP, skills, commandes, agents) - ex. : "extensions actives"
18. Runtime (modele charge, memoire, serveur local) - ex. : "modele charge"
19. Gestion centralisee en lecture (utilisateurs, politiques) (edition business) - ex. : "montre les utilisateurs"
20. Audit de securite (secrets, dependances) et correctifs proposes - ex. : "audit de securite"
```

Reponse a "que sais-tu faire" : c'est exactement ce texte, plus les extensions
reellement branchees (serveurs MCP actifs et leurs outils, skills actifs) quand
il y en a.

## 2. Les profils de modele

| Profil | Quand | Protocole | Outils proposes | Fenetre sure | Budget de prompt |
|---|---|---|---|---|---|
| `petit` | 4 B et moins, ou RAM libre faible | texte guide (sans JSON) | 8 | 4096 | 20 % |
| `standard` | 7-8 B, 16 Go | auto (sonde du fournisseur) | 12 | 8192 | 25 % |
| `grand` | 14 B et plus, ou station de travail | outils natifs | 24 | 16384 | 30 % |
| `externe` | fournisseur du client (API compatible OpenAI) | outils natifs | 32 | 32768 | 30 % |
| `prudent` | modele inconnu du catalogue | texte guide | 6 | 4096 | 15 % |

Ce que change le protocole :

- **texte guide** : le modele ne produit jamais de JSON. Le moteur lui demande
  des lignes simples (BLOC FICHIER: <chemin>), et pour les extensions il
  propose des choix numerotes (serveur, puis outil, puis champ par champ).
- **outils natifs** : le modele appelle les outils par l'API (tool_calls),
  extensions comprises (`mcp__<serveur>__<outil>`, `mcp_call`, `skill_load`).

Le profil choisi et sa raison sont affiches dans l'en-tete du panneau et
ecrits dans le journal (`profil`, `raison`). Un administrateur peut imposer un
profil : variable `SUDO_MODEL_PROFILE`, ou fichier `<etat>/model-profile.json`
(`{"profil": "petit"}`).

## 3. Brancher un modele du client

Le fournisseur est une API compatible OpenAI. Trois cas :

1. **Runtime local du produit** (par defaut) : `http://127.0.0.1:6000`,
   modele choisi dans la page Modeles. Rien a faire.
2. **Serveur du client** (Ollama, vLLM, LM Studio, llama.cpp server, passerelle
   d'entreprise) :
   ```json
   {"type":"local","baseUrl":"http://127.0.0.1:11434","model":"qwen2.5-coder:7b"}
   ```
   ou, si l'endpoint est distant et protege par un jeton, `"type":"cloud"` avec
   la cle dans le trousseau du systeme (jamais dans un fichier du projet).
3. **Verification** : Sudo Studio -> page Modeles -> "Tester". Le produit appelle
   `/v1/models` puis un tour court ; l'echec est dit en francais, sans inventer
   de succes.

En mode etanche strict (Administration > Politiques), seul le local est
joignable : un fournisseur distant est refuse avant l'ouverture de la connexion.

## 4. Ce que l'agent ne fait pas (limites connues)

- **Il ne devine pas un projet ambigu** : si le cahier ne dit pas la
  technologie, il pose une question a choix numerotes au lieu de supposer.
- **Il ne livre pas ce qu'il n'a pas verifie** : le rapport final d'un chantier
  dit FAIT (avec preuve), PARTIEL, NON FAIT, hors perimetre. Il n'ecrit
  "termine" que si toutes les etapes sont faites.
- **Un petit modele (1,5-4 B) reste lent et maladroit** : il remplit bien un
  formulaire numerote, mal un JSON imbrique ; il oublie la fin d'une procedure
  longue (un skill tronque au-dela de 25 % de la fenetre).
- **Le MCP distant depend d'Internet** : sans reseau, seuls les serveurs
  locaux fonctionnent ; le message le dit.
- **Pas de deploiement, pas de CI distante, pas de materiel reel** depuis
  l'agent : ces demandes sont marquees "a faire par l'utilisateur".
- **Windows uniquement pour le paquet** : le code tourne sous Linux pour les
  suites, mais le paquet livre et la recette finale sont Windows.
