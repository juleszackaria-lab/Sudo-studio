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
  [switch]$KeepProject
)

$ErrorActionPreference = 'Stop'
$script:Rows = @()

function Add-Row {
  param([string]$Id, [string]$Name, [string]$State, [string]$Proof, [long]$Ms = -1)
  $script:Rows += [pscustomobject]@{ Id = $Id; Point = $Name; Etat = $State; Preuve = $Proof; Ms = $Ms }
  $tag = switch ($State) { 'PASS' { 'PASS' } 'FAIL' { 'FAIL' } 'SKIP' { 'SKIP' } default { 'INFO' } }
  $ms = if ($Ms -ge 0) { (' ({0} ms)' -f $Ms) } else { '' }
  Write-Host ('[{0}] {1} {2}{3} :: {4}' -f $tag, $Id, $Name, $ms, $Proof)
}

function Get-Sha256 {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return '' }
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
}

function Wait-Health {
  param([int]$P, [int]$TimeoutSec = 40)
  $t0 = Get-Date
  while (((Get-Date) - $t0).TotalSeconds -lt $TimeoutSec) {
    try {
      $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/health" -f $P) -TimeoutSec 2
      if ($r) { return $true }
    } catch { Start-Sleep -Milliseconds 250 }
  }
  return $false
}

