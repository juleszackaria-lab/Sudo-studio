# Intégration R1 + R23 sur `main` — ce que contient ce commit

Date : 2026-12-25. Base : `origin/main` = `e1dfebf` (« E4-B: chiffres reels des runs »).
Tout le travail des deux prompts (R1 confinement, R23 les 7 points) a été **reporté comme
ajouts ciblés** sur cette base, et **pas** en écrasant les fichiers : `main` avait 156 commits
d'avance sur la copie de travail locale, écraser aurait été une régression massive.

## Ce qui est ajouté

**Fichiers nouveaux**
- `sudo-agent/src/libelles.js` — table de correspondance codes internes → français (R23-5).
- `sudo-agent/src/startup.js` — chrono de démarrage, journal `logs/startup.jsonl` (R23-7).
- `backend/tests/test-r1-confinement.js` — suite de confinement au projet ouvert (R1), 38 contrôles.
- `R1-RAPPORT.md`, `R23-RAPPORT.md` — rapports des deux prompts, tels qu'écrits le 25/12.
- `docs/R23-PREUVE.js` — harnais de preuve qui exécute le vrai code et imprime les sorties utiles.

**Correctifs reportés**
- R1 : `boundary.js` (refus nommés, `MSG_OUVRIR`), `tools.js` (`OUTIL_FR`, `refusOutil`), `sandbox.js`
  (refus du shell qui dit sa limite), `server.js` (`no_project` / `bad_project` actionnables).
- R23-1 : `/health` du runtime dit l'état du modèle (`ready`/`loading`/`absent`), la durée du
  chargement et la RAM ; le 503 distingue `no_model_loading` de `no_model_loaded` ; l'agent
  affiche « Chargement du modele… (x s) », attend (plafond `SUDO_MODEL_LOAD_WAIT_MS`), rejoue,
  propose de charger si la RAM suffit, sinon dit la RAM libre ; le panneau retire le message
  rouge « modèle » quand le modèle répond.
- R23-2 : garde-fou **dur** des 70 % de fenêtre — réduction du contenu du prompt (et plus
  seulement de la surface d'outils), journalisée.
- R23-3 : les fichiers `.example/.sample/.template/.dist` ne sont plus des « secrets » (comptés à
  part, confiance basse, jamais corrigés) ; pendant « corrige », aucun fichier d'exemple n'est
  modifié (garde dans `tools.js`) ; un constat sans correctif déterministe est listé puis on
  s'arrête ; deux éditions de suite sans effet réel arrêtent la boucle (empreinte SHA1).
- R23-4 : `GET /profile` expose **la même source que l'agent** (`modelProfiles.choose()` :
  profil actif, sa raison, sa source, le fichier lu).
- R23-5 : plus aucun code interne à l'écran (table française branchée dans le panneau, en filet
  du `statusText`/`reasonText` déjà fourni par le moteur) ; « 1+1 » et « 2+298 » s'affichent
  (le serveur n'attend plus le runtime pour une demande calculable sans modèle).
- R23-6 : la seule chaîne d'interface qui citait encore « VS Code » dit « Sudo Studio ». Mentions
  légales MIT intactes.
- R23-7 : durées des phases de démarrage journalisées (agent, backend, runtime, extension).
- `run-all.js` : la suite R1 entre dans le compositeur ; `README.md` passe à **114 suites**
  (le test `test-e4-1.js` vérifie que ce chiffre est le vrai).

## Ce qui a été exécuté pour de vrai avant ce commit

```
runtime réel   /health -> model.state="absent", loading_seconds=0, ram_dispo=1.09
               POST /v1/chat/completions -> 503 {"error":"no_model_loaded",...,"ram_sufficient":false}
agent réel     GET /profile -> profil "prudent", raison "modele inconnu du catalogue", fichier_lu=true
               GET /profile sans jeton -> 401
               "1+1"   -> "Resultat : 1+1 = 2"   statut affiché "termine"
               "2+298" -> "Resultat : 2+298 = 300" statut affiché "termine"
audit réel     secrets averes   : ["backend/.env:1 corrigeable=true"]
               fichiers exemple : ["backend/.env.example:1 confiance=low corrigeable=false"]
               corrige -> edit .env.example : denied, fichier intact = true
démarrage      {"composant":"runtime","phase":"runtime","ms":0.0}
               {"composant":"agent","phase":"agent","ms":77.3}
suites         p24 35/35 · p25 50/50 · p26 28/28 · p27 54 · p4 61 · p13 27 · p5 33
               p20 51 · p43 20/20 · p68 25 · p70-fastpath 33 · p70-integration 15
               p73-guards 16/0 · e4-1 (README véridique) 7/7 · r1-confinement 38/38
```

## Ce qui reste NON PROUVÉ (dit tel quel)

- Le **rendu visuel** (panneau, bouton Profil, écran de chargement du paquet) : ni VS Code ni
  paquet installé sur la machine où ce travail a été fait. **À contrôler par l'utilisateur.**
- Le **chargement réel d'un modèle** : aucun `.gguf` et 1,9 Go de RAM disponible ; les états
  `loading`/`ready` ont été prouvés en forçant l'état.
- Les phases de démarrage **éditeur / fenêtre / extension** : code écrit et branché, non exécutable
  sans VS Code.
- Le `runtime_offline` du 21/12 : aucune trace locale ; la CI publique montre bien un échec ce
  jour-là sur l'étape « Whole suite », mais sur un commit vert la veille et le lendemain
  (`e1dfebf`) — échec non déterministe, logs détaillés inaccessibles sans authentification (403).
