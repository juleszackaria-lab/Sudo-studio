/**
 * server.js - Sudo Studio Backend
 *
 * P33(c): SINGLE logs folder - SUDO_STUDIO_LOGS env (launcher/tests), else
 * %LOCALAPPDATA%\SudoStudio\logs when packaged on win32, else repo logs/
 * in dev. Nothing is written under the install folder (wiped on every
 * update) or its parent (the old P29 Programs\logs EPERM trap).
 * ZERO native C++ modules — lowdb (pure-JS JSON DB) + bcryptjs (pure-JS bcrypt).
 * backend.log is written as the VERY FIRST operation, before any npm require().
 */

// ================================================================
// ABSOLUTE FIRST LINES — write backend.log BEFORE any other require()
// Uses ONLY Node.js built-ins (fs, path, os). Zero npm dependencies here.
// ================================================================
const fs = require('fs')
const path = require('path')
const os = require('os') // P33(c): homedir fallback for the single logs dir
// P30(b): --selftest audits every require() WITHOUT booting (exit 0/1).
// Placed before EVERYTHING (even log creation): a missing module must fail
// the audit, never crash the boot. selftest.js is builtins-only.
if (process.argv.indexOf('--selftest') !== -1) {
  require('./selftest').runAndExit(__filename);
}
// P60: --license-status prints the edition and the feature map the licence
// layer computes on THIS machine, then exits. Support use + Linux CI proof
// that the Ed25519 licence path runs natively (it never changes any rule).
if (process.argv.indexOf('--license-status') !== -1) {
  let out = { ok: false, error: 'licence illisible' };
  try {
    const lic = require('./src/license/license');
    const st = lic.getStatus();
    out = { ok: true, platform: process.platform, edition: st.edition || st.name || 'community',
      features: st.features || {}, valid: !!st.valid };
  } catch (e) { out = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(out.ok ? 0 : 1);
}
// P33(c): single logs folder (SUDO_STUDIO_LOGS > per-OS user dir when pkg > dev).
// P57-linux: the pkg branch used to cover win32 only. In a pkg snapshot on
// Linux/macOS __dirname is /snapshot (read-only virtual FS), so the dev
// fallback made the PACKAGED backend crash at boot with
// "Cannot mkdir in a snapshot". The pkg branch now covers every platform.
// P60: the per-OS decision lives in ONE module (utils/platformPaths), shared
// with techLog, crashHandler and the data model. Linux honours XDG
// (XDG_STATE_HOME/sudo-studio/logs, else XDG_DATA_HOME/sudo-studio/logs,
// else ~/.local/share/sudo-studio/logs); Windows keeps %LOCALAPPDATA%\SudoStudio\logs.
function resolveLogDir() {
  if (process.env.SUDO_STUDIO_LOGS) return process.env.SUDO_STUDIO_LOGS
  if (!process.pkg) return path.join(__dirname, '..', 'logs')
  try { return require('./utils/platformPaths').logsDir() } catch (_) {
    // platformPaths is builtins-only; a broken require must not break boot.
    return process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'SudoStudio', 'logs')
      : path.join(os.homedir(), '.local', 'share', 'sudo-studio', 'logs')
  }
}
// The log file must never decide whether the backend boots: try the preferred
// directory, then the temp dir, then go console-only.
let logDir = resolveLogDir()
function ensureLogDir(dir) {
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'backend.log'),
      new Date().toISOString() + ' Backend starting...\n')
    return true
  } catch (_) {
    return false
  }
}
if (!ensureLogDir(logDir)) {
  const fallback = path.join(os.tmpdir(), 'SudoStudio', 'logs')
  process.stderr.write('[boot] WARNING: cannot write logs to ' + logDir +
    ' -> falling back to ' + fallback + '\n')
  logDir = ensureLogDir(fallback) ? fallback : ''
}
// (the boot line was just written by ensureLogDir)

// ================================================================
// STEP 0 — early log helper (appends to backend.log + stderr)
// ================================================================
'use strict';

const LOGS_DIR    = logDir;
const BACKEND_LOG = path.join(LOGS_DIR, 'backend.log');

