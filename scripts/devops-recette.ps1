# SUDO STUDIO - D1 : RECETTE DEVOPS SUR UN VRAI DOCKER (Windows + Docker Desktop)
#
# Ce script rejoue la recette que l'agent n'a PAS pu faire (aucun Docker dans
# son environnement). Il pilote le PRODUIT par son API (pas docker en direct
# pour les operations produit) et verifie ensuite avec docker que le resultat
# existe vraiment.
#
# Usage (PowerShell, depuis la racine du depot Sudo-studio) :
#   powershell -ExecutionPolicy Bypass -File scripts\devops-recette.ps1
#   ... -BackendExe "C:\chemin\backend.exe"   (paquet installe)
#   ... -Port 5000 -Keep                      (garder le projet de test)
#
# Sortie : scripts\devops-recette-resultat.txt (PASS / FAIL, etape par etape)
# Aucun secret n'est ecrit : le jeton local est lu dans le profil de
# l'utilisateur et n'apparait jamais a l'ecran.
#
# ASCII only.

param(
  [string]$BackendExe = "",
  [int]$Port = 5000,
  [switch]$Keep
)

$ErrorActionPreference = "Stop"
$script:lignes = @()
$script:echecs = 0

function Log([string]$texte) {
  Write-Host $texte
  $script:lignes += $texte
}
function Etape([string]$nom, [scriptblock]$action) {
  try {
    $r = & $action
    if ($r -eq $false) { throw "resultat attendu non obtenu" }
    Log ("PASS  " + $nom)
    return $true
  } catch {
    $script:echecs++
    Log ("FAIL  " + $nom + "  ::  " + $_.Exception.Message)
    return $false
  }
}

