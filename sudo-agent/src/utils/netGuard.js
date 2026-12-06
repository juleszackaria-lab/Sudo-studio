/**
 * SUDO STUDIO - P74-16 : MODE ETANCHE STRICT.
 *
 * Un seul point de passage : les modules http/https/net/fetch de Node. Quand le
 * mode strict est actif, TOUTE destination qui n'est pas une boucle locale est
 * refusee AVANT l'ouverture de la connexion :
 *   - modeles (HuggingFace, galerie), avis signes, AutoFix en ligne,
 *     MCP distants, API cloud : tous passent par http/https, donc tous sont
 *     bloques, y compris le code qui n'a pas ete adapte ;
 *   - chaque refus incremente un compteur et ecrit une ligne d'audit.
 *
 * Etat : <state>/sealed_mode.json (persistant entre deux lancements), surcharge
 * par la variable d'environnement SUDO_SEALED_MODE=1|0.
 *
 * Limite assumee : un processus qui n'est pas Node (le runtime Python pour le
 * telechargement, un binaire tiers) n'est pas couvert par ce garde. Le controle
 * systeme (scripts/verify-sale-ready.ps1, Get-NetTCPConnection) mesure ce cas.
 *
 * ASCII only.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');

let stateDir = process.env.SUDO_STUDIO_HOME || path.join(
  process.env.LOCALAPPDATA || process.env.HOME || process.cwd(), 'SudoStudio');

let sealed = null;          // null = pas encore lu
let blockedCount = 0;
let lastBlock = null;
const events = [];          // 200 derniers refus (le journal complet est sur disque)
let installed = false;

function stateFile() { return path.join(stateDir, 'sealed_mode.json'); }
function logFile() { return path.join(stateDir, 'logs', 'network_audit.log'); }

function ensureDir() {
  try { fs.mkdirSync(path.join(stateDir, 'logs'), { recursive: true }); } catch (_) { /* ignore */ }
}

function isLoopback(host) {
  if (!host) return true;                       // socket local / unix
  const h = String(host).replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h === 'localhost.localdomain') return true;
  if (/^127\./.test(h)) return true;
  return false;
}

// E2-1 : mode etanche + FOURNISSEUR DU CLIENT. Un serveur interne (API
// compatible OpenAI de l'entreprise) doit rester joignable quand le mode
// strict est actif, MAIS seulement si l'administrateur l'a autorise :
//   - sealed_mode.json : { allow_internal: true } et/ou
//                        { allow_internal_hosts: ["10.0.0.5", "ollama.interne"] }
//   - variables : SUDO_SEALED_ALLOW_INTERNAL=1, SUDO_SEALED_ALLOW_HOSTS=10.0.0.5,...
// Sans autorisation explicite, RIEN ne change : hors boucle locale = refuse.
// Jamais actif par defaut.
function isPrivateAddress(host) {
  const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  return false;
}

function allowedHosts() {
  const out = new Set();
  const envHosts = String(process.env.SUDO_SEALED_ALLOW_HOSTS || '');
  for (const h of envHosts.split(',')) {
    const v = h.trim().toLowerCase();
    if (v) out.add(v);
  }
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const list = Array.isArray(j.allow_internal_hosts) ? j.allow_internal_hosts : [];
    for (const h of list) {
      const v = String(h || '').trim().toLowerCase();
      if (v) out.add(v);
    }
  } catch (_) { /* pas d autorisation nominative */ }
  return out;
}

function allowInternal() {
  const env = String(process.env.SUDO_SEALED_ALLOW_INTERNAL || '').toLowerCase();
  if (env === '1' || env === 'true') return true;
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return j.allow_internal === true;
  } catch (_) { return false; }
}

/**
 * Le mode strict autorise-t-il cette destination ?
 *   boucle locale            -> oui, toujours
 *   hote interne designe     -> oui, seulement avec autorisation explicite
 *   autre                    -> non
 */
function isAllowedTarget(host) {
  if (isLoopback(host)) return { ok: true, why: 'boucle locale' };
  const h = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  const nommes = allowedHosts();
  if (h && nommes.has(h)) return { ok: true, why: 'hote interne autorise par l administrateur' };
  if (isPrivateAddress(h) && allowInternal()) {
    return { ok: true, why: 'adresse interne autorisee par l administrateur' };
  }
  if (isPrivateAddress(h)) {
    return { ok: false, why: 'adresse interne sans autorisation explicite (Administration > Politiques)' };
  }
  return { ok: false, why: 'hors boucle locale' };
}

function readState() {
  if (sealed !== null) return sealed;
  const env = String(process.env.SUDO_SEALED_MODE || '').toLowerCase();
  if (env === '1' || env === 'true') { sealed = true; return sealed; }
  if (env === '0' || env === 'false') { sealed = false; return sealed; }
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    sealed = j.sealed_mode === true;
  } catch (_) {
    sealed = false;
  }
  return sealed;
}

function writeState(on, by, reason) {
  sealed = on === true;
  process.env.SUDO_SEALED_MODE = sealed ? '1' : '0';
  ensureDir();
  try {
    fs.writeFileSync(stateFile(), JSON.stringify({
      sealed_mode: sealed, changed_at: new Date().toISOString(),
      changed_by: by || 'inconnu', reason: reason || '',
    }, null, 2));
  } catch (_) { /* ignore */ }
  audit(sealed ? 'SEALED_MODE_ON' : 'SEALED_MODE_OFF', { by: by || 'inconnu', reason: reason || '' });
  return sealed;
}

