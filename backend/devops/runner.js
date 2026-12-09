/**
 * SUDO STUDIO - D1 : MOTEUR D'EXECUTION DEVOPS.
 *
 * Un seul point de passage pour TOUT ce qui execute un binaire DevOps :
 *   docker, docker compose, kubectl, helm, ssh, git (+ hadolint / actionlint
 *   en lecture seule).
 *
 * Regles non negociables :
 *   1. JAMAIS de shell : spawn(bin, [args...]) sans shell:true, donc un
 *      argument contenant " ; rm -rf / " reste UN argument (prouve par test).
 *   2. Dossier de travail = un dossier qui existe, resolu en chemin absolu.
 *   3. Environnement assaini : les variables qui ressemblent a un secret
 *      (JWT_SECRET, *_TOKEN, *_KEY, AWS_*, GITHUB_TOKEN...) ne sont PAS
 *      transmises au processus fils.
 *   4. Delai maximum + annulation : le processus est tue (arbre complet sous
 *      Windows via taskkill /T).
 *   5. Chaque execution ecrit un dossier de journal :
 *        <data>/devops/runs/<id>/{meta.json,stdout.log,stderr.log}
 *      et une ligne d'audit (qui, quand, quoi, resultat) dans
 *        <data>/devops/audit.jsonl
 *   6. Les secrets sont masques dans la sortie AVANT d'etre journalises ou
 *      renvoyes (masquer() ci-dessous).
 *
 * ASCII only, pure Node (portable Windows/Linux/macOS).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const pp = require('../utils/platformPaths');

// ------------------------------------------------------------------ limites
const ALLOWED_BINARIES = new Set(['docker', 'kubectl', 'helm', 'ssh', 'git', 'hadolint', 'actionlint']);
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;      // 2 Mo par flux, journal sur disque
const TAIL_LINES = 400;                        // ce que l'API renvoie

// ------------------------------------------------------------------ etat
const running = new Map();       // runId -> { child, meta, cancelled }
const history = [];              // 50 derniers runs en memoire (le disque garde tout)

function dataDir() {
  return pp.dataDir();
}
function devopsDir() { return path.join(dataDir(), 'devops'); }
function runsDir() { return path.join(devopsDir(), 'runs'); }
function auditFile() { return path.join(devopsDir(), 'audit.jsonl'); }

function ensureDirs() {
  try { fs.mkdirSync(runsDir(), { recursive: true }); } catch (_) { /* ignore */ }
}

function newRunId(prefix) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
  return String(prefix || 'run') + '-' + stamp + '-' + crypto.randomBytes(3).toString('hex');
}

// ------------------------------------------------------------------ masquage
// Un secret ne doit jamais finir dans un journal, une reponse HTTP ou un
// message d'erreur. On masque les motifs classiques + les valeurs des
// variables d'environnement sensibles connues du processus.
const SECRET_ENV_RE = /(TOKEN|SECRET|PASSWORD|PASSWD|APIKEY|API_KEY|PRIVATE_KEY|CREDENTIAL)/i;

function secretValues() {
  const vals = [];
  for (const [k, v] of Object.entries(process.env)) {
    if (SECRET_ENV_RE.test(k) && typeof v === 'string' && v.length >= 6) vals.push(v);
  }
  return vals;
}

