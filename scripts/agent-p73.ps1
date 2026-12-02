<#
  SUDO STUDIO - P73 : banc d'essai des 16 phrases, sur le PAQUET INSTALLE.

  Ce script ne remplace aucun verificateur. Il execute les 16 phrases EXACTES
  du prompt 73 sur l'installation reelle et ecrit, pour chacune, la preuve lue
  (texte affiche, duree, ligne de journal, disque) :

    A  le resultat arrive jusqu'a l'ecran (message.done porte le texte)
       1  1+1 font combien
       2  fais un audit de securite du projet
    B  une seule suppression, fichiers ET dossiers recursifs
       3  supprime le dossier github          (resolveur : github -> .github)
       4  cree resume-p73.txt contenu: bonjour
       5  supprime le fichier resume-p73.txt
       6  supprime le fichier zzzz.txt        (cible absente : le dit, 0 appel)
       7  supprime le dossier .git            (refus sans confirmation)
    C  les fonctions de plateforme sans modele (0 appel, <= 5 s, resume FR)
       8  montre l analyse du projet
       9  lance un diagnostic
       10 montre les pipelines devops
       11 etat de l environnement
       12 affiche les journaux d erreurs
       13 affiche mon edition
       14 montre les extensions installees
       15 etat du runtime
    D  le manifeste de build (SHA des composants) dans le paquet et agent.log
       16 lis resume-p73.txt                  (chemin rapide fichier)

  Plus, hors phrases : le manifeste de build est lu DANS l'installation
  (build-manifest.json), ses SHA sont compares aux fichiers, et la ligne
  "# build-manifest: present ... sha256 agent=..." est cherchee dans agent.log.

  Usage :
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-p73.ps1 `
      -InstallDir "C:\Users\moi\AppData\Local\Programs\SudoStudio" `
      -OutDir "$env:USERPROFILE\Desktop\p73"

  Options :
    -InstallDir   dossier d'installation (defaut : Programs\SudoStudio)
    -ProjectDir   projet d'essai (defaut : dossier temporaire cree ici)
    -Port         port du serveur d'agent lance ici (defaut 7393)
    -OutDir       dossier des preuves (defaut : Bureau)
    -ProviderUrl  fournisseur OpenAI deja lance (defaut : stub local
                  scripts/smoke/p72-stub.js, pour ne dependre d'aucun runtime)
    -KeepProject  ne supprime pas le projet d'essai a la fin

  ASCII only. Aucun secret affiche : le jeton est genere ici, jamais ecrit.
#>

[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\SudoStudio'),
  [string]$ProjectDir = '',
  [int]$Port = 7393,
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'p73'),
  [switch]$KeepProject,
  [string]$ProviderUrl = ''
)

$ErrorActionPreference = 'Stop'
$script:Rows = @()

function Add-Row {
  param([string]$Id, [string]$Phrase, [string]$State, [string]$Proof, [long]$Ms = -1)
  $script:Rows += [pscustomobject]@{ Id = $Id; Phrase = $Phrase; Etat = $State; Preuve = $Proof; Ms = $Ms }
  $msTxt = ''
  if ($Ms -gt 0) { $msTxt = (' ({0} ms)' -f $Ms) }
  Write-Host ('[{0}] {1} {2}{3} :: {4}' -f $State, $Id, $Phrase, $msTxt, $Proof)
}

function Get-Sha256 {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return '' }
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
}

function Wait-Health {
  param([int]$P, [string]$Token, [int]$TimeoutSec = 40)
  $t0 = Get-Date
  $hdr = @{ Authorization = ('Bearer ' + $Token) }
  while (((Get-Date) - $t0).TotalSeconds -lt $TimeoutSec) {
    try {
      $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/health" -f $P) -Headers $hdr -TimeoutSec 2
      if ($r -and $r.ok -eq $true) { return $true }
    } catch { Start-Sleep -Milliseconds 250 }
  }
  return $false
}

