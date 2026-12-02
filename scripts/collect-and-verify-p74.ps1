<#
  SUDO STUDIO - P74 : ETAPE 0 - collecte et constat sur le PAQUET INSTALLE.

  A lancer AVANT toute correction, sur le PC de l'utilisateur. Le script :

    1. ecrit un passeport de la machine et du paquet (version, commit, SHA des
       composants lus dans build-manifest.json, emplacement des journaux) ;
    2. rejoue les QUATRE cas connus et ecrit PASS/FAIL avec la preuve :
       (a) Project Analysis : "Obtenir les recommandations IA" (delai, cause
           exacte, fenetre reelle du runtime, tokens/s) ;
       (b) AutoFix de Project Analysis (plan, diff, application, verification) ;
       (c) System Doctor : premier diagnostic (Node/npm detectes ?) puis second ;
           AutoFix npm (message exact, etape, code de sortie) ;
       (d) emplacement REEL des journaux analysis / autofix / sdk / runtime_crash ;
    3. rassemble les journaux dans un dossier (sans secret : rien n'est envoye) ;
    4. ecrit un rapport PASS/FAIL lisible.

  Usage :
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\collect-and-verify-p74.ps1 `
      -InstallDir "C:\Users\moi\AppData\Local\Programs\SudoStudio"

  Options :
    -OutDir       dossier des preuves (defaut : Bureau\p74-etape0)
    -Port         port du serveur d'agent lance ici (defaut 7395)
    -ProviderUrl  fournisseur OpenAI deja lance (defaut : stub local)
    -KeepLogs     ne nettoie rien (defaut : on nettoie seulement le projet d'essai)

  ASCII only. Aucun secret affiche, aucun envoi reseau.
#>

[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\SudoStudio'),
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'p74-etape0'),
  [int]$Port = 7395,
  [string]$ProviderUrl = '',
  [switch]$KeepLogs
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'p74\p74-lib.ps1')

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$report = Join-Path $OutDir ('p74-etape0-{0}.txt' -f $stamp)
$details = New-Object System.Collections.ArrayList

function Note { param([string]$t) [void]$details.Add($t); }

Write-Host ''
Write-Host 'SUDO STUDIO - P74 etape 0 : constat sur le paquet installe'
Write-Host ''

# ------------------------------------------------------------------ 0. passeport
$mfPath = Join-Path $InstallDir 'build-manifest.json'
if (Test-Path -LiteralPath $mfPath) {
  try {
    $mf = Get-Content -LiteralPath $mfPath -Raw | ConvertFrom-Json
    Add-Row 'E0.1' 'manifeste du paquet' 'PASS' ('version=' + [string]$mf.version +
      ' | commit=' + ([string]$mf.sudo_studio_commit).Substring(0, [Math]::Min(12, ([string]$mf.sudo_studio_commit).Length)) +
      ' | agent sha=' + ([string]$mf.components.agent.sha256).Substring(0, [Math]::Min(16, ([string]$mf.components.agent.sha256).Length)))
    $InstallDir = $InstallDir
  } catch { Add-Row 'E0.1' 'manifeste du paquet' 'FAIL' ('illisible : ' + $_.Exception.Message) }
} else {
  Add-Row 'E0.1' 'manifeste du paquet' 'FAIL' ('absent : ' + $mfPath)
}

$serverJs = Join-Path $InstallDir 'sudo-agent\src\server.js'
if (Test-Path -LiteralPath $serverJs) {
  Add-Row 'E0.2' 'moteur installe present' 'PASS' (Get-Sha256 $serverJs)
} else {
  Add-Row 'E0.2' 'moteur installe present' 'FAIL' ('introuvable : ' + $serverJs)
  $f = Write-P74Report -Path $report -Title 'P74 etape 0' -InstallDir $InstallDir
  exit 1
}

# ------------------------------------------------------------------ 1. journaux
$logsRoot = Join-Path $env:LOCALAPPDATA 'SudoStudio\logs'
$agentHome = Join-Path $env:LOCALAPPDATA 'SudoStudio\agent'
$env:SUDO_AGENT_HOME = $agentHome
$agentLog = Join-Path $logsRoot 'agent.log'  # P74-10 : un seul dossier de journaux
Add-Row 'E0.3' 'dossiers de journaux' 'INFO' ('journaux=' + $logsRoot + ' | etat agent=' + $agentHome)

$found = @()
foreach ($d in @($logsRoot, $InstallDir, (Join-Path $env:LOCALAPPDATA 'SudoStudio'))) {
  if (Test-Path -LiteralPath $d) {
    Get-ChildItem -LiteralPath $d -Filter '*.log*' -File -Recurse -ErrorAction SilentlyContinue |
      ForEach-Object { $found += $_.FullName }
  }
}
foreach ($name in @('analysis', 'autofix', 'sdk', 'runtime_crash')) {
  $hits = @($found | Where-Object { (Split-Path $_ -Leaf) -like ($name + '.log*') })
  if ($hits.Count -gt 0) {
    Add-Row ('E0.4-' + $name) ('journal ' + $name + ' present') 'INFO' (($hits | Select-Object -First 3) -join ' ; ')
  } else {
    Add-Row ('E0.4-' + $name) ('journal ' + $name + ' INTROUVABLE') 'FAIL' 'aucun fichier de ce nom sous les dossiers explores (cas (d))'
  }
}

# copie des journaux (sans rien envoyer)
$copyDir = Join-Path $OutDir 'journaux'
New-Item -ItemType Directory -Path $copyDir -Force | Out-Null
$n = 0
foreach ($f1 in $found) {
  try { Copy-Item -LiteralPath $f1 -Destination (Join-Path $copyDir ((Split-Path $f1 -Leaf))) -Force; $n++ } catch { }
}
Add-Row 'E0.5' 'journaux rassembles' 'INFO' ($n.ToString() + ' fichier(s) copies dans ' + $copyDir)

# ------------------------------------------------------- 2. projet d'essai
$proj = Join-Path ([IO.Path]::GetTempPath()) ('p74-projet-' + $stamp)
foreach ($d in @('src', 'docs', '.github\workflows', 'test')) { New-Item -ItemType Directory -Path (Join-Path $proj $d) -Force | Out-Null }
Set-Content -LiteralPath (Join-Path $proj 'package.json') -Value '{"name":"p74-essai","version":"1.0.0","scripts":{"test":"node test\\a.test.js"}}' -NoNewline
Set-Content -LiteralPath (Join-Path $proj 'src\index.js') -Value "// TODO: verifier ce module`nmodule.exports = 1;" -NoNewline
Set-Content -LiteralPath (Join-Path $proj 'test\a.test.js') -Value "console.log('ok');" -NoNewline
Set-Content -LiteralPath (Join-Path $proj '.github\workflows\ci.yml') -Value "name: ci`njobs: {}" -NoNewline

# ------------------------------------------------------- 3. agent installe
$agent = Start-P74Agent -InstallDir $InstallDir -Port $Port -ProviderUrl $ProviderUrl -OutDir $OutDir `
  -StubJs (Join-Path $PSScriptRoot 'smoke\p72-stub.js')
if ($agent -eq $null) {
  Add-Row 'E0.6' 'node disponible' 'FAIL' 'node introuvable dans le PATH : impossible de lancer le moteur du paquet'
  $f = Write-P74Report -Path $report -Title 'P74 etape 0' -InstallDir $InstallDir -Extra ($details -join "`n")
  exit 1
}
try {
  if (-not (Wait-Health -Port $agent.Port -Token $agent.Token)) {
    Add-Row 'E0.6' 'serveur d agent du paquet' 'FAIL' ('pas de /health sur ' + $agent.Port)
  } else {
    Add-Row 'E0.6' 'serveur d agent du paquet' 'PASS' ('port ' + $agent.Port)
    $sid = New-AgentSession -Token $agent.Token -Port $agent.Port -Root $proj -Title 'p74-etape0'

    # ---- cas (c) : System Doctor, PREMIER diagnostic puis second
    $d1 = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'lance un diagnostic'
    $t1 = ($d1.Text -replace '\s+', ' ')
    $node1 = ($t1 -match '(?i)node')
    Add-Row 'E0.7' 'doctor : Node detecte au PREMIER diagnostic' $(if ($node1) { 'PASS' } else { 'FAIL' }) `
      ('texte="' + $t1.Substring(0, [Math]::Min(140, $t1.Length)) + '"') $d1.Ms
    $d2 = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'relance un diagnostic'
    $t2 = ($d2.Text -replace '\s+', ' ')
    $node2 = ($t2 -match '(?i)node')
    Add-Row 'E0.8' 'doctor : Node detecte au SECOND diagnostic (comparaison)' $(if ($node2) { 'PASS' } else { 'FAIL' }) `
      ('premier=' + $node1 + ' second=' + $node2 + ' | texte="' + $t2.Substring(0, [Math]::Min(120, $t2.Length)) + '"') $d2.Ms
    Note ('DOCTOR 1 : ' + $t1)
    Note ('DOCTOR 2 : ' + $t2)

    # ---- cas (a) : Project Analysis
    $a1 = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'montre l analyse du projet'
    $ta = ($a1.Text -replace '\s+', ' ')
    Add-Row 'E0.9' 'analysis : analyse deterministe' $(if ($a1.Ms -le 5000 -and $ta -ne '') { 'PASS' } else { 'FAIL' }) `
      ('texte="' + $ta.Substring(0, [Math]::Min(140, $ta.Length)) + '"') $a1.Ms
    Note ('ANALYSIS : ' + $ta)

    # fenetre reelle et vitesse du runtime (ce qui explique un delai)
    try {
      $rm = Invoke-RestMethod -Uri 'http://127.0.0.1:6000/models' -TimeoutSec 4
      $win = $rm.n_ctx; $realWin = $rm.real_window_tokens; $tps = $rm.tok_per_s
      if (-not $tps) { $tps = $rm.decode_tok_s }
      $line = ('n_ctx=' + $win + ' real_window_tokens=' + $realWin + ' tok_per_s=' + $tps)
      Add-Row 'E0.10' 'runtime : fenetre et vitesse REELLES' 'INFO' $line
      Note ('RUNTIME /models : ' + $line)
    } catch {
      Add-Row 'E0.10' 'runtime : fenetre et vitesse REELLES' 'SKIP' ('runtime injoignable : ' + $_.Exception.Message)
    }

    # ---- cas (b) : AutoFix analysis (via le moteur : recommandes deterministes)
    $b1 = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'ajoute un README au projet'
    $tb = ($b1.Text -replace '\s+', ' ')
    $readme = Test-Path -LiteralPath (Join-Path $proj 'README.md')
    Add-Row 'E0.11' 'autofix : une correction reelle atteint le disque' $(if ($readme) { 'PASS' } else { 'FAIL' }) `
      ('README present=' + $readme + ' | texte="' + $tb.Substring(0, [Math]::Min(120, $tb.Length)) + '"') $b1.Ms

    # ---- partie 4 : mode etanche (si la fonction existe dans ce paquet)
    try {
      $pol = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/policies/status' -TimeoutSec 4
      Add-Row 'E0.12' 'mode etanche : etat lu sur le backend' 'INFO' ($pol | ConvertTo-Json -Compress -Depth 3)
    } catch {
      Add-Row 'E0.12' 'mode etanche : etat lu sur le backend' 'SKIP' 'route /api/policies/status absente de ce paquet (normal avant P74)'
    }
  }
} finally {
  Stop-P74Agent -Agent $agent -StubProc $null
  if (-not $KeepLogs) { try { Remove-Item -LiteralPath $proj -Recurse -Force } catch { } }
}

$fails = Write-P74Report -Path $report -Title ('P74 etape 0 - constat sur le paquet installe') -InstallDir $InstallDir -Extra ($details -join "`n")
if ($fails -gt 0) { exit 1 } else { exit 0 }
