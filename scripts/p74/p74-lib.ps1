<#
  SUDO STUDIO - P74 : briques communes aux scripts PC (ASCII only).

  Ce fichier n'est pas un point d'entree. Il est charge par :
    scripts/collect-and-verify-p74.ps1   (etape 0 : constat sur le paquet installe)
    scripts/verify-sale-ready.ps1        (acceptation parties 1 a 4)
    scripts/bench-pc.ps1                 (mesures de performance)

  Regle : tout ce qui est ecrit PASS vient d'une lecture (disque, journal,
  evenement, sortie de commande). Ce qui n'a pas ete mesure est SKIP.
#>

$script:P74Rows = @()

function Add-Row {
  param([string]$Id, [string]$Point, [string]$State, [string]$Proof, [long]$Ms = -1)
  $script:P74Rows += [pscustomobject]@{ Id = $Id; Point = $Point; Etat = $State; Preuve = $Proof; Ms = $Ms }
  $msTxt = ''
  if ($Ms -gt 0) { $msTxt = (' ({0} ms)' -f $Ms) }
  Write-Host ('[{0}] {1} {2}{3} :: {4}' -f $State, $Id, $Point, $msTxt, $Proof)
}

function Get-P74Rows { return $script:P74Rows }

function Write-P74Report {
  param([string]$Path, [string]$Title, [string]$InstallDir, [string]$Extra = '')
  $p = @($script:P74Rows | Where-Object { $_.Etat -eq 'PASS' }).Count
  $f = @($script:P74Rows | Where-Object { $_.Etat -eq 'FAIL' }).Count
  $s = @($script:P74Rows | Where-Object { $_.Etat -eq 'SKIP' }).Count
  $lines = @(
    $Title,
    ('date         : ' + (Get-Date).ToString('s')),
    ('installation : ' + $InstallDir),
    ('machine      : ' + $env:COMPUTERNAME + ' / ' + [Environment]::OSVersion.VersionString),
    ''
  )
  foreach ($r in $script:P74Rows) {
    $ms = ''
    if ($r.Ms -gt 0) { $ms = (' [{0} ms]' -f $r.Ms) }
    $lines += ('[{0}] {1} {2}{3} :: {4}' -f $r.Etat, $r.Id, $r.Point, $ms, $r.Preuve)
  }
  if ($Extra -ne '') { $lines += @('', 'DETAILS', $Extra) }
  $lines += @('', ('RESUME : PASS={0} FAIL={1} SKIP={2}' -f $p, $f, $s))
  $lines | Set-Content -LiteralPath $Path -Encoding utf8
  Write-Host ''
  $script:P74Rows | Format-Table -AutoSize -Wrap | Out-String | Write-Host
  Write-Host ('rapport : ' + $Path)
  Write-Host ('RESUME : PASS={0} FAIL={1} SKIP={2}' -f $p, $f, $s)
  return $f
}

function Get-Sha256 {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return '' }
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLower()
}

function Wait-Health {
  param([int]$Port, [string]$Token, [int]$TimeoutSec = 40)
  $t0 = Get-Date
  $hdr = @{ Authorization = ('Bearer ' + $Token) }
  while (((Get-Date) - $t0).TotalSeconds -lt $TimeoutSec) {
    try {
      $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/health" -f $Port) -Headers $hdr -TimeoutSec 2
      if ($r -and $r.ok -eq $true) { return $true }
    } catch { Start-Sleep -Milliseconds 250 }
  }
  return $false
}