function audit(event, data) {
  const line = JSON.stringify(Object.assign({
    ts: new Date().toISOString(), event,
  }, data || {}));
  try { ensureDir(); fs.appendFileSync(logFile(), line + '\n'); } catch (_) { /* ignore */ }
}

/** Refus central : compteur + audit + erreur explicite (jamais un echec muet). */
function deny(target, why) {
  blockedCount += 1;
  lastBlock = { ts: new Date().toISOString(), target: String(target || ''), reason: why || 'hors boucle locale' };
  events.push(lastBlock);
  if (events.length > 200) events.shift();
  audit('NETWORK_BLOCKED', lastBlock);
  const err = new Error(
    'Mode etanche strict : connexion a ' + lastBlock.target + ' refusee (' +
    lastBlock.reason + '). Aucune donnee n a quitte la machine. ' +
    'Pour autoriser les connexions, desactiver le mode strict dans Administration > Politiques.');
  err.code = 'EBANNED';
  err.sealed = true;
  return err;
}

function targetOf(args) {
  // http.request(url | options | string, ...)
  let a = args[0];
  if (typeof a === 'string') return a;
  if (a instanceof URL) return a.href;
  if (a && typeof a === 'object') {
    const host = a.hostname || a.host || (a.socketPath ? 'unix' : '');
    const port = a.port ? ':' + a.port : '';
    return (a.protocol || 'http:') + '//' + host + port + (a.path || '');
  }
  return '';
}

/** Installe les gardes (idempotent). A appeler une fois au demarrage. */
function install() {
  if (installed) return;
  installed = true;
  readState();

  for (const mod of [http, https]) {
    const orig = mod.request;
    mod.request = function guardedRequest(...args) {
      if (readState()) {
        const t = targetOf(args);
        let hostname = '';
        try {
          hostname = (args[0] && typeof args[0] === 'object' && !(args[0] instanceof URL))
            ? (args[0].hostname || args[0].host)
            : new URL(String(args[0])).hostname;
        } catch (_) { hostname = ''; }
        const verdict = isAllowedTarget(hostname);
        if (!verdict.ok) {
          const err = deny(t, verdict.why || 'mode strict actif');
          const fake = new (require('events').EventEmitter)();
          fake.end = () => {};
          fake.write = () => {};
          fake.destroy = () => {};
          fake.setTimeout = () => {};
          fake.abort = () => {};
          // Node signale un echec de requete par un evenement 'error' (et non en
          // appelant le callback de reponse) : on respecte ce contrat.
          process.nextTick(() => fake.emit('error', err));
          return fake;
        }
      }
      return orig.apply(this, args);
    };
    const origGet = mod.get;
    mod.get = function guardedGet(...args) {
      const req = mod.request(...args);
      try { req.end(); } catch (_) { /* deja en erreur */ }
      return req;
    };
    void origGet;
  }

  // fetch (undici) : passe par http/https dans la majorite des cas, mais on
  // garde une garde explicite pour les URL absolues.
  if (typeof global.fetch === 'function') {
    const origFetch = global.fetch;
    global.fetch = function guardedFetch(input, init) {
      if (readState()) {
        let hostname = '';
        try { hostname = new URL(typeof input === 'string' ? input : input.url).hostname; } catch (_) { hostname = ''; }
        const verdictFetch = isAllowedTarget(hostname);
        if (hostname && !verdictFetch.ok) {
          return Promise.reject(deny(String(input && input.url ? input.url : input), verdictFetch.why + ' (fetch)'));
        }
      }
      return origFetch.call(this, input, init);
    };
  }

  // net.connect : couvre les clients qui ouvrent un socket brut.
  const origConnect = net.connect;
  net.connect = function guardedConnect(...args) {
    if (readState()) {
      let hostname = '';
      const a = args[0];
      if (typeof a === 'object' && a !== null) hostname = a.host || '';
      else if (typeof args[1] === 'string') hostname = args[1];
      const verdictSocket = isAllowedTarget(hostname);
      if (hostname && !verdictSocket.ok) {
        const err = deny(hostname + ':' + (args[1] || ''), verdictSocket.why + ' (socket brut)');
        const s = new net.Socket();
        process.nextTick(() => s.destroy(err));
        return s;
      }
    }
    return origConnect.apply(this, args);
  };
  const origCreate = net.createConnection;
  net.createConnection = function guardedCreate(...args) { return net.connect(...args); };
  void origCreate;
}

function status() {
  return {
    sealed_mode: readState(),
    blocked_count: blockedCount,
    last_block: lastBlock,
    recent_blocks: events.slice(-20),
    audit_log: logFile(),
    state_file: stateFile(),
    scope: 'backend Node (http/https/net/fetch) ; le runtime Python et les binaires tiers ne sont pas couverts par ce garde',
  };
}

/** Test-only : remise a zero du compteur (jamais expose par une route). */
function _reset() { blockedCount = 0; lastBlock = null; events.length = 0; }
/** Test-only : force le dossier d etat. */
function _setStateDir(d) { stateDir = d; sealed = null; }

module.exports = { isAllowedTarget, allowInternal, isPrivateAddress, install, status, setSealed: writeState, isSealed: readState, audit, isLoopback, _reset, _setStateDir };