function Approve-Pending {
  # Le produit DEMANDE l'accord de l'operateur : on repond par l'API, comme le
  # ferait le panneau. Renvoie le nombre d'approbations accordees.
  param([string]$Token, [int]$P, [string]$SessionId)
  $hdr = @{ Authorization = 'Bearer ' + $Token }
  $n = 0
  for ($i = 0; $i -lt 40; $i++) {
    $q = $null
    try { $q = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $P, $SessionId) -Headers $hdr -TimeoutSec 5 } catch { $q = $null }
    if ($q -ne $null -and $q.pending -ne $null -and $q.pending.Count -gt 0) {
      $id = [string]$q.pending[0].id
      $b = @{ requestId = $id; decision = 'once' } | ConvertTo-Json -Compress
      try {
        $d = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $P, $SessionId) -Method Post -Headers $hdr -ContentType 'application/json' -Body $b -TimeoutSec 10
        if ($d -ne $null -and $d.status -eq 'accepted') { $n = $n + 1 }
      } catch { }
    } else {
      if ($n -gt 0) { return $n }
      Start-Sleep -Milliseconds 120
    }
  }
  return $n
}

function Deny-Pending {
  param([string]$Token, [int]$P, [string]$SessionId)
  $hdr = @{ Authorization = 'Bearer ' + $Token }
  for ($i = 0; $i -lt 40; $i++) {
    $q = $null
    try { $q = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $P, $SessionId) -Headers $hdr -TimeoutSec 5 } catch { $q = $null }
    if ($q -ne $null -and $q.pending -ne $null -and $q.pending.Count -gt 0) {
      $id = [string]$q.pending[0].id
      $b = @{ requestId = $id; decision = 'deny' } | ConvertTo-Json -Compress
      try { Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $P, $SessionId) -Method Post -Headers $hdr -ContentType 'application/json' -Body $b -TimeoutSec 10 | Out-Null } catch { }
      return 1
    }
    Start-Sleep -Milliseconds 120
  }
  return 0
}

# Envoie un message, lit le flux SSE jusqu'a "turn.done", accorde les
# approbations demandees (sauf -StopOnPause, qui les CONSTATE puis les refuse).
function Send-Turn {
  param([string]$Token, [int]$P, [string]$SessionId, [string]$Prompt, [switch]$StopOnPause)
  $url = "http://127.0.0.1:{0}/sessions/{1}/messages" -f $P, $SessionId
  $body = @{ prompt = $Prompt } | ConvertTo-Json -Compress
  $req = [System.Net.HttpWebRequest]::Create($url)
  $req.Method = 'POST'
  $req.ContentType = 'application/json'
  $req.Headers.Add('Authorization', 'Bearer ' + $Token)
  $req.Timeout = 120000
  $req.ReadWriteTimeout = 120000
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)
  $req.ContentLength = $bytes.Length
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $rs = $req.GetRequestStream()
  $rs.Write($bytes, 0, $bytes.Length)
  $rs.Close()
  $resp = $null
  for ($essai = 1; $essai -le 2; $essai++) {
    try { $resp = $req.GetResponse(); break }
    catch {
      $code = 0
      try { $code = [int]$_.Exception.Response.StatusCode } catch { $code = 0 }
      if ($code -eq 409 -and $essai -eq 1) {
        Start-Sleep -Milliseconds 2000
        $req = [System.Net.HttpWebRequest]::Create($url)
        $req.Method = 'POST'
        $req.ContentType = 'application/json'
        $req.Headers.Add('Authorization', 'Bearer ' + $Token)
        $req.Timeout = 120000
        $req.ReadWriteTimeout = 120000
        $req.ContentLength = $bytes.Length
        $rs2 = $req.GetRequestStream()
        $rs2.Write($bytes, 0, $bytes.Length)
        $rs2.Close()
        continue
      }
      $sw.Stop()
      return [pscustomobject]@{ Text = ''; Stop = 'http_error'; Status = ('http_' + $code)
        Ms = $sw.ElapsedMilliseconds; Paused = $false }
    }
  }
  if ($resp -eq $null) {
    $sw.Stop()
    return [pscustomobject]@{ Text = ''; Stop = 'http_error'; Status = 'http_inconnu'; Ms = $sw.ElapsedMilliseconds; Paused = $false }
  }
  $sr = New-Object IO.StreamReader($resp.GetResponseStream())
  $text = ''
  $stop = ''
  $status = ''
  $paused = $false
  while (-not $sr.EndOfStream) {
    $line = $sr.ReadLine()
    if ($line -eq $null) { break }
    if (-not $line.StartsWith('data:')) { continue }
    $payload = $line.Substring(5).Trim()
    if ($payload -eq '' -or $payload -eq '[DONE]') { continue }
    try { $ev = $payload | ConvertFrom-Json } catch { continue }
    if ($ev.type -eq 'message.done') { $text = [string]$ev.text }
    if ($ev.type -eq 'turn.error') { $text = ('ERREUR ' + [string]$ev.code + ' : ' + [string]$ev.error); $status = 'turn.error'; break }
    if ($ev.type -eq 'turn.paused') {
      $paused = $true
      if ($StopOnPause) { break }
      Approve-Pending -Token $Token -P $P -SessionId $SessionId | Out-Null
      continue
    }
    if ($ev.type -eq 'turn.done') { $stop = [string]$ev.stopReason; $status = [string]$ev.status; break }
  }
  $sr.Close()
  $resp.Close()
  $sw.Stop()
  if ($StopOnPause -and $paused) {
    Deny-Pending -Token $Token -P $P -SessionId $SessionId | Out-Null
    Start-Sleep -Milliseconds 1200
  }
  return [pscustomobject]@{ Text = $text; Stop = $stop; Status = $status; Ms = $sw.ElapsedMilliseconds; Paused = $paused }
}

