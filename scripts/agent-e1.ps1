# ============================================================================
#  SUDO STUDIO - E1-3 : recette sur le PC de l utilisateur (paquet INSTALLE)
# ============================================================================
#  Ce script est l enveloppe Windows. Toute la mecanique (demarrage de l agent
#  DU PAQUET, tours reels, mesures, etat du disque, ligne de journal prouvante,
#  comparaison manifeste/journal) est dans `scripts/e1/e1-recette.js`, qui est
#  execute et verifie cote depot. Ici on ne fait que :
#     - trouver le paquet installe,
#     - trouver un Node (celui du paquet en priorite : SudoStudio.exe en mode
#       ELECTRON_RUN_AS_NODE, sinon `node` du PATH),
#     - lancer la recette sur une COPIE du projet (jamais l original),
#     - completer avec la RAM libre de la machine,
#     - ecrire le fichier de resultat sur le Bureau.
#
#  16 phrases jouees, telles quelles :
#     "supprime le dossier github", "supprime le fichier <un fichier>",
#     "efface docs", "annule le run", "fais un audit de securite",
#     "analyse le projet", "lance le system doctor", "qu est-ce qui manque",
#     "montre le pipeline CI", "quel est mon environnement",
#     "montre les erreurs recentes", "quelle licence", "que sais-tu faire",
#     "1+1 font combien", "combien font 2+298", "Explique ce projet"
#
#  Usage :
#     powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\agent-e1.ps1
#     powershell -NoProfile -EP Bypass -File .\scripts\agent-e1.ps1 -Project "C:\mon\projet"
#
#  ASCII only. PowerShell 5.1 compatible.
# ============================================================================
param(
    [string]$Project = (Get-Location).Path,
    [string]$InstallDir = '',
    [string]$OutDir = '',
    [string]$Provider = ''
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$driver = Join-Path $repo 'scripts\e1\e1-recette.js'
if (-not (Test-Path $driver)) { Write-Error ('moteur de recette introuvable : ' + $driver); exit 2 }

# -- 1. paquet installe ------------------------------------------------------
function Find-InstallDir([string]$given) {
    $cands = @()
    if ($given) { $cands += $given }
    $cands += (Join-Path $env:LOCALAPPDATA 'Programs\Sudo Studio')
    $cands += 'C:\Program Files\Sudo Studio'
    $cands += 'C:\Program Files (x86)\Sudo Studio'
    foreach ($c in $cands) {
        if ($c -and (Test-Path (Join-Path $c 'sudo-agent\src\server.js'))) { return $c }
    }
    return ''
}
$InstallDir = Find-InstallDir $InstallDir
if (-not $InstallDir) { Write-Error 'Paquet installe introuvable : passer -InstallDir "C:\...\Sudo Studio".'; exit 2 }
Write-Host ('[E1-3] paquet  : ' + $InstallDir)

# -- 2. un Node : celui du paquet d abord -----------------------------------
$nodeExe = ''
$nodeArgsPrefix = @()
$exe = Join-Path $InstallDir 'SudoStudio.exe'
if (Test-Path $exe) {
    $nodeExe = $exe
    $env:ELECTRON_RUN_AS_NODE = '1'
    Write-Host ('[E1-3] node    : ' + $exe + ' (ELECTRON_RUN_AS_NODE=1)')
} else {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $nodeExe = $cmd.Source; Write-Host ('[E1-3] node    : ' + $nodeExe) }
}
if (-not $nodeExe) { Write-Error 'Aucun Node disponible (ni le paquet, ni le PATH).'; exit 2 }

# -- 3. manifeste du paquet (SHA affiche sur le Bureau) ---------------------
$mfPath = Join-Path $InstallDir 'build-manifest.json'
$mf = $null
if (Test-Path $mfPath) {
    try { $mf = Get-Content $mfPath -Raw | ConvertFrom-Json } catch { $mf = $null }
}
if (-not $mf) {
    Write-Warning 'build-manifest.json ABSENT : les SHA seront "inconnu" (defaut que E1-3 corrige).'
}

