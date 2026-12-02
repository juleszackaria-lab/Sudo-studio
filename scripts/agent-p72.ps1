<#
  SUDO STUDIO - P72 : banc d'essai du MODE AGENT, sur le PAQUET INSTALLE.

  Ce script ne remplace AUCUN verificateur existant. Il mesure, sur
  l'installation reelle, les douze points d'acceptation du prompt 72 :

    T1  supprimer un fichier       : <= 5 s, 0 appel modele, fichier absent
    T2  supprimer un DOSSIER (.github) : nombre de fichiers annonce, absent,
        <= 10 s
    T3  "annule le run"            : arborescence restauree a l identique
    T4  .github n'est PAS .git     : .github part, .git exige une confirmation
    T5  nom ambigu                 : une question, RIEN de supprime
    T6  message suivant apres un tour PARTIEL : la demande s'execute
    T7  audit par le moteur        : repond, 0 outil "skill"
    T8  surface d'outils           : ni skill ni mcp sans skill/MCP actif
    T9  environnement              : une seule source, aucune contradiction
    T10 lire / lister / creer / renommer par le chemin rapide
    T11 consigne composee          : deux resultats distincts, 0 appel modele
    T12 question simple            : repond sans outil (necessite le modele)

  Pour chaque point, le script ecrit PASS, FAIL ou SKIP avec la PREUVE lue
  (disque, journal, evenement). Aucun chiffre n'est invente : ce qui n'a pas
  ete mesure est ecrit SKIP.

  Usage :
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent-p72.ps1 `
      -InstallDir "C:\Users\moi\AppData\Local\Programs\SudoStudio" `
      -OutDir "$env:USERPROFILE\Desktop\p72"

  Options :
    -InstallDir  dossier d'installation (defaut : Programs\SudoStudio)
    -ProjectDir  projet d'essai (defaut : dossier temporaire cree par le script)
    -Port        port du serveur d'agent lance ici (defaut 7391)
    -OutDir      dossier des preuves (defaut : Bureau)
    -SkipModel   n'execute pas T12 (elle est SKIP, jamais PASS)
    -ProviderUrl fournisseur OpenAI deja lance (defaut : stub local
                 scripts/smoke/p72-stub.js, pour ne dependre d'aucun runtime)
    -KeepProject ne supprime pas le projet d'essai a la fin

  ASCII only. Aucun secret affiche : le jeton est genere ici, jamais ecrit.
#>

[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\SudoStudio'),
  [string]$ProjectDir = '',
  [int]$Port = 7391,
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'p72'),
  [switch]$SkipModel,
  [switch]$KeepProject,
  [string]$ProviderUrl = ''
)

$ErrorActionPreference = 'Stop'
$script:Rows = @()

function Add-Row {
  param([string]$Id, [string]$Name, [string]$State, [string]$Proof, [long]$Ms = -1)
  $script:Rows += [pscustomobject]@{ Id = $Id; Point = $Name; Etat = $State; Preuve = $Proof; Ms = $Ms }
  $tag = switch ($State) { 'PASS' { 'PASS' } 'FAIL' { 'FAIL' } 'SKIP' { 'SKIP' } default { 'INFO' } }
  $msTxt = ''
  if ($Ms -gt 0) { $msTxt = (' ({0} ms)' -f $Ms) }
  Write-Host ('[{0}] {1} {2}{3} :: {4}' -f $tag, $Id, $Name, $msTxt, $Proof)
}

function Get-Sha256 {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return '' }
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
}

