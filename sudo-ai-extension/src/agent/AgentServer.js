// AgentServer (P24): spawns and supervises the sudo-agent core server.
// Runtime (MINI node): the product executable itself in Electron-as-Node mode
// (ELECTRON_RUN_AS_NODE=1) - never the PC's Node.js, no second Node bundled.
// Hidden window (windowsHide), token + provider config via ENVIRONMENT only
// (never the command line), handshake on stdout, auto-restart with backoff.
// No vscode dependency: pure Node, unit-testable. ASCII only.
'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const HOST = '127.0.0.1';

function resolveInstallRoot(explicitExtDir) {
  // P31(a) SINGLE resolution point: the install root. Precedence: explicit
  // extension dir (the host passes context.extensionPath) -> SUDO_STUDIO_ROOT
  // env (launcher-provided) -> dev fallback derived from this file. The root
  // is the dir whose CHILD holds the sudo-ai extension folder:
  //   dev      : <repo>/sudo-ai-extension     -> <repo>
  //   installed: {install}\extensions\sudo-ai -> {install}
  // Never an assumed extension-relative guess: P29(f) pointed at
  // extensions\sudo-agent, which the packager never creates (03 copies
  // sudo-agent/src to the install ROOT) - that wrong guess is the PC crash
  // (MODULE_NOT_FOUND, requireStack []: the node ENTRY was missing).
  // P35(c): the launcher always exports the true install root. It wins
  // over the extension-relative guess (the live extension may live in
  // %LOCALAPPDATA%\SudoStudio\extensions\sudo-ai, whose '../..' is NOT
  // the install root). Dev (no env) keeps the old behavior.
  if (process.env.SUDO_STUDIO_ROOT) return path.resolve(process.env.SUDO_STUDIO_ROOT);
  if (explicitExtDir) return path.resolve(explicitExtDir, '..', '..');
  return path.resolve(__dirname, '..', '..', '..');
}

function defaultServerJs(fromDir) {
  // THE single documented location (dev AND installed):
  //   <installRoot>/sudo-agent/src/server.js
  return path.join(resolveInstallRoot(fromDir), 'sudo-agent', 'src', 'server.js');
}

function defaultExe(fromDir) {
  // Future bundled location under the same single root (absent today, so
  // resolveTarget falls back to node + server.js). P60: the suffix is the
  // platform's own (win32 keeps .exe; Linux/macOS use a plain name).
  const name = process.platform === 'win32' ? 'sudo-agent.exe' : 'sudo-agent'; // win32 suffix
  return path.join(resolveInstallRoot(fromDir), 'sudo-agent', name);
}

function safeLogger(l) {
  if (l && typeof l.info === 'function' && typeof l.warn === 'function' && typeof l.error === 'function') return l;
  return { info() {}, warn() {}, error() {} };
}

class AgentServer {
  constructor(opts) {
    opts = opts || {};
    if (!opts.provider || typeof opts.provider !== 'object') throw new Error('AgentServer: provider config required');
    this.provider = opts.provider;
    this.serverPath = opts.serverPath || null;
    this.extensionDir = opts.extensionDir || null; // P31(a): host extension path
    this.journalPath = opts.journalPath || null; // P31(c): shown with failures
    this.useNode = opts.useNode;
    // MINI node: an explicit runtime, else SUDO_AGENT_NODE, else the host
    // binary itself (process.execPath). Under a real extension host that is
    // the product .exe, run with ELECTRON_RUN_AS_NODE=1 (see _spawnOnce);
    // under plain node (dev scripts, tests) it is node and the flag is a
    // harmless no-op. The PC's PATH 'node' is never used by default.
    this.nodePath = opts.nodePath || process.env.SUDO_AGENT_NODE || process.execPath;
    this.lastError = null; // last start failure (for the status bar), cleared on success
    this.lastFailure = null; // P31(c): { message, stderrTail, journalPath, at }
    this._stderrRaw = ''; // P31(c): capped raw stderr, tail derived on read
    this.extraArgs = Array.isArray(opts.args) ? opts.args.slice() : [];
    this.home = opts.home || null;
    this.logsDir = opts.logsDir || null;
    this.storeDir = opts.storeDir || null;
    this.version = opts.version || null;
    this.spawnFn = typeof opts.spawnFn === 'function' ? opts.spawnFn : spawn;
    this.log = safeLogger(opts.logger);
    this.backoffBaseMs = opts.backoffBaseMs || 1000;
    this.backoffMaxMs = opts.backoffMaxMs || 30000;
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs || 15000;
    this.killTimeoutMs = opts.killTimeoutMs || 5000;
    this.child = null;
    this.token = null;
    this.port = null;
    this.pid = null;
    this.stopped = false;
    this.attempts = 0;
    this.restartTimer = null;
    this._lastSpawn = null; // { cmd, args, windowsHide } - memory only, never logged
    this.startup = null;
  }