# ------------------------------------------------------------------ preparation
$racine = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$travail = Join-Path $env:TEMP ("sudo-devops-recette-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $travail | Out-Null
$projet = Join-Path $travail "projet"
New-Item -ItemType Directory -Force -Path $projet | Out-Null
$resultat = Join-Path $racine "scripts\devops-recette-resultat.txt"

Log ("=== Recette DevOps D1 : " + (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " ===")
Log ("Projet de test : " + $projet)

# Projet Node minimal avec une route de sante et un Dockerfile.
@'
const http = require("http");
const port = Number(process.env.PORT || 8099);
http.createServer((req, res) => {
  if (req.url === "/health") { res.writeHead(200); res.end("ok"); return; }
  res.writeHead(200); res.end("recette devops");
}).listen(port, "0.0.0.0");
'@ | Set-Content -Encoding ASCII (Join-Path $projet "server.js")
'{"name":"d1-recette","version":"1.0.0"}' | Set-Content -Encoding ASCII (Join-Path $projet "package.json")
@'
FROM node:20-alpine
WORKDIR /app
COPY server.js package.json ./
EXPOSE 8099
CMD ["node", "server.js"]
'@ | Set-Content -Encoding ASCII (Join-Path $projet "Dockerfile")
"node_modules`n.git`n.sudo-devops" | Set-Content -Encoding ASCII (Join-Path $projet ".dockerignore")
"services:`n  app:`n    build: .`n    ports:`n      - `"8099:8099`"" | Set-Content -Encoding ASCII (Join-Path $projet "docker-compose.yml")

# Le backend doit tourner (produit deja installe, ou serveur de developpement).
$serveur = $null
try {
  Invoke-RestMethod -Uri ("http://127.0.0.1:" + $Port + "/api/system/health") -TimeoutSec 3 | Out-Null
  Log "backend : deja en cours d'execution"
} catch {
  if ($BackendExe -ne "") {
    $serveur = Start-Process -FilePath $BackendExe -PassThru -WindowStyle Hidden
  } else {
    $serveur = Start-Process -FilePath "node" -ArgumentList "backend\server.js" -WorkingDirectory $racine -PassThru -WindowStyle Hidden
  }
  $ok = $false
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    try { Invoke-RestMethod -Uri ("http://127.0.0.1:" + $Port + "/api/system/health") -TimeoutSec 2 | Out-Null; $ok = $true; break } catch { }
  }
  if (-not $ok) { Log "FAIL  backend : ne repond pas (demarrage)"; $script:echecs++; }
  else { Log "backend : demarre par la recette" }
}

# Jeton local de CETTE installation (jamais affiche).
$baseEtat = if ($env:SUDO_STUDIO_HOME) { $env:SUDO_STUDIO_HOME } else { Join-Path $env:LOCALAPPDATA "SudoStudio" }
$fichierJeton = Join-Path $baseEtat "backend\token"
$jeton = $null
if (Test-Path $fichierJeton) { $jeton = (Get-Content -Raw $fichierJeton).Trim() }
if (-not $jeton) { Log "FAIL  jeton local introuvable : le backend doit demarrer une premiere fois"; $script:echecs++ }

$entetes = @{ Authorization = "Bearer $jeton"; "Content-Type" = "application/json" }
$api = "http://127.0.0.1:" + $Port

function Api($methode, $chemin, $corps) {
  if ($null -eq $corps) { return Invoke-RestMethod -Method $methode -Uri ($api + $chemin) -Headers $entetes -TimeoutSec 120 }
  return Invoke-RestMethod -Method $methode -Uri ($api + $chemin) -Headers $entetes -TimeoutSec 120 -Body ($corps | ConvertTo-Json -Depth 8)
}

# ------------------------------------------------------------------ Docker present
Etape "docker present sur la machine" {
  $v = & docker --version 2>&1
  if ($LASTEXITCODE -ne 0) { throw "docker --version a echoue : $v" }
  Log ("      " + $v)
  $true
} | Out-Null

# ------------------------------------------------------------------ outils API
Etape "GET /api/devops/tools (edition Team/Enterprise requise)" {
  $t = Api "GET" "/api/devops/tools" $null
  if (-not $t.success) { throw "reponse sans succes" }
  if (-not $t.tools.docker.present) { throw "docker non detecte par le backend" }
  if (-not $t.tools.dockerCompose.present) { throw "docker compose non detecte" }
  Log ("      docker = " + $t.tools.docker.version)
  $true
} | Out-Null

# ------------------------------------------------------------------ Dockerfile
Etape "POST /api/devops/dockerfile/analyze" {
  $a = Api "POST" "/api/devops/dockerfile/analyze" @{ cwd = $projet }
  if (-not $a.success) { throw "analyse refusee : $($a.error)" }
  Log ("      score = " + $a.score + "/100, constats = " + $a.findings.Count)
  $true
} | Out-Null

# ------------------------------------------------------------------ build
Etape "plan + approbation + build reel de l image" {
  $plan = Api "POST" "/api/devops/plan" @{ op = "docker.build"; params = @{ cwd = $projet; tag = "d1-recette:1.0" } }
  if (-not $plan.success) { throw "plan refuse : $($plan.error)" }
  Log ("      commande = " + $plan.plan.command.tool + " " + ($plan.plan.command.args -join " "))
  $exec = Api "POST" "/api/devops/execute" @{ plan_id = $plan.plan.plan_id; approval_token = $plan.plan.approval_token }
  if (-not $exec.success) { throw "build en echec : $($exec.error)" }
  $taille = & docker image inspect d1-recette:1.0 --format "{{.Size}}" 2>&1
  if ($LASTEXITCODE -ne 0) { throw "image absente apres le build" }
  Log ("      image construite, taille mesuree = " + [math]::Round([double]$taille / 1MB, 1) + " Mo")
  $true
} | Out-Null

Etape "le meme jeton ne peut pas resservir (usage unique)" {
  $plan = Api "POST" "/api/devops/plan" @{ op = "docker.build"; params = @{ cwd = $projet; tag = "d1-recette:2.0" } }
  Api "POST" "/api/devops/execute" @{ plan_id = $plan.plan.plan_id; approval_token = $plan.plan.approval_token } | Out-Null
  $rejeu = $false
  try {
    Api "POST" "/api/devops/execute" @{ plan_id = $plan.plan.plan_id; approval_token = $plan.plan.approval_token } | Out-Null
  } catch { $rejeu = $true }
  if (-not $rejeu) { throw "le rejeu a ete accepte" }
  $true
} | Out-Null

# ------------------------------------------------------------------ run + sante
$nom = "d1-recette-ct"
Etape "plan + run reel du conteneur (port 8099)" {
  $plan = Api "POST" "/api/devops/plan" @{ op = "docker.run"; params = @{
      cwd = $projet; image = "d1-recette:1.0"; name = $nom; ports = @("8099:8099")
      volumes = @((Join-Path $projet "server.js") + ":/app/server.js:ro") } }
  if (-not $plan.success) { throw "plan refuse : $($plan.error)" }
  Log ("      ports = " + ($plan.plan.ports -join ", ") + " | volumes = " + ($plan.plan.volumes -join ", "))
  $exec = Api "POST" "/api/devops/execute" @{ plan_id = $plan.plan.plan_id; approval_token = $plan.plan.approval_token }
  if (-not $exec.success) { throw "run en echec : $($exec.error)" }
  Start-Sleep -Seconds 3
  $etat = & docker ps --filter ("name=" + $nom) --format "{{.Status}}" 2>&1
  if ($etat -notmatch "Up") { throw "conteneur non demarre : $etat" }
  Log ("      conteneur : " + $etat)
  $true
} | Out-Null

Etape "controle de sante HTTP du conteneur" {
  $h = Api "POST" "/api/devops/docker/health" @{ url = "http://127.0.0.1:8099/health"; retries = 5 }
  if (-not $h.success) { throw "sante en echec : $($h.error)" }
  Log ("      essais = " + $h.attempts.Count + ", statut = " + $h.attempts[-1].status)
  $true
} | Out-Null

Etape "journaux du conteneur (docker logs reel)" {
  $l = Api "POST" "/api/devops/docker/logs" @{ cwd = $projet; name = $nom; tail = 20 }
  if (-not $l.success) { throw "logs refuses : $($l.error)" }
  Log ("      " + [int]([string]$l.stdout).Split("`n").Count + " ligne(s) lues")
  $true
} | Out-Null

Etape "statistiques et images (lecture)" {
  $s = Api "POST" "/api/devops/docker/stats" @{ cwd = $projet }
  $i = Api "POST" "/api/devops/docker/images" @{ cwd = $projet }
  if (-not $i.success) { throw "images illisibles" }
  if (([string]$i.stdout) -notmatch "d1-recette") { throw "image absente de la liste" }
  Log ("      stats ok = " + $s.success)
  $true
} | Out-Null

# ------------------------------------------------------------------ compose
Etape "docker compose : config puis up / ps / down" {
  $cfg = Api "POST" "/api/devops/docker/compose/config" @{ cwd = $projet; file = "docker-compose.yml" }
  if (-not $cfg.success) { throw "config compose invalide : $($cfg.error)" }
  foreach ($action in @("docker.compose.up", "docker.compose.down")) {
    $plan = Api "POST" "/api/devops/plan" @{ op = $action; params = @{ cwd = $projet; file = "docker-compose.yml" } }
    if (-not $plan.success) { throw "$action refuse : $($plan.error)" }
    $exec = Api "POST" "/api/devops/execute" @{ plan_id = $plan.plan.plan_id; approval_token = $plan.plan.approval_token }
    if (-not $exec.success) { throw "$action en echec : $($exec.error)" }
    Log ("      " + $action + " ok")
  }
  $true
} | Out-Null

# ------------------------------------------------------------------ arret / suppression
Etape "arret puis suppression du conteneur (plans approuves)" {
  $p1 = Api "POST" "/api/devops/plan" @{ op = "docker.stop"; params = @{ cwd = $projet; name = $nom } }
  if (-not $p1.success) { throw "stop refuse : $($p1.error)" }
  Api "POST" "/api/devops/execute" @{ plan_id = $p1.plan.plan_id; approval_token = $p1.plan.approval_token } | Out-Null
  $p2 = Api "POST" "/api/devops/plan" @{ op = "docker.rm"; params = @{ cwd = $projet; name = $nom; force = $true } }
  if (-not $p2.success) { throw "rm refuse : $($p2.error)" }
  Api "POST" "/api/devops/execute" @{ plan_id = $p2.plan.plan_id; approval_token = $p2.plan.approval_token } | Out-Null
  $restant = & docker ps -a --filter ("name=" + $nom) --format "{{.Names}}" 2>&1
  if ($restant -match $nom) { throw "le conteneur existe encore" }
  Log "      conteneur supprime"
  $true
} | Out-Null

# ------------------------------------------------------------------ journal / audit
Etape "historique des executions et journal d'audit" {
  $runs = Api "GET" "/api/devops/runs?limit=10" $null
  if (-not $runs.runs -or $runs.runs.Count -lt 3) { throw "historique incomplet : " + $runs.runs.Count }
  $audit = Api "GET" "/api/devops/audit?limit=20" $null
  if (-not $audit.events -or $audit.events.Count -lt 3) { throw "audit vide" }
  Log ("      runs = " + $runs.runs.Count + ", evenements d'audit = " + $audit.events.Count)
  Log ("      journaux : " + $runs.journal_dir)
  $true
} | Out-Null

# ------------------------------------------------------------------ refus
Etape "refus : montage hors projet, secret en argument, option interdite" {
  $refus = 0
  try { Api "POST" "/api/devops/plan" @{ op = "docker.run"; params = @{ cwd = $projet; image = "d1-recette:1.0"; volumes = @("C:\Windows:/data") } } | Out-Null } catch { $refus++ }
  try { Api "POST" "/api/devops/plan" @{ op = "docker.run"; params = @{ cwd = $projet; image = "d1-recette:1.0"; env = @{ API_TOKEN = "x" } } } | Out-Null } catch { $refus++ }
  try { Api "POST" "/api/devops/plan" @{ op = "docker.build"; params = @{ cwd = $projet; tag = "Mon Image!" } } | Out-Null } catch { $refus++ }
  if ($refus -lt 3) { throw ("refus obtenus : " + $refus + "/3") }
  Log "      3 refus attendus obtenus"
  $true
} | Out-Null

# ------------------------------------------------------------------ nettoyage
if (-not $Keep) {
  try { & docker rmi -f d1-recette:1.0 2>&1 | Out-Null } catch { }
  try { & docker rmi -f d1-recette:2.0 2>&1 | Out-Null } catch { }
  Remove-Item -Recurse -Force $travail -ErrorAction SilentlyContinue
}
if ($serveur -and -not $serveur.HasExited) { try { Stop-Process -Id $serveur.Id -Force } catch { } }

$verdict = if ($script:echecs -eq 0) { "PASS" } else { "FAIL (" + $script:echecs + " etape(s))" }
Log ""
Log ("RESULTAT : " + $verdict)
$script:lignes | Set-Content -Encoding ASCII $resultat
Write-Host ("Rapport ecrit : " + $resultat)
if ($script:echecs -ne 0) { exit 1 } else { exit 0 }
