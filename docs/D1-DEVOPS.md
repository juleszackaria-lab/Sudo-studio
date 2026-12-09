# D1 - DEVOPS REEL : ce que le produit fait vraiment

Jusqu'ici l'interface DevOps generait des fichiers (Dockerfile, compose, k8s,
pipelines) mais n'executait rien : le backend n'avait qu'une route,
`POST /api/devops/generate`, un generateur de texte. D1 ajoute un **moteur
d'execution** et une regle simple : **on affiche la commande exacte, on
approuve, on execute, on journalise**.

---

## 1. Le modele en une image

```
    demande (panneau / agent)
            |
            v
   POST /api/devops/plan        -> commande exacte + ports + volumes + duree
            |                       + jeton d'approbation A USAGE UNIQUE (180 s)
            v
   utilisateur approuve
            |
            v
   POST /api/devops/execute     -> le moteur lance la commande (tableau
            |                       d'arguments, jamais de shell)
            v
   runs/<id>/meta.json + stdout.log + stderr.log
   audit.jsonl  (qui, quand, quoi, resultat)
```

Aucune operation qui **modifie** l'etat ne peut s'executer sans ce jeton. Les
lectures (images, conteneurs, journaux, statistiques, `compose config`,
`kubectl diff`, `kubectl apply --dry-run=server`) ne demandent pas
d'approbation : elles ne modifient rien.

---

## 2. Moteur d'execution (`backend/devops/runner.js`)

| Regle | Mise en oeuvre |
|---|---|
| Pas de shell | `spawn(bin, [args], { shell: false })` : `; rm -rf /` reste un argument |
| Outils autorises | `docker`, `kubectl`, `helm`, `ssh`, `git`, `hadolint`, `actionlint` |
| Dossier de travail | doit exister, resolu en absolu |
| Environnement | assaini : `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*KEY*` retires |
| Delai | 5 min par defaut, 30 min maximum, puis arret de l'arbre de processus |
| Annulation | `POST /api/devops/cancel` (SIGKILL du groupe POSIX, `taskkill /T` Windows) |
| Journal | `<data>/devops/runs/<id>/` : `meta.json`, `stdout.log`, `stderr.log` |
| Audit | `<data>/devops/audit.jsonl` : une ligne par evenement, jamais reecrite |
| Secrets | masques avant journalisation et avant reponse (`--password`, `Bearer`, `*TOKEN*=`) |

`<data>` = `%LOCALAPPDATA%\SudoStudio` sous Windows, `SUDO_STUDIO_HOME` si la
variable est posee (c'est ce que font les tests).

---

## 3. Docker local

* **Construire** : `docker build -t <tag> [-f <file>] .` (plan + approbation).
* **Lister** : images, conteneurs (`ps -a`), statistiques (`stats --no-stream`).
* **Lancer** : `docker run -d --name <nom> -p <hote:conteneur> -v <hote:conteneur> -e <cle=valeur> <image>`.
* **Journaux** : `docker logs --tail N <conteneur>` (lecture).
* **Arreter / supprimer** : plans separes ; `rm` annonce **ce qui est perdu**.
* **Compose** : `config` (validation, rien ne demarre), `up -d`, `down`, `ps`, `logs`.
* **Sante** : `POST /api/devops/docker/health { url }` (boucle locale par defaut).

Refus systematiques, avant tout lancement :

- `--privileged`, `--net=host`, `--network=host`, `--pid=host`, `--ipc=host`,
  `--cap-add`, `--device`, `--security-opt`, `--userns=host` ;
- montage d'un chemin **hors du projet** (sauf `mount_outside: true`, et la
  confirmation apparait alors dans le plan) ;
- secret en argument (`-e API_TOKEN=...`) : message explicite, utiliser un
  fichier d'environnement ;
- nom d'image / de conteneur invalide, port hors plage.

---

## 4. Dockerfile : analyse et optimisation

