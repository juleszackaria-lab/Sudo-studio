// Sudo Agent journal (P24). Original implementation of the P21 log format v1.
// Same contract as backend/utils/techLog.js and the extension mirror:
// human lines "TS [LEVEL] [component] [corr] msg | k=v ...", session banner,
// secret masking before ANY write, rotation BEFORE append (10 x 10 MB).
// Stdlib only. ASCII only.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const FORMAT_VERSION = 1;
// P53-6: level threshold. Default 'info' keeps the journal quiet (approval
// polling moved to 'debug'); SUDO_AGENT_LOG_LEVEL=debug turns it back on.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
function resolveLevel(opts) {
  let v = opts && opts.level;
  if (!v) { try { v = process.env.SUDO_AGENT_LOG_LEVEL; } catch (_) { v = ''; } }
  const l = String(v || 'info').toLowerCase();
  return LEVELS[l] ? l : 'info';
}
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
const DEFAULT_MAX_FILES = 10;               // current + 9 rotated

function resolveHome(opts) {
  opts = opts || {};
  if (opts.home) return String(opts.home);
  if (process.env.SUDO_STUDIO_HOME) return String(process.env.SUDO_STUDIO_HOME);
  try { return os.homedir(); } catch (_) { return process.cwd(); }
}

function productionLogsRoot() {
  const env = process.env;
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(resolveHome({}), 'AppData', 'Local');
    return path.join(local, 'SudoStudio');
  }
  const xdg = env.XDG_DATA_HOME || path.join(resolveHome({}), '.local', 'share');
  return path.join(xdg, 'SudoStudio');
}

function resolveLogsDir(opts) {
  opts = opts || {};
  if (opts.logsDir) return String(opts.logsDir);
  if (process.env.SUDO_STUDIO_LOGS) return String(process.env.SUDO_STUDIO_LOGS);
  // P74-10 (cas d) : UN SEUL dossier de journaux par installation.
  // Avant, l'agent ecrivait sous ...\SudoStudio\agent\logs alors que le
  // runtime et le backend ecrivaient sous ...\SudoStudio\logs : le support
  // cherchait agent.log au mauvais endroit et la fumee du paquet echouait.
  // Desormais : <state>/logs pour TOUS les journaux ; l'etat par projet
  // (sessions, checkpoints) reste sous <state>/agent/workspaces/<empreinte>/.
  // Surcharge : SUDO_AGENT_LOGS_DIR (support / tests).
  if (process.env.SUDO_AGENT_LOGS_DIR) return String(process.env.SUDO_AGENT_LOGS_DIR);
  return path.join(productionLogsRoot(), 'logs');
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); return true; }
  catch (_) { return false; }
}

// ---------------------------------------------------------------------------
// Secret filter: mask before ANY write. Fail closed.
// ---------------------------------------------------------------------------
const SECRET_PATTERNS = [
  // PEM private keys (multiline) first.
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED-PRIVATE-KEY]'],
  // URLs with credentials: keep scheme + host, drop user:pass.
  [/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@]+:[^/\s@]+)@/g, '$1[REDACTED]@'],
  // Known token shapes: OpenAI, GitHub, Groq, Slack, AWS, Google, JWT, hex bearer.
  [/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gsk_[A-Za-z0-9]{8,}|xox[bpas]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]{10,})?)\b/g, '[REDACTED]'],
  // Named assignments: password=..., "api_key": "...", secret: '...' ...
  [/((?:password|passwd|pwd|secret|api[_-]?key|auth[_-]?token|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi, '$1[REDACTED]'],
  // Authorization: Bearer <token> header form.
  [/([Bb]earer\s+)([A-Za-z0-9._~+/-]+=*)/g, '$1[REDACTED]'],
];

function maskSecrets(s) {
  let out = String(s === undefined || s === null ? '' : s);
  for (const [re, rep] of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, rep);
  }
  return out;
}

function maskSecretsDeep(v, depth) {
  if (v === undefined || v === null) return v;
  if (typeof v === 'string') return maskSecrets(v);
  if (typeof v !== 'object' || (depth || 0) > 6) return v;
  if (Array.isArray(v)) return v.map((x) => maskSecretsDeep(x, (depth || 0) + 1));
  const o = {};
  for (const k of Object.keys(v)) {
    if (/password|passwd|secret|token|api[_-]?key|authorization|cookie|set-cookie/i.test(k)) o[k] = '[REDACTED]';
    else o[k] = maskSecretsDeep(v[k], (depth || 0) + 1);
  }
  return o;
}

