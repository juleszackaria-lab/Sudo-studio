# E2-2 : demonstration sur le PC de l utilisateur, avec le VRAI modele.
#
# Trois taches demandees par le cahier des charges :
#   1. changer une couleur
#   2. ajouter une fonction
#   3. creer un petit fichier
#
# Pour chacune : jetons estimes du prompt, jetons REELS annonces par le
# fournisseur, duree du 1er tour, duree du 2e tour (reparation), verdict.
#
# Aucune installation, rien hors du dossier de travail cree sur le Bureau.
# ASCII only.

param(
  [int]$Port = 7390,
  [string]$Token = "demo-e2-2",
  [string]$Profil = "petit",
  [string]$Dossier = "$env:USERPROFILE\Desktop\e2-2-demo"
)

$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:$Port"
$entetes = @{ Authorization = "Bearer $Token"; "Content-Type" = "application/json" }

function Attendre-Serveur {
  for ($i = 0; $i -lt 60; $i++) {
    try {
      Invoke-RestMethod -Uri "$base/health" -Headers $entetes -TimeoutSec 2 | Out-Null
      return $true
    } catch { Start-Sleep -Milliseconds 500 }
  }
  return $false
}

# --- projet jetable : rien de l utilisateur n est touche
New-Item -ItemType Directory -Force -Path $Dossier | Out-Null
$css = Join-Path $Dossier "theme.css"
$js  = Join-Path $Dossier "math.js"
$pkg = Join-Path $Dossier "package.json"
Set-Content -Path $css -Value ":root { --accent: #ff0000; }" -Encoding ASCII
Set-Content -Path $js  -Value "module.exports = {};" -Encoding ASCII
Set-Content -Path $pkg -Value '{"name":"e2-2-demo","scripts":{"test":"node -e \"process.exit(0)\""}}' -Encoding ASCII

if (-not (Attendre-Serveur)) { Write-Host "Serveur absent sur $base : lancez Sudo Studio d abord." -ForegroundColor Red; exit 1 }

$taches = @(
  @{ nom = "1. changer une couleur"; task = "change la couleur accent du theme en bleu"; mode = "edition" },
  @{ nom = "2. ajouter une fonction"; task = "ajoute une fonction double(x) dans math.js"; mode = "edition" },
  @{ nom = "3. creer un petit fichier"; task = "cree un petit fichier note.txt qui explique le projet"; mode = "fichier" }
)

$lignes = @()
$lignes += "# E2-2 : mesures sur le vrai modele"
$lignes += ""
$lignes += "Profil : $Profil | port : $Port | dossier : $Dossier"
$lignes += ""
$lignes += "| tache | verdict | jetons prompt (est.) | jetons fournisseur | 1er tour (ms) | 2e tour (ms) | prefixe |"
$lignes += "|---|---|---|---|---|---|---|"

foreach ($t in $taches) {
  Write-Host ""
  Write-Host "== $($t.nom)" -ForegroundColor Cyan
  $corps = @{ task = $t.task; root = $Dossier; mode = $t.mode; profilId = $Profil } | ConvertTo-Json
  $t0 = Get-Date
  try {
    $r = Invoke-RestMethod -Uri "$base/guided" -Headers $entetes -Method Post -Body $corps -TimeoutSec 600
  } catch {
    Write-Host "  ECHEC de l appel : $($_.Exception.Message)" -ForegroundColor Red
    $lignes += "| $($t.nom) | ECHEC APPEL | - | - | - | - | - |"
    continue
  }
  $total = [int]((Get-Date) - $t0).TotalMilliseconds
  $usage = $r.mesure.usage
  $jetonsFournisseur = if ($usage -and $usage.prompt_tokens) { $usage.prompt_tokens } else { "non annonce" }
  $verif = if ($r.verification) { $r.verification.verdict } else { "aucune" }

  Write-Host ("  verdict        : " + $r.bilan.verdict + "  (verification : " + $verif + ")")
  Write-Host ("  fichiers ecrits: " + $r.application.ecrits)
  Write-Host ("  prompt         : " + $r.mesure.prompt.caracteres + " car / " + $r.mesure.prompt.tokensEstimes + " jetons estimes")
  Write-Host ("  jetons reels   : " + $jetonsFournisseur)
  Write-Host ("  duree 1er tour : " + $r.mesure.dureePremierTourMs + " ms")
  Write-Host ("  duree 2e tour  : " + $r.mesure.dureeSecondTourMs + " ms")
  Write-Host ("  total aller-retour : " + $total + " ms")
  Write-Host ("  prefixe stable : " + $r.mesure.prefixe)
  Write-Host  ("  bilan          : " + ($r.bilan.texte -replace "`n", " | "))
  if ($r.verification) { Write-Host ("  verification   : " + ($r.verification.rapport -replace "`n", " | ")) }

  $lignes += "| $($t.nom) | $($r.bilan.verdict) | $($r.mesure.prompt.tokensEstimes) | $jetonsFournisseur | $($r.mesure.dureePremierTourMs) | $($r.mesure.dureeSecondTourMs) | $($r.mesure.prefixe) |"
  $lignes += ""
  $lignes += "> $($t.task)"
  $lignes += "> " + ($r.bilan.texte -replace "`n", " / ")
  $lignes += ""
}

$lignes += ""
$lignes += "## Ce que ces chiffres veulent dire"
$lignes += ""
$lignes += "- Les jetons du prompt sont ESTIMES (4 caracteres par jeton) ; la colonne fournisseur est la valeur reelle annoncee par le runtime."
$lignes += "- Le 2e tour n a lieu que si la verification du projet echoue ; 0 ms signifie aucun echec."
$lignes += "- Un verdict 'partiel' signifie : fichiers ecrits mais verification impossible ou en echec."
$lignes += "- Le prefixe stable doit etre IDENTIQUE d une tache a l autre pour que le cache de prefixe serve."

$rapport = Join-Path $Dossier "E2-2-MESURES.md"
Set-Content -Path $rapport -Value ($lignes -join "`r`n") -Encoding UTF8
Write-Host ""
Write-Host "Rapport ecrit : $rapport" -ForegroundColor Green
