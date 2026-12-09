/**
 * SUDO STUDIO - D1 : OUTILS DU PC (detection partagee).
 *
 * Un seul endroit qui repond a "cet outil est-il installe, et ou ?" :
 *   - le System Doctor (routes/system.routes.js) ;
 *   - le moteur DevOps (backend/devops/*) ;
 *   - le panneau DevOps de l'extension, via GET /api/devops/tools.
 *
 * Regles :
 *   - JAMAIS de shell : on lance le binaire avec un tableau d'arguments ;
 *   - delai court (3 s) : un outil casse ne bloque pas la requete ;
 *   - cache de 30 s (un panneau qui se rafraichit ne relance pas 6 processus) ;
 *   - resultat honnete : present / chemin / version, ou absent + raison.
 *
 * Portable (Windows / Linux / macOS), pkg-safe (pas de __dirname), ASCII only.
 */
'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const TTL_MS = 30000;
const cache = new Map();

// nom logique -> binaire + argument de version
const KNOWN = {
  docker: { bin: 'docker', versionArgs: ['--version'], label: 'Docker' },
  dockerCompose: { bin: 'docker', versionArgs: ['compose', 'version'], label: 'Docker Compose', probe: 'compose' },
  kubectl: { bin: 'kubectl', versionArgs: ['version', '--client=true', '--output=yaml'], label: 'kubectl' },
  helm: { bin: 'helm', versionArgs: ['version', '--short'], label: 'Helm' },
  ssh: { bin: 'ssh', versionArgs: ['-V'], label: 'SSH' },
  git: { bin: 'git', versionArgs: ['--version'], label: 'Git' },
  hadolint: { bin: 'hadolint', versionArgs: ['--version'], label: 'hadolint' },
  actionlint: { bin: 'actionlint', versionArgs: ['-version'], label: 'actionlint' },
};

function isWin() {
  return process.platform === 'win32';
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || '';
}

/** Execution sans shell. Resout { code, stdout, stderr, error, timedOut }. */
function execFileSafe(bin, args, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    let child;
    try {
      child = execFile(bin, args, {
        windowsHide: true,
        timeout: opts.timeoutMs || 3000,
        maxBuffer: 256 * 1024,
        env: opts.env || process.env,
        cwd: opts.cwd,
      }, (err, stdout, stderr) => {
        finish({
          code: err && typeof err.code === 'number' ? err.code : (err ? -1 : 0),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? (err.killed ? 'timeout' : (err.code === 'ENOENT' ? 'absent' : err.message)) : null,
          timedOut: !!(err && err.killed),
        });
      });
    } catch (e) {
      finish({ code: -1, stdout: '', stderr: '', error: e.message, timedOut: false });
      return;
    }
    child.on('error', (e) => finish({ code: -1, stdout: '', stderr: '', error: e.message, timedOut: false }));
  });
}

/** Ou est ce binaire ? (where / which, sans shell). */
async function locate(bin) {
  const probe = isWin() ? 'where' : 'which';
  const r = await execFileSafe(probe, [bin], { timeoutMs: 3000 });
  if (r.code === 0) {
    const p = firstLine(r.stdout);
    if (p) return p;
  }
  return null;
}

/**
 * Detection d'un outil connu (ou d'un binaire arbitraire).
 * @param {string} name nom logique (docker, kubectl, ...) ou nom de binaire
 * @param {{fresh?: boolean}} [opts] fresh=true ignore le cache
 * @returns {Promise<{name,label,present,path,version,reason}>}
 */
async function detect(name, opts) {
  opts = opts || {};
  const key = String(name);
  const cached = cache.get(key);
  if (!opts.fresh && cached && (Date.now() - cached.at) < TTL_MS) return cached.value;

  const spec = KNOWN[key] || { bin: key, versionArgs: ['--version'], label: key };
  const p = await locate(spec.bin);
  let value;
  if (!p) {
    value = { name: key, label: spec.label, present: false, path: null, version: null,
      reason: 'binaire introuvable dans le PATH' };
  } else {
    const r = await execFileSafe(spec.bin, spec.versionArgs, { timeoutMs: 4000 });
    const line = firstLine(r.stdout) || firstLine(r.stderr);
    value = {
      name: key,
      label: spec.label,
      present: true,
      path: p,
      version: line || null,
      // docker present mais plugin compose absent : cas reel, on le dit
      reason: r.code === 0 ? null : ('commande de version en echec : ' + String(r.error || r.code)),
    };
    if (spec.probe && r.code !== 0) value.present = false;
  }
  if (spec.probe) value.probe = spec.probe;
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Detection en serie (6 processus maximum) de plusieurs outils. */
async function detectAll(names) {
  const out = {};
  for (const n of (names || Object.keys(KNOWN))) out[n] = await detect(n);
  return out;
}

/** Les outils dont depend le DevOps (ce que le panneau affiche en pastilles). */
function devopsTools() {
  return ['docker', 'dockerCompose', 'kubectl', 'helm', 'ssh', 'hadolint', 'actionlint'];
}

function clearCache() {
  cache.clear();
}

/**
 * Lit un fichier JSON de configuration sans jamais lever :
 * { ok, value, error, file }.
 */
function readJsonFile(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { ok: true, value: JSON.parse(raw), file };
  } catch (e) {
    return { ok: false, value: null, error: e.code === 'ENOENT' ? 'absent' : e.message, file };
  }
}

module.exports = {
  KNOWN, execFileSafe, locate, detect, detectAll, devopsTools, clearCache,
  readJsonFile, firstLine,
};
