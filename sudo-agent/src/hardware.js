'use strict';
/**
 * E2-1 : DETECTION DU MATERIEL, au demarrage, pour de vrai.
 *
 * Ce que le produit doit savoir avant de choisir un profil de modele :
 *   - RAM totale et libre (Go, 1 decimale) ;
 *   - nombre de coeurs ;
 *   - AVX2 (vrai / faux / NON MESURE : on ne devine jamais) ;
 *   - GPU (nvidia-smi d'abord, registre Windows ensuite) ;
 *   - modele de processeur et OS.
 *
 * Regle : une valeur non mesuree vaut null et s'affiche "non mesure". Aucun
 * chiffre n'est extrapole. ASCII only, aucune dependance hors node.
 */

const os = require('os');
const fs = require('fs');
const { execFileSync } = require('child_process');

function run(cmd, args, timeoutMs) {
  try {
    const out = execFileSync(cmd, args, {
      timeout: timeoutMs || 3000, encoding: 'utf8', windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return String(out || '').trim();
  } catch (_) { return null; }
}

function round1(n) { return Math.round(Number(n) * 10) / 10; }

/** AVX2 : lu dans le systeme. null = non mesurable ici (on ne devine pas). */
function detectAvx2() {
  if (process.platform === 'linux') {
    try {
      const t = fs.readFileSync('/proc/cpuinfo', 'utf8');
      if (/(^|\s)avx2(\s|$)/m.test(t)) return true;
      return false;
    } catch (_) { return null; }
  }
  if (process.platform === 'darwin') {
    const f = run('sysctl', ['-n', 'machdep.cpu.features'], 2000);
    if (f && /AVX2/.test(f)) return true;
    const g = run('sysctl', ['-n', 'hw.optional.avx2_0'], 2000);
    if (g === '1') return true;
    if (f || g) return false;
    return null;
  }
  if (process.platform === 'win32') {
    // PowerShell 7 (.NET Core) expose les jeux d'instructions. Windows
    // PowerShell 5.1 ne les expose pas : dans ce cas la reponse est null
    // ("non mesure"), jamais "pas d'AVX2".
    const ps = run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "if ([System.Runtime.Intrinsics.X86.Avx2]::IsSupported) { 'oui' } else { 'non' }"], 5000);
    if (ps === 'oui') return true;
    if (ps === 'non') return false;
    return null;
  }
  return null;
}

/** GPU : nvidia-smi, sinon registre Windows, sinon aucune preuve => null. */
function detectGpu() {
  const smi = run('nvidia-smi',
    ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], 3000);
  if (smi) {
    const first = smi.split(/\r?\n/)[0];
    const parts = first.split(',');
    const name = String(parts[0] || '').trim();
    const mb = parseInt(String(parts[1] || '').replace(/[^0-9]/g, ''), 10);
    if (name) {
      return { vendor: 'nvidia', name: name, vramGb: isFinite(mb) ? round1(mb / 1024) : null,
        source: 'nvidia-smi' };
    }
  }
  if (process.platform === 'win32') {
    const reg = run('reg', ['query',
      'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}',
      '/s', '/v', 'DriverDesc'], 5000);
    if (reg) {
      const m = reg.match(/DriverDesc\s+REG_SZ\s+(.+)/);
      if (m) {
        const name = m[1].trim();
        const vendor = /nvidia/i.test(name) ? 'nvidia' : (/amd|radeon/i.test(name) ? 'amd'
          : (/intel/i.test(name) ? 'intel' : 'autre'));
        // Le registre ne donne pas la VRAM : elle reste null, pas inventee.
        return { vendor: vendor, name: name, vramGb: null, source: 'registre Windows' };
      }
    }
  }
  return null;
}

function cpuModel() {
  const cpus = os.cpus();
  return (cpus && cpus[0] && cpus[0].model) ? String(cpus[0].model).trim() : 'inconnu';
}

/**
 * Detecte le materiel. Aucun cache : la RAM libre change, le profil doit voir
 * l'etat du moment (un poste peut etre occupe par un build).
 */
function detect() {
  // os.freemem() sous Linux ne compte pas les caches recyclables ; on prefere
  // MemAvailable quand il existe (mesure plus honnete de ce qui est
  // vraiment disponible).
  let freeGb = round1(os.freemem() / (1024 * 1024 * 1024));
  let freeSource = 'os.freemem';
  if (process.platform === 'linux') {
    try {
      const mi = fs.readFileSync('/proc/meminfo', 'utf8');
      const m = mi.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (m) { freeGb = round1(parseInt(m[1], 10) / (1024 * 1024)); freeSource = '/proc/meminfo MemAvailable'; }
    } catch (_) { /* on garde os.freemem */ }
  }
  const totalGb = round1(os.totalmem() / (1024 * 1024 * 1024));
  return {
    ramTotalGb: totalGb,
    ramFreeGb: freeGb,
    ramFreeSource: freeSource,
    cores: (os.cpus() || []).length,
    avx2: detectAvx2(),
    gpu: detectGpu(),
    cpu: cpuModel(),
    os: os.platform() + ' ' + os.release() + ' ' + os.arch(),
    detectedAt: new Date().toISOString(),
  };
}

/** "oui" / "non" / "non mesure" : jamais un mensonge par omission. */
function tri(v) { return v === true ? 'oui' : (v === false ? 'non' : 'non mesure'); }

/** Ligne affichee dans "Runtime & Models" et dans le journal. */
function describe(hw) {
  const h = hw || {};
  const ram = (h.ramTotalGb != null ? h.ramTotalGb + ' Go' : 'RAM non mesuree') +
    (h.ramFreeGb != null ? ' (' + h.ramFreeGb + ' Go libres)' : '');
  const cores = (h.cores != null ? h.cores + ' coeurs' : 'coeurs non mesures');
  let gpu = 'pas de GPU';
  if (h.gpu && h.gpu.name) {
    gpu = 'GPU ' + h.gpu.name + (h.gpu.vramGb != null ? ' (' + h.gpu.vramGb + ' Go)' : ' (VRAM non mesuree)');
  }
  return 'Materiel : ' + ram + ', ' + cores + ', ' + gpu + ', AVX2 ' + tri(h.avx2);
}

module.exports = { detect, describe, detectAvx2, detectGpu, tri, round1 };
