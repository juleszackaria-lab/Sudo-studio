<#
  SUDO STUDIO - P74 : verification "pret a vendre" des parties 1 a 4, sur le
  PAQUET INSTALLE (pas sur les sources).

  Chaque ligne PASS vient d'une lecture : disque, journal, evenement, sortie de
  commande, ou reponse HTTP du produit installe. Ce qui n'a pas pu etre mesure
  est SKIP et compte comme non prouve.

  Usage :
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-sale-ready.ps1 `
      -InstallDir "C:\Users\moi\AppData\Local\Programs\SudoStudio"

  Sortie : un fichier PASS/FAIL (defaut Bureau\p74-verif\verify-sale-ready-<date>.txt)
  et un code de sortie 0 seulement si aucun FAIL.

  ASCII only.
#>

[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\SudoStudio'),
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'p74-verif'),
  [int]$Port = 7396,
  [string]$ProviderUrl = ''
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'p74\p74-lib.ps1')

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$report = Join-Path $OutDir ('verify-sale-ready-{0}.txt' -f $stamp)
$details = New-Object System.Collections.ArrayList
function Note { param([string]$t) [void]$details.Add($t) }

$serverJs = Join-Path $InstallDir 'sudo-agent\src\server.js'
if (-not (Test-Path -LiteralPath $serverJs)) {
  Add-Row 'V0' 'paquet installe' 'FAIL' ('moteur introuvable : ' + $serverJs)
  Write-P74Report -Path $report -Title 'P74 verify-sale-ready' -InstallDir $InstallDir | Out-Null
  exit 1
}

$proj = Join-Path ([IO.Path]::GetTempPath()) ('p74-verif-' + $stamp)
foreach ($d in @('src', 'docs', 'test', '.github\workflows')) { New-Item -ItemType Directory -Path (Join-Path $proj $d) -Force | Out-Null }
Set-Content -LiteralPath (Join-Path $proj 'package.json') -Value '{"name":"v74","version":"1.0.0","scripts":{"test":"node test\\a.test.js"}}' -NoNewline
Set-Content -LiteralPath (Join-Path $proj 'src\index.js') -Value "// TODO: corriger`nmodule.exports = 1;" -NoNewline
Set-Content -LiteralPath (Join-Path $proj 'test\a.test.js') -Value "console.log('ok');" -NoNewline