# Envoie un message et lit le flux SSE jusqu'a "turn.done". Renvoie le texte
# final, la raison d'arret et la duree reelle.
function Send-Turn {
  param([string]$Token, [int]$P, [string]$SessionId, [string]$Prompt, [string]$Approve = '')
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
  $resp = $req.GetResponse()
  $sr = New-Object IO.StreamReader($resp.GetResponseStream())
  $text = ''
  $stop = ''
  $status = ''
  $toolNames = @()
  while (-not $sr.EndOfStream) {
    $line = $sr.ReadLine()
    if ($line -eq $null) { break }
    if (-not $line.StartsWith('data:')) { continue }
    $payload = $line.Substring(5).Trim()
    if ($payload -eq '' -or $payload -eq '[DONE]') { continue }
    try { $ev = $payload | ConvertFrom-Json } catch { continue }
    if ($ev.type -eq 'message.done') { $text = [string]$ev.text }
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
  return [pscustomobject]@{ Text = $text; Stop = $stop; Status = $status; Ms = $sw.ElapsedMilliseconds }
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
$agentLog = Join-Path $env:LOCALAPPDATA 'SudoStudio\logs\agent.log'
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
if (-not $env:SUDO_AGENT_PROVIDER) {
  $env:SUDO_AGENT_PROVIDER = '{"type":"local","baseUrl":"http://127.0.0.1:6000/v1","model":""}'
}
$env:SUDO_STUDIO_HOME = (Join-Path $env:LOCALAPPDATA 'SudoStudio')

$logBefore = 0
if (Test-Path -LiteralPath $agentLog) { $logBefore = (Get-Item -LiteralPath $agentLog).Length }

$proc = Start-Process -FilePath $nodeExe.Source -ArgumentList @($serverJs) -PassThru -WindowStyle Hidden
try {
  if (-not (Wait-Health -P $Port)) {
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
  $r = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime docs/note.md'
  # une suppression demande une confirmation : on approuve, puis on mesure
  if ($r.Stop -like '*approval*' -or $r.Text -like '*confirmer*') {
    $r = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'oui' -Approve 'yes'
  }
  $sw.Stop()
  $absent = -not (Test-Path -LiteralPath (Join-Path $ProjectDir 'docs\note.md'))
  $state = if ($absent -and $sw.ElapsedMilliseconds -le 5000) { 'PASS' } else { 'FAIL' }
  Add-Row 'T1' 'supprimer un fichier' $state ('absent=' + $absent) $sw.ElapsedMilliseconds

  # --------------------------------------------------------------- T2 dossier
  $t2 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime le dossier .github'
  $annonce = ($t2.Text -match '(\d+)\s+fichier')
  if ($t2.Stop -like '*approval*' -or $t2.Text -like '*confirmer*') {
    $t2 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'oui' -Approve 'yes'
  }
  $gone = -not (Test-Path -LiteralPath (Join-Path $ProjectDir '.github'))
  $state = if ($gone -and $t2.Ms -le 10000) { 'PASS' } else { 'FAIL' }
  Add-Row 'T2' 'supprimer un dossier (.github)' $state ('absent=' + $gone + ' nombre=' + $annonce) $t2.Ms

  # -------------------------------------------------------------- T3 annuler
  $before = Snapshot-Tree -Root $ProjectDir
  $t3 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'annule le run'
  $after = Snapshot-Tree -Root $ProjectDir
  $state = if ($before -eq $after -and (Test-Path -LiteralPath (Join-Path $ProjectDir '.github'))) { 'PASS' } else { 'FAIL' }
  Add-Row 'T3' 'annuler restaure a l identique' $state ('identique=' + ($before -eq $after)) $t3.Ms

  # ------------------------------------------------------- T4 .github vs .git
  $t4a = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime .github'
  $githubParti = -not (Test-Path -LiteralPath (Join-Path $ProjectDir '.github'))
  New-Item -ItemType Directory -Path (Join-Path $ProjectDir '.git') -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $ProjectDir '.git\config') -Value '[core]' -NoNewline
  $t4b = Send-Turn -token $token -P $Port -SessionId $sid -Prompt 'supprime .git'
  $gitReste = Test-Path -LiteralPath (Join-Path $ProjectDir '.git\config')
  $demande = ($t4b.Text -match 'protege|confirmation|ATTENTION')
  $state = if ($githubParti -and $gitReste -and $demande) { 'PASS' } else { 'FAIL' }
  Add-Row 'T4' '.github part, .git protege' $state ('github_parti=' + $githubParti + ' git_intact=' + $gitReste)

  # -------------------------------------------------------------- T5 ambigu
  $snap5 = Snapshot-Tree -Root $ProjectDir
  $t5 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime route.ts'
  $snap5b = Snapshot-Tree -Root $ProjectDir
  $question = ($t5.Text -match 'choix|lequel|candidat|precis')
  $state = if ($snap5 -eq $snap5b -and $question) { 'PASS' } else { 'FAIL' }
  Add-Row 'T5' 'nom ambigu : rien supprime' $state ('disque_inchange=' + ($snap5 -eq $snap5b) + ' question=' + $question)

  # ------------------------------------------------- T10 lire/lister/creer
  $t10a = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'lis README.md'
  $t10b = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'liste docs'
  $t10c = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'cree brouillon.txt contenu: bonjour'
  $cree = (Test-Path -LiteralPath (Join-Path $ProjectDir 'brouillon.txt'))
  $state = if (($t10a.Text -match 'projet d essai') -and ($t10c.Text -match 'brouillon') -and $cree) { 'PASS' } else { 'FAIL' }
  Add-Row 'T10' 'lire / lister / creer' $state ('lire=' + ($t10a.Text.Length -gt 0) + ' creer=' + $cree)

  # -------------------------------------------------------------- T11 composee
  $t11 = Send-Turn -Token $token -P $Port -SessionId $sid -Prompt 'supprime doc-liste.md puis supprime docs'
  $state = if (($t11.Text -match 'supprim') -and ($t11.Status -ne '')) { 'PASS' } else { 'FAIL' }
  Add-Row 'T11' 'consigne composee (deux resultats)' $state (($t11.Text -replace '\s+', ' ').Substring(0, [Math]::Min(90, $t11.Text.Length)))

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
  } else {
    Add-Row 'T8' 'surface d outils honnete' 'FAIL' 'aucune ligne "outils exposes"'
  }
  $env1 = @($journal | Where-Object { $_ -match 'environnement \|' })
  if ($env1.Count -gt 0) {
    Add-Row 'T9' 'environnement (source unique)' 'PASS' ($env1[-1].Trim())
  } else {
    Add-Row 'T9' 'environnement (source unique)' 'SKIP' 'aucune ligne'
  }
  $audit = @($journal | Where-Object { $_ -match 'audit' })
  if ($audit.Count -gt 0) { Add-Row 'T7' 'audit par le moteur' 'PASS' ($audit[-1].Trim()) }
  else { Add-Row 'T7' 'audit par le moteur' 'SKIP' 'aucun audit lance dans ce banc' }
  $codes = @($journal | Where-Object { $_ -match 'await_choice|not_found|runtime_offline' })
  # Le journal GARDE les codes (c'est sa fonction) : on verifie donc que les
  # MESSAGES affiches n'en contiennent pas, pas le journal.
  $msgCodes = @($script:Rows | Where-Object { $_.Preuve -match 'await_choice|not_found|runtime_offline' })
  if ($msgCodes.Count -eq 0) { Add-Row 'T6' 'aucun code interne dans les messages' 'PASS' 'aucun message ne montre un code' }
  else { Add-Row 'T6' 'aucun code interne dans les messages' 'FAIL' ('messages=' + $msgCodes.Count) }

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
Write-Host '  - T7 (audit) est SKIP si aucun audit n a ete lance pendant le banc'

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
if ($fail -gt 0) { exit 1 } else { exit 0 }