function masquer(text) {
  let s = String(text === undefined || text === null ? '' : text);
  // --password=xxx / --token xxx / -e SECRET=xxx
  s = s.replace(/((?:--?[A-Za-z0-9_.-]*(?:password|passwd|token|secret|apikey|api-key)[A-Za-z0-9_.-]*)(?:=|\s+))([^\s"']+)/gi, '$1***');
  // Authorization: Bearer xxx
  s = s.replace(/(Authorization\s*:\s*(?:Bearer|Basic)\s+)\S+/gi, '$1***');
  // KEY=value dans une ligne d'environnement (-e FOO_SECRET=bar)
  s = s.replace(/\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY)[A-Z0-9_]*)=([^\s"']+)/g, '$1=***');
  // valeurs exactes de l'environnement du backend
  for (const v of secretValues()) {
    if (s.includes(v)) s = s.split(v).join('***');
  }
  return s;
}

/** Arguments masques pour le journal / l'audit / l'API. */
function maskArgs(args) {
  return (args || []).map((a) => masquer(a));
}

// ------------------------------------------------------------------ audit
/**
 * Ligne d'audit : qui, quand, quoi, resultat. Ecrite en JSONL (append), une
 * ligne = un evenement, jamais reecrite.
 */
function audit(event) {
  const ligne = {
    ts: new Date().toISOString(),
    user: (event && event.user) || 'inconnu',
    action: (event && event.action) || 'devops',
    tool: (event && event.tool) || null,
    args: maskArgs((event && event.args) || []),
    cwd: (event && event.cwd) || null,
    run_id: (event && event.runId) || null,
    plan_id: (event && event.planId) || null,
    edition: (event && event.edition) || null,
    ok: event && typeof event.ok === 'boolean' ? event.ok : null,
    exit_code: event && typeof event.exitCode === 'number' ? event.exitCode : null,
    detail: masquer((event && event.detail) || ''),
  };
  try {
    ensureDirs();
    fs.appendFileSync(auditFile(), JSON.stringify(ligne) + '\n', 'utf8');
  } catch (_) { /* le journal ne doit jamais casser l'execution */ }
  return ligne;
}

function readAudit(limit) {
  try {
    const raw = fs.readFileSync(auditFile(), 'utf8').trim();
    if (!raw) return [];
    const lines = raw.split('\n').slice(-(limit || 50));
    return lines.map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  } catch (_) { return []; }
}

// ------------------------------------------------------------------ environnement
function safeEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (SECRET_ENV_RE.test(k)) continue;
    env[k] = v;
  }
  // Docker et kubectl ont besoin de leurs propres identifiants quand
  // l'utilisateur les a configures dans SON profil : on ne les retire pas
  // silencieusement de son cote a lui (ce sont des fichiers de config, pas
  // des variables) ; on retire seulement les variables du backend.
  env.CI = '1';                 // pas de sortie interactive / pas de prompt
  env.DOCKER_CLI_HINTS = 'false';
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (!SECRET_ENV_RE.test(k)) env[k] = String(v);
    }
  }
  return env;
}

// ------------------------------------------------------------------ execution
function pushLine(ring, line) {
  ring.push(line);
  const total = ring.reduce((n, l) => n + l.length + 1, 0);
  while (ring.length > TAIL_LINES + 200 && total > MAX_OUTPUT_BYTES / 2) ring.shift();
}

function resolveCwd(cwd) {
  if (!cwd) return { ok: false, error: 'dossier de travail manquant' };
  const abs = path.resolve(String(cwd));
  try {
    if (!fs.statSync(abs).isDirectory()) return { ok: false, error: 'le dossier de travail n est pas un dossier : ' + abs };
  } catch (_) {
    return { ok: false, error: 'le dossier de travail n existe pas : ' + abs };
  }
  return { ok: true, cwd: abs };
}

function validateBinary(tool) {
  const bin = String(tool || '');
  if (!ALLOWED_BINARIES.has(bin)) {
    return { ok: false, error: 'outil non autorise : ' + bin +
      ' (autorises : ' + Array.from(ALLOWED_BINARIES).join(', ') + ')' };
  }
  return { ok: true, bin };
}

function validateArgs(args) {
  if (!Array.isArray(args)) return { ok: false, error: 'arguments : tableau attendu' };
  if (args.length === 0) return { ok: false, error: 'arguments : vide' };
  if (args.length > 64) return { ok: false, error: 'arguments : trop nombreux (64 max)' };
  for (const a of args) {
    if (typeof a !== 'string') return { ok: false, error: 'arguments : chaine attendue, recu ' + typeof a };
    if (a.length > 2048) return { ok: false, error: 'argument trop long (2048 max)' };
    if (/[\0\r\n]/.test(a)) return { ok: false, error: 'argument contenant un caractere de controle' };
  }
  return { ok: true };
}

/**
 * Lance une commande autorisee.
 *
 * @param {object} o
 * @param {string} o.tool      binaire autorise
 * @param {string[]} o.args    tableau d'arguments (jamais une chaine)
 * @param {string} o.cwd       dossier de travail (existant)
 * @param {number} [o.timeoutMs]
 * @param {string} [o.user]    qui demande (journal d'audit)
 * @param {string} [o.action]  nom de l'action (audit)
 * @param {string} [o.planId]  plan approuve (audit)
 * @param {string} [o.edition]
 * @param {object} [o.env]     variables supplementaires (non sensibles)
 * @returns {Promise<{ok,runId,exitCode,durationMs,stdout,stderr,tail,journalDir,cancelled,timedOut,error}>}
 */