function Approve-Pending {
  param([string]$Token, [int]$Port, [string]$SessionId)
  $hdr = @{ Authorization = 'Bearer ' + $Token }
  $n = 0
  for ($i = 0; $i -lt 40; $i++) {
    $q = $null
    try { $q = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $Port, $SessionId) -Headers $hdr -TimeoutSec 5 } catch { $q = $null }
    if ($q -ne $null -and $q.pending -ne $null -and $q.pending.Count -gt 0) {
      $id = [string]$q.pending[0].id
      $b = @{ requestId = $id; decision = 'once' } | ConvertTo-Json -Compress
      try {
        $d = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $Port, $SessionId) -Method Post -Headers $hdr -ContentType 'application/json' -Body $b -TimeoutSec 10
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
  param([string]$Token, [int]$Port, [string]$SessionId)
  $hdr = @{ Authorization = 'Bearer ' + $Token }
  for ($i = 0; $i -lt 40; $i++) {
    $q = $null
    try { $q = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $Port, $SessionId) -Headers $hdr -TimeoutSec 5 } catch { $q = $null }
    if ($q -ne $null -and $q.pending -ne $null -and $q.pending.Count -gt 0) {
      $id = [string]$q.pending[0].id
      $b = @{ requestId = $id; decision = 'deny' } | ConvertTo-Json -Compress
      try { Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions/{1}/approvals" -f $Port, $SessionId) -Method Post -Headers $hdr -ContentType 'application/json' -Body $b -TimeoutSec 10 | Out-Null } catch { }
      return 1
    }
    Start-Sleep -Milliseconds 120
  }
  return 0
}

# Tour complet : envoie la consigne, lit le flux SSE, accorde (ou refuse) les
# approbations demandees, rend le texte final + la duree REELLE.
function Send-Turn {
  param([string]$Token, [int]$Port, [string]$SessionId, [string]$Prompt,
    [switch]$StopOnPause, [int]$TimeoutMs = 180000)
  $url = "http://127.0.0.1:{0}/sessions/{1}/messages" -f $Port, $SessionId
  $body = @{ prompt = $Prompt } | ConvertTo-Json -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)
  $req = [System.Net.HttpWebRequest]::Create($url)
  $req.Method = 'POST'
  $req.ContentType = 'application/json'
  $req.Headers.Add('Authorization', 'Bearer ' + $Token)
  $req.Timeout = $TimeoutMs
  $req.ReadWriteTimeout = $TimeoutMs
  $req.ContentLength = $bytes.Length
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $rs = $req.GetRequestStream(); $rs.Write($bytes, 0, $bytes.Length); $rs.Close()
  $resp = $null
  for ($essai = 1; $essai -le 2; $essai++) {
    try { $resp = $req.GetResponse(); break }
    catch {
      $code = 0
      try { $code = [int]$_.Exception.Response.StatusCode } catch { $code = 0 }
      if ($code -eq 409 -and $essai -eq 1) {
        Start-Sleep -Milliseconds 2500
        $req = [System.Net.HttpWebRequest]::Create($url)
        $req.Method = 'POST'; $req.ContentType = 'application/json'
        $req.Headers.Add('Authorization', 'Bearer ' + $Token)
        $req.Timeout = $TimeoutMs; $req.ReadWriteTimeout = $TimeoutMs
        $req.ContentLength = $bytes.Length
        $rs2 = $req.GetRequestStream(); $rs2.Write($bytes, 0, $bytes.Length); $rs2.Close()
        continue
      }
      $sw.Stop()
      return [pscustomobject]@{ Text = ''; Stop = 'http_error'; Status = ('http_' + $code); Ms = $sw.ElapsedMilliseconds; Paused = $false }
    }
  }
  if ($resp -eq $null) { $sw.Stop(); return [pscustomobject]@{ Text = ''; Stop = 'http_error'; Status = 'http_inconnu'; Ms = $sw.ElapsedMilliseconds; Paused = $false } }
  $sr = New-Object IO.StreamReader($resp.GetResponseStream())
  $text = ''; $stop = ''; $status = ''; $paused = $false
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
      Approve-Pending -Token $Token -Port $Port -SessionId $SessionId | Out-Null
      continue
    }
    if ($ev.type -eq 'turn.done') { $stop = [string]$ev.stopReason; $status = [string]$ev.status; break }
  }
  $sr.Close(); $resp.Close(); $sw.Stop()
  if ($StopOnPause -and $paused) { Deny-Pending -Token $Token -Port $Port -SessionId $SessionId | Out-Null; Start-Sleep -Milliseconds 1200 }
  return [pscustomobject]@{ Text = $text; Stop = $stop; Status = $status; Ms = $sw.ElapsedMilliseconds; Paused = $paused }
}

