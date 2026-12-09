<#
  SUDO STUDIO - H1-D (audit 7.6) : cle de signature des avis, SUR TON PC.

  Ce script ne tourne PAS en CI et ne passe JAMAIS par un agent : la cle
  privee ne doit exister que sur la machine du mainteneur, dans un dossier
  chiffre. Il fait trois choses :

    1. keygen  : cree la paire Ed25519 (advisory-private.pem + cle publique
                 en base64) - une seule fois pour toute la duree du produit ;
    2. sign    : signe un advisories.json (JSON canonique, cle "signature"
                 retiree) -> advisories.signed.json ;
    3. verify  : revalide un paquet signe avec la cle publique embarquee.

  Etat actuel du produit : AUCUNE cle publique de production n'est embarquee
  (valeur de remplissage PENDING-MAINTAINER-KEYGEN dans
  sudo-ai-extension/src/utils/advisorySig.js). L'import d'avis est donc
  DESACTIVE, et l'interface l'affiche :
      "Mise a jour de la base d avis : non activee (cle de signature non
       configuree)"

  Usage (PowerShell 5.1, ASCII only) :

    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\keygen-advisory.ps1 -Action keygen
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\keygen-advisory.ps1 -Action sign -In .\advisories.json
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\keygen-advisory.ps1 -Action verify -In .\advisories.signed.json

  Sortie : les fichiers sont ecrits dans -OutDir (par defaut .\cles-avis),
  jamais dans le depot.
#>

[CmdletBinding()]
param(
    [ValidateSet('keygen', 'sign', 'verify')]
    [string]$Action = 'keygen',

    [string]$In = '',

    [string]$OutDir = '.\cles-avis',

    [string]$PrivateKey = '.\cles-avis\advisory-private.pem'
)

$ErrorActionPreference = 'Stop'

function Write-Step($t) { Write-Host ""; Write-Host "=== $t ===" -ForegroundColor Cyan }
function Write-Ok($t)   { Write-Host "[OK]   $t" -ForegroundColor Green }
function Write-Warn2($t){ Write-Host "[ATTN] $t" -ForegroundColor Yellow }
function Write-Err2($t) { Write-Host "[FAIL] $t" -ForegroundColor Red }

function Get-NodeExe {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { throw "node introuvable dans le PATH : installe Node.js 18+ puis relance." }
    return $node.Source
}

<#
  Le code Node est ecrit ici, en clair (pas de fichier temporaire a nettoyer) :
  - Ed25519 via crypto.generateKeyPairSync('ed25519') ;
  - JSON canonique : cles triees, aucun espace (meme regle que le produit :
    sudo-ai-extension/src/utils/advisorySig.js -> stableStringify) ;
  - la signature couvre tout SAUF le champ "signature".
#>
$nodeKeygen = @'
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const outDir = process.argv[2];
fs.mkdirSync(outDir, { recursive: true });
const privPath = path.join(outDir, "advisory-private.pem");
if (fs.existsSync(privPath)) {
  console.error("[FAIL] " + privPath + " existe deja : je ne l ecrase pas (une cle perdue = tous les avis signes deviennent invalides).");
  process.exit(3);
}
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
fs.writeFileSync(privPath, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
fs.writeFileSync(path.join(outDir, "advisory-public.b64"), spki + "\n");
const fp = crypto.createHash("sha256").update(spki).digest("hex");
console.log("");
console.log("Cle privee  : " + privPath + "  (0600, NE PAS COMMITTER, NE PAS COPIER VIA UN AGENT)");
console.log("Cle publique: " + path.join(outDir, "advisory-public.b64"));
console.log("Empreinte   : " + fp);
console.log("");
console.log("A coller dans sudo-ai-extension/src/utils/advisorySig.js :");
console.log("  const ADVISORY_PUBLIC_KEY_SPKI_B64 = \x27" + spki + "\x27;");
'@

$nodeSign = @'
const crypto = require("crypto");
const fs = require("fs");
const inFile = process.argv[2];
const privFile = process.argv[3];
const outFile = process.argv[4];
function stable(v) {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (typeof v === "object") return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + stable(v[k]); }).join(",") + "}";
  const s = JSON.stringify(v);
  return s === undefined ? "null" : s;
}
const pkg = JSON.parse(fs.readFileSync(inFile, "utf8"));
if (!pkg.generatedAt) { console.error("[FAIL] le paquet doit porter generatedAt (le produit refuse un paquet plus ancien que la base courante)."); process.exit(4); }
if (!Array.isArray(pkg.advisories)) { console.error("[FAIL] le paquet doit porter un tableau advisories."); process.exit(5); }
const copy = Object.assign({}, pkg); delete copy.signature;
const bytes = Buffer.from(stable(copy), "utf8");
const key = crypto.createPrivateKey(fs.readFileSync(privFile));
const sig = crypto.sign(null, bytes, key).toString("base64");
const out = Object.assign({}, copy, { signature: { alg: "ed25519", keyId: "sudo-advisory-1", value: sig } });
fs.writeFileSync(outFile, JSON.stringify(out));
console.log("[OK] paquet signe : " + outFile + " (" + pkg.advisories.length + " avis, " + bytes.length + " octets signes)");
'@

