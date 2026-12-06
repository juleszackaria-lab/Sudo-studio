# E3-2 : verifier un MCP DISTANT sur le PC (Internet + jeton)

Ce controle ne peut pas tourner dans l'integration continue : il demande un
serveur MCP http(s) joignable et un jeton. Il se fait a la main, en trois
executions, sur le PC Windows ou Linux.

## Preparation

1. Un serveur MCP http(s) qui parle JSON-RPC 2.0 (initialize, tools/list,
   tools/call) et accepte un en-tete `Authorization: Bearer <jeton>`.
2. Le jeton dans une variable d'environnement (jamais dans un fichier du
   projet, jamais dans un journal) :

```powershell
$env:MCP_DEMO_TOKEN = "le-jeton"
```

3. Node disponible (celui du paquet Sudo Studio convient).

## A. Mode etanche actif : doit REFUSER

```powershell
node scripts\agent-e3-2-distant.js --url https://votre-serveur/rpc `
  --serveur demo --sealed --attendu refus-sealed
```

Attendu :

```
preflight : refuse (sealed) serveur MCP distant refuse : le mode etanche est actif. ...
OK    refus en mode etanche, message clair
```

## B. Hors ligne : doit REFUSER

Coupez le Wi-Fi / debranchez le cable, puis :

```powershell
node scripts\agent-e3-2-distant.js --url https://votre-serveur/rpc `
  --serveur demo --attendu refus-offline
```

Attendu :

```
preflight : refuse (offline) serveur MCP distant injoignable : aucune connexion Internet detectee. ...
OK    refus hors ligne, message clair
```

(Sans couper le reseau, `--simuler-hors-ligne` montre le meme chemin.)

## C. Mode normal + jeton : doit REUSSIR

```powershell
node scripts\agent-e3-2-distant.js --url https://votre-serveur/rpc `
  --serveur demo --tool <nom_outil> --args "{\"texte\":\"bonjour\"}" --attendu ok
```

Attendu :

```
outils    : N
  - <nom_outil> : ...
appel     : demo/<nom_outil> {"texte":"bonjour"}
resultat  : ...
OK    appel distant reel (XXX ms)
```

## Ce qu'il faut coller dans le rapport

Les trois sorties ci-dessus, telles quelles, avec le nom du serveur masque si
besoin. Si A et B passent mais pas C, le probleme est dans le serveur ou le
jeton, pas dans le client : le message d'erreur le dit.