// ---------------------------------------------------------------------------
// Line format (v1)
// ---------------------------------------------------------------------------
function tsWithTz(d) {
  const dt = d instanceof Date ? d : new Date();
  const p = (n, w) => String(n).padStart(w || 2, '0');
  const off = -dt.getTimezoneOffset(); // minutes east of UTC
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate()) + 'T' +
    p(dt.getHours()) + ':' + p(dt.getMinutes()) + ':' + p(dt.getSeconds()) + '.' + p(dt.getMilliseconds(), 3) +
    sign + p(Math.floor(a / 60)) + ':' + p(a % 60);
}

function flatField(v) {
  if (v === undefined || v === null) return String(v);
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 500);
  return String(v).replace(/[\r\n]+/g, ' ').slice(0, 500);
}

function formatHuman(e) {
  const lvl = String(e.level || 'info').toUpperCase().padEnd(5, ' ').slice(0, 5);
  let line = e.ts + ' [' + lvl + '] [' + e.component + '] [' + (e.corr || '-') + '] ' + String(e.msg || '').replace(/[\r\n]+/g, ' | ');
  const f = e.fields || {};
  const keys = Object.keys(f);
  if (keys.length) line += ' | ' + keys.map((k) => k + '=' + flatField(f[k])).join(' ');
  return line;
}

function formatJson(e) {
  return JSON.stringify({ v: FORMAT_VERSION, ts: e.ts, level: e.level, component: e.component, corr: e.corr || null, msg: e.msg, fields: e.fields || {} });
}

// ---------------------------------------------------------------------------
// Correlation ids
// ---------------------------------------------------------------------------
function newCorr(prefix) {
  let rnd = '';
  try { rnd = crypto.randomBytes(4).toString('hex'); }
  catch (_) { rnd = String(Date.now() % 0xffffffff).padStart(8, '0'); }
  return (prefix || 'req') + '-' + rnd;
}

function corrFromReq(req) {
  try {
    const h = req && req.headers ? (req.headers['x-correlation-id'] || req.headers['x-request-id']) : null;
    if (h && /^[A-Za-z0-9_-]{1,64}$/.test(String(h))) return String(h);
  } catch (_) { /* ignore */ }
  return newCorr('req');
}

