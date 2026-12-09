# P29c4: per-component integrity manifest + pack-time refusal + P20 brand gate.
# Verifies every component of build\SudoStudio, REFUSES (exit 1) on any
# mismatch, and writes build-manifest.json. Supersedes the inline P29-P3.
#
#   components: backend + runtime commits come from the 01/02 run API records
#     (head_sha + created_at) and MUST equal -SudoStudioCommit (the source
#     checkout 03 builds from); extension + agent ship from that same checkout
#     (commit by construction, content verified); editor records its version.
#   brand (P20 in the final package): product.json name, title-bar svg bytes,
#     robot activity icon, exe icon (via check-exe-icon.ps1). Any failure
#     refuses the package: a wrong brand must never reach the installer.
#
# Exit 0 = manifest written ([MANIFEST] PASS line); exit 1 = refused.
# PowerShell 5.1 compatible. ASCII only.
param(
    [Parameter(Mandatory = $true)][string]$BuildDir,
    [Parameter(Mandatory = $true)][string]$SudoStudioCommit,
    [Parameter(Mandatory = $true)][string]$BackendRunId,
    [Parameter(Mandatory = $true)][string]$RuntimeRunId,
    [string]$SourceDir = '_sudo-studio-source',
    [string]$PackagerCommit = '',
    [string]$EditorVersion = '1.97.2',
    [string]$Repo = 'juleszackaria-lab/Sudo-studio',
    [string]$Token = ''
)
$ErrorActionPreference = 'Stop'
function Deny([string]$why) { Write-Error ("[MANIFEST] FAIL: {0}" -f $why); exit 1 }

if (-not (Test-Path $BuildDir)) { Deny ("build dir not found: {0}" -f $BuildDir) }
if (-not $PackagerCommit) { $PackagerCommit = $env:GITHUB_SHA }
if (-not $PackagerCommit) { $PackagerCommit = 'unknown' }
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# -- 1. required component files -------------------------------------------------
$need = @('backend.exe', 'runtime.exe', 'SudoStudio.exe', 'start.bat',
    'extensions\sudo-ai\package.json', 'extensions\sudo-ai\extension.js',
    'sudo-agent\src\server.js', 'resources\app\product.json',
    'resources\app\out\media\code-icon.svg', 'resources\sudo-icon.svg',
    'resources\icon.ico', 'extensions\sudo-ai\resources\sudo-robot.svg',
    'launch_hidden.vbs', 'verify-installed.ps1', 'extensions\sudo-ai\README.md')
foreach ($f in $need) {
    if (-not (Test-Path (Join-Path $BuildDir $f))) { Deny ("component file missing: {0}" -f $f) }
}
Write-Host '[MANIFEST] 15/15 component files present'

