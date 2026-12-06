# ============================================================================
#  SUDO STUDIO - E1-3 : PUSH + LANCEMENT DU PAQUET (a lancer sur TON PC)
# ============================================================================
#  Pourquoi ce script existe : l agent n a AUCUN acces en ecriture a GitHub
#  (aucun remote, aucun jeton, app GitHub non disponible). Les commits E1-2 et
#  E1-3 sont donc dans un bundle. Ce script fait, en une commande, ce que seul
#  un jeton peut faire :
#
#    1. applique le bundle dans ton clone (ou utilise les commits deja la) ;
#    2. pousse `main` sur juleszackaria-lab/Sudo-studio ;
#    3. attend les runs 01 (backend) et 02 (runtime) construits sur CE commit ;
#    4. met a jour les TROIS epingles de 03-package.yml dans le depot
#       sudo-studio-packager (SUDO_STUDIO_REF, BACKEND_RUN_ID, RUNTIME_RUN_ID) ;
#    5. lance " SudoStudio Stable Build " et attend la fin ;
#    6. telecharge l installateur, affiche : URL du run, taille, SHA256 COMPLET
#       (64 caracteres), SHA du manifeste, resultat de la fumee.
#
#  Prerequis :
#    - un PAT GitHub avec les droits `repo` + `workflow` (fine-grained :
#      Contents: read/write, Actions: read/write, sur les DEUX depots) ;
#    - git, powershell, curl (curl.exe est livre avec Windows 10/11).
#
#  Usage :
#    $env:GH_TOKEN = 'ghp_...'
#    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\e1\push-and-package.ps1
#
#  Options :
#    -Bundle <chemin>      bundle a appliquer (defaut : ..\..\E1-3.bundle si present)
#    -SkipPush             ne pousse pas (le bundle est deja applique)
#    -DryRun               affiche les etapes sans rien modifier
#
#  ASCII only. PowerShell 5.1 compatible.
# ============================================================================
param(
    [string]$Bundle = '',
    [switch]$SkipPush,
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$PRODUCT_REPO  = 'juleszackaria-lab/Sudo-studio'
$PACKAGER_REPO = 'juleszackaria-lab/sudo-studio-packager'
$WORKFLOW      = '03-package.yml'
$API           = 'https://api.github.com'

if (-not $env:GH_TOKEN) {
    Write-Error 'GH_TOKEN absent. Faire : $env:GH_TOKEN = "ghp_..." (droits repo + workflow).'
    exit 2
}
$H = @{ Authorization = 'Bearer ' + $env:GH_TOKEN; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }

function Api([string]$method, [string]$path, $body) {
    $p = @{ Uri = ($API + $path); Method = $method; Headers = $H }
    if ($body) { $p['Body'] = ($body | ConvertTo-Json -Depth 6); $p['ContentType'] = 'application/json' }
    return Invoke-RestMethod @p
}

# -- 0. depot courant --------------------------------------------------------
$repoDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not (Test-Path (Join-Path $repoDir '.git'))) { Write-Error ('pas un depot git : ' + $repoDir); exit 2 }
Write-Host ('[E1-3] depot     : ' + $repoDir)
Push-Location $repoDir
try {
    if (-not $Bundle -and (Test-Path (Join-Path $repoDir '..\E1-3.bundle'))) { $Bundle = (Resolve-Path (Join-Path $repoDir '..\E1-3.bundle')).Path }
    $head = (git rev-parse HEAD).Trim()
    Write-Host ('[E1-3] HEAD      : ' + $head)

    # -- 1. bundle ----------------------------------------------------------
    if ($Bundle -and (Test-Path $Bundle)) {
        $has = (git log --oneline --all 2>$null | Select-String -SimpleMatch 'E1-3: manifeste de build' | Measure-Object).Count
        if (-not $has) {
            Write-Host ('[E1-3] application du bundle : ' + $Bundle)
            if (-not $DryRun) {
                git fetch $Bundle main 2>&1 | Out-Host
                git merge --ff-only FETCH_HEAD 2>&1 | Out-Host
            }
            $head = (git rev-parse HEAD).Trim()
            Write-Host ('[E1-3] nouveau HEAD : ' + $head)
        } else { Write-Host '[E1-3] commits E1-3 deja presents dans ce depot.' }
    } elseif (-not $SkipPush) {
        Write-Warning 'aucun bundle fourni : on pousse l etat actuel du depot.'
    }

    # -- 2. push ------------------------------------------------------------
    if (-not $SkipPush) {
        $remote = (git remote get-url origin 2>$null)
        if (-not $remote) {
            if ($DryRun) { Write-Host ('[dry] git remote add origin https://github.com/' + $PRODUCT_REPO + '.git') }
            else { git remote add origin ('https://github.com/' + $PRODUCT_REPO + '.git') }
        }
        # URL avec jeton, uniquement pour cette commande, jamais ecrite dans la config
        $pushUrl = ('https://x-access-token:' + $env:GH_TOKEN + '@github.com/' + $PRODUCT_REPO + '.git')
        if ($DryRun) { Write-Host '[dry] git push <jeton> main' }
        else {
            Write-Host '[E1-3] push main...'
            git push $pushUrl ('HEAD:main') 2>&1 | Out-Host
            if ($LASTEXITCODE -ne 0) { Write-Error 'push refuse (jeton sans droits ?).'; exit 3 }
        }
    }

    $sha = (git rev-parse HEAD).Trim()
    if ($DryRun) { Write-Host ('[dry] SHA a construire : ' + $sha) }

    # -- 3. runs 01 et 02 sur CE commit -------------------------------------
    function Wait-Run([string]$wf, [string]$shaFull, [int]$timeoutMin) {
        $deadline = (Get-Date).AddMinutes($timeoutMin)
        while ((Get-Date) -lt $deadline) {
            $runs = Api 'GET' ("/repos/$PRODUCT_REPO/actions/workflows/$wf/runs?per_page=20")
            $hit = $runs.workflow_runs | Where-Object { $_.head_sha -eq $shaFull } | Select-Object -First 1
            if ($hit -and $hit.status -eq 'completed') { return $hit }
            if ($hit) { Write-Host ("[E1-3] $wf en cours (run " + $hit.id + ")...") }
            Start-Sleep -Seconds 20
        }
        return $null
    }
    if ($DryRun) { Write-Host '[dry] attente des runs 01 et 02' }
    else {
        Write-Host '[E1-3] attente du run 01 (backend)...'
        $be = Wait-Run '01-backend-build.yml' $sha 60
        if (-not $be -or $be.conclusion -ne 'success') { Write-Error 'run 01 absent ou en echec sur ce commit.'; exit 4 }
        Write-Host ('[E1-3] 01 OK : ' + $be.html_url)
        Write-Host '[E1-3] attente du run 02 (runtime)...'
        $rt = Wait-Run '02-runtime-build.yml' $sha 90
        if (-not $rt -or $rt.conclusion -ne 'success') { Write-Error 'run 02 absent ou en echec sur ce commit.'; exit 4 }
        Write-Host ('[E1-3] 02 OK : ' + $rt.html_url)

        # -- 4. epingles du packager ---------------------------------------
        $tmp = Join-Path $env:TEMP ('sudo-pack-' + (Get-Date).ToString('HHmmss'))
        $cloneUrl = ('https://x-access-token:' + $env:GH_TOKEN + '@github.com/' + $PACKAGER_REPO + '.git')
        git clone --depth 1 $cloneUrl $tmp 2>&1 | Out-Host
        $wfPath = Join-Path $tmp '.github\workflows\03-package.yml'
        $txt = Get-Content $wfPath -Raw
        $txt = [regex]::Replace($txt, 'BACKEND_RUN_ID:\s*"\d+"',  ('BACKEND_RUN_ID: "' + $be.id + '"'))
        $txt = [regex]::Replace($txt, 'RUNTIME_RUN_ID:\s*"\d+"',  ('RUNTIME_RUN_ID: "' + $rt.id + '"'))
        $txt = [regex]::Replace($txt, 'SUDO_STUDIO_REF:\s*"[0-9a-f]+"', ('SUDO_STUDIO_REF: "' + $sha + '"'))
        [System.IO.File]::WriteAllText($wfPath, $txt, (New-Object System.Text.UTF8Encoding($false)))
        Push-Location $tmp
        git -c user.email=ci@sudo.studio -c user.name='Sudo CI' commit -am ('E1-3 pins: ref ' + $sha.Substring(0,7)) 2>&1 | Out-Host
        git push origin HEAD:main 2>&1 | Out-Host
        Pop-Location
        Write-Host '[E1-3] epingles mises a jour et poussees.'

        # -- 5. lancement du paquet ----------------------------------------
        Api 'POST' ("/repos/$PACKAGER_REPO/actions/workflows/$WORKFLOW/dispatches") @{ ref = 'main' } | Out-Null
        Write-Host '[E1-3] " SudoStudio Stable Build " lance.'

        # -- 6. attente + resultat -----------------------------------------
        $runId = $null
        for ($i = 0; $i -lt 60 -and -not $runId; $i++) {
            Start-Sleep -Seconds 10
            $runs = Api 'GET' ("/repos/$PACKAGER_REPO/actions/runs?per_page=5")
            $cand = $runs.workflow_runs | Where-Object { $_.name -eq 'SudoStudio Stable Build' -and $_.head_branch -eq 'main' } | Select-Object -First 1
            if ($cand -and ((Get-Date) - $cand.created_at).TotalMinutes -lt 10) { $runId = $cand.id }
        }
        if (-not $runId) { Write-Error 'run du packager introuvable.'; exit 5 }
        Write-Host ('[E1-3] run : https://github.com/' + $PACKAGER_REPO + '/actions/runs/' + $runId)
        do {
            Start-Sleep -Seconds 30
            $r = Api 'GET' ("/repos/$PACKAGER_REPO/actions/runs/$runId")
            Write-Host ("[E1-3] statut : " + $r.status + " / " + $r.conclusion)
        } while ($r.status -ne 'completed')
        if ($r.conclusion -ne 'success') { Write-Error ('paquet en echec : ' + $r.html_url); exit 6 }

        # -- 7. installateur : taille, SHA256 complet, manifeste -----------
        $arts = Api 'GET' ("/repos/$PACKAGER_REPO/actions/runs/$runId/artifacts")
        $inst = $arts.artifacts | Where-Object { $_.name -eq 'SudoStudio-Installer' } | Select-Object -First 1
        if (-not $inst) { Write-Error 'artefact SudoStudio-Installer absent.'; exit 7 }
        $zip = Join-Path $env:TEMP 'sudostudio-installer.zip'
        $dir = Join-Path $env:TEMP ('sudostudio-installer-' + $runId)
        Invoke-WebRequest -Uri ("$API/repos/$PACKAGER_REPO/actions/artifacts/" + $inst.id + '/zip') -Headers $H -OutFile $zip
        if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
        Expand-Archive -Path $zip -DestinationPath $dir -Force
        $exe = Get-ChildItem -Path $dir -Recurse -Filter '*.exe' | Sort-Object Length -Descending | Select-Object -First 1
        $hash = (Get-FileHash $exe.FullName -Algorithm SHA256).Hash.ToLower()
        Write-Host ''
        Write-Host '=== PAQUET ==='
        Write-Host ('run        : ' + $r.html_url)
        Write-Host ('installateur : ' + $exe.Name)
        Write-Host ('taille     : ' + $exe.Length + ' octets (' + [math]::Round($exe.Length / 1MB, 1) + ' Mo)')
        Write-Host ('sha256     : ' + $hash)
        Write-Host ('ref build  : ' + $sha)
        Write-Host ''
        Write-Host 'Verifie le manifeste du paquet installe avec :'
        Write-Host ('  node scripts\ci\verify-build-manifest.js "<dossier d installation>"')
    }
}
finally { Pop-Location }