function New-AgentSession {
  param([string]$Token, [int]$Port, [string]$Root, [string]$Title = 'p74')
  $body = @{ title = $Title; projectRoot = $Root } | ConvertTo-Json -Compress
  $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/sessions" -f $Port) -Method Post `
    -Headers @{ Authorization = 'Bearer ' + $Token } -ContentType 'application/json' -Body $body
  return [string]$r.id
}

function Read-NewLog {
  param([string]$Path, [long]$From, [string]$Pattern = 'chemin rapide \| intention=', [int]$WaitMs = 3000)
  $t0 = Get-Date
  while (((Get-Date) - $t0).TotalMilliseconds -lt $WaitMs) {
    if (Test-Path -LiteralPath $Path) {
      try {
        $fs = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
        try {
          if ($fs.Length -gt $From) {
            $chunk = New-Object byte[] ($fs.Length - $From)
            $fs.Position = $From
            $fs.Read($chunk, 0, $chunk.Length) | Out-Null
            $txt = [Text.Encoding]::UTF8.GetString($chunk)
            if ($txt -match $Pattern) { return $txt }
            $last = $txt
          }
        } finally { $fs.Close() }
        if (((Get-Date) - $t0).TotalMilliseconds -gt ($WaitMs * 0.8)) { return $last }
      } catch { }
    }
    Start-Sleep -Milliseconds 100
  }
  return ''
}

function Get-LogSize { param([string]$Path) if (Test-Path -LiteralPath $Path) { return (Get-Item -LiteralPath $Path).Length }; return 0 }

function Start-P74Agent {
  param([string]$InstallDir, [int]$Port, [string]$ProviderUrl = '',
    [string]$OutDir, [string]$StubJs)
  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue)
  if ($nodeExe -eq $null) { return $null }
  $token = -join ((48..57) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
  $env:SUDO_AGENT_TOKEN = $token
  $env:SUDO_AGENT_PORT = [string]$Port
  if ($ProviderUrl -ne '') {
    $env:SUDO_AGENT_PROVIDER = ('{"type":"local","baseUrl":"' + $ProviderUrl + '","model":"stub-p74"}')
  } elseif (-not $env:SUDO_AGENT_PROVIDER -and (Test-Path -LiteralPath $StubJs)) {
    $stub = Start-Process -FilePath $nodeExe.Source -ArgumentList @($StubJs) -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $OutDir 'p74-stub.out')
    $stubPort = 0
    for ($i = 0; $i -lt 40 -and $stubPort -eq 0; $i++) {
      Start-Sleep -Milliseconds 150
      try {
        $l = (Get-Content -LiteralPath (Join-Path $OutDir 'p74-stub.out') -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($l -ne '' -and $l -match '"port":\s*(\d+)') { $stubPort = [int]$Matches[1] }
      } catch { }
    }
    if ($stubPort -gt 0) {
      $env:SUDO_AGENT_PROVIDER = ('{"type":"local","baseUrl":"http://127.0.0.1:' + $stubPort + '","model":"stub-p74"}')
    }
  }
  $serverJs = Join-Path $InstallDir 'sudo-agent\src\server.js'
  $proc = Start-Process -FilePath $nodeExe.Source -ArgumentList @($serverJs) -PassThru -WindowStyle Hidden
  return [pscustomobject]@{ Token = $token; Port = $Port; Proc = $proc }
}

function Stop-P74Agent {
  param($Agent, $StubProc)
  try { if ($Agent -ne $null -and -not $Agent.Proc.HasExited) { Stop-Process -Id $Agent.Proc.Id -Force } } catch { }
  try { if ($StubProc -ne $null -and -not $StubProc.HasExited) { Stop-Process -Id $StubProc.Id -Force } } catch { }
  Start-Sleep -Milliseconds 400
}
