# ============================================================================
#  SUDO STUDIO - E3-3 : RECETTE FINALE SUR LE PC (paquet INSTALLE)
# ============================================================================
#  Enveloppe Windows. Toute la mecanique est dans `scripts/e3/e3-final.js`,
#  qui est execute et verifie cote depot : ici on ne fait que trouver le
#  paquet, un Node, la RAM libre, lancer la recette et ecrire le fichier du
#  Bureau.
#
#  Ce qui est rejoue, sur une COPIE du projet (jamais l original) :
#    A. les 16 phrases de l etape 1 (suppressions, annulation, audit, analyse,
#       doctor, pipeline, environnement, journaux, licence, "que sais-tu
#       faire", "1+1", "2+298", "Explique ce projet") ;
#    B. un cahier des charges de ~400 mots sur un projet VIDE (analyse, plan,
#       fichiers ecrits) ;
#    C. le serveur MCP d exemple et le skill d exemple, utilises ;
#    D. un plantage du fournisseur simule en milieu de chantier, puis "continu".
#
#  Resultat : un fichier SUDO-RECETTE-FINALE-<date>.txt sur le Bureau avec,
#  pour chaque tour : duree, appels modele, texte affiche, etat du disque,
#  ligne de journal prouvante ; et l en-tete : SHA de build lu dans le paquet,
#  RAM libre, ctx effectif, profil de modele choisi.
#
#  Usage :
#    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\agent-final.ps1
#    powershell -NoProfile -EP Bypass -File .\scripts\agent-final.ps1 -Project "C:\mon\projet"
#    powershell -NoProfile -EP Bypass -File .\scripts\agent-final.ps1 `
#        -Provider '{"type":"local","baseUrl":"http://127.0.0.1:6000","model":""}'
#    # sans runtime (etapes A et C seulement) :
#    powershell -NoProfile -EP Bypass -File .\scripts\agent-final.ps1 -PhrasesOnly
#
#  ASCII only. PowerShell 5.1 compatible.
# ============================================================================
param(
    [string]$Project = (Get-Location).Path,
    [string]$InstallDir = '',
    [string]$OutDir = '',
    [string]$Provider = '',
    [int]$CapMs = 60000,
    [switch]$PhrasesOnly
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$driver = Join-Path $repo 'scripts\e3\e3-final.js'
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
Write-Host ('[E3-3] paquet : ' + $InstallDir)

# -- 2. un Node : celui du paquet d abord -----------------------------------
$nodeExe = ''
$exe = Join-Path $InstallDir 'SudoStudio.exe'
if (Test-Path $exe) {
    $nodeExe = $exe
    $env:ELECTRON_RUN_AS_NODE = '1'
    Write-Host ('[E3-3] node   : ' + $exe + ' (ELECTRON_RUN_AS_NODE=1)')
} else {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $nodeExe = $cmd.Source; Write-Host ('[E3-3] node   : ' + $nodeExe) }
}
if (-not $nodeExe) { Write-Error 'Aucun Node disponible (ni le paquet, ni le PATH).'; exit 2 }

# -- 3. resultat -------------------------------------------------------------
if (-not $OutDir) { $OutDir = [Environment]::GetFolderPath('Desktop') }
if (-not $OutDir) { $OutDir = Join-Path $env:USERPROFILE 'Desktop' }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$json = Join-Path $env:TEMP ('sudo-final-' + $stamp + '.json')
$txt = Join-Path $OutDir ('SUDO-RECETTE-FINALE-' + $stamp + '.txt')

$cliArgs = @($driver, '--install', $InstallDir, '--project', $Project, '--out', $json, '--cap-ms', $CapMs)
if ($Provider) { $cliArgs += @('--provider', $Provider) }
if ($PhrasesOnly) { $cliArgs += @('--phrases-only') }
if ($PhrasesOnly) { $cliArgs += @('--sans-modele') }

Write-Host '[E3-3] recette en cours (copie du projet, paquet installe)...'
& $nodeExe @cliArgs
$rc = $LASTEXITCODE
if (-not (Test-Path $json)) { Write-Error 'la recette n a produit aucun resultat (voir les lignes ci-dessus).'; exit $rc }

$r = Get-Content $json -Raw | ConvertFrom-Json
$os = Get-CimInstance Win32_OperatingSystem
$ramFreeMB = [int]($os.FreePhysicalMemory / 1024)
$ramTotalMB = [int]($os.TotalVisibleMemorySize / 1024)