// BASE_DIR: root directory for static assets (dist/) and version.json
// Install-root resolution for read-only assets (dist/, version.json).
const BASE_DIR = process.pkg
  ? path.join(path.dirname(process.execPath), '..')
  : path.join(__dirname, '..');

function earlyLog(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg + '\n';
  process.stderr.write(line);
  try { fs.appendFileSync(BACKEND_LOG, line); } catch (_) { /* ignore */ }
}

earlyLog('=== Sudo Studio Backend starting ===');
// P29(e): build commit first (build-manifest.json shipped at install root).
try {
  const mf = path.join(path.dirname(process.execPath), 'build-manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8').replace(/^\uFEFF/, ''));
  earlyLog('build: commit=' + (m.sudo_studio_commit || m.commit || '?') + ' date=' + (m.date || '?') + ' version=' + (m.version || '?'));
} catch (_) { earlyLog('build: dev (no build-manifest.json)'); }
earlyLog('logDir (P33 single): ' + logDir);
earlyLog('pkg context: ' + (typeof process.pkg !== 'undefined'));
earlyLog('process.execPath: ' + process.execPath);
earlyLog('Node version: ' + process.version);
earlyLog('Platform: ' + process.platform + ' ' + process.arch);

// ================================================================
// STEP 0.5 - GLOBAL CRASH HANDLERS (P30-c)
// Cause -> unified journal (%LOCALAPPDATA%\SudoStudio\logs\backend.log,
// same file as backend.log since P33-c) + STDOUT, then exit(1).
// crashHandler.js is builtins-only: safe to require this early.
require('./crashHandler').setup({ localLog: BACKEND_LOG });

// ================================================================
// STEP 1 — REQUIRE ALL MODULES (each wrapped, logged on failure)
// ================================================================
earlyLog('Loading express...');
const express = require('express');
earlyLog('Loading http...');
const http = require('http');
earlyLog('Loading socket.io...');
const { Server } = require('socket.io');
earlyLog('Loading helmet...');
const helmet = require('helmet');
earlyLog('Loading cors...');
const cors = require('cors');
earlyLog('Loading express-rate-limit...');
const rateLimit = require('express-rate-limit');

earlyLog('Loading user.model...');
const { initDB } = require('./models/user.model');

earlyLog('Loading logger (winston)...');
const logger = require('./utils/logger');
earlyLog('Logger loaded. File transport: ' + logger.fileTransportOk);
try { require('./utils/connRetry').installAxiosConnRetry(require('axios')); earlyLog('connRetry installed (P1-e: 1 retry on ECONNRESET/REFUSED)'); } catch (e) { earlyLog('WARNING connRetry install failed: ' + e.message); }

// Routes — each wrapped individually so one bad require does not kill the server
function safeRequire(modPath, name) {
  try {
    const m = require(modPath);
    earlyLog('Loaded route: ' + name);
    return m;
  } catch (e) {
    earlyLog('WARNING: Failed to load route ' + name + ': ' + e.message);
    // Return an empty router as fallback
    const r = express.Router();
    r.use((req, res) => res.status(503).json({ error: name + ' not available', detail: e.message }));
    return r;
  }
}

// P74-16 : garde reseau installe AVANT le chargement des routes pour que
// toute connexion sortante d un module soit deja couverte.
try { require('./utils/netGuard').install(); } catch (e) { earlyLog('netGuard: ' + e.message); }

earlyLog('Loading routes...');
const adminRoutes       = safeRequire('./routes/admin.routes',       'admin');
const emulatorRoutes    = safeRequire('./routes/emulator.routes',    'emulator');
const monitorRoutes     = safeRequire('./routes/monitor.routes',     'monitor');
const systemRoutes      = safeRequire('./routes/system.routes',      'system');
// E1-3 : l agent lit l edition sur /api/platform/edition (route absente avant).
const platformRoutes    = safeRequire('./routes/platform.routes',    'platform');
const authRoutes        = safeRequire('./routes/auth.routes',        'auth');
const environmentRoutes = safeRequire('./routes/environment.routes', 'environment');
const projectRoutes     = safeRequire('./routes/project.routes',     'project');
const devopsRoutes      = safeRequire('./routes/devops.routes',      'devops');
const aiRoutes          = safeRequire('./routes/ai.routes',          'ai');
const modelsRoutes      = safeRequire('./routes/models.routes',      'models');
const sdkRoutes         = safeRequire('./routes/sdk.routes',         'sdk');
const supervisorRoutes  = safeRequire('./routes/supervisor.routes',  'supervisor');
const policiesRoutes    = safeRequire('./routes/policies.routes',    'policies');
earlyLog('All routes loaded');