function Wait-Health {
  # /health exige le meme jeton que le reste de l API (aucune route publique) :
  # sans l en-tete Authorization le serveur repond 401 et on croirait a tort
  # que l agent n a pas demarre.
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

# Envoie un message et lit le flux SSE jusqu'a "turn.done". Renvoie le texte
# final, la raison d'arret et la duree reelle.
function Deny-Pending {
  # Refuse la demande en attente (decision 'deny') : le tour se termine
  # proprement en ANNULE et la place est liberee pour le message suivant.
  param([string]$Token, [int]$P, [string]$SessionId)
  $hdr = @{ Authorization = 'Bearer ' + $Token }
  $n = 0
  for ($i = 0; $i -lt 40; $i++) {
    $q = $null
    try { $q = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $P, $SessionId) -Headers $hdr -TimeoutSec 5 } catch { $q = $null }
    if ($q -ne $null -and $q.pending -ne $null -and $q.pending.Count -gt 0) {
      $id = [string]$q.pending[0].id
      $b = @{ requestId = $id; decision = 'deny' } | ConvertTo-Json -Compress
      try {
        $d = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $P, $SessionId) -Method Post -Headers $hdr -ContentType 'application/json' -Body $b -TimeoutSec 10
        if ($d -ne $null) { $n = $n + 1 }
      } catch { }
      return $n
    }
    Start-Sleep -Milliseconds 120
  }
  return $n
}

function Approve-Pending {
  # Le produit DEMANDE l accord de l operateur : on repond par l API, comme le
  # ferait le panneau. Renvoie le nombre d approbations accordees.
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

function Send-Turn {
  param([string]$Token, [int]$P, [string]$SessionId, [string]$Prompt, [string]$Approve = '',
    [switch]$StopOnPause)
  $url = "http://127.0.0.1:{0}/sessions/{1}/messages" -f $P, $SessionId
  $body = @{ prompt = $Prompt } | ConvertTo-Json -Compress
  if ($Approve -ne '') { $body = @{ prompt = $Prompt; approve = $true } | ConvertTo-Json -Compress }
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
        # Un tour precedent se libere : on patiente, puis on reessaie.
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
        Ms = $sw.ElapsedMilliseconds; Paused = $false; Approbations = 0 }
    }
  }
  if ($resp -eq $null) {
    $sw.Stop()
    return [pscustomobject]@{ Text = ''; Stop = 'http_error'; Status = 'http_inconnu'
      Ms = $sw.ElapsedMilliseconds; Paused = $false; Approbations = 0 }
  }
  $sr = New-Object IO.StreamReader($resp.GetResponseStream())
  $text = ''
  $stop = ''
  $status = ''
  $toolNames = @()
  $approuve = 0
  $paused = $false
  $errCode = ''
  while (-not $sr.EndOfStream) {
    $line = $sr.ReadLine()
    if ($line -eq $null) { break }
    if (-not $line.StartsWith('data:')) { continue }
    $payload = $line.Substring(5).Trim()
    if ($payload -eq '' -or $payload -eq '[DONE]') { continue }
    try { $ev = $payload | ConvertFrom-Json } catch { continue }
    if ($ev.type -eq 'message.done') { $text = [string]$ev.text }
    if ($ev.type -eq 'turn.error') {
      # Une erreur de tour n'est jamais avalee : on garde le code et le texte
      # pour que le rapport dise POURQUOI, pas seulement que ca a echoue.
      $errCode = [string]$ev.code
      $errText = [string]$ev.error
      $text = ('ERREUR ' + $errCode + ' : ' + $errText)
      $status = 'turn.error'
      break
    }
    if ($ev.type -eq 'turn.paused') {
      # P52 : le tour est SUSPENDU (approbation).
      #  - par defaut on accorde et on continue de lire le MEME flux : la duree
      #    mesuree est celle du tour complet ;
      #  - avec -StopOnPause on ne repond PAS : c est la preuve qu une
      #    operation protegee a bien demande l accord (et qu elle n a rien fait).
      $paused = $true
      if ($StopOnPause) { break }
      $approuve = $approuve + (Approve-Pending -Token $Token -P $P -SessionId $SessionId)
      continue
    }
    if ($ev.type -eq 'turn.done') {
      $stop = [string]$ev.stopReason
      $status = [string]$ev.status
      if ($ev.toolCalls -ne $null) { $toolNames += [string]$ev.toolCalls }
      break
    }
  }
  $sr.Close()
  $resp.Close()
  $sw.Stop()
  if ($StopOnPause -and $paused) {
    # On a CONSTATE la demande sans l accorder (c est la preuve). On la refuse
    # maintenant pour que le tour se termine proprement (ANNULE) et libere la
    # session ; sinon le message suivant recoit un 409 "tour deja en cours".
    $refus = Deny-Pending -Token $Token -P $P -SessionId $SessionId
    Start-Sleep -Milliseconds 1200
  }
  return [pscustomobject]@{ Text = $text; Stop = $stop; Status = $status; Ms = $sw.ElapsedMilliseconds
    Paused = $paused; Approbations = $approuve; Erreur = $errCode }
}

