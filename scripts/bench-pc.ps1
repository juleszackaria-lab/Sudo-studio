<#
  SUDO STUDIO - P74 : mesures de performance sur le PC de l'utilisateur.

  Ecrit un JSON qui alimente l'ecran "Configuration requise" de l'interface.
  L'ecran n'affiche QUE ces mesures : pas de valeur par defaut, pas de
  fourchette inventee ; une grandeur non mesuree s'affiche "non mesure".

  Ce que le script mesure :
    - chargement du modele : temps jusqu'a ce que /health reponde avec le
      modele charge (mesure reelle, pas estimee) ;
    - vitesse de lecture du prompt (prefill) : tokens du prompt / temps du
      premier token ;
    - vitesse de generation : tokens produits / (fin - premier token), sur
      trois tours et on garde la MEDIANE ;
    - memoire : pic en Mo du processus runtime, lu toutes les 250 ms ;
    - fenetre effective : n_ctx reel renvoye par /models.

  Usage :
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bench-pc.ps1 `
      -Model "qwen2.5-coder-7b-instruct-q4_k_m.gguf" -Runs 3

  Sortie : Bureau\p74-bench\bench-<date>.json + un resume lisible.

  ASCII only.
#>

[CmdletBinding()]
param(
  [string]$Model = '',
  [int]$Runs = 3,
  [int]$Port = 6000,
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'p74-bench')
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$outJson = Join-Path $OutDir ('bench-{0}.json' -f $stamp)

function Post-Turn {
  param([string]$Prompt)
  $url = "http://127.0.0.1:$Port/v1/completions"
  $body = @{ prompt = $Prompt; max_tokens = 96; temperature = 0; stream = $true } | ConvertTo-Json -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)
  $req = [System.Net.HttpWebRequest]::Create($url)
  $req.Method = 'POST'; $req.ContentType = 'application/json'
  $req.Timeout = 180000; $req.ReadWriteTimeout = 180000
  $req.ContentLength = $bytes.Length
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $rs = $req.GetRequestStream(); $rs.Write($bytes, 0, $bytes.Length); $rs.Close()
  $resp = $req.GetResponse()
  $sr = New-Object IO.StreamReader($resp.GetResponseStream())
  $tFirst = -1; $nTok = 0
  while (-not $sr.EndOfStream) {
    $line = $sr.ReadLine()
    if ($line -eq $null) { break }
    if (-not $line.StartsWith('data:')) { continue }
    $p = $line.Substring(5).Trim()
    if ($p -eq '' -or $p -eq '[DONE]') { continue }
    try { $ev = $p | ConvertFrom-Json } catch { continue }
    if ($ev.choices -ne $null -and $ev.choices.Count -gt 0) {
      $piece = [string]$ev.choices[0].text
      if ($piece -ne '') {
        if ($tFirst -lt 0) { $tFirst = $sw.Elapsed.TotalSeconds }
        $nTok += [Math]::Max(1, [int][Math]::Round($piece.Length / 4.0))
      }
    }
  }
  $sr.Close(); $resp.Close(); $sw.Stop()
  $total = $sw.Elapsed.TotalSeconds
  $gen = 0
  if ($tFirst -ge 0 -and $total -gt $tFirst) { $gen = $nTok / ($total - $tFirst) }
  return [pscustomobject]@{ total_s = [Math]::Round($total, 3); first_token_s = [Math]::Round($tFirst, 3); tokens = $nTok; tok_per_s = [Math]::Round($gen, 2) }
}

$res = [ordered]@{
  date            = (Get-Date).ToString('s')
  machine         = $env:COMPUTERNAME
  cpu             = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
  cores           = (Get-CimInstance Win32_Processor | Select-Object -First 1).NumberOfCores
  ram_gb          = [Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
  gpu             = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })
  os              = [Environment]::OSVersion.VersionString
  model           = $Model
  runs            = $Runs
  load_s          = $null
  prefill_tok_s   = $null
  gen_tok_s       = $null
  gen_tok_s_all   = @()
  peak_ram_mb     = $null
  n_ctx_effective = $null
  mesures_absentes = @()
}

# --- fenetre effective + modele charge
try {
  $m = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/models" -f $Port) -TimeoutSec 5
  $res.n_ctx_effective = $m.n_ctx
  if (-not $res.model) { $res.model = $m.model }
  if ($m.status -ne 'loaded') {
    # chargement : on chronometre jusqu'a 'loaded'
    $swl = [Diagnostics.Stopwatch]::StartNew()
    try {
      $b = @{ model = $res.model } | ConvertTo-Json -Compress
      Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/models/load" -f $Port) -Method Post -ContentType 'application/json' -Body $b -TimeoutSec 10 | Out-Null
    } catch { $res.mesures_absentes += 'load_s (route /models/load a refuse)' }
    $ok = $false
    while ($swl.Elapsed.TotalSeconds -lt 300) {
      Start-Sleep -Milliseconds 400
      try {
        $s = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/health" -f $Port) -TimeoutSec 3
        if ($s.status -eq 'ok' -and $s.model_loaded -eq $true) { $ok = $true; break }
      } catch { }
    }
    $swl.Stop()
    if ($ok) { $res.load_s = [Math]::Round($swl.Elapsed.TotalSeconds, 2) }
    else { $res.mesures_absentes += 'load_s (modele non charge dans les 300 s)' }
  }
} catch {
  $res.mesures_absentes += ('runtime injoignable sur ' + $Port + ' : aucune mesure possible')
}

# --- pic memoire en tache de fond
$proc = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like '*sudo*runtime*' -or $_.ProcessName -like '*llama*' } | Select-Object -First 1
$peak = 0
$job = $null
if ($proc -ne $null) {
  $job = Start-Job -ScriptBlock {
    param($id)
    $peak = 0
    $end = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $end) {
      try { $p = Get-Process -Id $id -ErrorAction Stop; if ($p.WorkingSet64 -gt $peak) { $peak = $p.WorkingSet64 } } catch { break }
      Start-Sleep -Milliseconds 250
    }
    [Math]::Round($peak / 1MB, 1)
  } -ArgumentList $proc.Id
}

if ($res.mesures_absentes.Count -eq 0) {
  $prompt = 'Explique en trois phrases ce que fait une fonction qui trie une liste en JavaScript.'
  for ($i = 1; $i -le $Runs; $i++) {
    try {
      $r = Post-Turn -Prompt $prompt
      if ($r.first_token_s -gt 0) {
        $prefill = [Math]::Round(([int][Math]::Round($prompt.Length / 4.0)) / $r.first_token_s, 2)
        if ($res.prefill_tok_s -eq $null -or $prefill -lt $res.prefill_tok_s) { $res.prefill_tok_s = $prefill }
      }
      if ($r.tok_per_s -gt 0) { $res.gen_tok_s_all += $r.tok_per_s }
      Write-Host ('  tour {0}/{1} : {2} tok/s (total {3} s)' -f $i, $Runs, $r.tok_per_s, $r.total_s)
    } catch {
      $res.mesures_absentes += ('tour ' + $i + ' en echec : ' + $_.Exception.Message)
    }
  }
  if ($res.gen_tok_s_all.Count -gt 0) {
    $sorted = @($res.gen_tok_s_all | Sort-Object)
    $res.gen_tok_s = $sorted[[int][Math]::Floor($sorted.Count / 2)]
  }
} else {
  $res.gen_tok_s_all = @()
  if ($res.mesures_absentes -notcontains 'gen_tok_s (runtime injoignable)') { $res.mesures_absentes += 'gen_tok_s (runtime injoignable)' }
  if ($res.prefill_tok_s -eq $null) { $res.mesures_absentes += 'prefill_tok_s (runtime injoignable)' }
}

if ($job -ne $null) {
  try {
    $v = Receive-Job -Job $job -Wait -AutoRemoveJob -ErrorAction SilentlyContinue
    if ($v -ne $null) { $res.peak_ram_mb = [double]$v } else { $res.mesures_absentes += 'peak_ram_mb' }
  } catch { $res.mesures_absentes += 'peak_ram_mb' }
} else {
  $res.mesures_absentes += 'peak_ram_mb (processus runtime introuvable)'
}

$res | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $outJson -Encoding utf8

Write-Host ''
Write-Host 'RESUME'
foreach ($k in @('load_s', 'prefill_tok_s', 'gen_tok_s', 'peak_ram_mb', 'n_ctx_effective', 'ram_gb', 'cores')) {
  $v = $res[$k]
  if ($v -eq $null) { Write-Host ('  {0} : NON MESURE' -f $k) } else { Write-Host ('  {0} : {1}' -f $k, $v) }
}
if ($res.mesures_absentes.Count -gt 0) { Write-Host ('  non mesure : ' + ($res.mesures_absentes -join ' ; ')) }
Write-Host ('  fichier : ' + $outJson)