$lines = New-Object System.Collections.Generic.List[string]
$lines.Add('SUDO STUDIO - RECETTE FINALE E3-3')
$lines.Add('==============================================================')
$lines.Add('date                : ' + $r.date)
$lines.Add('paquet installe     : ' + $r.paquet)
$lines.Add('projet teste        : COPIE ' + $r.travail + ' (original ' + $r.projet_original + ' intact)')
$lines.Add('')
$lines.Add('--- BUILD (lu dans le paquet) ---')
$lines.Add('manifeste           : present=' + $r.manifeste.present + ' version=' + $r.manifeste.version + ' built_at=' + $r.manifeste.built_at)
$lines.Add('commit source       : ' + $r.manifeste.commit)
$lines.Add('SHA agent           : ' + $r.manifeste.agent)
$lines.Add('SHA backend         : ' + $r.manifeste.backend)
$lines.Add('SHA runtime         : ' + $r.manifeste.runtime)
$lines.Add('sha256 agent        : ' + $r.manifeste.agent_sha256)
$lines.Add('sha256 backend      : ' + $r.manifeste.backend_sha256)
$lines.Add('sha256 runtime      : ' + $r.manifeste.runtime_sha256)
$lines.Add('en-tete du journal  :')
foreach ($l in $r.journal_entete) { $lines.Add('  ' + $l) }
$lines.Add('')
$lines.Add('--- MACHINE ET PROFIL ---')
$lines.Add('RAM libre           : ' + $ramFreeMB + ' Mo / ' + $ramTotalMB + ' Mo')
$lines.Add('ctx effectif        : ' + $r.ctx_effectif + ' jetons (' + $r.ctx_source + ')')
$lines.Add('profil de modele    : ' + $r.profil.id + ' [' + $r.profil.protocole + '] - ' + $r.profil.raison)
$lines.Add('fournisseur         : ' + $r.fournisseur.type + ' ' + $r.fournisseur.baseUrl + ' modele=' + $r.fournisseur.model)
$lines.Add('duree totale        : ' + $r.duree_totale_ms + ' ms')
$lines.Add('')
$lines.Add('--- A. LES 16 PHRASES (copie du projet) ---')
foreach ($p in $r.phrases) {
    $lines.Add('- phrase        : ' + $p.phrase)
    $lines.Add('  duree         : ' + $p.duree_ms + ' ms')
    $lines.Add('  appels modele : ' + $p.appels_modele)
    $lines.Add('  statut        : ' + $p.statut + ' (' + $p.raison + ')')
    $lines.Add('  texte affiche : ' + $p.texte)
    $lines.Add('  disque        : -' + ($p.disque.removed -join ',') + ' +' + ($p.disque.added -join ','))
    $lines.Add('  journal       : ' + $p.journal)
    $lines.Add('')
}
$lines.Add('--- B. GROS PROMPT (~400 mots, projet VIDE) ---')
if ($r.gros_prompt) {
    $lines.Add('mots                : ' + $r.gros_prompt.mots)
    $lines.Add('type detecte        : ' + $r.gros_prompt.type + ' (' + $r.gros_prompt.typeLibelle + ')')
    $lines.Add('exigences           : ' + $r.gros_prompt.exigences + ' dans le perimetre, hors perimetre : ' + ($r.gros_prompt.hors_perimetre -join ' | '))
    $lines.Add('plan                : ' + $r.gros_prompt.plan_fichiers + ' fichiers')
    $lines.Add('fichiers ecrits     : ' + $r.gros_prompt.fichiers_ecrits)
    $lines.Add('duree               : ' + $r.gros_prompt.duree_ms + ' ms')
    $lines.Add('statut              : ' + $r.gros_prompt.statut + ' - ' + $r.gros_prompt.faits)
    $lines.Add('registre            : ' + $r.gros_prompt.registre)
    $lines.Add('verdict             : ' + $r.gros_prompt.verdict)
    $lines.Add('rapport du chantier :')
    foreach ($l in ($r.gros_prompt.rapport -split "`n")) { $lines.Add('  ' + $l) }
}
$lines.Add('')
$lines.Add('--- C. MCP ET SKILL D EXEMPLE ---')
if ($r.phaseC) {
    $lines.Add('compteur            : ' + $r.phaseC.compteur)
    $lines.Add('resultat MCP        : ' + $r.phaseC.resultat_mcp)
    $lines.Add('journal MCP         : ' + $r.phaseC.journal_mcp)
    $lines.Add('journal skill       : ' + $r.phaseC.journal_skill_mention)
    $lines.Add('skill (moteur)      : ' + $r.phaseC.journal_skill_moteur)
    $lines.Add('verdict             : ' + $r.phaseC.verdict)
}
$lines.Add('')
$lines.Add('--- D. PLANTAGE SIMULE ET REPRISE ---')
if ($r.phaseD) {
    if ($r.phaseD.avant) {
        $lines.Add('avant plantage      : statut=' + $r.phaseD.avant.statut + ' faits=' + $r.phaseD.avant.faits)
        $lines.Add('registre            : ' + $r.phaseD.avant.registre)
    }
    if ($r.phaseD.apres) {
        $lines.Add('apres reprise       : statut=' + $r.phaseD.apres.statut + ' faits=' + $r.phaseD.apres.faits + ' refaits=' + $r.phaseD.apres.refaits)
    }
    $lines.Add('duree reprise       : ' + $r.phaseD.reprise_ms + ' ms')
    $lines.Add('verdict             : ' + $r.phaseD.verdict)
}
$lines.Add('')
$lines.Add('--- VERDICTS ---')
$lines.Add('A : ' + $r.verdicts.A)
$lines.Add('B : ' + $r.verdicts.B)
$lines.Add('C : ' + $r.verdicts.C)
$lines.Add('D : ' + $r.verdicts.D)
$lines.Add('GLOBAL : ' + $r.verdict)
$lines | Set-Content -Path $txt -Encoding UTF8

Write-Host ('[E3-3] resultat : ' + $txt)
Write-Host ('[E3-3] ' + $r.verdict)
if ($rc -ne 0) { exit $rc }
exit 0