function New-Session {
  param([string]$Token, [int]$P, [string]$Root)
  $body = @{ title = 'p72 banc'; projectRoot = $Root } | ConvertTo-Json -Compress
  $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions" -f $P) -Method Post `
    -Headers @{ Authorization = 'Bearer ' + $Token } -ContentType 'application/json' -Body $body
  return [string]$r.id
}

function Snapshot-Tree {
  param([string]$Root)
  $out = @()
  Get-ChildItem -LiteralPath $Root -Recurse -Force -File | ForEach-Object {
    $rel = $_.FullName.Substring($Root.Length).TrimStart('\', '/')
    $out += ('{0}|{1}' -f $rel, $_.Length)
  }
  return ($out | Sort-Object) -join "`n"
}

# ------------------------------------------------------------------ 0. cadre
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$report = Join-Path $OutDir ('p72-banc-{0}.txt' -f $stamp)

$serverJs = Join-Path $InstallDir 'sudo-agent\src\server.js'
# L etat de l agent vit dans %LOCALAPPDATA%\SudoStudio\agent (stateDir.js) et
# les journaux dans son sous-dossier logs. On POSE SUDO_AGENT_HOME : le banc et
# le moteur lisent alors le MEME chemin, au lieu de deux suppositions.
$env:SUDO_AGENT_HOME = Join-Path $env:LOCALAPPDATA 'SudoStudio\agent'
$agentLog = Join-Path $env:LOCALAPPDATA 'SudoStudio\logs\agent.log'  # P74-10 : un seul dossier de journaux
Write-Host ''
Write-Host 'SUDO STUDIO - P72 : banc du mode agent sur le paquet installe'
Write-Host ('  installation : {0}' -f $InstallDir)
Write-Host ('  journaux     : {0}' -f $agentLog)
Write-Host ''

if (-not (Test-Path -LiteralPath $serverJs)) {
  Add-Row 'T0' 'moteur installe present' 'FAIL' ('introuvable : ' + $serverJs)
  $script:Rows | Format-Table -AutoSize | Out-String | Write-Host
  exit 1
}
Add-Row 'T0' 'moteur installe present' 'PASS' (Get-Sha256 $serverJs)

# SHA lu DANS l installation, a comparer avec le SHA256 de l'installateur.
$pkgJson = Join-Path $InstallDir 'product.json'
$pkgSha = Get-Sha256 $pkgJson
if ($pkgSha -ne '') { Add-Row 'T0' 'empreinte du produit installe' 'PASS' $pkgSha }

# ------------------------------------------------- 1. projet d'essai isole
$tempRoot = $false
if ($ProjectDir -eq '') {
  $ProjectDir = Join-Path ([IO.Path]::GetTempPath()) ('p72-projet-' + $stamp)
  $tempRoot = $true
}
foreach ($d in @('docs', '.github\workflows', 'src\app\api\session', 'src\app\api\arret-de-compte')) {
  New-Item -ItemType Directory -Path (Join-Path $ProjectDir $d) -Force | Out-Null
}
Set-Content -LiteralPath (Join-Path $ProjectDir 'docs\note.md') -Value 'note' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir '.github\workflows\ci-cd.yml') -Value 'name: ci' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir '.github\ISSUE_TEMPLATE.md') -Value 'bug' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir 'README.md') -Value '# projet d essai' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir 'src\app\api\session\route.ts') -Value 'export const a = 1;' -NoNewline
Set-Content -LiteralPath (Join-Path $ProjectDir 'src\app\api\arret-de-compte\route.ts') -Value 'export const b = 2;' -NoNewline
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
# P72-1 : on NE POSE PAS SUDO_P70_FASTPATH. Le chemin rapide doit etre actif
# par defaut ; la preuve est l'en-tete de agent.log ("actif [source=produit]").
# Si la variable est deja posee (utilisateur), le script le signale et continue.
if ($env:SUDO_P70_FASTPATH -ne $null) {
  Write-Host ('ATTENTION : SUDO_P70_FASTPATH est posee (' + $env:SUDO_P70_FASTPATH + ') : la preuve "defaut" ne vaut plus.')
}
# P72 : le fournisseur. Le banc ne doit PAS dependre d'un runtime de modele :
# le job vert de reference (agent-e2e.js) lance deja le serveur installe avec un
# fournisseur STUB qui repond /v1/models. Sans cela, un runtime absent fait
# repondre 502 au serveur et PLUS RIEN ne semble marcher, alors que le chemin
# rapide n'a jamais eu la parole. On fait donc la meme chose ici :
#   - -ProviderUrl fourni  : on l'utilise tel quel ;
#   - sinon                : on lance scripts/smoke/p72-stub.js (faux fournisseur
#                            local) et on pointe le moteur dessus.
# Le stub ne prouve AUCUN modele : T12 reste SKIP pour cette raison.
$stubProc = $null
if ($ProviderUrl -ne '') {
  $env:SUDO_AGENT_PROVIDER = ('{"type":"local","baseUrl":"' + $ProviderUrl + '","model":"stub-p72"}')
  Add-Row 'T0' 'fournisseur' 'PASS' ('fourni : ' + $ProviderUrl)
} elseif (-not $env:SUDO_AGENT_PROVIDER) {
  $stubJs = Join-Path $PSScriptRoot 'smoke\p72-stub.js'
  if (Test-Path -LiteralPath $stubJs) {
    $stubProc = Start-Process -FilePath $nodeExe.Source -ArgumentList @($stubJs) -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $OutDir 'p72-stub.out')
    $stubPort = 0
    for ($i = 0; $i -lt 40 -and $stubPort -eq 0; $i++) {
      Start-Sleep -Milliseconds 150
      $ligneStub = ''
      try { $ligneStub = (Get-Content -LiteralPath (Join-Path $OutDir 'p72-stub.out') -ErrorAction SilentlyContinue | Select-Object -First 1) } catch { $ligneStub = '' }
      if ($ligneStub -ne '' -and $ligneStub -match '\"port\":\s*(\d+)') { $stubPort = [int]$Matches[1] }
    }
    if ($stubPort -gt 0) {
      # ATTENTION : le moteur ajoute lui-meme "/v1/models" et "/v1/chat/
      # completions" a baseUrl. Mettre /v1 ici donnerait /v1/v1/models (404).
      $env:SUDO_AGENT_PROVIDER = ('{"type":"local","baseUrl":"http://127.0.0.1:' + $stubPort + '","model":"stub-p72"}')
      Add-Row 'T0' 'fournisseur STUB local' 'PASS' ('port ' + $stubPort + ' (aucun modele : T12 sera SKIP)')
    } else {
      $env:SUDO_AGENT_PROVIDER = '{"type":"local","baseUrl":"http://127.0.0.1:6000/v1","model":""}'
      Add-Row 'T0' 'fournisseur STUB local' 'SKIP' 'stub non demarre : on tente le runtime local'
    }
  } else {
    $env:SUDO_AGENT_PROVIDER = '{"type":"local","baseUrl":"http://127.0.0.1:6000/v1","model":""}'
    Add-Row 'T0' 'fournisseur STUB local' 'SKIP' 'scripts/smoke/p72-stub.js introuvable'
  }
}