# -- 4. la recette (moteur JS, execute aussi cote depot) --------------------
if (-not $OutDir) { $OutDir = [Environment]::GetFolderPath('Desktop') }
if (-not $OutDir) { $OutDir = Join-Path $env:USERPROFILE 'Desktop' }
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$json = Join-Path $env:TEMP ('sudo-recette-' + $stamp + '.json')
$txt = Join-Path $OutDir ('SUDO-RECETTE-E1-' + $stamp + '.txt')

$cliArgs = @($driver, '--install', $InstallDir, '--project', $Project, '--out', $json)
if ($Provider) { $cliArgs += @('--provider', $Provider) }
Write-Host '[E1-3] recette en cours (16 phrases, sur une COPIE du projet)...'
& $nodeExe @cliArgs
$rc = $LASTEXITCODE
if (-not (Test-Path $json)) { Write-Error 'la recette n a produit aucun resultat (voir les lignes ci-dessus).'; exit $rc }

# -- 5. fichier de resultat sur le Bureau -----------------------------------
$r = Get-Content $json -Raw | ConvertFrom-Json
$os = Get-CimInstance Win32_OperatingSystem
$ramFreeMB = [int]($os.FreePhysicalMemory / 1024)
$ramTotalMB = [int]($os.TotalVisibleMemorySize / 1024)

$lines = @()
$lines += 'SUDO STUDIO - RECETTE E1 (E1-3)'
$lines += ('date              : ' + $r.date)
$lines += ('paquet installe   : ' + $r.paquet)
$lines += ('manifeste         : present=' + $r.manifeste.present + ' version=' + $r.manifeste.version + ' built_at=' + $r.manifeste.built_at)
$lines += ('SHA agent         : ' + $r.manifeste.agent)
$lines += ('SHA backend       : ' + $r.manifeste.backend)
$lines += ('SHA runtime       : ' + $r.manifeste.runtime)
$lines += ('SHA agent (fichier): ' + $r.manifeste.agent_sha256)
$lines += ('RAM libre         : ' + $ramFreeMB + ' Mo / ' + $ramTotalMB + ' Mo')
$lines += ('ctx effectif      : ' + $r.ctx_effectif)
$lines += ('projet teste      : COPIE ' + $r.projet_copie)
$lines += ('projet original   : ' + $r.projet_original + ' (intact)')
$lines += ''
$lines += 'EN-TETE DU JOURNAL DE L AGENT (lu dans le paquet) :'
foreach ($l in $r.entete_journal) { $lines += ('  ' + $l) }
$lines += ''
$lines += 'PHRASES :'
foreach ($p in $r.phrases) {
    $lines += ('- phrase        : ' + $p.phrase)
    $lines += ('  duree         : ' + $p.ms + ' ms')
    $lines += ('  appels modele : ' + $p.appels_modele)
    $lines += ('  statut        : ' + $p.status + ' (' + $p.reason + ')')
    $lines += ('  texte affiche : ' + $p.texte)
    $lines += ('  disque        : -' + ($p.disque.removed -join ',') + ' +' + ($p.disque.added -join ','))
    $lines += ('  journal       : ' + $p.journal)
    $lines += ('  build agent   : ' + $r.manifeste.agent + ' | built_at ' + $r.manifeste.built_at)
    $lines += ('  RAM libre     : ' + $ramFreeMB + ' Mo | ctx effectif : ' + $r.ctx_effectif)
    $lines += ''
}
$lines += ('VERDICT : ' + $r.verdict)
$lines | Set-Content -Path $txt -Encoding UTF8

Write-Host ('[E1-3] resultat : ' + $txt)
Write-Host ('[E1-3] ' + $r.verdict)
if ($rc -ne 0) { exit $rc }
exit 0