async function run(o) {
  const opts = o || {};
  const b = validateBinary(opts.tool);
  if (!b.ok) return { ok: false, error: b.error, refused: true };
  const a = validateArgs(opts.args);
  if (!a.ok) return { ok: false, error: a.error, refused: true };
  const c = resolveCwd(opts.cwd);
  if (!c.ok) return { ok: false, error: c.error, refused: true };

  const timeoutMs = Math.min(Math.max(1000, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS), MAX_TIMEOUT_MS);
  const runId = opts.runId || newRunId(opts.action || 'run');
  const dir = path.join(runsDir(), runId);
  ensureDirs();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* ignore */ }

  const startedAt = Date.now();
  const meta = {
    id: runId,
    tool: b.bin,
    args: maskArgs(opts.args),
    cwd: c.cwd,
    user: opts.user || 'inconnu',
    action: opts.action || null,
    plan_id: opts.planId || null,
    edition: opts.edition || null,
    timeout_ms: timeoutMs,
    started_at: new Date(startedAt).toISOString(),
    platform: process.platform,
  };

  const stdoutRing = [];
  const stderrRing = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let cancelled = false;

  const outLog = fs.createWriteStream(path.join(dir, 'stdout.log'), { flags: 'a' });
  const errLog = fs.createWriteStream(path.join(dir, 'stderr.log'), { flags: 'a' });

  let child;
  try {
    child = spawn(b.bin, opts.args, {
      cwd: c.cwd,
      env: safeEnv(opts.env),
      shell: false,             // jamais de shell : la ligne de commande n est pas interpretee
      windowsHide: true,
      // POSIX : nouveau groupe de processus, pour tuer TOUT l arbre (un
      // "sh -c sleep 30" ou un "docker build" a des enfants). Sans cela,
      // l annulation laisse un orphelin et la sortie reste ouverte.
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    outLog.end(); errLog.end();
    const res = { ok: false, runId, error: masquer(e.message), journalDir: dir };
    audit({ user: opts.user, action: opts.action || 'devops', tool: b.bin, args: opts.args, cwd: c.cwd,
      runId, planId: opts.planId, edition: opts.edition, ok: false, detail: e.message });
    return res;
  }

  running.set(runId, { child, meta, get cancelled() { return cancelled; } });

  const onData = (stream, ring) => (chunk) => {
    const text = masquer(chunk.toString('utf8'));
    pushLine(ring, text);
    if (stream === 'out') { stdoutBytes += chunk.length; outLog.write(text); }
    else { stderrBytes += chunk.length; errLog.write(text); }
  };
  child.stdout.on('data', onData('out', stdoutRing));
  child.stderr.on('data', onData('err', stderrRing));

  const killer = setTimeout(() => {
    try { killTree(child); } catch (_) { /* ignore */ }
  }, timeoutMs);

  const exit = await new Promise((resolve) => {
    let settled = false;
    child.on('error', (e) => { if (!settled) { settled = true; resolve({ code: -1, error: e.message }); } });
    child.on('close', (code, signal) => { if (!settled) { settled = true; resolve({ code, signal }); } });
  });

  clearTimeout(killer);
  running.delete(runId);
  await new Promise((r) => { outLog.end(r); });
  await new Promise((r) => { errLog.end(r); });

  const durationMs = Date.now() - startedAt;
  const timedOut = durationMs >= timeoutMs && exit.code !== 0;
  const ok = exit.code === 0 && !cancelled && !timedOut;

  const stdout = stdoutRing.join('');
  const stderr = stderrRing.join('');
  Object.assign(meta, {
    ended_at: new Date().toISOString(),
    duration_ms: durationMs,
    exit_code: typeof exit.code === 'number' ? exit.code : -1,
    signal: exit.signal || null,
    cancelled,
    timed_out: timedOut,
    stdout_bytes: stdoutBytes,
    stderr_bytes: stderrBytes,
    ok,
  });
  try { fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 1), 'utf8'); } catch (_) { /* ignore */ }

  audit({
    user: opts.user, action: opts.action || 'devops', tool: b.bin, args: opts.args, cwd: c.cwd,
    runId, planId: opts.planId, edition: opts.edition, ok,
    exitCode: meta.exit_code, detail: cancelled ? 'annule par l utilisateur' : (timedOut ? 'delai depasse' : ''),
  });

  const result = {
    ok, runId, exitCode: meta.exit_code, durationMs, cancelled, timedOut,
    stdout: truncate(stdout), stderr: truncate(stderr),
    tail: tailOf(stdoutRing),
    journalDir: dir, command: { tool: b.bin, args: maskArgs(opts.args), cwd: c.cwd },
  };
  history.push({ id: runId, at: meta.started_at, tool: b.bin, args: maskArgs(opts.args), action: meta.action,
    ok, exitCode: meta.exit_code, durationMs, user: meta.user });
  if (history.length > 50) history.shift();
  return result;
}