// ================================================================
// STEP 2 — CREATE EXPRESS APP
// ================================================================
earlyLog('Creating Express app...');
const app = express();
const server = http.createServer(app);

earlyLog('Creating socket.io server...');
const io = new Server(server, {
  cors: {
    origin: ['http://localhost:5173'],
    methods: ['GET', 'POST'],
  },
});

// ================================================================
// STEP 3 — MIDDLEWARE
// ================================================================
earlyLog('Mounting middleware...');

app.use(express.static(path.join(BASE_DIR, 'dist')));
app.use(express.json());
app.use(helmet());

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    if (origin.startsWith('http://localhost') || origin.startsWith('http://127.0.0.1')) return callback(null, true);
    if (origin.startsWith('vscode-webview://') || origin.startsWith('vscode-file://')) return callback(null, true);
    if (origin === 'null') return callback(null, true);
    return callback(null, false);
  },
  credentials: true,
};
app.use(cors(corsOptions));

const limiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 500,
  skip: (req) => req.path === '/health' || req.path === '/version',
});
app.use(limiter);

// P21-a: correlation id per request (echoed back, usable as the journal corr field).
app.use((req, res, next) => {
  try {
    const h = req.headers && (req.headers['x-correlation-id'] || req.headers['x-request-id']);
    req.corrId = (h && /^[A-Za-z0-9_-]{1,64}$/.test(String(h))) ? String(h) : null;
    if (!req.corrId) {
      try { req.corrId = 'req-' + require('crypto').randomBytes(4).toString('hex'); }
      catch (_) { req.corrId = 'req-' + Date.now(); }
    }
    res.setHeader('x-correlation-id', req.corrId);
    // P62-B3: le superviseur sait depuis quand le client s'est tu.
    if (global.__sudoPowerGuard) { try { global.__sudoPowerGuard.noteRequest(); } catch (_) {} }
  } catch (_) { /* never break requests */ }
  next();
});

// ================================================================
// STEP 4 — DB INIT (non-blocking — server starts even if DB fails)
// ================================================================
earlyLog('Initializing database...');
initDB()
  .then(() => earlyLog('Database initialized OK'))
  .catch((e) => earlyLog('WARNING: Database init failed: ' + e.message + ' (server continues)'));

// ================================================================
// STEP 5 — MOUNT ROUTES
// ================================================================
earlyLog('Mounting routes...');
app.use('/', authRoutes);
app.use('/', adminRoutes);
app.use('/', emulatorRoutes);
app.use('/', monitorRoutes);
app.use('/', systemRoutes);
app.use('/', platformRoutes);
app.use('/', environmentRoutes);
app.use('/', projectRoutes);
app.use('/', devopsRoutes);
app.use('/', aiRoutes);
app.use('/', modelsRoutes);
app.use('/', policiesRoutes);
app.use('/', sdkRoutes);
app.use('/', supervisorRoutes);

// Static UI
// P28: the former /ui mount was removed (backend/web-ui/ never existed).

app.get('/', (req, res) => {
  const idx = path.join(BASE_DIR, 'dist', 'index.html');
  if (fs.existsSync(idx)) {
    res.sendFile(idx);
  } else {
    res.json({ status: 'ok', service: 'sudo-studio-backend' });
  }
});