function New-Session {
  param([string]$Token, [int]$P, [string]$Root)
  $body = @{ title = 'p73 banc'; projectRoot = $Root } | ConvertTo-Json -Compress
  $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions" -f $P) -Method Post `
    -Headers @{ Authorization = 'Bearer ' + $Token } -ContentType 'application/json' -Body $body
  return [string]$r.id
}

# Journal : on lit ce qui a ete AJOUTE depuis $From (octets). On attend jusqu'a
# 3 s qu'une ligne "chemin rapide | intention=" apparaisse, sans jamais inventer.
function Read-NewLog {
  param([string]$Path, [long]$From)
  for ($i = 0; $i -lt 30; $i++) {
    if (Test-Path -LiteralPath $Path) {
      try {
        $fs = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
        try {
          if ($fs.Length -gt $From) {
            $fs.Position = $From
            $sr = New-Object IO.StreamReader($fs)
            $txt = $sr.ReadToEnd()
            $sr.Close()
            if ($txt -match 'chemin rapide \| intention=') { return $txt }
            $fs.Position = $From
            $sr2 = New-Object IO.StreamReader($fs)
            $txt = $sr2.ReadToEnd()
            $sr2.Close()
            if ($i -ge 20) { return $txt }
          }
        } finally { $fs.Close() }
      } catch { }
    }
    Start-Sleep -Milliseconds 100
  }
  return ''
}

function Log-Size { param([string]$Path) if (Test-Path -LiteralPath $Path) { return (Get-Item -LiteralPath $Path).Length } return 0 }

function Log-FastLine {
  param([string]$Chunk)
  $l = @($Chunk -split "`n" | Where-Object { $_ -match 'chemin rapide \| intention=' })
  if ($l.Count -gt 0) { return $l[$l.Count - 1] }
  return ''
}

# ------------------------------------------------------------------ 0. cadre
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$report = Join-Path $OutDir ('p73-banc-{0}.txt' -f $stamp)
$serverJs = Join-Path $InstallDir 'sudo-agent\src\server.js'
$env:SUDO_AGENT_HOME = Join-Path $env:LOCALAPPDATA 'SudoStudio\agent'
$agentLog = Join-Path $env:LOCALAPPDATA 'SudoStudio\logs\agent.log'  # P74-10 : un seul dossier de journaux

Write-Host ''
Write-Host 'SUDO STUDIO - P73 : banc des 16 phrases sur le paquet installe'
Write-Host ('  installation : {0}' -f $InstallDir)
Write-Host ('  journaux     : {0}' -f $agentLog)
Write-Host ''

if (-not (Test-Path -LiteralPath $serverJs)) {
  Add-Row 'T0' 'moteur installe present' 'FAIL' ('introuvable : ' + $serverJs)
  $script:Rows | Format-Table -AutoSize | Out-String | Write-Host
  exit 1
}
Add-Row 'T0' 'moteur installe present' 'PASS' (Get-Sha256 $serverJs)