// ---------------------------------------------------------------------------
// Session facts. Never throws, never includes secrets.
// ---------------------------------------------------------------------------
// P72-0 : identifiant de build REEL des trois composants. Le manifeste est
// produit par le packager et livre DANS le paquet ; sans lui on ecrit
// "inconnu" (jamais une valeur inventee).
function manifestCandidates(root, extraBases) {
  const cands = [];
  const add = (p) => { if (p && cands.indexOf(p) === -1) cands.push(p); };
  if (root) add(path.join(root, 'build-manifest.json'));
  if (process.env.SUDO_STUDIO_ROOT) add(path.join(process.env.SUDO_STUDIO_ROOT, 'build-manifest.json'));
  add(path.join(process.cwd(), 'build-manifest.json'));
  // P74-11 : l installation est deduite du SCRIPT, pas du dossier de travail.
  // Sous Electron (ELECTRON_RUN_AS_NODE), __dirname peut designer le dossier de
  // l application et non celui du script : on remonte donc depuis __dirname,
  // depuis process.argv[1] et depuis le binaire, sur 5 niveaux.
  const bases = (extraBases || []).slice();
  try { bases.push(__dirname); } catch (_) { /* ignore */ }
  try { if (process.argv[1]) bases.push(path.dirname(path.resolve(process.argv[1]))); } catch (_) { /* ignore */ }
  try { bases.push(path.dirname(process.execPath)); } catch (_) { /* ignore */ }
  for (const b of bases) {
    let d = b;
    for (let i = 0; i < 5; i++) {
      add(path.join(d, 'build-manifest.json'));
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  return cands;
}

function readBuildManifest(root, extraBases) {
  const tried = [];
  const cands = manifestCandidates(root, extraBases);
  for (const c of cands) {
    tried.push(c);
    try {
      // P74-12 : build-manifest.json est ecrit par PowerShell 5.1 avec
      // `Set-Content -Encoding UTF8`, donc AVEC un BOM. JSON.parse refuse le
      // BOM et lancait une exception : l agent annoncait "manifeste ABSENT"
      // alors que le paquet le contenait (fumee du paquet rouge depuis P72).
      const raw = fs.readFileSync(c, 'utf8').replace(/^\uFEFF/, '');
      const mf = JSON.parse(raw);
      const comps = mf && mf.components ? mf.components : {};
      const get = (k) => (comps[k] && comps[k].commit ? String(comps[k].commit) : 'inconnu');
      // P73-D : le SHA-256 de chaque composant, pas seulement son commit. C'est
      // la seule facon de savoir QUEL binaire tourne quand deux paquets portent
      // le meme commit (reprise d'un build, artefact reutilise).
      const sha = (k) => (comps[k] && comps[k].sha256 ? String(comps[k].sha256) : 'inconnu');
      const short = (h) => (h && h !== 'inconnu' ? h.slice(0, 16) : 'inconnu');
      return {
        found: true, path: c, tried: tried,
        sudo_studio_commit: mf.sudo_studio_commit ? String(mf.sudo_studio_commit) : 'inconnu',
        agent: get('agent'), backend: get('backend'), runtime: get('runtime'),
        extension: get('extension'),
        sha: { agent: sha('agent'), backend: sha('backend'), runtime: sha('runtime'),
          extension: sha('extension'), editor: sha('editor') },
        shaShort: { agent: short(sha('agent')), backend: short(sha('backend')),
          runtime: short(sha('runtime')), extension: short(sha('extension')) },
        components: Object.keys(comps).length,
        version: mf.version ? String(mf.version) : 'inconnu',
      };
    } catch (_) { /* candidat suivant */ }
  }
  return { found: false, path: null, tried: tried, sudo_studio_commit: 'inconnu',
    agent: 'inconnu', backend: 'inconnu', runtime: 'inconnu', extension: 'inconnu',
    sha: { agent: 'inconnu', backend: 'inconnu', runtime: 'inconnu', extension: 'inconnu', editor: 'inconnu' },
    shaShort: { agent: 'inconnu', backend: 'inconnu', runtime: 'inconnu', extension: 'inconnu' },
    components: 0, version: 'inconnu' };
}

function gatherSessionInfo(opts) {
  opts = opts || {};
  const info = {};
  try { info.buildId = readBuildManifest(opts.root || null); } catch (_) {
    info.buildId = { found: false, sudo_studio_commit: 'inconnu', agent: 'inconnu', backend: 'inconnu', runtime: 'inconnu' };
  }
  // P72-1 : le chemin rapide est ACTIF PAR DEFAUT dans le produit.
  // SUDO_P70_FASTPATH=0 est le SEUL moyen de le couper ; toute autre valeur
  // (absente, vide, 1) laisse le produit actif.
  try {
    const brut = process.env.SUDO_P70_FASTPATH;
    info.fastpathCoupe = String(brut) === '0';
    info.fastpath = (brut === undefined || brut === '') ? 'defaut' : String(brut);
    info.fastpathSource = (brut === undefined || brut === '') ? 'produit' : 'env';
  } catch (_) { info.fastpath = '?'; info.fastpathSource = '?'; info.fastpathCoupe = false; }
  // H1-E3 : version PRODUIT unique. Trois sources, dans cet ordre :
  //   1. SUDO_VERSION (pose par start.bat, donc par la version livree) ;
  //   2. version.json a cote de l'agent (developpement) ;
  //   3. la version du manifeste de build (deja lue ci-dessus).
  try {
    let v = String(process.env.SUDO_VERSION || '').trim();
    if (!v) {
      try {
        const p = require('path');
        const f = require('fs');
        const cands = [p.join(__dirname, '..', '..', 'version.json'), p.join(__dirname, '..', 'version.json')];
        for (const c of cands) { try { const j = JSON.parse(f.readFileSync(c, 'utf8')); if (j && j.version) { v = String(j.version); break; } } catch (_) {} }
      } catch (_) {}
    }
    if (!v) { try { v = String((info.buildId && info.buildId.version) || ''); } catch (_) {} }
    info.productVersion = v || 'inconnu';
    info.productVersionSource = process.env.SUDO_VERSION ? 'SUDO_VERSION' : (v ? 'version.json/manifeste' : 'absent');
  } catch (_) { info.productVersion = 'inconnu'; }
  try { info.build = String(opts.build || 'unknown'); } catch (_) { info.build = 'unknown'; }
  try { info.node = process.version; } catch (_) { info.node = '?'; }
  try { info.os = os.platform() + ' ' + os.release() + ' ' + os.arch(); } catch (_) { info.os = '?'; }
  try {
    const cpus = os.cpus() || [];
    info.cpu = (cpus.length ? cpus.length + 'x ' + (cpus[0].model || '?') : '?').trim();
  } catch (_) { info.cpu = '?'; }
  try { info.ramTotalMB = Math.round(os.totalmem() / 1048576); }
  catch (_) { info.ramTotalMB = -1; }
  try { info.ramFreeMB = Math.round(os.freemem() / 1048576); }
  catch (_) { info.ramFreeMB = -1; }
  try {
    const p = opts.provider && typeof opts.provider === 'object' ? opts.provider : null;
    info.provider = p ? { type: String(p.type || '?'), model: String(p.model || '') } : 'none';
  } catch (_) { info.provider = '?'; }
  try { info.port = opts.port !== undefined ? opts.port : '?'; } catch (_) { info.port = '?'; }
  return maskSecretsDeep(info, 0);
}

// ---------------------------------------------------------------------------
// Logger
// ---------------------------------------------------------------------------
class AgentLogger {
  constructor(opts) {
    opts = opts || {};
    this.component = String(opts.component || 'agent').replace(/[^a-z0-9_-]/gi, '').slice(0, 32) || 'agent';
    this.dir = resolveLogsDir(opts);
    this.corr = opts.corr || null;
    this.maxBytes = opts.maxBytes || DEFAULT_MAX_BYTES;
    this.maxFiles = opts.maxFiles || DEFAULT_MAX_FILES;
    this.level = resolveLevel(opts);
    this.fileOk = ensureDir(this.dir);
    if (!this.fileOk) {
      try { process.stderr.write('[agent-journal] WARNING: cannot use ' + this.dir + '\n'); } catch (_) {}
    }
    this.base = path.join(this.dir, this.component);
  }

  _rotate(file) {
    try {
      const st = fs.statSync(file);
      if (!st || st.size < this.maxBytes) return;
    } catch (_) { return; }
    try {
      for (let i = this.maxFiles - 1; i >= 1; i--) {
        const src = i === 1 ? file : file + '.' + (i - 1);
        const dst = file + '.' + i;
        try { if (fs.existsSync(src)) fs.renameSync(src, dst); } catch (_) {}
      }
    } catch (_) {}
  }

  _append(file, line) {
    if (!this.fileOk) return false;
    try {
      this._rotate(file); // rotate first when full: the current file always exists after a write
      fs.appendFileSync(file, line + '\n', 'utf8');
      return true;
    } catch (_) { return false; }
  }

  log(level, msg, fields, corr) {
    const lvl = String(level || 'info').toLowerCase();
    if ((LEVELS[lvl] || LEVELS.info) < LEVELS[this.level]) return null;
    const e = {
      ts: tsWithTz(new Date()),
      level: String(level || 'info'),
      component: this.component,
      corr: corr || this.corr || null,
      msg: maskSecrets(msg),
      fields: maskSecretsDeep(fields || {}, 0),
    };
    const human = formatHuman(e);
    this._append(this.base + '.log', human);
    this._append(this.base + '.jsonl', formatJson(e));
    return e;
  }

  debug(msg, fields, corr) { return this.log('debug', msg, fields, corr); }
  info(msg, fields, corr) { return this.log('info', msg, fields, corr); }
  warn(msg, fields, corr) { return this.log('warn', msg, fields, corr); }
  error(msg, fields, corr) { return this.log('error', msg, fields, corr); }

  child(corr) {
    const c = new AgentLogger({ logsDir: this.dir, component: this.component, corr: corr || newCorr('sess'), maxBytes: this.maxBytes, maxFiles: this.maxFiles, level: this.level });
    c.fileOk = this.fileOk;
    return c;
  }

  // Session header: appended on every boot, never truncates.
  sessionHeader(info) {
    const facts = maskSecretsDeep(info && typeof info === 'object' ? info : gatherSessionInfo({}), 0);
    const e = {
      ts: tsWithTz(new Date()),
      level: 'info',
      component: this.component,
      corr: this.corr || 'session',
      msg: 'session start',
      fields: { type: 'session', format: FORMAT_VERSION, facts },
    };
    const bid = (facts.buildId && typeof facts.buildId === 'object') ? facts.buildId
      : { found: false, agent: 'inconnu', backend: 'inconnu', runtime: 'inconnu', sudo_studio_commit: 'inconnu' };
    const banner = [
      '# === session start ' + e.ts + ' ===',
      '# build: ' + flatField(facts.build) + ' | node: ' + flatField(facts.node) + ' | os: ' + flatField(facts.os),
      // H1-E3 : version produit (version.json), avec sa source, pour qu'un
      // journal neuf dise quelle version tourne sans ouvrir le manifeste.
      '# version produit: ' + flatField(facts.productVersion) + ' [source=' + flatField(facts.productVersionSource) + ']',
      '# cpu: ' + flatField(facts.cpu) + ' | provider: ' + flatField(typeof facts.provider === 'object' ? JSON.stringify(facts.provider) : facts.provider),
      '# ramMB: total=' + flatField(facts.ramTotalMB) + ' free=' + flatField(facts.ramFreeMB) + ' | port: ' + flatField(facts.port),
      '# commit: agent=' + flatField(bid.agent) + ' backend=' + flatField(bid.backend) +
        ' runtime=' + flatField(bid.runtime) + ' | source=' + flatField(bid.sudo_studio_commit) +
        ' | manifest=' + flatField(bid.found ? bid.path : 'absent'),
      // P72-1 : en-tete lisible tel quel dans agent.log d'un paquet installe :
      //   "# chemin rapide: actif (source=produit)"
      // P73-D : manifeste de build lisible tel quel dans agent.log du paquet
      // installe. "absent" = le paquet est casse (la fumee du paquet echoue).
      '# build-manifest: ' + flatField(bid.found ? 'present' : 'ABSENT') +
        ' | version=' + flatField(bid.version) + ' | composants=' + flatField(bid.components) +
        ' | sha256 agent=' + flatField(bid.shaShort && bid.shaShort.agent) +
        ' backend=' + flatField(bid.shaShort && bid.shaShort.backend) +
        ' runtime=' + flatField(bid.shaShort && bid.shaShort.runtime) +
        ' extension=' + flatField(bid.shaShort && bid.shaShort.extension),
      '# chemin rapide: ' + flatField(facts.fastpathCoupe ? 'inactif' : 'actif') +
        ' [source=' + flatField(facts.fastpathSource) + ']' +
        (facts.fastpathCoupe ? ' [SUDO_P70_FASTPATH=0]' : ''),
      // E2-1 : le materiel detecte et le PROFIL DE MODELE choisi, avec sa raison.
      // Ces deux lignes sont ecrites au demarrage, dans le meme en-tete que le
      // build : on sait toujours QUEL profil tourne et POURQUOI.
      ...(facts.hardware ? ['# materiel: ' + flatField(facts.hardware)] : []),
      ...(facts.profil ? ['# profil modele: ' + flatField(facts.profil)] : []),
      ...(facts.recommandation ? ['# modele recommande: ' + flatField(facts.recommandation)] : []),
    ].join('\n');
    if (!this.fileOk) {
      try { process.stderr.write(banner + '\n'); } catch (_) {}
      return e;
    }
    this._append(this.base + '.log', banner);
    this._append(this.base + '.jsonl', formatJson(e));
    return e;
  }
}

const NOOP = {
  log() {}, debug() {}, info() {}, warn() {}, error() {}, child() { return NOOP; }, sessionHeader() {},
};

function createLogger(opts) {
  try { return new AgentLogger(opts || {}); }
  catch (_) { return NOOP; }
}

module.exports = {
  FORMAT_VERSION,
  readBuildManifest,
  manifestCandidates,
  LEVELS,
  resolveLevel,
  createLogger,
  newCorr,
  corrFromReq,
  maskSecrets,
  maskSecretsDeep,
  formatHuman,
  formatJson,
  gatherSessionInfo,
  resolveLogsDir,
  resolveHome,
  AgentLogger,
  NOOP,
};