  resolveTarget() {
    let sp = this.serverPath;
    if (!sp) {
      try { sp = fs.existsSync(defaultExe(this.extensionDir)) ? defaultExe(this.extensionDir) : defaultServerJs(this.extensionDir); }
      catch (_) { sp = defaultServerJs(this.extensionDir); }
    }
    const wantNode = this.useNode === true || (this.useNode !== false && /\.js$/i.test(sp));
    if (wantNode) return { cmd: this.nodePath, args: [sp].concat(this.extraArgs), mode: 'node', runAsNode: true };
    return { cmd: sp, args: this.extraArgs.slice(), mode: 'exe' };
  }

  get started() { return !!this.child && !!this.port; }

  _pushStderr(chunk) {
    this._stderrRaw += String(chunk || '');
    if (this._stderrRaw.length > 8192) this._stderrRaw = this._stderrRaw.slice(-8192);
  }

  lastStderr() {
    const lines = this._stderrRaw.split(/\r?\n/);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.slice(-30);
  }

  start() {
    if (this.child) return Promise.resolve({ port: this.port, pid: this.pid });
    if (this.startup) return this.startup;
    this.stopped = false;
    this.startup = this._spawnOnce().then(
      (r) => { this.startup = null; this.attempts = 0; this.lastError = null; this.lastFailure = null; return r; },
      (e) => {
        this.startup = null;
        this.lastError = String((e && e.message) || e);
        this.lastFailure = { message: this.lastError, stderrTail: this.lastStderr(), journalPath: this.journalPath || null, at: new Date().toISOString() };
        try { this.log.error('agent server start failed: ' + this.lastError); } catch (_) {}
        this._scheduleRestart('start-failed');
        throw e;
      }
    );
    return this.startup;
  }

  // Observable state for the status bar (P27): ready / starting / error+reason.
  state() {
    if (this.started) return { status: 'ready', detail: 'port ' + this.port };
    if (this.startup) return { status: 'starting', detail: 'attempt #' + (this.attempts + 1) };
    if (this.stopped) return { status: 'stopped', detail: '' };
    if (this.lastError) return { status: 'error', detail: this.lastError,
      stderrTail: this.lastFailure ? this.lastFailure.stderrTail.slice() : [],
      journalPath: this.journalPath || null };
    return { status: 'starting', detail: 'not started yet' };
  }