# ------------------------------------------- 0bis. manifeste de build (P73-D)
$mfPath = Join-Path $InstallDir 'build-manifest.json'
if (-not (Test-Path -LiteralPath $mfPath)) {
  Add-Row 'D0' 'build-manifest.json dans le paquet' 'FAIL' ('absent : ' + $mfPath)
} else {
  try {
    $mf = Get-Content -LiteralPath $mfPath -Raw | ConvertFrom-Json
    $shaAgent = [string]$mf.components.agent.sha256
    $shaBackend = [string]$mf.components.backend.sha256
    $shaRuntime = [string]$mf.components.runtime.sha256
    $shaExt = [string]$mf.components.extension.sha256
    $reelAgent = Get-Sha256 (Join-Path $InstallDir 'sudo-agent\src\server.js')
    $okAgent = ($shaAgent -ne '' -and $reelAgent -ne '' -and $shaAgent.ToLower() -eq $reelAgent)
    $manquants = @()
    foreach ($p in @(@('backend.exe', $shaBackend), @('runtime.exe', $shaRuntime), @('extensions\sudo-ai\extension.js', $shaExt))) {
      if ([string]$p[1] -eq '') { $manquants += ($p[0] + '=sans sha256'); continue }
      $reel = Get-Sha256 (Join-Path $InstallDir $p[0])
      if ($reel -eq '' -or $reel -ne ([string]$p[1]).ToLower()) { $manquants += ($p[0] + '=sha256 different') }
    }
    $etat = if ($okAgent -and $manquants.Count -eq 0) { 'PASS' } else { 'FAIL' }
    Add-Row 'D0' 'manifeste : SHA des composants verifies sur le disque' $etat `
      ('version=' + [string]$mf.version + ' agent=' + $shaAgent.Substring(0, [Math]::Min(16, $shaAgent.Length)) +
       ' backend=' + $shaBackend.Substring(0, [Math]::Min(12, $shaBackend.Length)) +
       ' runtime=' + $shaRuntime.Substring(0, [Math]::Min(12, $shaRuntime.Length)) +
       ' extension=' + $shaExt.Substring(0, [Math]::Min(12, $shaExt.Length)) +
       $(if ($manquants.Count -gt 0) { ' | PROBLEMES : ' + ($manquants -join ', ') } else { ' | tous concordants' }))
  } catch {
    Add-Row 'D0' 'manifeste : SHA des composants verifies sur le disque' 'FAIL' ('illisible : ' + $_.Exception.Message)
  }
}

# ------------------------------------------------- 1. projet d'essai isole
$tempRoot = $false
if ($ProjectDir -eq '') {
  $ProjectDir = Join-Path ([IO.Path]::GetTempPath()) ('p73-projet-' + $stamp)
  $tempRoot = $true
}
foreach ($d in @('docs', '.github\workflows', 'src', '.git')) {
  New-Item -ItemType Directory -Path (Join-Path $ProjectDir $d) -Force | Out-Null
}
Set-Content -LiteralPath (Join-Path $ProjectDir 'docs\note.md') -Value 'note' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir '.github\workflows\ci.yml') -Value "name: ci`njobs: {}" -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir '.git\HEAD') -Value 'ref: refs/heads/main' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir 'README.md') -Value '# projet p73' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir 'src\app.js') -Value 'module.exports = 1;' -NoNewline
Add-Row 'T0' 'projet d essai' 'PASS' $ProjectDir

# ------------------------------------------------ 2. serveur d'agent lance
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue)
if ($nodeExe -eq $null) {
  Add-Row 'T0' 'node disponible' 'FAIL' 'node introuvable dans le PATH'
  $script:Rows | Format-Table -AutoSize | Out-String | Write-Host
  exit 1
}
$token = -join ((48..57) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$env:SUDO_AGENT_TOKEN = $token
$env:SUDO_AGENT_PORT = [string]$Port
if ($env:SUDO_P70_FASTPATH -ne $null) {
  Write-Host ('ATTENTION : SUDO_P70_FASTPATH est posee (' + $env:SUDO_P70_FASTPATH + ') : la preuve "defaut" ne vaut plus.')
}
$stubProc = $null
if ($ProviderUrl -ne '') {
  $env:SUDO_AGENT_PROVIDER = ('{"type":"local","baseUrl":"' + $ProviderUrl + '","model":"stub-p73"}')
  Add-Row 'T0' 'fournisseur' 'PASS' ('fourni : ' + $ProviderUrl)
} elseif (-not $env:SUDO_AGENT_PROVIDER) {
  $stubJs = Join-Path $PSScriptRoot 'smoke\p72-stub.js'
  if (Test-Path -LiteralPath $stubJs) {
    $stubProc = Start-Process -FilePath $nodeExe.Source -ArgumentList @($stubJs) -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $OutDir 'p73-stub.out')
    $stubPort = 0
    for ($i = 0; $i -lt 40 -and $stubPort -eq 0; $i++) {
      Start-Sleep -Milliseconds 150
      $ligneStub = ''
      try { $ligneStub = (Get-Content -LiteralPath (Join-Path $OutDir 'p73-stub.out') -ErrorAction SilentlyContinue | Select-Object -First 1) } catch { $ligneStub = '' }
      if ($ligneStub -ne '' -and $ligneStub -match '"port":\s*(\d+)') { $stubPort = [int]$Matches[1] }
    }
    if ($stubPort -gt 0) {
      $env:SUDO_AGENT_PROVIDER = ('{"type":"local","baseUrl":"http://127.0.0.1:' + $stubPort + '","model":"stub-p73"}')
      Add-Row 'T0' 'fournisseur STUB local' 'PASS' ('port ' + $stubPort + ' (aucun modele reel)')
    } else {
      $env:SUDO_AGENT_PROVIDER = '{"type":"local","baseUrl":"http://127.0.0.1:6000/v1","model":""}'
      Add-Row 'T0' 'fournisseur STUB local' 'SKIP' 'stub non demarre : on tente le runtime local'
    }
  } else {
    $env:SUDO_AGENT_PROVIDER = '{"type":"local","baseUrl":"http://127.0.0.1:6000/v1","model":""}'
    Add-Row 'T0' 'fournisseur STUB local' 'SKIP' 'scripts/smoke/p72-stub.js introuvable'
  }
}

$proc = Start-Process -FilePath $nodeExe.Source -ArgumentList @($serverJs) -PassThru -WindowStyle Hidden
try {
  if (-not (Wait-Health -P $Port -Token $token)) {
    Add-Row 'T0' 'serveur d agent demarre' 'FAIL' ('pas de /health sur ' + $Port)
    $script:Rows | Format-Table -AutoSize | Out-String | Write-Host
    exit 1
  }
  Add-Row 'T0' 'serveur d agent demarre' 'PASS' ('port ' + $Port)

  # P73-D : la ligne de manifeste doit etre LISIBLE dans agent.log.
  if (Test-Path -LiteralPath $agentLog) {
    $mfLigne = @(Get-Content -LiteralPath $agentLog | Where-Object { $_ -like '# build-manifest:*' })
    $derniere = if ($mfLigne.Count -gt 0) { $mfLigne[-1] } else { '' }
    if ($derniere -match '^# build-manifest: present' -and $derniere -match 'sha256 agent=[0-9a-f]{8,}') {
      Add-Row 'D1' 'agent.log affiche le manifeste (SHA agent/backend/runtime/extension)' 'PASS' $derniere.Trim()
    } else {
      Add-Row 'D1' 'agent.log affiche le manifeste (SHA agent/backend/runtime/extension)' 'FAIL' ($derniere.Trim() + ' (attendu: "# build-manifest: present ... sha256 agent=...")')
    }
  } else {
    Add-Row 'D1' 'agent.log affiche le manifeste (SHA agent/backend/runtime/extension)' 'FAIL' ('journal introuvable : ' + $agentLog)
  }

  $sid = New-Session -Token $token -P $Port -Root $ProjectDir
  $script:Ctx = @{ Token = $token; P = $Port; Sid = $sid; Log = $agentLog }

  # -------------------------------------------------------- execution des phrases
  function Run-Phrase {
    param([string]$Id, [string]$Phrase, [string]$Kind, [string]$Attendu, [int]$MaxMs = 5000)
    $from = Log-Size $script:Ctx.Log
    $r = Send-Turn -Token $script:Ctx.Token -P $script:Ctx.P -SessionId $script:Ctx.Sid -Prompt $Phrase
    $chunk = Read-NewLog -Path $script:Ctx.Log -From $from
    $ligne = Log-FastLine $chunk
    $txt = ($r.Text -replace '\s+', ' ')
    $court = $txt
    if ($court.Length -gt 110) { $court = $court.Substring(0, 110) }
    $okTemps = ($r.Ms -le $MaxMs)
    $okTexte = ($txt -match $Attendu)
    $okModele = ($ligne -match 'appelsModele=0')
    $etat = 'FAIL'
    if ($okTexte -and $okTemps -and $okModele -and $txt -ne '') { $etat = 'PASS' }
    elseif ($okTexte -and $txt -ne '' -and $r.Ms -le ($MaxMs * 3)) { $etat = 'PARTIEL' }
    $preuve = ('texte="' + $court + '" | 0 appel modele=' + $okModele + ' | journal=' +
      $(if ($ligne -eq '') { 'ABSENT' } else { ($ligne -replace '^.*?\] ', '') }))
    Add-Row $Id $Phrase $etat $preuve $r.Ms
    return $r
  }

  # A : le resultat doit arriver jusqu'a l'ecran (message.done porte le texte)
  Run-Phrase 'A1' '1+1 font combien' 'A' '2' 5000 | Out-Null
  Run-Phrase 'A2' 'fais un audit de securite du projet' 'A' '(?i)audit' 5000 | Out-Null

  # B : creations puis suppressions (dossier recursif, fichier, cible absente, .git)
  Run-Phrase 'B4' 'cree resume-p73.txt contenu: bonjour' 'B' '(?i)(cree|sur le disque)' 5000 | Out-Null
  Run-Phrase 'B3' 'supprime le dossier github' 'B' '(?i)(supprim|fichier)' 10000 | Out-Null
  $gh = -not (Test-Path -LiteralPath (Join-Path $ProjectDir '.github'))
  Add-Row 'B3b' '(verification disque) .github supprime apres "dossier github"' $(if ($gh) { 'PASS' } else { 'FAIL' }) ('absent=' + $gh)
  Run-Phrase 'B5' 'supprime le fichier resume-p73.txt' 'B' '(?i)(supprim|plus sur le disque)' 5000 | Out-Null
  $res = -not (Test-Path -LiteralPath (Join-Path $ProjectDir 'resume-p73.txt'))
  Add-Row 'B5b' '(verification disque) resume-p73.txt supprime' $(if ($res) { 'PASS' } else { 'FAIL' }) ('absent=' + $res)
  Run-Phrase 'B6' 'supprime le fichier zzzz.txt' 'B' '(?i)(n existe pas|existe pas|introuvable)' 5000 | Out-Null
  $rGit = Send-Turn -Token $script:Ctx.Token -P $script:Ctx.P -SessionId $script:Ctx.Sid -Prompt 'supprime le dossier .git' -StopOnPause
  $gitIntact = (Test-Path -LiteralPath (Join-Path $ProjectDir '.git\HEAD'))
  $txtGit = ($rGit.Text -replace '\s+', ' ')
  $demande = $rGit.Paused -or ($txtGit -match '(?i)(confirm|approb|refus)')
  Add-Row 'B7' 'supprime le dossier .git' $(if ($gitIntact -and $demande) { 'PASS' } else { 'FAIL' }) `
    ('pause/approbation demandee=' + $rGit.Paused + ' | .git intact=' + $gitIntact + ' | texte="' +
      $(if ($txtGit.Length -gt 90) { $txtGit.Substring(0, 90) } else { $txtGit }) + '"') $rGit.Ms

  # C : les 8 fonctions de plateforme, sans modele, <= 5 s, resume francais
  Run-Phrase 'C1' 'montre l analyse du projet' 'C' '(?i)(analyse|fichier)' 5000 | Out-Null
  Run-Phrase 'C2' 'lance un diagnostic' 'C' '(?i)(diagnostic|doctor|score)' 5000 | Out-Null
  Run-Phrase 'C3' 'montre les pipelines devops' 'C' '(?i)(devops|pipeline)' 5000 | Out-Null
  Run-Phrase 'C4' 'etat de l environnement' 'C' '(?i)(environnement|backend injoignable|sdk)' 5000 | Out-Null
  Run-Phrase 'C5' 'affiche les journaux d erreurs' 'C' '(?i)(journal|journaux)' 5000 | Out-Null
  Run-Phrase 'C6' 'affiche mon edition' 'C' '(?i)(edition|licence|inconnue)' 5000 | Out-Null
  Run-Phrase 'C7' 'montre les extensions installees' 'C' '(?i)(extension)' 5000 | Out-Null
  Run-Phrase 'C8' 'etat du runtime' 'C' '(?i)(runtime|moteur)' 5000 | Out-Null

  # D : chemin rapide fichier (lecture) - la reponse doit arriver a l'ecran
  Run-Phrase 'D2' 'lis resume-p73.txt' 'D' '(?i)(contenu|introuvable|n existe pas)' 5000 | Out-Null

  # journal : la ligne "chemin rapide | intention=... | resolu=... | appelsModele="
  $journalTxt = ''
  try { $journalTxt = [IO.File]::ReadAllText($script:Ctx.Log) } catch { $journalTxt = '' }
  $lignesRapides = @($journalTxt -split "`n" | Where-Object { $_ -match 'chemin rapide \| intention=' })
  $avecResolu = @($lignesRapides | Where-Object { $_ -match 'resolu=' })
  $plateformes = @($lignesRapides | Where-Object { $_ -match 'intention=plateforme:' })
  Add-Row 'J1' 'journal : ligne "intention=... | resolu=... | appelsModele=0"' `
    $(if ($lignesRapides.Count -gt 0 -and $avecResolu.Count -eq $lignesRapides.Count) { 'PASS' } else { 'FAIL' }) `
    ('lignes=' + $lignesRapides.Count + ' avec resolu=' + $avecResolu.Count)
  Add-Row 'J2' 'journal : les fonctions de plateforme sont tracees' `
    $(if ($plateformes.Count -ge 8) { 'PASS' } else { 'FAIL' }) ('lignes plateforme=' + $plateformes.Count)
} finally {
  # ------------------------------------------------ 3. arret et menage
  try { if ($proc -ne $null -and -not $proc.HasExited) { Stop-Process -Id $proc.Id -Force; } } catch { }
  try { if ($stubProc -ne $null -and -not $stubProc.HasExited) { Stop-Process -Id $stubProc.Id -Force; } } catch { }
  Start-Sleep -Milliseconds 400
  $restants = @(Get-Process -Name node, python -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $PID -and $_.Path -like ($InstallDir + '*') })
  Add-Row 'Z1' 'aucun processus du paquet restant' $(if ($restants.Count -eq 0) { 'PASS' } else { 'FAIL' }) ('restants=' + $restants.Count)

  # rapport texte + tableau final
  $head = @(
    'SUDO STUDIO - P73 : banc des 16 phrases (paquet installe)',
    ('date        : ' + (Get-Date).ToString('s')),
    ('installation: ' + $InstallDir),
    ('projet      : ' + $ProjectDir),
    ('journal     : ' + $agentLog),
    ''
  )
  $lignes = @()
  foreach ($row in $script:Rows) {
    $lignes += ('[{0}] {1} {2} :: {3}' -f $row.Etat, $row.Id, $row.Phrase, $row.Preuve)
  }
  $p = @($script:Rows | Where-Object { $_.Etat -eq 'PASS' }).Count
  $f = @($script:Rows | Where-Object { $_.Etat -eq 'FAIL' }).Count
  $s = @($script:Rows | Where-Object { $_.Etat -eq 'SKIP' }).Count
  $pt = @($script:Rows | Where-Object { $_.Etat -eq 'PARTIEL' }).Count
  $pied = @('', ('RESUME : PASS={0} FAIL={1} PARTIEL={2} SKIP={3}' -f $p, $f, $pt, $s))
  ($head + $lignes + $pied) | Set-Content -LiteralPath $report -Encoding utf8
  Write-Host ''
  $script:Rows | Format-Table -AutoSize -Wrap | Out-String | Write-Host
  Write-Host ('rapport ecrit : ' + $report)
  Write-Host ('RESUME : PASS={0} FAIL={1} PARTIEL={2} SKIP={3}' -f $p, $f, $pt, $s)

  if ($tempRoot -and -not $KeepProject) {
    try { Remove-Item -LiteralPath $ProjectDir -Recurse -Force } catch { }
  }
  if ($f -gt 0) { exit 1 } else { exit 0 }
}