$nodeVerify = @'
const crypto = require("crypto");
const fs = require("fs");
const inFile = process.argv[2];
function stable(v) {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (typeof v === "object") return "{" + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ":" + stable(v[k]); }).join(",") + "}";
  const s = JSON.stringify(v);
  return s === undefined ? "null" : s;
}
const pkg = JSON.parse(fs.readFileSync(inFile, "utf8"));
if (!pkg.signature || !pkg.signature.value) { console.error("[FAIL] aucune signature dans le paquet."); process.exit(6); }
const copy = Object.assign({}, pkg); delete copy.signature;
const src = fs.readFileSync("sudo-ai-extension/src/utils/advisorySig.js", "utf8");
const m = /ADVISORY_PUBLIC_KEY_SPKI_B64 = '([^']+)'/.exec(src);
if (!m) { console.error("[FAIL] cle publique introuvable dans advisorySig.js."); process.exit(7); }
if (m[1] === "PENDING-MAINTAINER-KEYGEN") { console.error("[FAIL] le produit n embarque encore AUCUNE cle de production : l import est desactive. Collez la cle publique generee."); process.exit(8); }
const pub = crypto.createPublicKey({ key: Buffer.from(m[1], "base64"), format: "der", type: "spki" });
const ok = crypto.verify(null, Buffer.from(stable(copy), "utf8"), pub, Buffer.from(pkg.signature.value, "base64"));
if (!ok) { console.error("[FAIL] signature INVALIDE : le paquet ne doit pas etre importe."); process.exit(9); }
console.log("[OK] signature valide (" + pkg.advisories.length + " avis, date " + pkg.generatedAt + ")");
'@

$node = Get-NodeExe
Write-Step "Sudo Studio - cle des avis signes ($Action)"

switch ($Action) {
    'keygen' {
        if (Test-Path $PrivateKey) {
            Write-Err2 "Une cle privee existe deja : $PrivateKey"
            Write-Warn2 "Je n ecrase rien. Deplace l ancienne cle hors du disque de travail si tu veux repartir de zero."
            exit 3
        }
        $code = Join-Path $env:TEMP ('sudo-advisory-keygen-' + [guid]::NewGuid().ToString('N') + '.js')
        Set-Content -Path $code -Value $nodeKeygen -Encoding ASCII
        try { & $node $code $OutDir; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
        finally { Remove-Item $code -Force -ErrorAction SilentlyContinue }
        Write-Step "A faire MAINTENANT"
        Write-Host " 1. Copier advisory-private.pem dans un support chiffre, HORS du depot."
        Write-Host " 2. Coller la ligne 'ADVISORY_PUBLIC_KEY_SPKI_B64' dans advisorySig.js."
        Write-Host " 3. Verifier l etat : node -e `"const a=require('./sudo-ai-extension/src/utils/advisorySig');console.log(a.publicKeyConfigured(), a.importDisabledReason())`""
        Write-Host " 4. Supprimer la cle privee du disque de travail."
    }
    'sign' {
        if (-not $In) { Write-Err2 "-In .\advisories.json est obligatoire pour signer."; exit 1 }
        if (-not (Test-Path $In)) { Write-Err2 "Fichier introuvable : $In"; exit 1 }
        if (-not (Test-Path $PrivateKey)) { Write-Err2 "Cle privee introuvable : $PrivateKey"; exit 1 }
        $out = [System.IO.Path]::ChangeExtension($In, '.signed.json')
        $code = Join-Path $env:TEMP ('sudo-advisory-sign-' + [guid]::NewGuid().ToString('N') + '.js')
        Set-Content -Path $code -Value $nodeSign -Encoding ASCII
        try { & $node $code $In $PrivateKey $out; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
        finally { Remove-Item $code -Force -ErrorAction SilentlyContinue }
        Write-Ok "Paquet signe : $out"
        Write-Warn2 "Ne distribue JAMAIS un advisories.json non signe : le produit le refusera (import_disabled / signature invalide)."
    }
    'verify' {
        if (-not $In) { Write-Err2 "-In .\advisories.signed.json est obligatoire pour verifier."; exit 1 }
        $code = Join-Path $env:TEMP ('sudo-advisory-verify-' + [guid]::NewGuid().ToString('N') + '.js')
        Set-Content -Path $code -Value $nodeVerify -Encoding ASCII
        try { & $node $code $In; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
        finally { Remove-Item $code -Force -ErrorAction SilentlyContinue }
    }
}
Write-Host ""
Write-Host "Rappel : la cle privee ne doit JAMAIS entrer dans le depot, ni dans un paquet, ni dans un message."