  _spawnOnce() {
    return new Promise((resolve, reject) => {
      let target = null;
      try { target = this.resolveTarget(); } catch (e) { reject(e); return; }
      if (target.mode === 'node' && target.args && target.args[0]) {
        try { this.log.info('agent server target: ' + target.args[0]); } catch (_) {}
        if (!fs.existsSync(target.args[0])) {
          const msg = 'server.js introuvable \u00e0 ' + target.args[0];
          try { this.log.error(msg); } catch (_) {}
          reject(new Error(msg));
          return;
        }
      }
      const token = crypto.randomBytes(32).toString('hex');
      const env = Object.assign({}, process.env, {
        SUDO_AGENT_TOKEN: token,
        SUDO_AGENT_PORT: '0',
        SUDO_AGENT_PROVIDER: JSON.stringify(this.provider),
      });
      if (target.runAsNode) {
        // Electron-as-Node mode: drop editor-inherited ELECTRON_* (except the
        // flag we set) and NODE_OPTIONS, which could inject flags into the
        // agent. PATH/SystemRoot/TEMP and the rest are kept: agent tools and
        // the verify loop need them, and Windows children need SystemRoot.
        for (const k of Object.keys(env)) {
          if (k === 'ELECTRON_RUN_AS_NODE') continue;
          if (/^ELECTRON_/i.test(k) || k === 'NODE_OPTIONS') delete env[k];
        }
        env.ELECTRON_RUN_AS_NODE = '1';
      }
      if (this.home) env.SUDO_STUDIO_HOME = this.home;
      // E1-3 : le backend local refuse les appels sans JETON (401). L agent
      // n en avait aucun : "quel est mon environnement" et tout endpoint
      // protege repondaient "backend injoignable" sur une installation reelle
      // (defaut releve par la recette scripts/agent-e1.ps1). Le jeton vit dans
      // <state>/backend/token, cree au premier demarrage du backend ; on le lit
      // ici, sur la MEME machine, et on le transmet a l agent.
      if (!env.SUDO_BACKEND_TOKEN) {
        try {
          const nodePath = require('path');
          const nodeFs = require('fs');
          const nodeOs = require('os');
          const globalRoot = nodePath.join(process.env.LOCALAPPDATA ||
            nodePath.join(nodeOs.homedir(), 'AppData', 'Local'), 'SudoStudio');
          const roots = [];
          if (this.home) roots.push(this.home);
          if (process.env.SUDO_STUDIO_HOME) roots.push(process.env.SUDO_STUDIO_HOME);
          roots.push(globalRoot);
          for (const root of roots) {
            try {
              const val = nodeFs.readFileSync(nodePath.join(root, 'backend', 'token'), 'utf8').trim();
              if (val) { env.SUDO_BACKEND_TOKEN = val; break; }
            } catch (_) { /* racine suivante */ }
          }
        } catch (_) { /* pas de backend installe : l agent repondra "backend absent" */ }
      }
      if (!env.SUDO_BACKEND_URL && !process.env.SUDO_BACKEND_URL) {
        env.SUDO_BACKEND_URL = 'http://127.0.0.1:' + (process.env.SUDO_BACKEND_PORT || '5000');
      }
      if (this.logsDir) env.SUDO_STUDIO_LOGS = this.logsDir;
      if (this.storeDir) env.SUDO_AGENT_STORE = this.storeDir;
      if (this.version) env.SUDO_AGENT_VERSION = this.version;
      // P72-0 : LE PRODUIT active le chemin rapide sans modele. Ce n est pas
      // start.bat qui lance l agent (c est cette extension), donc la variable
      // n etait JAMAIS posee dans le paquet installe : supprimer/lire/lister
      // repartaient dans la boucle modele (delete refuse sur un dossier,
      // boucles correctives, message avale). Un moteur nu garde le defaut
      // historique (SUDO_P70_FASTPATH!=1) pour les suites existantes ; ici la
      // valeur du produit est explicite et journalisee.
      // P72-1 : le produit ne pose PLUS de variable. Le chemin rapide est actif
      // par defaut dans le moteur ; SUDO_P70_FASTPATH=0 (pose par l'utilisateur)
      // est le seul interrupteur. Poser la variable ici rendait la preuve
      // "installe" impossible a distinguer d'un reglage de l'utilisateur.
      env.SUDO_P70_FASTPATH_SOURCE = (process.env.SUDO_P70_FASTPATH === undefined) ? 'produit' : 'env';
      const spawnOpts = { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env };
      this._lastSpawn = { cmd: target.cmd, args: target.args.slice(), windowsHide: true };
      let child = null;
      try { child = this.spawnFn(target.cmd, target.args, spawnOpts); } catch (e) { reject(e); return; }
      if (!child || !child.stdout) { reject(new Error('spawn failed (no child process)')); return; }

      let out = '';
      let errText = '';
      let settled = false;
      const fail = (msg) => {
        if (settled) return; settled = true;
        try { child.kill('SIGTERM'); } catch (_) {}
        reject(new Error(msg));
      };
      const timer = setTimeout(() => {
        fail('agent server handshake timeout (' + this.handshakeTimeoutMs + 'ms)' + (errText ? ' stderr: ' + errText.slice(-300) : ''));
      }, this.handshakeTimeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();

      child.stdout.on('data', (c) => {
        if (settled) return;
        out += c.toString('utf8');
        const nl = out.indexOf('\n');
        if (nl === -1) return;
        settled = true;
        clearTimeout(timer);
        let hs = null;
        try { hs = JSON.parse(out.slice(0, nl).trim()); } catch (_) { hs = null; }
        if (!hs || hs.ready !== true || !hs.port) {
          try { child.kill('SIGTERM'); } catch (_) {}
          reject(new Error('agent server bad handshake'));
          return;
        }
        this.child = child;
        this.token = token;
        this.port = hs.port;
        this.pid = hs.pid || child.pid || null;
        try { this.log.info('agent server started (port ' + hs.port + ', pid ' + this.pid + ')'); } catch (_) {}
        child.on('exit', (code, signal) => this._onExit(code, signal));
        child.stderr.on('data', (cc) => {
          try { this._pushStderr(cc.toString('utf8')); } catch (_) {}
          const t = cc.toString('utf8').trim();
          if (t) { try { this.log.warn('agent server stderr: ' + t.slice(0, 300)); } catch (_) {} }
        });
        resolve({ port: this.port, pid: this.pid });
      });
      child.stderr.on('data', (c) => { const t = c.toString('utf8'); try { this._pushStderr(t); } catch (_) {} errText += t; if (errText.length > 2048) errText = errText.slice(-2048); });
      child.on('error', (e) => fail('agent server spawn error: ' + String((e && e.message) || e)));
      child.on('exit', (code) => { if (!settled) fail('agent server exited during handshake (code ' + code + ')' + (errText ? ' stderr: ' + errText.slice(-300) : '')); });
    });
  }

  _onExit(code, signal) {
    const was = { port: this.port, pid: this.pid };
    this.child = null; this.token = null; this.port = null; this.pid = null;
    try { this.log.warn('agent server exited (code ' + code + ' signal ' + signal + ' port ' + was.port + ')'); } catch (_) {}
    if (this.stopped) return;
    this._scheduleRestart('exit');
  }

  _scheduleRestart(reason) {
    if (this.stopped) return;
    if (this.restartTimer) return;
    this.attempts += 1;
    const delay = Math.min(this.backoffBaseMs * Math.pow(2, this.attempts - 1), this.backoffMaxMs);
    try { this.log.warn('agent server restart #' + this.attempts + ' in ' + delay + 'ms (' + reason + ')'); } catch (_) {}
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopped) return;
      this.start().catch(() => {});
    }, delay);
    if (this.restartTimer && typeof this.restartTimer.unref === 'function') this.restartTimer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.restartTimer) { try { clearTimeout(this.restartTimer); } catch (_) {} this.restartTimer = null; }
    const child = this.child;
    this.child = null; this.token = null; this.port = null; this.pid = null;
    if (!child) return;
    try { this.log.info('agent server stopping'); } catch (_) {}
    try { child.kill('SIGTERM'); } catch (_) {}
    setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, this.killTimeoutMs);
  }

  _checkStarted() {
    if (!this.child || !this.port || !this.token) throw new Error('agent server not started');
  }

  request(pathname, opts) {
    opts = opts || {};
    this._checkStarted();
    const method = opts.method || 'GET';
    const body = opts.body !== undefined ? JSON.stringify(opts.body) : null;
    const timeoutMs = opts.timeoutMs || 30000;
    const port = this.port;
    const token = this.token;
    return new Promise((resolve, reject) => {
      const req = http.request({ host: HOST, port, path: pathname, method, timeout: timeoutMs,
        headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}) },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; if (raw.length > 4 * 1024 * 1024) { try { res.destroy(); } catch (_) {} } });
        res.on('end', () => {
          let parsed = null;
          try { parsed = raw ? JSON.parse(raw) : null; } catch (_) { parsed = { _raw: raw.slice(0, 500) }; }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }

  // SSE client for POST /sessions/:id/messages. Resolves on turn.done,
  // rejects on turn.error / HTTP error / timeout.
  stream(pathname, body, onEvent, opts) {
    opts = opts || {};
    this._checkStarted();
    const timeoutMs = opts.timeoutMs || 120000;
    const port = this.port;
    const token = this.token;
    const payload = JSON.stringify(body || {});
    return new Promise((resolve, reject) => {
      let done = false;
      const win = (r) => { if (!done) { done = true; resolve(r); } };
      const fail = (e) => { if (!done) { done = true; reject(e); } };
      const req = http.request({ host: HOST, port, path: pathname, method: 'POST', timeout: timeoutMs,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Accept: 'text/event-stream' } },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            let parsed = null;
            try { parsed = JSON.parse(raw); } catch (_) { parsed = { error: raw.slice(0, 300) }; }
            const e = new Error((parsed && parsed.error) || ('HTTP ' + res.statusCode));
            e.code = parsed && parsed.code;
            e.status = res.statusCode;
            fail(e);
          });
          return;
        }
        let buf = '';
        let curEvent = 'message';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          let idx;
          while ((idx = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line) continue;
            if (line.startsWith('event:')) { curEvent = line.slice(6).trim() || 'message'; continue; }
            if (!line.startsWith('data:')) continue;
            let obj = null;
            try { obj = JSON.parse(line.slice(5).trim()); } catch (_) { continue; }
            try { if (onEvent) onEvent(curEvent, obj); } catch (_) {}
            if (curEvent === 'turn.done') { win(obj); try { res.destroy(); } catch (_) {} return; }
            if (curEvent === 'turn.error') {
              const e = new Error((obj && obj.error) || 'turn error');
              e.code = obj && obj.code;
              fail(e);
              try { res.destroy(); } catch (_) {}
              return;
            }
            curEvent = 'message';
          }
        });
        res.on('end', () => fail(new Error('stream ended without turn.done')));
        res.on('error', fail);
      });
      req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
      req.on('error', fail);
      req.write(payload);
      req.end();
    });
  }

  // Fire-and-forget launch for extension activation: returns the instance
  // immediately; failures are journaled, never thrown to the caller.
  static launch(opts) {
    const inst = new AgentServer(opts);
    inst.startup = inst.start().catch(() => {});
    return inst;
  }
}

module.exports = { AgentServer, HOST, defaultServerJs, defaultExe, resolveInstallRoot };