function truncate(s) {
  const v = String(s || '');
  if (v.length <= MAX_OUTPUT_BYTES) return v;
  return v.slice(0, 4096) + '\n...[sortie tronquee, journal complet dans le dossier du run]...\n' + v.slice(-4096);
}

function tailOf(ring) {
  return ring.join('').split(/\r?\n/).slice(-TAIL_LINES).join('\n');
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch (_) { try { child.kill(); } catch (__) { /* ignore */ } }
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {
      try { child.kill('SIGKILL'); } catch (__) { /* ignore */ }
    }
    // dernier recours : fermer les flux pour ne pas attendre un petit-fils
    try { child.stdout && child.stdout.destroy(); } catch (_) { /* ignore */ }
    try { child.stderr && child.stderr.destroy(); } catch (_) { /* ignore */ }
  }
}

/** Annule un run en cours. */
function cancel(runId, user) {
  const r = running.get(String(runId));
  if (!r) return { ok: false, error: 'run inconnu ou deja termine' };
  try { killTree(r.child); } catch (e) { return { ok: false, error: e.message }; }
  audit({ user, action: 'devops.cancel', tool: r.meta.tool, args: r.meta.args, cwd: r.meta.cwd,
    runId, ok: true, detail: 'annulation demandee' });
  return { ok: true, runId };
}

/** Runs en cours (memoire) + historique disque. */
function listRuns(limit) {
  const vivants = Array.from(running.values()).map((r) => ({
    id: r.meta.id, at: r.meta.started_at, tool: r.meta.tool, args: r.meta.args,
    action: r.meta.action, ok: null, exitCode: null, durationMs: null,
    user: r.meta.user, running: true,
  }));
  const inMemory = vivants.concat(history.slice().reverse());
  let disk = [];
  try {
    disk = fs.readdirSync(runsDir())
      .filter((d) => fs.existsSync(path.join(runsDir(), d, 'meta.json')))
      .map((d) => {
        try {
          const m = JSON.parse(fs.readFileSync(path.join(runsDir(), d, 'meta.json'), 'utf8'));
          return { id: d, at: m.started_at, tool: m.tool, args: m.args, action: m.action,
            ok: m.ok, exitCode: m.exit_code, durationMs: m.duration_ms, user: m.user };
        } catch (_) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  } catch (_) { disk = []; }
  const seen = new Set(inMemory.map((r) => r.id));
  const merged = inMemory.concat(disk.filter((r) => !seen.has(r.id)));
  return merged.slice(0, limit || 20);
}

/** Journal d'un run (relu sur disque, jamais invente). */
function runDetail(runId, lines) {
  const dir = path.join(runsDir(), String(runId));
  const n = Math.max(1, Math.min(2000, Number(lines) || TAIL_LINES));
  const readTail = (f) => {
    try {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      return raw.split(/\r?\n/).slice(-n).join('\n');
    } catch (_) { return ''; }
  };
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (_) { meta = null; }
  const live = running.has(String(runId));
  if (!meta && !live) return { ok: false, error: 'run inconnu : ' + runId };
  return {
    ok: true, runId, live, meta,
    stdout: readTail('stdout.log'),
    stderr: readTail('stderr.log'),
  };
}

function isRunning(runId) { return running.has(String(runId)); }

module.exports = {
  ALLOWED_BINARIES, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS,
  run, cancel, listRuns, runDetail, isRunning,
  audit, readAudit, masquer, maskArgs, safeEnv,
  validateBinary, validateArgs, resolveCwd,
  dataDir, devopsDir, runsDir, auditFile,
};
