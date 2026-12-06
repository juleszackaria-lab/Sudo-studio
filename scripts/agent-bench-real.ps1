# SUDO STUDIO - E2-3 : BANC D'ESSAI AVEC LE VRAI MODELE (PC de l utilisateur).
#
# Ce script ne tourne PAS en CI : il lui faut un modele (fichier .gguf) ou un
# fournisseur deja joignable.
#
# Il envoie environ 38 taches deterministes au moteur (trois projets de test :
# Next.js, Flutter, Python) et verifie le RESULTAT sur le disque, jamais une
# phrase du modele. Puis il ecrit un JSON et deux tableaux (par profil et par
# categorie) avec : taux de reussite, duree, appels modele, jetons de prompt,
# jetons generes, vitesse de LECTURE du prompt, vitesse de GENERATION, pic de
# RAM du runtime, modele et profil utilises.
#
# Usage :
#   # 1) avec un fichier de modele (le script demarre le runtime)
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-bench-real.ps1 `
#     -Modele "C:\modeles\qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"
#
#   # 2) avec un runtime deja lance (ou un fournisseur OpenAI-compatible)
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-bench-real.ps1 `
#     -Fournisseur "http://127.0.0.1:6000/v1" -NomModele "qwen2.5-coder-1.5b"
#
#   # 3) variante : ne jouer qu une categorie (structure, modification, tests, ...)
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-bench-real.ps1 `
#     -Modele "..." -Only tests
#
# Sortie : Bureau\e2-3-banc\banc-<date>.json + affichage console.
# Duree attendue : 12 a 25 minutes avec un 1,5 B sur un PC portable (38 taches,
# chacune avec plusieurs appels au modele). Un 7 B prend 2 a 3 fois plus.
# Code retour : 0 = banc execute (le taux peut etre bas, c est une mesure),
#               2 = modele/runtime injoignable (NON MESURE), 1 = erreur du banc.
#
# ASCII only.

[CmdletBinding()]
param(
  [string]$Modele = '',
  [string]$Fournisseur = '',
  [string]$NomModele = '',
  [string]$Profil = '',
  [string]$Only = '',
  [string]$RuntimeExe = '',
  [int]$Port = 6000,
  [int]$Contexte = 4096,
  [string]$Sortie = ''
)

$ErrorActionPreference = 'Stop'
$racine = Split-Path -Parent $PSScriptRoot
$banc = Join-Path $PSScriptRoot 'ci\agent-bench.js'
if (-not (Test-Path $banc)) { Write-Host "[ECHEC] banc introuvable : $banc" -ForegroundColor Red; exit 1 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host '[ECHEC] node absent du PATH' -ForegroundColor Red; exit 1 }

if (-not $Sortie) {
  $dossier = Join-Path ([Environment]::GetFolderPath('Desktop')) 'e2-3-banc'
  $Sortie = Join-Path $dossier ('banc-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')
}
$dossierSortie = Split-Path -Parent $Sortie
if (-not (Test-Path $dossierSortie)) { New-Item -ItemType Directory -Path $dossierSortie | Out-Null }

# --- 1. resoudre le fournisseur ------------------------------------------------
$url = $Fournisseur
$processusRuntime = $null

if (-not $url -and -not $Modele) {
  Write-Host '[ECHEC] donnez -Modele (fichier .gguf) ou -Fournisseur (url OpenAI-compatible).' -ForegroundColor Red
  exit 1
}

if (-not $url) {
  if (-not (Test-Path $Modele)) { Write-Host "[ECHEC] modele introuvable : $Modele" -ForegroundColor Red; exit 1 }
  if (-not $RuntimeExe) {
    $candidats = @(
      (Join-Path $racine 'runtime\llama-server.exe'),
      (Join-Path $racine 'runtime\llama-server'),
      (Join-Path $racine 'resources\runtime\llama-server.exe')
    )
    $RuntimeExe = $candidats | Where-Object { Test-Path $_ } | Select-Object -First 1
  }
  if (-not $RuntimeExe -or -not (Test-Path $RuntimeExe)) {
    Write-Host '[ECHEC] llama-server introuvable : passez -RuntimeExe.' -ForegroundColor Red
    Write-Host '        (ou lancez le runtime a la main et utilisez -Fournisseur)' -ForegroundColor Yellow
    exit 2
  }
  Write-Host ("[1/4] demarrage du runtime : " + $RuntimeExe) -ForegroundColor Cyan
  $argsRuntime = @('-m', $Modele, '--host', '127.0.0.1', '--port', "$Port", '-c', "$Contexte", '-ngl', '0')
  $processusRuntime = Start-Process -FilePath $RuntimeExe -ArgumentList $argsRuntime -PassThru -WindowStyle Hidden
  $url = "http://127.0.0.1:$Port/v1"
}

# --- 2. attendre que le fournisseur reponde ------------------------------------
Write-Host ("[2/4] attente du fournisseur " + $url) -ForegroundColor Cyan
$sante = ($url -replace '/v1/?$', '') + '/health'
$pret = $false
for ($i = 0; $i -lt 180; $i++) {
  try {
    Invoke-RestMethod -Uri $sante -TimeoutSec 2 | Out-Null
    $pret = $true; break
  } catch { Start-Sleep -Milliseconds 1000 }
}
if (-not $pret) {
  Write-Host '[NON MESURE] le fournisseur ne repond pas : aucun chiffre ne sera invente.' -ForegroundColor Red
  if ($processusRuntime) { try { Stop-Process -Id $processusRuntime.Id -Force } catch (_) {} }
  exit 2
}

if (-not $NomModele) {
  try {
    $m = Invoke-RestMethod -Uri (($url -replace '/v1/?$', '') + '/v1/models') -TimeoutSec 5
    $NomModele = @($m.data)[0].id
  } catch { $NomModele = '(modele du runtime)' }
}
if (-not $NomModele) { $NomModele = '(modele du runtime)' }

# --- 3. lancer le banc en echantillonnant la RAM du runtime --------------------
Write-Host ("[3/4] banc : modele=" + $NomModele + " profil=" + $(if ($Profil) { $Profil } else { 'auto' })) -ForegroundColor Cyan
$arguments = @($banc, '--real', $url, '--model', $NomModele, '--json', $Sortie)
if ($Only) { $arguments += @('--only', $Only) }
if ($Profil) { $env:SUDO_PROFIL_FORCE = $Profil }

# Enfant node en tache de fond pour pouvoir echantillonner la RAM pendant qu il tourne.
$sortieLog = Join-Path $dossierSortie 'banc-console.txt'
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = (Get-Command node).Source
$psi.Arguments = ($arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.WorkingDirectory = $racine
$p = New-Object System.Diagnostics.Process
$p.StartInfo = $psi
$p.Start() | Out-Null

$picRamMo = 0
$pidRuntime = if ($processusRuntime) { $processusRuntime.Id } else { 0 }
while (-not $p.HasExited) {
  Start-Sleep -Milliseconds 500
  try {
    if ($pidRuntime -gt 0) {
      $proc = Get-Process -Id $pidRuntime -ErrorAction SilentlyContinue
      if ($proc) { $mo = [math]::Round($proc.WorkingSet64 / 1MB); if ($mo -gt $picRamMo) { $picRamMo = $mo } }
    } else {
      # runtime lance hors de ce script : on prend le plus gros processus llama-server
      $procs = Get-Process -Name 'llama-server' -ErrorAction SilentlyContinue
      foreach ($q in $procs) { $mo = [math]::Round($q.WorkingSet64 / 1MB); if ($mo -gt $picRamMo) { $picRamMo = $mo } }
    }
  } catch (_) {}
}
$stdout = $p.StandardOutput.ReadToEnd()
$stderr = $p.StandardError.ReadToEnd()
$code = $p.ExitCode
$stdout | Tee-Object -FilePath $sortieLog | Write-Host
if ($stderr) { Write-Host $stderr -ForegroundColor DarkYellow }

# --- 4. RAM dans le JSON + resume ---------------------------------------------
if ($picRamMo -gt 0) {
  try {
    $j = Get-Content -Raw -Path $Sortie | ConvertFrom-Json
    $j.measures.ramPicRuntimeMo = $picRamMo
    $j.measures.ramPicRuntimeWhy = 'echantillonne par scripts/agent-bench-real.ps1 toutes les 500 ms'
    $j | ConvertTo-Json -Depth 12 | Set-Content -Path $Sortie -Encoding UTF8
    Write-Host ("[4/4] pic de RAM du runtime : " + $picRamMo + " Mo") -ForegroundColor Cyan
  } catch { Write-Host '[ATTENTION] RAM non ecrite dans le JSON (banc deja ecrit).' -ForegroundColor Yellow }
} else {
  Write-Host '[ATTENTION] RAM du runtime non echantillonnee (fournisseur distant ?).' -ForegroundColor Yellow
}

if ($processusRuntime) { try { Stop-Process -Id $processusRuntime.Id -Force } catch (_) {} }

Write-Host ''
Write-Host ("Banc termine. JSON : " + $Sortie) -ForegroundColor Green
Write-Host ("Journal console : " + $sortieLog)
if ($code -ne 0) { Write-Host ("[ECHEC] le banc a retourne " + $code) -ForegroundColor Red }
exit $code