# -- 2. backend + runtime commits must match the source checkout -----------------
if (-not $Token) { $Token = $env:GH_TOKEN }
if (-not $Token) { $Token = $env:GITHUB_TOKEN }
$headers = @{ Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
if ($Token) { $headers['Authorization'] = ('Bearer ' + $Token) }
function Run-Info([string]$runId, [string]$what) {
    try {
        $r = Invoke-RestMethod -Uri ("https://api.github.com/repos/{0}/actions/runs/{1}" -f $Repo, $runId) -Headers $headers
    } catch { Deny ("API lookup of {0} run {1} failed: {2}" -f $what, $runId, $_.Exception.Message) }
    if ($r.conclusion -ne 'success') { Deny ("{0} run {1} conclusion is '{2}', not success" -f $what, $runId, $r.conclusion) }
    if ($r.head_sha -ne $SudoStudioCommit) {
        # P71 (optimisation demandee) : un artefact peut etre plus ancien que la
        # reference SI aucun fichier source de SON composant n a change entre le
        # commit du run et la reference. Preuve affichee ; dans le doute (API
        # muette, diff trop gros) on refuse comme avant.
        #   backend : backend/** sauf backend/runtime/** et backend/tests/**
        #             (les tests ne sont pas embarques dans backend.exe)
        #   runtime : backend/runtime/**
        $cmp = $null
        try {
            $cmp = Invoke-RestMethod -Uri ("https://api.github.com/repos/{0}/compare/{1}...{2}" -f $Repo, $r.head_sha, $SudoStudioCommit) -Headers $headers
        } catch {
            Deny ("{0} run {1} built commit {2}, expected {3}, et la comparaison est impossible ({4})" -f $what, $runId, $r.head_sha, $SudoStudioCommit, $_.Exception.Message)
        }
        $files = @()
        if ($cmp.files) { $files = @($cmp.files | ForEach-Object { $_.filename }) }
        if ($files.Count -ge 300) {
            Deny ("{0} : diff trop gros ({1}) pour prouver l absence de changement -- re-dispatch 01/02" -f $what, $cmp.total_commits)
        }
        $relevant = @()
        foreach ($f in $files) {
            if ($what -eq 'backend') {
                if ($f -like 'backend/runtime/*') { continue }
                if ($f -like 'backend/*' -and $f -notlike 'backend/tests/*') { $relevant += $f }
            } else {
                if ($f -like 'backend/runtime/*') { $relevant += $f }
            }
        }
        if ($relevant.Count -gt 0) {
            Deny ("{0} run {1} built commit {2}, mais {3} fichier(s) source ont change depuis (ex. {4}) -- re-dispatch 01/02" -f $what, $runId, $r.head_sha, $relevant.Count, $relevant[0])
        }
        Write-Host ("[MANIFEST] {0}: run {1} (commit {2}) est ANTERIEUR a {3} mais aucun fichier source du composant n a change ({4} fichiers compares) -- accepte" -f $what, $runId, $r.head_sha, $SudoStudioCommit, $files.Count)
    }
    Write-Host ("[MANIFEST] {0}: run {1} commit {2} date {3}" -f $what, $runId, $r.head_sha, $r.created_at)
    return $r
}
$beRun = Run-Info $BackendRunId 'backend'
$rtRun = Run-Info $RuntimeRunId 'runtime'

# -- 2b. P46: last source touch of the runtime tree (offline freshness) --------
# Lets the installed-product verifier prove "runtime not older than the last
# commit that modifies it" WITHOUT network/API: compare components.runtime.date
# (02 run creation) against this embedded touch date. Same path semantics as
# the P33-a pack-time guard (plain 'backend/runtime').
$runtimeTouch = 'unknown'
try {
    $t = & git -C $SourceDir log -1 --format='%cI' -- 'backend/runtime' 2>$null
    if ($LASTEXITCODE -eq 0 -and $t) { $runtimeTouch = ([string]$t).Trim() }
} catch {}
if ($runtimeTouch -eq 'unknown' -or $runtimeTouch -notmatch '^\d{4}-\d{2}-\d{2}T') {
    Deny 'cannot determine last backend/runtime touch (need full-history checkout)'
}
Write-Host ("[MANIFEST] runtime last touch: {0}" -f $runtimeTouch)

# -- 3. P20 brand in the FINAL package --------------------------------------------
$pj = Get-Content (Join-Path $BuildDir 'resources\app\product.json') -Raw | ConvertFrom-Json
if ($pj.nameShort -ne 'Sudo Studio') { Deny ('product.json nameShort=' + $pj.nameShort) }
$a = [System.IO.File]::ReadAllBytes((Join-Path $BuildDir 'resources\app\out\media\code-icon.svg'))
$b = [System.IO.File]::ReadAllBytes((Join-Path $BuildDir 'resources\sudo-icon.svg'))
$same = ($a.Length -eq $b.Length)
if ($same) { for ($i = 0; $i -lt $a.Length; $i++) { if ($a[$i] -ne $b[$i]) { $same = $false; break } } }
if (-not $same) { Deny 'code-icon.svg differs from sudo-icon.svg in the final package' }
$ep = Get-Content (Join-Path $BuildDir 'extensions\sudo-ai\package.json') -Raw | ConvertFrom-Json
$bar = @($ep.contributes.viewsContainers.activitybar)
if ($bar.Count -ne 1 -or $bar[0].id -ne 'sudo-studio') { Deny 'extension has no single sudo-studio activity container' }
# P42(1): the installed editor rejects an object icon ("property icon is
# mandatory and must be of type string") and drops every Sudo view into the
# Explorer. The container icon MUST be a string path to the mono SVG.
if ($bar[0].icon -isnot [string]) { Deny 'activity container icon is not a string (P42)' }
$iconRel = 'extensions\sudo-ai\' + ($bar[0].icon -replace '/', '\')
if (-not (Test-Path (Join-Path $BuildDir $iconRel))) { Deny ('container icon not on disk: ' + $bar[0].icon) }
$extViews = @($ep.contributes.views.'sudo-studio').Count
$extVer = $ep.version
if ($ep.contributes.views.explorer) { Deny 'extension views still under explorer' }
# P48(2): shipped title-bar defaults (verified on this build).
$cfgD = $pj.configurationDefaults
if (-not $cfgD -or $cfgD.'window.commandCenter' -ne $false) { Deny 'product.json configurationDefaults window.commandCenter != false' }
if ($cfgD.'window.title' -ne '${appName}${separator}${dirty}${activeEditorShort}${separator}${rootName}') { Deny 'product.json configurationDefaults window.title != app-first template' }
# P48(1): the titlebar brand text (STEP 2d) must be in the shipped CSS.
$cssBrand = Join-Path $BuildDir 'resources\app\out\vs\workbench\workbench.desktop.main.css'
if (-not (Test-Path $cssBrand)) { Deny 'workbench CSS missing for titlebar brand gate' }
$cssBrandRaw = [System.IO.File]::ReadAllText($cssBrand, [System.Text.Encoding]::UTF8)
if ($cssBrandRaw -notmatch 'P48-TITLEBAR-BRAND') { Deny 'titlebar brand CSS (P48-TITLEBAR-BRAND) missing from shipped workbench CSS' }
Write-Host ("[MANIFEST] brand: product.json OK, logo svg bytes match, robot container views={0}" -f $extViews)
$exeCheck = Join-Path $scriptDir 'check-exe-icon.ps1'
if (-not (Test-Path $exeCheck)) { Deny 'exe icon checker missing next to this script' }
& $exeCheck -ExePath (Join-Path $BuildDir 'SudoStudio.exe')
if ($LASTEXITCODE -ne 0) { Deny 'exe icon gate failed (see [EXE-ICON] lines above)' }

# -- 4. hashes + version + write ----------------------------------------------------
function Sha-Of([string]$rel) {
    return (Get-FileHash (Join-Path $BuildDir $rel) -Algorithm SHA256).Hash.ToLower()
}
# H1-E3 : la version vient de version.json (source unique, a la racine du
# depot Sudo-studio). Repli sur installer.iss pour une arborescence ancienne.
$issVer = '5.0.0'
$verSource = 'defaut code'
try {
    $vj = Join-Path $SourceDir 'version.json'
    if (Test-Path $vj) {
        $vjObj = Get-Content $vj -Raw | ConvertFrom-Json
        if ($vjObj.version) { $issVer = [string]$vjObj.version; $verSource = 'version.json' }
    }
} catch {}
if ($verSource -ne 'version.json') {
    try {
        $m = Select-String -Path (Join-Path $SourceDir 'installer.iss') -Pattern '#define MyAppVersion\s+"([^"]+)"'
        if ($m) { $issVer = $m.Matches[0].Groups[1].Value; $verSource = 'installer.iss (repli)' }
    } catch {}
}
Write-Host ("[MANIFEST] version {0} (source: {1})" -f $issVer, $verSource)
$packDate = (Get-Date).ToUniversalTime().ToString('o')
# E1-3 : date de BUILD distincte de l en-tete de version (lisible telle quelle).
$buildAt = $packDate
# P42(4): build number on the extension detail page (it renders README.md).
$rmdPath = Join-Path $BuildDir 'extensions\sudo-ai\README.md'
$rmdFooter = ("`n`n---`nBuild: {0} | commit {1} | {2}`n" -f $issVer, $SudoStudioCommit, $packDate)
Add-Content $rmdPath $rmdFooter -Encoding UTF8
Write-Host ("[MANIFEST] README stamped: Build {0} commit {1}" -f $issVer, $SudoStudioCommit)
$mf = [ordered]@{
    version            = $issVer
    date               = $packDate
    built_at           = $buildAt
    sudo_studio_commit = $SudoStudioCommit
    packager_commit    = $PackagerCommit
    files              = [ordered]@{
        'backend.exe'                       = Sha-Of 'backend.exe'
        'runtime.exe'                       = Sha-Of 'runtime.exe'
        'SudoStudio.exe'                    = Sha-Of 'SudoStudio.exe'
        'start.bat'                         = Sha-Of 'start.bat'
        'sudo-agent\src\server.js'          = Sha-Of 'sudo-agent\src\server.js'
        'resources\app\product.json'        = Sha-Of 'resources\app\product.json'
        'launch_hidden.vbs'                 = Sha-Of 'launch_hidden.vbs'
        'verify-installed.ps1'              = Sha-Of 'verify-installed.ps1'
        'extensions\sudo-ai\README.md'      = Sha-Of 'extensions\sudo-ai\README.md'
    }
    components         = [ordered]@{
        # P71 : un artefact dont AUCUN fichier source n a change depuis la
        # reference est declare equivalent (preuve faite ici, au pack, par
        # comparaison des fichiers). Les verificateurs hors ligne comparent donc
        # commit OU equivalent_to a la reference.
        backend   = [ordered]@{ commit = $beRun.head_sha; date = $beRun.created_at; run_id = $BackendRunId; sha256 = Sha-Of 'backend.exe';
                                equivalent_to = $(if ($beRun.head_sha -ne $SudoStudioCommit) { $SudoStudioCommit } else { $null }) }
        runtime   = [ordered]@{ commit = $rtRun.head_sha; date = $rtRun.created_at; run_id = $RuntimeRunId; sha256 = Sha-Of 'runtime.exe'; touch = $runtimeTouch;
                                equivalent_to = $(if ($rtRun.head_sha -ne $SudoStudioCommit) { $SudoStudioCommit } else { $null }) }
        editor    = [ordered]@{ version = $EditorVersion; product = $pj.nameShort; sha256 = Sha-Of 'SudoStudio.exe' }
        # P73-D : SHA-256 de l'extension, comme backend/runtime/agent. Les QUATRE
        # composants livrables portent donc leur empreinte dans le manifeste.
        extension = [ordered]@{ commit = $SudoStudioCommit; version = $extVer; container = 'sudo-studio'; views = $extViews; sha256 = (Sha-Of 'extensions\sudo-ai\extension.js'); files = [ordered]@{ 'extensions\sudo-ai\extension.js' = (Sha-Of 'extensions\sudo-ai\extension.js'); 'extensions\sudo-ai\package.json' = (Sha-Of 'extensions\sudo-ai\package.json') } }
        agent     = [ordered]@{ commit = $SudoStudioCommit; path = 'sudo-agent\src\server.js'; sha256 = Sha-Of 'sudo-agent\src\server.js' }
    }
    brand              = [ordered]@{
        productName  = 'Sudo Studio'
        logoSvgMatch = $true
        robotIcon    = 'extensions\sudo-ai\resources\sudo-robot.svg'
        exeIcon      = 'PASS'
    }
}
# P74-12 : UTF-8 SANS BOM (PowerShell 5.1 en ajoute un avec -Encoding UTF8,
# ce qui cassait JSON.parse cote agent et extension).
$mfJson = ($mf | ConvertTo-Json -Depth 8)
[System.IO.File]::WriteAllText((Join-Path $BuildDir 'build-manifest.json'), $mfJson, (New-Object System.Text.UTF8Encoding($false)))
# -- 5. E1-3 : le manifeste ecrit doit etre relu et tenir la promesse -----------
# (a) les trois composants livrables portent un SHA de commit COMPLET (40) ;
# (b) le build a une date ISO ;
# (c) il est bien a la RACINE du dossier de build (donc livre dans le paquet :
#     installer.iss refuse de compiler sans lui).
$mfPath = Join-Path $BuildDir 'build-manifest.json'
if (-not (Test-Path $mfPath)) { Deny 'build-manifest.json absent du dossier de build apres ecriture' }
$back = $null
try { $back = [System.IO.File]::ReadAllText($mfPath) | ConvertFrom-Json } catch { Deny ('build-manifest.json illisible apres ecriture: ' + $_.Exception.Message) }
foreach ($k in @('agent', 'backend', 'runtime')) {
    $c = [string]$back.components.$k.commit
    if ($c -notmatch '^[0-9a-f]{40}$') { Deny ("components.{0}.commit n est pas un SHA complet de 40 caracteres : '{1}'" -f $k, $c) }
}
if (-not $back.built_at -or [string]$back.built_at -notmatch '^\d{4}-\d{2}-\d{2}T') { Deny ('built_at manquant ou invalide : ' + [string]$back.built_at) }
if ([string]$back.sudo_studio_commit -notmatch '^[0-9a-f]{40}$') { Deny ('sudo_studio_commit n est pas un SHA complet : ' + [string]$back.sudo_studio_commit) }
Write-Host ("[MANIFEST] E1-3: sha complets agent={0} backend={1} runtime={2} built_at={3}" -f $back.components.agent.commit, $back.components.backend.commit, $back.components.runtime.commit, $back.built_at)
Write-Host ("[MANIFEST] PASS: {0} ss={1} backend=run{2} runtime=run{3} brand=P20-OK" -f $issVer, $SudoStudioCommit, $BackendRunId, $RuntimeRunId)
exit 0