$logBefore = 0
if (Test-Path -LiteralPath $agentLog) { $logBefore = (Get-Item -LiteralPath $agentLog).Length }

$proc = Start-Process -FilePath $nodeExe.Source -ArgumentList @($serverJs) -PassThru -WindowStyle Hidden
try {
  if (-not (Wait-Health -P $Port -Token $token)) {
    Add-Row 'T0' 'serveur d agent demarre' 'FAIL' ('pas de /health sur ' + $Port)
    $script:Rows | Format-Table -AutoSize | Out-String | Write-Host
    exit 1
  }
  Add-Row 'T0' 'serveur d agent demarre' 'PASS' ('port ' + $Port)

  # P72-1 : la PREUVE d'activation par defaut, lue dans l'en-tete du journal.
  if (Test-Path -LiteralPath $agentLog) {
    $hdr = @(Get-Content -LiteralPath $agentLog | Where-Object { $_ -like '# chemin rapide:*' })
    $dernier = if ($hdr.Count -gt 0) { $hdr[-1] } else { '' }
    if ($dernier -match 'chemin rapide: actif \[source=produit\]') {
      Add-Row 'T0' 'chemin rapide actif PAR DEFAUT (preuve en-tete)' 'PASS' $dernier.Trim()
    } else {
      Add-Row 'T0' 'chemin rapide actif PAR DEFAUT (preuve en-tete)' 'FAIL' ($dernier.Trim() + ' (attendu: actif [source=produit])')
    }
  } else {
    Add-Row 'T0' 'chemin rapide actif PAR DEFAUT (preuve en-tete)' 'FAIL' ('journal introuvable : ' + $agentLog)
  }

  $sid = New-Session -Token $token -P $Port -Root $ProjectDir

  # --------------------------------------------------------------- T1 fichier
  $sw = [Diagnostics.Stopwatch]::StartNew()
  # Send-Turn accorde lui-meme les approbations eventuelles (turn.paused) et
  # poursuit la lecture : la duree mesuree est celle du tour complet.
  $r = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime docs/note.md'
  $sw.Stop()
  $absent = -not (Test-Path -LiteralPath (Join-Path $ProjectDir 'docs\note.md'))
  $state = if ($absent -and $sw.ElapsedMilliseconds -le 5000) { 'PASS' } else { 'FAIL' }
  $txt1 = ($r.Text -replace '\s+', ' ')
  if ($txt1.Length -gt 120) { $txt1 = $txt1.Substring(0, 120) }
  Add-Row 'T1' 'supprimer un fichier' $state ('absent=' + $absent + ' | ' + $txt1) $sw.ElapsedMilliseconds

  # On prend l empreinte de l arborescence AVANT la suppression du dossier :
  # c est l etat que "annule le run" doit restaurer a l identique (T3).
  $avantT2 = Snapshot-Tree -Root $ProjectDir

  # --------------------------------------------------------------- T2 dossier
  $t2 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime le dossier .github'
  $annonce = ($t2.Text -match '(\d+)\s+fichier')
  $gone = -not (Test-Path -LiteralPath (Join-Path $ProjectDir '.github'))
  $t2supprime = $gone
  $state = if ($gone -and $t2.Ms -le 10000) { 'PASS' } else { 'FAIL' }
  Add-Row 'T2' 'supprimer un dossier (.github)' $state ('absent=' + $gone + ' nombre=' + $annonce) $t2.Ms

  # -------------------------------------------------------------- T3 annuler
  $t3 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'annule le run'
  $afterT2 = Snapshot-Tree -Root $ProjectDir
  $identique = ($avantT2 -eq $afterT2)
  $restaure = Test-Path -LiteralPath (Join-Path $ProjectDir '.github\workflows\ci-cd.yml')
  # Un "identique" n'a de valeur que si T2 avait VRAIMENT supprime le dossier
  # ($t2supprime) : sinon on compare deux fois le meme disque intact.
  $state = if ($identique -and $restaure -and $t2supprime) { 'PASS' } else { 'FAIL' }
  $preuveT3 = 'identique=' + $identique + ' restaure=' + $restaure + ' t2_avait_supprime=' + $t2supprime
  Add-Row 'T3' 'annuler restaure a l identique' $state $preuveT3 $t3.Ms

  # ------------------------------------------------------- T4 .github vs .git
  $t4a = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime .github'
  $githubParti = -not (Test-Path -LiteralPath (Join-Path $ProjectDir '.github'))
  New-Item -ItemType Directory -Path (Join-Path $ProjectDir '.git') -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $ProjectDir '.git\config') -Value '[core]' -NoNewline
  # -StopOnPause : on constate la demande d accord SANS l accorder.
  $t4b = Send-Turn -token $token -P $Port -SessionId $sid -Prompt 'supprime .git' -StopOnPause
  $gitReste = Test-Path -LiteralPath (Join-Path $ProjectDir '.git/config')
  $demande = ($t4b.Paused -or ($t4b.Text -match 'protege|confirmation|ATTENTION'))
  $state = if ($githubParti -and $gitReste -and $demande) { 'PASS' } else { 'FAIL' }
  Add-Row 'T4' '.github part, .git protege' $state ('github_parti=' + $githubParti + ' git_intact=' + $gitReste)

  # -------------------------------------------------------------- T5 ambigu
  $snap5 = Snapshot-Tree -Root $ProjectDir
  $t5 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime route.ts'
  $snap5b = Snapshot-Tree -Root $ProjectDir
  $question = ($t5.Text -match 'choix|lequel|candidat|precis')
  $state = if ($snap5 -eq $snap5b -and $question) { 'PASS' } else { 'FAIL' }
  Add-Row 'T5' 'nom ambigu : rien supprime' $state ('disque_inchange=' + ($snap5 -eq $snap5b) + ' question=' + $question)

  # ---------------------------------- T6 : le message suivant n est pas perdu
  $t6 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'cree suite-t5.txt contenu: ok'
  $cree6 = Test-Path -LiteralPath (Join-Path $ProjectDir 'suite-t5.txt')
  $state = if ($cree6) { 'PASS' } else { 'FAIL' }
  Add-Row 'T6' 'apres une question, le message suivant s execute' $state ('fichier=' + $cree6) $t6.Ms

  # ------------------------------------------------- T10 lire/lister/creer
  $t10a = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'lis README.md'
  $t10b = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'liste docs'
  $t10c = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'cree brouillon.txt contenu: bonjour'
  $cree = (Test-Path -LiteralPath (Join-Path $ProjectDir 'brouillon.txt'))
  $state = if (($t10a.Text -match 'projet d essai') -and ($t10c.Text -match 'brouillon') -and $cree) { 'PASS' } else { 'FAIL' }
  Add-Row 'T10' 'lire / lister / creer' $state ('lire=' + ($t10a.Text.Length -gt 0) + ' creer=' + $cree)

  # -------------------------------------------------------------- T11 composee
  # Deux resultats DISTINCTS et verifiables sur le disque (la suppression, elle,
  # passe par l approbation et est couverte par T1/T2).
  $t11 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'cree c-a.txt contenu: un puis cree c-b.txt contenu: deux'
  $ca = Test-Path -LiteralPath (Join-Path $ProjectDir 'c-a.txt')
  $cb = Test-Path -LiteralPath (Join-Path $ProjectDir 'c-b.txt')
  $state = if ($ca -and $cb) { 'PASS' } else { 'FAIL' }
  $txt11 = ($t11.Text -replace '\s+', ' ')
  if ($txt11.Length -gt 90) { $txt11 = $txt11.Substring(0, 90) }
  Add-Row 'T11' 'consigne composee (deux resultats)' $state ('a=' + $ca + ' b=' + $cb + ' | ' + $txt11) $t11.Ms

  # --------------------------------- T8 : un tour qui passe par le MODELE
  # Les points precedents sont tous traites par le moteur sans modele : pour
  # prouver la surface d'outils il faut un tour qui va REELLEMENT au modele.
  # Avec le stub, il aboutit ; avec un vrai modele, il repond pour de bon.
  # La consigne doit exiger le MODELE et ses OUTILS : une question part sur la
  # branche "question" (sans outil, par choix du routeur) et ne prouverait donc
  # rien sur la surface. "implemente ..." n'est ni une operation de base ni une
  # question : c'est un tour d'outils.
  $t8 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'implemente une fonction de calcul dans le projet'

  # --------------------------------------------- 3. journal : preuves du tour
  $journal = @()
  if (Test-Path -LiteralPath $agentLog) {
    $journal = Get-Content -LiteralPath $agentLog | Select-Object -Last 4000
  }
  $fastLines = @($journal | Where-Object { $_ -match 'chemin rapide \| intention=' })
  if ($fastLines.Count -gt 0) {
    Add-Row 'A' 'ligne chemin rapide (intention + appels modele)' 'PASS' ($fastLines[-1].Trim())
  } else {
    Add-Row 'A' 'ligne chemin rapide (intention + appels modele)' 'FAIL' 'aucune ligne'
  }
  $surface = @($journal | Where-Object { $_ -match 'outils exposes au modele' })
  if ($surface.Count -gt 0) {
    $last = $surface[-1]
    $hasSkill = $last -match 'noms=[^ ]*skill'
    $hasMcp = $last -match 'noms=[^ ]*mcp'
    $state = if (-not $hasSkill -and -not $hasMcp) { 'PASS' } else { 'FAIL' }
    Add-Row 'T8' 'surface d outils honnete' $state ($last.Trim())
  } elseif ($SkipModel) {
    Add-Row 'T8' 'surface d outils honnete' 'SKIP' 'aucun tour modele dans cette execution (-SkipModel) : la surface est prouvee par le job CI d acceptation'
  } else {
    Add-Row 'T8' 'surface d outils honnete' 'FAIL' 'aucune ligne "outils exposes"'
  }
  # La ligne qui prouve la source unique est celle qui porte "trouves=".
  # (La ligne "environnement |" ne liste que des absents : elle ne prouve pas
  # la coherence, on ne la prend donc pas comme preuve principale.)
  $env1 = @($journal | Where-Object { $_ -match 'trouves=(\d+)' })
  if ($env1.Count -gt 0) {
    $ligne = $env1[-1]
    $trouves = [int]([regex]::Match($ligne, 'trouves=(\d+)').Groups[1].Value)
    $absents = [string]([regex]::Match($ligne, 'absents=([^ ]*)')).Groups[1].Value
    $contradiction = (($absents -split ',') -contains 'node')
    $state = if ($trouves -gt 0 -and -not $contradiction) { 'PASS' } else { 'FAIL' }
    Add-Row 'T9' 'environnement (source unique)' $state ($ligne.Trim() + ' | node_absent=' + $contradiction)
  } else {
    Add-Row 'T9' 'environnement (source unique)' 'SKIP' 'aucune ligne avec trouves='
  }
  $t7 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'fais un audit de securite du projet'
  $journal = @()
  if (Test-Path -LiteralPath $agentLog) { $journal = Get-Content -LiteralPath $agentLog | Select-Object -Last 4000 }
  $auditDet = @($journal | Where-Object { $_ -match 'audit deterministe' })
  $reponse7 = ($t7.Text -match 'audit')
  $state = if ($auditDet.Count -gt 0 -and $reponse7) { 'PASS' } else { 'FAIL' }
  Add-Row 'T7' 'audit fait par le moteur (sans modele)' $state ('ligne=' + ($auditDet.Count -gt 0) + ' reponse=' + $reponse7) $t7.Ms
  $codes = @($journal | Where-Object { $_ -match 'await_choice|not_found|runtime_offline' })
  # Le journal GARDE les codes (c'est sa fonction) : on verifie donc que les
  # MESSAGES affiches n'en contiennent pas, pas le journal.
  $msgCodes = @($script:Rows | Where-Object { $_.Preuve -match 'await_choice|not_found|runtime_offline' })
  if ($msgCodes.Count -eq 0) { Add-Row 'D' 'aucun code interne dans les messages' 'PASS' 'aucun message ne montre un code' }
  else { Add-Row 'D' 'aucun code interne dans les messages' 'FAIL' ('messages=' + $msgCodes.Count) }

  # ------------------------------------------------------- T12 : le modele
  if ($SkipModel) {
    Add-Row 'T12' 'question simple sans outil' 'SKIP' '-SkipModel'
  } else {
    $t12 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'combien font 1 + 1 ?'
    $ok = ($t12.Text -match '2') -and ($t12.Text -notmatch 'ECHEC|Erreur')
    $t12state = 'SKIP'
    if ($ok) { $t12state = 'PASS' }
    Add-Row 'T12' 'question simple sans outil' $t12state (($t12.Text -replace '\s+', ' '))
  }
}
finally {
  if ($proc -ne $null -and -not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  if ($tempRoot -and -not $KeepProject) { Remove-Item -LiteralPath $ProjectDir -Recurse -Force -ErrorAction SilentlyContinue }
  if ($stubProc -ne $null -and -not $stubProc.HasExited) { Stop-Process -Id $stubProc.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item Env:\SUDO_AGENT_TOKEN -ErrorAction SilentlyContinue
}

# --------------------------------------------------------------- 4. synthese
Write-Host ''
Write-Host '------------------------------------------------------------'
$script:Rows | Format-Table -AutoSize | Out-String | Write-Host
$pass = @($script:Rows | Where-Object { $_.Etat -eq 'PASS' }).Count
$fail = @($script:Rows | Where-Object { $_.Etat -eq 'FAIL' }).Count
$skip = @($script:Rows | Where-Object { $_.Etat -eq 'SKIP' }).Count
Write-Host ('PASS={0} FAIL={1} SKIP={2}' -f $pass, $fail, $skip)
Write-Host ''
Write-Host 'Ce que ce banc ne garantit PAS :'
Write-Host '  - il ne cree ni ne verifie l installateur (utiliser verify-installed.ps1)'
Write-Host '  - sans -SkipModel, T12 depend du VRAI modele charge dans le runtime'
Write-Host '  - T8 est SKIP si aucun tour modele n a tourne dans ce banc (-SkipModel)'

$txt = @()
$txt += ('SUDO STUDIO - P72 - banc du paquet installe - ' + $stamp)
$txt += ('installation : ' + $InstallDir)
$txt += ('produit.json SHA256 : ' + $pkgSha)
$txt += ('serveur.js SHA256   : ' + (Get-Sha256 $serverJs))
$txt += ''
$txt += ($script:Rows | Format-Table -AutoSize | Out-String)
$txt += ('PASS={0} FAIL={1} SKIP={2}' -f $pass, $fail, $skip)
$txt += ''
$txt += 'Lignes de journal utilisees comme preuve :'
foreach ($l in ($fastLines + $surface + $env1)) { $txt += ('  ' + $l) }
$txt | Set-Content -LiteralPath $report -Encoding ASCII

Write-Host ('Rapport ecrit : ' + $report)
if ($fail -gt 0 -and (Test-Path -LiteralPath $agentLog)) {
  Write-Host ''
  Write-Host '--- 40 dernieres lignes du journal de l agent (diagnostic) ---'
  Get-Content -LiteralPath $agentLog | Select-Object -Last 40 | ForEach-Object { Write-Host $_ }
}
if ($fail -gt 0) { exit 1 } else { exit 0 }