Analyse **deterministe** (aucun modele) : image de base (`:latest`, sans tag),
multi-etapes, ordre des couches (code copie avant l'installation), `.dockerignore`,
utilisateur non root, `HEALTHCHECK`, `apt-get` sans `--no-install-recommends`,
`ADD` au lieu de `COPY`, secrets en `ENV`/`ARG`, `npm install` au lieu de `npm ci`.
Chaque constat a une gravite (`error`, `warning`, `info`) et un score.

La correction proposee est un Dockerfile candidat + un **diff**. **La taille
n'est jamais annoncee** : elle est mesuree par deux constructions reelles
(`dockerfile.measure`), et si Docker est absent la reponse dit "non mesuree"
avec la raison.

---

## 5. Kubernetes

* `kubectl config get-contexts` et `current-context` : lecture, sans approbation.
* `kubectl diff` et `kubectl apply --dry-run=server` : validation, rien n'est applique.
* `apply` : plan + approbation, contexte et namespace affiches.
* `rollout status`, `logs`, `rollout undo` : plan pour `undo`.

**Liste blanche obligatoire** pour `apply` et `undo` : fichier
`<data>/devops/k8s-contexts.json`

```json
{ "allowed": ["kind-dev", "staging"], "production": ["prod-paris"] }
```

ou variable `SUDO_K8S_CONTEXTS="kind-dev,staging"`. Sans liste, les lectures
passent et **aucun apply n'est permis**. Un contexte de **production** exige de
taper son nom (`confirm`).

---

## 6. Deploiement (opt-in, refuse par defaut)

Quatre conditions, toutes obligatoires :

1. une cible declaree dans `<data>/devops/targets.json` (ou `SUDO_DEVOPS_TARGETS`) ;
2. `net_policy.json` avec `{"deployAllowed": true}` (politique administrateur,
   le meme fichier que l'agent) ;
3. une approbation **fraiche**, **a usage unique** (180 s) ;
4. en **mode etanche** : cible locale (127.0.0.1) ou hote de
   `net_policy.allowedHosts` uniquement.

Exemple de cible :

```json
{
  "targets": [
    {
      "id": "local",
      "label": "Docker local",
      "kind": "docker",
      "health": "http://127.0.0.1:8099/health",
      "deploy":   { "tool": "docker", "args": ["run", "-d", "--name", "app", "mon-app:1.0"] },
      "rollback": { "tool": "docker", "args": ["rm", "-f", "app"] }
    },
    {
      "id": "vps",
      "label": "Serveur interne",
      "kind": "compose-ssh",
      "host": "10.20.30.40",
      "health": "http://10.20.30.40/health",
      "deploy":   { "tool": "ssh", "args": ["deploy@10.20.30.40", "cd /srv/app && docker compose up -d"] },
      "rollback": { "tool": "ssh", "args": ["deploy@10.20.30.40", "cd /srv/app && docker compose down"] }
    }
  ]
}
```

Apres execution : controle de sante. En cas d'echec, **retour arriere
automatique** si la cible en definit un, sinon message clair. Le resultat dit
toujours si l'etat a ete **verifie** ou non.

---

## 7. CI/CD (Enterprise)

`POST /api/devops/pipeline/generate` detecte la stack sur le disque, genere un
pipeline GitHub Actions ou GitLab CI, puis le **valide** (tabulations,
indentation, cles racine, sections attendues, `actionlint` si installe).
La reponse contient toujours `remote_executed: false` : **aucun pipeline
distant n'est lance ni surveille**.

---

## 8. Panneau et agent

* Panneau DevOps, section **Executer (backend, avec approbation)** : pastilles
  d'outils (present / version / absent), boutons Docker et Compose, contextes
  Kubernetes, analyse de Dockerfile, deploiement par cible, **historique des
  executions** (cliquer un run affiche son journal), zone de plan avec
  **Approuver et executer**.
* Deux commandes de palette qui ne faisaient rien (`buildDocker`,
  `optimizeDocker`) sont maintenant reelles.
* Agent : registre des capacites (`sudo-agent/src/capabilityRegistry.js`) :
  "construis l'image docker", "lance docker compose", "arrete les conteneurs", "montre les logs du conteneur <nom>", "deploie sur <cible>",
  "annule le deploiement". Cote agent, ces capacites **preparent le plan** et
  l'affichent : l'execution reste un clic d'approbation dans le panneau.

---

## 9. Recette sur un vrai Docker

`scripts/devops-recette.ps1` (PowerShell, Docker Desktop) rejoue la recette
complete sur le produit installe et ecrit `scripts/devops-recette-resultat.txt`
(PASS/FAIL etape par etape) : build mesure, run, sante, journaux, compose
up/down, arret, suppression, historique, audit, et trois refus attendus.