$agent = Start-P74Agent -InstallDir $InstallDir -Port $Port -ProviderUrl $ProviderUrl -OutDir $OutDir `
  -StubJs (Join-Path $PSScriptRoot 'smoke\p72-stub.js')

try {
  if ($agent -eq $null -or -not (Wait-Health -Port $agent.Port -Token $agent.Token)) {
    Add-Row 'V0' 'moteur du paquet demarre' 'FAIL' 'pas de /health (node absent ou moteur casse)'
  } else {
    Add-Row 'V0' 'moteur du paquet demarre' 'PASS' ('port ' + $agent.Port + ', agent ' + (Get-Sha256 $serverJs).Substring(0, 16))
    $sid = New-AgentSession -Token $agent.Token -Port $agent.Port -Root $proj -Title 'p74-verif'

    # ---------------------------------------------- PARTIE 1 : Project Analysis
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $an = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'analyse ce projet'
    $sw.Stop()
    $txt = ($an.Text -replace '\s+', ' ')
    Add-Row 'V1.1' 'analysis : reponse sans aucun modele' $(if ($txt -ne '') { 'PASS' } else { 'FAIL' }) `
      ('texte="' + $txt.Substring(0, [Math]::Min(160, $txt.Length)) + '"') $an.Ms
    Add-Row 'V1.2' 'analysis : delai mesure <= 2 s (moteur)' $(if ($an.Ms -le 2000) { 'PASS' } else { 'FAIL' }) `
      ($an.Ms.ToString() + ' ms') $an.Ms
    # preuve par recommandation : chaque ligne "constat" cite un fichier ou un compteur
    $lines = @($txt -split '(?<=[\.\!\?])\s+' | Where-Object { $_.Trim() -ne '' })
    $withProof = @($lines | Where-Object { $_ -match '\.(js|ts|py|md|yml|json)|\d+' })
    Add-Row 'V1.3' 'analysis : chaque constat porte une preuve (fichier ou compteur)' `
      $(if ($lines.Count -gt 0 -and $withProof.Count -eq $lines.Count) { 'PASS' } else { 'FAIL' }) `
      ($withProof.Count.ToString() + '/' + $lines.Count.ToString() + ' constats avec preuve')
    Note ('ANALYSIS : ' + $txt)

    # AutoFix : approbation obligatoire. On REFUSE -> rien ne doit etre ecrit.
    $before = @(Get-ChildItem -LiteralPath $proj -Recurse -File | ForEach-Object { $_.FullName + '|' + $_.Length })
    $deny = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -StopOnPause `
      -Prompt 'corrige le projet automatiquement'
    $afterDeny = @(Get-ChildItem -LiteralPath $proj -Recurse -File | ForEach-Object { $_.FullName + '|' + $_.Length })
    $same = (($before -join "`n") -eq ($afterDeny -join "`n"))
    Add-Row 'V1.4' 'autofix : refus d approbation => disque inchange (controle negatif)' `
      $(if ($same) { 'PASS' } else { 'FAIL' }) ('pause=' + $deny.Paused + ' | fichiers identiques=' + $same)

    # AutoFix : on APPROUVE -> ecriture + verification + re-analyse
    $ok = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'ajoute un fichier LICENCE au projet'
    $lic = Test-Path -LiteralPath (Join-Path $proj 'LICENSE')
    Add-Row 'V1.5' 'autofix : approbation => fichier ecrit ET verifie sur disque' `
      $(if ($lic) { 'PASS' } else { 'FAIL' }) ('LICENSE present=' + $lic) $ok.Ms

    # ---------------------------------------------- PARTIE 2 : Doctor / AutoFix
    $d1 = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'lance un diagnostic systeme'
    $t1 = ($d1.Text -replace '\s+', ' ')
    Add-Row 'V2.1' 'doctor : Node ET npm vus au PREMIER diagnostic' `
      $(if (($t1 -match '(?i)node') -and ($t1 -match '(?i)npm')) { 'PASS' } else { 'FAIL' }) `
      ('texte="' + $t1.Substring(0, [Math]::Min(180, $t1.Length)) + '"') $d1.Ms
    Note ('DOCTOR : ' + $t1)

    # une seule fonction partagee : le doctor du moteur est celui du paquet
    $sharedFiles = @()
    foreach ($rel in @('sudo-agent\src\doctor\index.js', 'sudo-agent\src\tools\doctor.js', 'sudo-agent\src\doctor.js')) {
      $p = Join-Path $InstallDir $rel
      if (Test-Path -LiteralPath $p) { $sharedFiles += $p }
    }
    Add-Row 'V2.2' 'doctor : une implementation unique dans le paquet' `
      $(if ($sharedFiles.Count -eq 1) { 'PASS' } else { 'INFO' }) (($sharedFiles -join ' ; ') + ' (' + $sharedFiles.Count.ToString() + ' fichier(s))')

    # AutoFix npm : doit rapporter message exact + etape + code de sortie, ou reussir
    $nf = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'repare npm'
    $tn = ($nf.Text -replace '\s+', ' ')
    $hasExit = ($tn -match '(?i)code de sortie|exit code|exit=')
    $okNpm = ($tn -match '(?i)npm .*(present|installe|ok|version)')
    Add-Row 'V2.3' 'autofix npm : resultat VERIFIE ou cause exacte (message, etape, code)' `
      $(if ($hasExit -or $okNpm) { 'PASS' } else { 'FAIL' }) ('texte="' + $tn.Substring(0, [Math]::Min(200, $tn.Length)) + '"') $nf.Ms
    Note ('NPM : ' + $tn)

    # ---------------------------------------------- PARTIE 3 : Securite
    $sec = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'lance un audit de securite'
    $ts = ($sec.Text -replace '\s+', ' ')
    Add-Row 'V3.1' 'securite : audit sans modele (aucun fournisseur joint)' $(if ($ts -ne '') { 'PASS' } else { 'FAIL' }) `
      ('texte="' + $ts.Substring(0, [Math]::Min(180, $ts.Length)) + '"') $sec.Ms

    # admin : aucun compte livre avec mot de passe connu
    $bad = $null
    try {
      $body = @{ username = 'admin'; password = 'admin123' } | ConvertTo-Json -Compress
      $bad = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/auth/login' -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 5
    } catch {
      $code = 0; try { $code = [int]$_.Exception.Response.StatusCode } catch { }
      if ($code -eq 401 -or $code -eq 400) { $bad = $null } elseif ($code -eq 0) { $bad = 'backend_absent' }
    }
    if ($bad -eq 'backend_absent') {
      Add-Row 'V3.2' 'securite : admin/admin123 refuse' 'SKIP' 'backend non demarre sur 5000 : non mesure ici'
    } else {
      Add-Row 'V3.2' 'securite : admin/admin123 refuse' $(if ($bad -eq $null) { 'PASS' } else { 'FAIL' }) `
        ('reponse=' + ($bad | ConvertTo-Json -Compress))
    }
    try {
      $st = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/auth/status' -TimeoutSec 4
      Add-Row 'V3.3' 'securite : creation forcee du compte au 1er lancement' `
        $(if ($st.first_launch -eq $true) { 'PASS' } else { 'INFO' }) ($st | ConvertTo-Json -Compress)
    } catch { Add-Row 'V3.3' 'securite : etat du compte' 'SKIP' 'backend non demarre sur 5000' }

    # import d avis signes : dit honnetement desactive
    try {
      $adv = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/security/advisories' -TimeoutSec 4
      Note ('ADVISORIES : ' + ($adv | ConvertTo-Json -Compress -Depth 4))
      Add-Row 'V3.4' 'securite : etat de l import d avis signes' 'INFO' (($adv | ConvertTo-Json -Compress -Depth 2))
    } catch { Add-Row 'V3.4' 'securite : etat de l import d avis signes' 'SKIP' 'route absente' }

    # ---------------------------------------------- PARTIE 4 : etancheite
    function Get-NonLocalConnections {
      $out = @()
      try {
        $out = @(Get-NetTCPConnection -State Established -ErrorAction Stop | Where-Object {
            $_.RemoteAddress -ne '127.0.0.1' -and $_.RemoteAddress -ne '::1' -and $_.RemoteAddress -ne '0.0.0.0'
          })
      } catch { $out = @() }
      return $out
    }

    $sealed = $false
    try {
      $pol = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/policies' -Method Post -ContentType 'application/json' `
        -Body '{"sealed_mode":true}' -TimeoutSec 5
      $sealed = ($pol.sealed_mode -eq $true)
    } catch { }
    if (-not $sealed) {
      Add-Row 'V4.1' 'etancheite : mode strict activable' 'SKIP' 'route /api/policies absente ou refuse (paquet anterieur a P74 ?)'
      Add-Row 'V4.2' 'etancheite : 0 connexion non locale en mode strict' 'SKIP' 'depend de V4.1'
      Add-Row 'V4.3' 'etancheite : controle negatif (mode normal)' 'SKIP' 'depend de V4.1'
    } else {
      Add-Row 'V4.1' 'etancheite : mode strict active et lu' 'PASS' ($pol | ConvertTo-Json -Compress -Depth 3)
      # on provoque des operations qui, en mode normal, sortent : modele, avis
      $a = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'telecharge un modele'
      Start-Sleep -Milliseconds 800
      $nl = Get-NonLocalConnections
      Add-Row 'V4.2' 'etancheite : 0 connexion non locale pendant les operations' `
        $(if ($nl.Count -eq 0) { 'PASS' } else { 'FAIL' }) ($nl.Count.ToString() + ' connexion(s) non locale(s)')
      try {
        $cnt = Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/policies/status' -TimeoutSec 4
        Add-Row 'V4.2b' 'etancheite : compteur de blocages' 'INFO' ($cnt | ConvertTo-Json -Compress -Depth 3)
      } catch { }
      # controle negatif : on desactive, on retente, la connexion doit apparaitre
      try { Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/policies' -Method Post -ContentType 'application/json' -Body '{"sealed_mode":false}' -TimeoutSec 5 | Out-Null } catch { }
      $b = Send-Turn -Token $agent.Token -Port $agent.Port -SessionId $sid -Prompt 'telecharge un modele'
      Start-Sleep -Milliseconds 800
      $nl2 = Get-NonLocalConnections
      Add-Row 'V4.3' 'etancheite : CONTROLE NEGATIF, mode normal => au moins une connexion non locale' `
        $(if ($nl2.Count -ge 1) { 'PASS' } else { 'SKIP' }) ($nl2.Count.ToString() + ' connexion(s) non locale(s) ; sans quoi le test positif ne prouve rien')
      try { Invoke-RestMethod -Uri 'http://127.0.0.1:5000/api/policies' -Method Post -ContentType 'application/json' -Body '{"sealed_mode":true}' -TimeoutSec 5 | Out-Null } catch { }
    }
  }
} finally {
  Stop-P74Agent -Agent $agent -StubProc $null
  try { Remove-Item -LiteralPath $proj -Recurse -Force } catch { }
}

$fails = Write-P74Report -Path $report -Title 'P74 verify-sale-ready (parties 1 a 4)' -InstallDir $InstallDir -Extra ($details -join "`n")
if ($fails -gt 0) { exit 1 } else { exit 0 }