// P29(b): legacy /api/models block + fake /api/chat removed (2026-10-18).
// The block required ./ai/aiModelsManager (deleted in P28) and crashed
// the backend at boot (MODULE_NOT_FOUND). Real routes live in
// routes/models.routes.js and routes/ai.routes.js (mounted below).
// P30(a) root cause: backend/ai/aiModelsManager.js was deleted in 772ee6f
// (P28, 17/10 - legacy per-model sidecar design, superseded by the single
// enterprise runtime on port 6000) but this require (here since 5841616)
// was never updated. Every backend.exe built after P28 crashed at boot.
// No .gitignore cause (only backend/ai/models* ignored), no case issue
// (backend/ai/ is gone entirely), pkg config was fine (static requires are
// bundled automatically - pkg only WARNED on the missing file and still
// produced a crashing exe). Deletion (not restore) is the correct fix;
// --selftest now gates the build against any repeat.

// Socket.io
io.on('connection', (socket) => {
  earlyLog('Socket connected: ' + socket.id);
  // P29(b): fake 'chat-message' handler removed (hardcoded simulated reply).
  // Real chat: POST /api/ai/chat (routes/ai.routes.js) via the runtime.
  socket.on('disconnect', () => {
    earlyLog('Socket disconnected: ' + socket.id);
  });
});

// Centralized error handler
app.use((err, req, res, next) => {
  earlyLog('Express error: ' + err.message);
  try { logger.error(err); } catch (e) { /* ignore */ }
  res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
});

// ================================================================
// STEP 6 — START LISTENING
// ================================================================
const PORT = process.env.PORT || 5000;

function startServer(port) {
  earlyLog('Starting server on port ' + port + '...');
  server.listen(port, '0.0.0.0', () => {
    earlyLog('=== SERVER LISTENING on port ' + port + ' ===');
    earlyLog('Health: http://localhost:' + port + '/api/system/health');
  }).on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      earlyLog('Port ' + port + ' in use, trying ' + (port + 1));
      startServer(port + 1);
    } else {
      earlyLog('FATAL server error: ' + err.message);
    }
  });
}

startServer(PORT);
// P21: uniform technical journal (backend + supervisor) with session header.
try {
  const techLog = require('./utils/techLog');
  techLog.setTechEnabled(true);
  let build = 'unknown';
  try { build = String(JSON.parse(fs.readFileSync(path.join(BASE_DIR, 'version.json'), 'utf8')).version || 'unknown'); } catch (_) {}
  let policies = {};
  try { policies = { edition: process.env.SUDO_EDITION || 'dev' }; } catch (_) {}
  const backendTech = techLog.createLogger({ component: 'backend' });
  backendTech.sessionHeader(techLog.gatherSessionInfo({ build, model: 'n/a (backend)', ports: { backend: PORT, runtime: 6000 }, policies }));
  backendTech.info('backend starting', { port: PORT });
  const supTech = techLog.createLogger({ component: 'supervisor' });
  supTech.sessionHeader(techLog.gatherSessionInfo({ build, model: 'see runtime health', ports: { backend: PORT, runtime: 6000 }, policies }));
  require('./supervisor/runtimeSupervisor').getSupervisor({ tech: supTech }).start();
  earlyLog('Runtime supervisor started (P1-d)');
  // P62-B3/C: verrou anti-veille + surveillance de veille + profil RAM, dans
  // le BACKEND (processus separe de la page : une fenetre masquee ne peut plus
  // suspendre la surveillance). Jamais bloquant, jamais fatal.
  try {
    const guard = require('./supervisor/powerGuard').createPowerGuard({
      supervisor: require('./supervisor/runtimeSupervisor').getSupervisor(),
      tech: supTech,
      log: (lvl, msg, f) => earlyLog('[POWER] ' + lvl + ' ' + msg + ' ' + JSON.stringify(f || {})),
      runtimeUrl: process.env.SUDO_RUNTIME_URL || 'http://127.0.0.1:6000',
    });
    global.__sudoPowerGuard = guard;
    // La surveillance de veille tourne en permanence : elle ne coute qu'une
    // comparaison d'horloges toutes les 15 s.
    guard.beginRun('surveillance permanente du runtime');
    const prof = guard.profile();
    earlyLog('[POWER] ' + prof.message);
    earlyLog('Power guard started (P62-B3/C)');
  } catch (e) { earlyLog('WARNING power guard start failed: ' + e.message); }
} catch (e) { earlyLog('WARNING supervisor start failed: ' + e.message); }
